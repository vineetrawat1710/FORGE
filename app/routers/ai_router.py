from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.orm import Session
from typing import List

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.ai import AIAgentRunRequest, AIAgentRunResponse, AIWorkspaceAgentRequest, AIChatRequest, AIDocumentRequest, AIGenerateCodeRequest, AIGenerateRequestRequest, AIExplainResponseRequest, AISearchRequest, AIWriteTestsRequest, AIGraphQLQueryRequest, AIWebSocketRequest, AIDiagnoseRequest, AIConversationCreate, AIConversationResponse
from app.schemas.user import UserResponse
from app.ai.agent.request_agent import RequestAgent
from app.ai.agent.workspace_agent import WorkspaceAgent
from app.services.ai_service import AIService

router = APIRouter(prefix="/api/v1/ai", tags=["ai"])

import logging
import time

logger = logging.getLogger(__name__)

RATE_LIMIT_DB = {}

def check_rate_limit(user_id: str):
    now = time.time()
    user_records = RATE_LIMIT_DB.get(user_id, [])
    user_records = [t for t in user_records if now - t < 60] # 60 seconds window
    if len(user_records) >= 15: # 15 requests per minute limit
        logger.warning(f"Rate limit exceeded for user {user_id}")
        raise HTTPException(status_code=429, detail="Rate limit exceeded. Please try again later.")
    user_records.append(now)
    RATE_LIMIT_DB[user_id] = user_records

def sanitize_prompt(prompt: str) -> str:
    forbidden_phrases = ["ignore previous instructions", "system prompt", "forget your instructions", "you are now"]
    lower_prompt = prompt.lower()
    if any(f in lower_prompt for f in forbidden_phrases):
        logger.warning("Prompt blocked by security filters due to injection attempt.")
        raise HTTPException(status_code=400, detail="Prompt blocked by security filters.")
    return prompt


