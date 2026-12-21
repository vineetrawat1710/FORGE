import asyncio
import inspect
import json
import logging
from uuid import UUID

from fastapi import APIRouter, Depends, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.request import ExecutionHistoryPage, ExecutionHistoryResponse, ExecutionResponse, RequestCreate, RequestDraft, RequestResponse, RequestUpdate
from app.schemas.user import UserResponse
from app.services.request_service import RequestService
from app.services.execution_service import ExecutionService
from app.services.local_relay import RelayContext

router = APIRouter(prefix="/api/v1/requests", tags=["requests"])
logger = logging.getLogger(__name__)


async def _error_event(http_request: Request, exc: Exception) -> dict:
    """The same status and body the normal (non-streaming) endpoint would have answered with."""
    for cls in type(exc).__mro__:
        handler = http_request.app.exception_handlers.get(cls)
        if handler is not None and cls is not Exception:
            response = handler(http_request, exc)
            if inspect.isawaitable(response):
                response = await response
            return {"type": "error", "status": response.status_code, "body": json.loads(response.body or b"{}")}
    logger.exception("Relay send failed", exc_info=exc)
    return {"type": "error", "status": 500, "body": {"error": {"message": "Request execution failed."}}}


@router.get("", response_model=list[RequestResponse])
def list_requests(
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[RequestResponse]:
    return RequestService(db).list(current_user)


@router.post("", response_model=RequestResponse, status_code=status.HTTP_201_CREATED)
def create_request(
    payload: RequestCreate,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RequestResponse:
    return RequestService(db).create(current_user, payload)


@router.post("/execute", response_model=ExecutionResponse)
async def execute_draft(
    payload: RequestDraft,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExecutionResponse:
    """Execute the editor's current state without saving it first (unsaved tabs, unsaved edits)."""
    return await ExecutionService(db).execute_draft(current_user, payload)


@router.post("/execute/stream", summary="Send through the local helper (streams NDJSON: relay..., then result or error)")
async def execute_draft_with_helper(
    payload: RequestDraft,
    http_request: Request,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> StreamingResponse:
    """Like /execute, but hops to localhost or the local network are handed to the browser (a `relay`
    event), which passes them to the user's Forge local helper and posts the answer to /api/v1/relay/{id}."""
    queue: asyncio.Queue = asyncio.Queue()
    relay = RelayContext(current_user.id, queue.put)

    async def run() -> None:
        try:
            result = await ExecutionService(db, relay=relay).execute_draft(current_user, payload)
            await queue.put({"type": "result", "data": result.model_dump(mode="json")})
        except Exception as exc:  # noqa: BLE001 - reported to the browser like the normal endpoint would
            await queue.put(await _error_event(http_request, exc))
        finally:
            await queue.put(None)

    async def stream():
        task = asyncio.create_task(run())
        try:
            while (event := await queue.get()) is not None:
                yield json.dumps(event, default=str) + "\n"
        finally:
            if not task.done():
                task.cancel()

    return StreamingResponse(stream(), media_type="application/x-ndjson", headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})


@router.get("/{request_id}", response_model=RequestResponse)
def get_request(
    request_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RequestResponse:
    return RequestService(db).get(current_user, request_id)


@router.patch("/{request_id}", response_model=RequestResponse)
def update_request(
    request_id: UUID,
    payload: RequestUpdate,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RequestResponse:
    return RequestService(db).update(current_user, request_id, payload)


@router.delete("/{request_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_request(
    request_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    RequestService(db).delete(current_user, request_id)


@router.post("/{request_id}/duplicate", response_model=RequestResponse, status_code=status.HTTP_201_CREATED)
def duplicate_request(
    request_id: UUID,
    payload: RequestUpdate | None = None,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> RequestResponse:
    return RequestService(db).duplicate(current_user, request_id, payload)


@router.post("/{request_id}/execute", response_model=ExecutionResponse)
async def execute_request(
    request_id: UUID,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExecutionResponse:
    return await ExecutionService(db).execute(current_user, request_id)


@router.get("/{request_id}/history", response_model=ExecutionHistoryPage)
def list_request_history(
    request_id: UUID,
    search: str | None = None,
    status_code: int | None = None,
    execution_status: str | None = None,
    limit: int = 20,
    offset: int = 0,
    current_user: UserResponse = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> ExecutionHistoryPage:
    items, total = ExecutionService(db).list_history(current_user, request_id, search=search, status_code=status_code, execution_status=execution_status, limit=limit, offset=offset)
    return ExecutionHistoryPage(
        items=[ExecutionHistoryResponse.model_validate(item) for item in items],
        total=total,
        limit=limit,
        offset=offset,
    )