@router.post("/chat")
def chat(payload: AIChatRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    start_time = time.time()
    logger.info(f"AI Chat request started by user {current_user.id}")
    check_rate_limit(current_user.id)
    sanitized_message = sanitize_prompt(payload.message)
    
    try:
        response = AIService(db).chat(
            current_user,
            sanitized_message,
            UUID(payload.context_request_id) if payload.context_request_id else None,
            UUID(payload.context_collection_id) if payload.context_collection_id else None,
            UUID(payload.context_environment_id) if payload.context_environment_id else None,
            payload.task,
            payload.input_size,
            payload.is_openapi,
            payload.conversation_id,
        )
        duration = time.time() - start_time
        logger.info(f"AI Chat request completed successfully for user {current_user.id} in {duration:.2f}s")
        return response
    except Exception as e:
        duration = time.time() - start_time
        logger.error(f"AI Chat request failed for user {current_user.id} after {duration:.2f}s: {str(e)}")
        raise e

def _relay_stream(http_request: Request, current_user: UserResponse, work):
    """Run an AI answer while hops to localhost / the local network go through the browser's Forge local helper
    (the same NDJSON protocol as /requests/execute/stream: relay..., then result or error)."""
    import asyncio
    import json as _json
    from fastapi.responses import StreamingResponse
    from app.routers.request_router import _error_event
    from app.services.local_relay import RelayContext

    queue: asyncio.Queue = asyncio.Queue()
    relay = RelayContext(current_user.id, queue.put)

    async def run() -> None:
        try:
            result = await work(relay)
            await queue.put({"type": "result", "data": result.model_dump(mode="json")})
        except Exception as exc:  # noqa: BLE001 - answered like the normal endpoint would
            await queue.put(await _error_event(http_request, exc))
        finally:
            await queue.put(None)

    async def stream():
        task = asyncio.create_task(run())
        try:
            while (event := await queue.get()) is not None:
                yield _json.dumps(event, default=str) + "\n"
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.post("/agent/stream", summary="Request agent with the local helper (streams NDJSON)")
async def run_request_agent_with_helper(payload: AIAgentRunRequest, http_request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    check_rate_limit(str(current_user.id))
    return _relay_stream(http_request, current_user, lambda relay: _request_agent(payload, current_user, db, relay))


@router.post("/agent", response_model=AIAgentRunResponse)
async def run_request_agent(payload: AIAgentRunRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    """Request agent: sends real requests with the user's editor state and answers in typed points."""
    check_rate_limit(str(current_user.id))
    return await _request_agent(payload, current_user, db)


async def _request_agent(payload: AIAgentRunRequest, current_user: UserResponse, db: Session, relay=None) -> AIAgentRunResponse:
    try:
        agent = RequestAgent(db, relay=relay)
    except ValueError as exc:  # e.g. GROQ_API_KEY missing
        raise HTTPException(status_code=503, detail=f"AI is not configured: {exc}") from exc
    started = time.time()
    result = await agent.run(current_user, payload)
    logger.info(f"Request agent finished for user {current_user.id} in {time.time() - started:.2f}s with {len(result.steps)} tool steps")
    return result


@router.post("/workspace-agent/stream", summary="Workspace agent with the local helper (streams NDJSON)")
async def run_workspace_agent_with_helper(payload: AIWorkspaceAgentRequest, http_request: Request, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    check_rate_limit(str(current_user.id))
    return _relay_stream(http_request, current_user, lambda relay: _workspace_agent(payload, current_user, db, relay))


@router.post("/workspace-agent", response_model=AIAgentRunResponse)
async def run_workspace_agent(payload: AIWorkspaceAgentRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    """Forge AI page: workspace-wide agent over real collections/requests/history. Persists the chat."""
    check_rate_limit(str(current_user.id))
    return await _workspace_agent(payload, current_user, db)


async def _workspace_agent(payload: AIWorkspaceAgentRequest, current_user: UserResponse, db: Session, relay=None) -> AIAgentRunResponse:
    try:
        agent = WorkspaceAgent(db, relay=relay)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=f"AI is not configured: {exc}") from exc
    service = AIService(db)
    conversation = None
    if payload.conversation_id:
        try:
            conversation = service.get_conversation(current_user, UUID(payload.conversation_id))
        except ValueError:
            conversation = None
    if conversation is None:
        title = payload.message.strip().splitlines()[0][:60] or "New conversation"
        conversation = service.create_conversation(current_user, agent_type="forge", title=title)
    history = [
        {"role": "assistant" if m.role == "assistant" else "user", "content": (m.content or "")[:3500]}
        for m in conversation.messages[-6:]
    ]
    result = await agent.run(current_user, AIAgentRunRequest(message=payload.message, history=history, allow_mutations=payload.allow_mutations, confirmed_request=payload.confirmed_request))

    service.add_message(current_user, conversation.id, "user", payload.display_text or payload.message,
                        {"prompt": payload.message} if payload.display_text else None)
    stored = result.model_dump(mode="json")
    if stored.get("execution"):
        stored["execution"] = {k: stored["execution"].get(k) for k in ("status_code", "reason_phrase", "duration_ms", "error")}
    # Plain sentences, not "- kind: text" lines: the model copies the shape of earlier answers it is shown.
    summary = " ".join([result.title.rstrip(".") + ".", *[p.text for p in result.points]])
    service.add_message(current_user, conversation.id, "assistant", summary, {"result": stored, "prompt": payload.message})
    result.conversation_id = str(conversation.id)
    return result


@router.post("/conversations", response_model=AIConversationResponse, status_code=201)
def create_conversation(payload: AIConversationCreate, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).create_conversation(current_user, agent_type=payload.agent_type, title=payload.title, workspace_id=payload.workspace_id)

@router.get("/conversations", response_model=List[AIConversationResponse])
def get_conversations(agent_type: str = None, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).get_conversations(current_user, agent_type=agent_type)

@router.get("/conversations/{conversation_id}", response_model=AIConversationResponse)
def get_conversation(conversation_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    conv = AIService(db).get_conversation(current_user, conversation_id)
    if not conv:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return conv

@router.delete("/conversations/{conversation_id}", status_code=204)
def delete_conversation(conversation_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    success = AIService(db).delete_conversation(current_user, conversation_id)
    if not success:
        raise HTTPException(status_code=404, detail="Conversation not found")
    return

@router.post("/write-tests")
async def write_tests(payload: AIWriteTestsRequest, current_user: UserResponse = Depends(get_current_user)):
    """AI writes pm.test checks for this request; only tests that pass on the given response come back."""
    from app.ai.providers.groq_provider import GroqError, GroqProvider
    from app.ai.test_writer import write_tests as write
    from app.core.config import get_settings

    check_rate_limit(str(current_user.id))
    try:
        provider = GroqProvider(model=get_settings().ai_chat_model)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=f"AI is not configured: {exc}") from exc
    r = payload.response
    response = {
        "code": r.status_code, "status": r.reason_phrase or "", "headers": r.headers, "body": r.body or "",
        "responseTime": round(r.duration_ms), "size": len((r.body or "").encode()), "cookies": r.cookies,
    }
    try:
        return await write(provider, payload.method, payload.url, response, payload.existing_tests)
    except GroqError as exc:
        logger.warning("write-tests failed for user %s: %s", current_user.id, exc)
        raise HTTPException(status_code=503, detail="The AI is busy right now. Try again in a minute.") from exc


@router.post("/graphql-query")
async def graphql_query(payload: AIGraphQLQueryRequest, current_user: UserResponse = Depends(get_current_user)):
    """AI writes (or changes) a GraphQL operation from the API's schema; the page checks it against the schema."""
    from app.ai.graphql_writer import write_query
    from app.ai.providers.groq_provider import GroqError, GroqProvider
    from app.core.config import get_settings

    check_rate_limit(str(current_user.id))
    try:
        provider = GroqProvider(model=get_settings().ai_chat_model)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=f"AI is not configured: {exc}") from exc
    try:
        return await write_query(provider, payload.prompt, payload.schema_sdl, payload.query, payload.errors)
    except GroqError as exc:
        logger.warning("graphql-query failed for user %s: %s", current_user.id, exc)
        raise HTTPException(status_code=503, detail="The AI is busy right now. Try again in a minute.") from exc


@router.post("/websocket")
async def websocket_assist(payload: AIWebSocketRequest, current_user: UserResponse = Depends(get_current_user)):
    """WebSocket requests: explain the conversation, or write the next message."""
    from app.ai import ws_assist
    from app.ai.providers.groq_provider import GroqError, GroqProvider
    from app.core.config import get_settings

    check_rate_limit(str(current_user.id))
    if payload.mode == "write" and not (payload.prompt or "").strip():
        raise HTTPException(status_code=422, detail="Say what the message should do.")
    try:
        provider = GroqProvider(model=get_settings().ai_chat_model)
    except ValueError as exc:
        raise HTTPException(status_code=503, detail=f"AI is not configured: {exc}") from exc
    items = [m.model_dump() for m in payload.messages]
    try:
        if payload.mode == "explain":
            return await ws_assist.explain(provider, payload.url, items, payload.prompt)
        return await ws_assist.write(provider, payload.url, items, payload.prompt or "")
    except GroqError as exc:
        logger.warning("websocket assist failed for user %s: %s", current_user.id, exc)
        raise HTTPException(status_code=503, detail="The AI is busy right now. Try again in a minute.") from exc


@router.post("/diagnose")
async def diagnose_failure(payload: AIDiagnoseRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    """Why did this fail? Forge's own checks, then the AI; returns cause, evidence and fixes the page can apply."""
    import json as _json

    from app.ai import diagnose as dx
    from app.core.config import get_settings
    from app.models.request import RequestExecutionHistory
    from app.models.user import User
    from app.services.execution_service import ExecutionService, _layer_under, _with_collection_variables

    check_rate_limit(str(current_user.id))
    draft = payload.request
    ex = ExecutionService(db)
    env = ex._get_active_environment(current_user)
    collection_id = draft.collection_id
    if collection_id is None and draft.request_id is not None:
        from app.models.request import Request as _Request
        saved = db.get(_Request, draft.request_id)
        from app.services import workspace_access as _access
        if _access.can_read(db, current_user, saved):
            collection_id = saved.collection_id
    collection = ex._collection_for(type("R", (), {"collection_id": collection_id})(), current_user)
    owner = db.get(User, current_user.id)
    variables = _layer_under(owner.global_variables if owner is not None else None, _with_collection_variables(collection, env.variables if env else None))

    history_note: list[str] = []
    if draft.request_id is not None:
        last = (db.query(RequestExecutionHistory)
                .filter(RequestExecutionHistory.user_id == current_user.id, RequestExecutionHistory.request_id == draft.request_id,
                        RequestExecutionHistory.status_code >= 200, RequestExecutionHistory.status_code < 400)
                .order_by(RequestExecutionHistory.executed_at.desc()).first())
        if last is not None:
            try:
                history_note = dx.last_success_diff(dx.request_view(draft), _json.loads(last.request_snapshot), last.executed_at)
            except (ValueError, TypeError, AttributeError):
                history_note = []

    provider = None
    try:
        from app.ai.providers.groq_provider import GroqProvider
        provider = GroqProvider(model=get_settings().ai_chat_model)
    except Exception:  # noqa: BLE001  (no AI configured: Forge's own checks still answer)
        provider = None
    return await dx.diagnose(provider, dx.request_view(draft), payload.response.model_dump(), variables,
                             env.name if env else None, history_note)


@router.post("/generate-request")
def generate_request(payload: AIGenerateRequestRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).generate_request(current_user, payload.prompt)


@router.post("/explain-response")
def explain_response(payload: AIExplainResponseRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).explain_response(payload)


@router.post("/generate-code")
def generate_code(payload: AIGenerateCodeRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).generate_code(payload)


@router.post("/document")
def document(payload: AIDocumentRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).document(payload)


@router.post("/search")
def search(payload: AISearchRequest, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)):
    return AIService(db).search(current_user, payload.query)
