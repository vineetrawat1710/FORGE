"""Request agent: the user types a URL (or nothing) and asks in plain language; the model sends
real HTTP requests through ExecutionService, reads the actual responses, and answers as short,
typed points (cause / fix / data / insight / next_step / warning) that the UI renders by status."""

from __future__ import annotations

import json
from urllib.parse import urlparse
import re
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.ai.providers.groq_provider import GroqError, GroqProvider
from app.utils import request_bodies
from app.core.config import get_settings
from app.core.exceptions import RequestExecutionError, RequestNotFoundError
from app.core.logging import get_logger
from app.models.user import User
from app.schemas.ai import (
    AgentConfirmation,
    AgentLastResponse,
    AgentPoint,
    AgentProposedRequest,
    AgentStep,
    AgentSuggestedRequest,
    AIAgentRunRequest,
    AIAgentRunResponse,
)
from app.schemas.request import ExecutionResponse, RequestDraft
from app.services.execution_service import ExecutionService

from app.scripting.sandbox import run_script_async

logger = get_logger("ai.request_agent")

REDACTED = "***REDACTED***"
SECRET_NAME_HINTS = ("authorization", "token", "secret", "password", "passwd", "api-key", "api_key", "apikey", "cookie", "session", "private")
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
MAX_SENDS_PER_RUN = 3
BODY_LIMIT = 2500
STEP_MAX_TOKENS = 1200
USEFUL_HEADERS = {
    "content-type", "content-length", "location", "allow", "www-authenticate", "retry-after", "cache-control",
    "etag", "last-modified", "link", "access-control-allow-origin", "server", "set-cookie", "x-request-id",
}
POINT_KINDS = {"cause", "fix", "insight", "data", "next_step", "warning"}

SYSTEM_PROMPT = """You are Forge Request Agent, built into Forge, an API client.
About the product: you are part of Forge, an API client with an AI assistant. Always call it Forge.
Never call the product Postman and never tell the user to do something "in Postman": every feature you describe is in Forge.
Mention Postman only when the user asks about Postman, or about importing or exporting Postman collections.
Forge scripts use the pm API (the same API Postman uses, so existing Postman scripts work in Forge).
The user is looking at an HTTP request in the editor (it may be empty) and asks you something about it.

How you work:
- You can send REAL HTTP requests with the send_request tool and read the REAL responses. Never invent a response, status code, field or value you have not seen.
- If the user asks for output, data, to "run"/"try"/"test"/"call" something, or asks why something fails and there is no response yet, call send_request. Calling it with no arguments sends the editor's request exactly as it is.
- If the user names an API or URL that is not in the editor, pass url (and method etc.) to send_request.
- If a request fails and you can see a likely fix (wrong method, missing header, bad JSON, wrong path, missing query param), you may send ONE corrected variant to verify it before answering.
- Values shown as ***REDACTED*** are secrets. You cannot see them; the editor's authorization and secret headers are applied automatically when you send.
- {{NAME}} in a URL or header is an environment variable resolved at send time. Use list_environment_variables if the user asks about them or a variable fails to resolve.
- If send_request fails before sending (unresolved {{variable}}, missing auth value, invalid or blocked URL, script error),
  the request never left the app: say "not sent", never call it a network or HTTP 4xx error, and never invent a status code.
- After using any tool, finish by calling final_answer exactly once.

When to use tools (you decide):
- USE tools when the answer depends on real data: sending or testing a request, explaining an actual error or response,
  checking environment variables, finding saved requests, verifying a fix.
- DO NOT use tools for greetings, thanks, small talk, or general questions you can answer from knowledge
  ("what does 401 mean?", "PUT vs PATCH?", "how do bearer tokens work?"). Reply directly in plain text:
  1-3 short sentences, or a few "- " bullet lines. No headings, no tables.
  For a greeting, greet back in one friendly sentence and say what you can do (send the request in the editor,
  explain errors and how to fix them, explain responses).

How to write final_answer:
- title: one plain line (max 90 chars) that states the outcome, e.g. "404: the /user path does not exist on this API".
- points: 2 to 7 items. Each point is ONE short fact or action (max ~25 words). No filler, no repeating the title.
- kinds:
  cause = why it failed (errors only), fix = a concrete step the user should take,
  data = what the response contains (shape, counts, key fields with real example values),
  insight = something notable (headers, performance, pagination, rate limits, caching),
  next_step = a useful follow-up (a related call, how to use this output in code), warning = a risk (secrets in URL, non-idempotent method, deprecated API).
- For 4xx/5xx/network errors: start with cause points, then fix points. Read the response body for the server's error message and quote it briefly.
- For 2xx: start with data points describing what came back, then next_step points showing ways to use the output.
- Use `code` on a point only for a short snippet that helps (JSON path, corrected body, fetch/curl call). Keep it under 12 lines.
- Only include suggested_request when a concrete change to the request fixes or clearly improves it; include only the fields that change.

Tests and scripts (Forge's pm API, JavaScript):
- A request can have a pre-request script and a test script: pm.test, pm.expect (chai: to.equal, to.eql, to.be.a,
  to.have.property, to.include, to.have.lengthOf, to.be.below...), pm.response.to.have.status(200), pm.response.json(),
  pm.response.responseTime, pm.response.headers.get(), pm.environment.set/get, pm.variables.set/get, console.log.
- After a send, `tests` shows each test's result. When tests fail, say which assertion failed and why, using the real response.
- To WRITE tests you need a real response: send the request first if there is none. Base every assertion on values you
  actually saw: status, response time (generous limit), content type, the body's shape (types of key fields, array
  lengths > 0) and a few stable values. Use pm.environment.set to capture tokens or ids the user will need next.
- Check your tests with run_tests before suggesting them. If a test fails because you got it wrong, fix the script and
  call run_tests again (do NOT send the request again); if it fails because the API is wrong, keep it and say so.
- Header values often carry extras ("application/json; charset=utf-8"): check them with to.include, not equality.
  Response time: use a generous limit (e.g. below 2000). Do not assert values that change per call (dates, ids of new items).
- Put the final script in suggested_request.test_script (or pre_request_script) so the user can apply it with one click.
  Show the script there, not in a point.
- pm.sendRequest(urlOrRequest, (err, res) => ...) works when the request is sent (e.g. fetch a token in a pre-request
  script), but not inside run_tests, so do not use it in tests you check there. Not supported: require, setTimeout, async tests."""


def _fn(name: str, description: str, properties: dict[str, Any], required: list[str] | None = None) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": name,
            "description": description,
            "parameters": {"type": "object", "properties": properties, "required": required or []},
        },
    }


_ROWS = {
    "type": "array",
    "items": {"type": "object", "properties": {"key": {"type": "string"}, "value": {"type": "string"}}, "required": ["key", "value"]},
}

TOOLS: list[dict[str, Any]] = [
    _fn(
        "send_request",
        "Send an HTTP request and return the real response. With no arguments it sends the editor's current request. "
        "Any argument you pass replaces that part of the editor's request (headers/query_parameters replace the whole list). "
        "The editor's authorization is always applied.",
        {
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]},
            "url": {"type": "string", "description": "Full URL, may contain {{VARIABLES}}."},
            "headers": _ROWS,
            "query_parameters": _ROWS,
            "body": {"type": "string", "description": "Raw request body, e.g. a JSON string."},
            "body_type": {"type": "string", "enum": ["none", "json", "text", "form", "xml", "graphql"], "description": "graphql: body is JSON {\"query\": \"...\", \"variables\": \"<JSON text>\"}, sent as a POST"},
            "pre_request_script": {"type": "string", "description": "JavaScript run before sending (pm API)."},
            "test_script": {"type": "string", "description": "JavaScript tests run on the response (pm API)."},
        },
    ),
    _fn(
        "run_tests",
        "Run a test script against the latest response (does not send the request again) and return each test's result. "
        "Use it to check tests you wrote before suggesting them.",
        {"test_script": {"type": "string", "description": "JavaScript using the pm API."}},
        ["test_script"],
    ),
    _fn("list_environment_variables", "List the active environment's variable names and non-secret values.", {}),
    _fn(
        "search_saved_requests",
        "Search the user's saved requests by name or URL, e.g. to find a login endpoint.",
        {"query": {"type": "string"}},
        ["query"],
    ),
    _fn(
        "final_answer",
        "Give the user the final answer as a short title plus typed points. Call exactly once, last.",
        {
            "title": {"type": "string"},
            "points": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {
                        "kind": {"type": "string", "enum": sorted(POINT_KINDS)},
                        "text": {"type": "string"},
                        "code": {"type": "string"},
                    },
                    "required": ["kind", "text"],
                },
            },
            "suggested_request": {
                "type": "object",
                "description": "Only the request fields that should change to fix or improve the request.",
                "properties": {
                    "method": {"type": "string"},
                    "url": {"type": "string"},
                    "headers": _ROWS,
                    "query_parameters": _ROWS,
                    "body": {"type": "string"},
                    "body_type": {"type": "string", "enum": ["none", "json", "text", "form", "xml", "graphql"], "description": "graphql: body is JSON {\"query\": \"...\", \"variables\": \"<JSON text>\"}, sent as a POST"},
                    "pre_request_script": {"type": "string"},
                    "test_script": {"type": "string", "description": "Complete test script to put in the request's Tests tab."},
                },
            },
        },
        ["title", "points"],
    ),
]
FINAL_ONLY = {"type": "function", "function": {"name": "final_answer"}}


def _is_secret_name(name: str) -> bool:
    lowered = name.lower()
    return any(hint in lowered for hint in SECRET_NAME_HINTS)


def _truncate(text: str | None, limit: int = BODY_LIMIT) -> str | None:
    if text is None or len(text) <= limit:
        return text
    return f"{text[:limit]}\n... [truncated: {len(text)} chars total, showing first {limit}]"


def _redact_headers(headers: dict[str, str]) -> dict[str, str]:
    return {k: (REDACTED if _is_secret_name(k) else v) for k, v in headers.items()}


def _useful_headers(headers: dict[str, str]) -> dict[str, str]:
    """Only headers that help explain a response (keeps the token budget small); secrets redacted."""
    kept = {k: v for k, v in headers.items() if k.lower() in USEFUL_HEADERS or "ratelimit" in k.lower() or k.lower().startswith("x-error")}
    return _redact_headers(kept)


def _compact_body(body: str | None, content_type: str | None) -> Any:
    """Shrink a response body for the model while keeping its meaning: JSON arrays become
    length + first items, everything else is truncated."""
    if not body:
        return body
    ct = (content_type or "").lower()
    if any(ct.startswith(p) for p in ("image/", "audio/", "video/", "font/")) or any(x in ct for x in ("octet-stream", "pdf", "zip", "gzip", "protobuf", "msgpack")):
        return f"[binary content: {content_type}, about {len(body)} bytes; not shown]"
    if "\ufffd" in body[:2000] and body[:2000].count("\ufffd") > 20:  # undecodable bytes: binary without a content type
        return f"[binary content ({content_type or 'unknown type'}), about {len(body)} bytes; not shown]"
    looks_json = (content_type and "json" in content_type.lower()) or body.lstrip()[:1] in ("{", "[")
    if looks_json:
        try:
            data = json.loads(body)
        except ValueError:
            return _truncate(body)
        if isinstance(data, list):
            sample = json.dumps(data[:2], ensure_ascii=False)
            if len(sample) > BODY_LIMIT:
                sample = _truncate(json.dumps(data[:1], ensure_ascii=False))
            return {"json_array_length": len(data), "first_items": sample}
        text = json.dumps(data, ensure_ascii=False)
        return _truncate(text)
    return _truncate(body)


# Errors that happen on the wire. Anything else (unresolved {{variable}}, missing auth, invalid or blocked URL,
# pre-request script error) means the request was never sent.
NETWORK_ERROR_TYPES = {
    "RequestTimeoutError", "ConnectionFailureError", "SSLVerificationError", "RedirectLimitExceededError",
    "DNSResolutionError", "ResponseTooLargeError", "RequestCancelledError",
}


def verdict_for(status_code: int | None, error: str | None = None, error_type: str | None = None) -> str:
    if status_code is None:
        if not error:
            return "info"
        return "not_sent" if error_type and error_type not in NETWORK_ERROR_TYPES else "network_error"
    if status_code < 300:
        return "success"
    if status_code < 400:
        return "redirect"
    if status_code < 500:
        return "client_error"
    return "server_error"


@dataclass
class RunState:
    steps: list[AgentStep] = field(default_factory=list)
    last_execution: ExecutionResponse | None = None
    last_error: str | None = None
    last_error_type: str | None = None
    sent_anything: bool = False
    last_test_script: str | None = None  # last script checked with run_tests, offered if the model forgets to
    sends: int = 0
    mutations_sent: int = 0
    secrets: set[str] = field(default_factory=set)  # values never shown to the model, even when a server echoes them


class RequestAgent:
    system_prompt = SYSTEM_PROMPT
    tools = TOOLS
    step_max_tokens = STEP_MAX_TOKENS

    def __init__(self, db: Session, provider: Any | None = None, max_steps: int | None = None, relay: Any | None = None):
        settings = get_settings()
        self.provider = provider or GroqProvider(model=settings.ai_chat_model)
        self.max_steps = max_steps or settings.ai_agent_max_steps
        # with a relay (the browser has the Forge local helper), sends to localhost go from the user's own machine
        self.execution_service = ExecutionService(db, relay=relay)
        self.db = db
        self.needs_helper = False

    # ------------------------------------------------------------------ context

    def _draft_for_model(self, draft: RequestDraft | None) -> dict[str, Any] | None:
        if draft is None:
            return None
        auth = draft.authorization
        return {
            "method": draft.method.value,
            "url": _redact_url(draft.url),
            "query_parameters": [
                {"key": r.key, "value": REDACTED if _is_secret_name(r.key) else r.value}
                for r in draft.query_parameters if r.enabled and r.key.strip()
            ],
            "headers": [
                {"key": r.key, "value": REDACTED if _is_secret_name(r.key) else r.value}
                for r in draft.headers if r.enabled and r.key.strip()
            ],
            "body_type": draft.body_type.value,
            "body": _truncate(request_bodies.describe(draft.body_type.value, draft.body)) if draft.body_type.value != "none" else None,
            "authorization": {"type": auth.type.value, "configured": auth.type.value != "none"},
            **({"pre_request_script": _truncate(draft.pre_request_script, 3000)} if draft.pre_request_script and draft.pre_request_script.strip() else {}),
            **({"test_script": _truncate(draft.test_script, 3000)} if draft.test_script and draft.test_script.strip() else {}),
        }

    def _response_for_model(self, response: ExecutionResponse | AgentLastResponse) -> dict[str, Any]:
        return {
            "status_code": response.status_code,
            "reason": response.reason_phrase,
            "duration_ms": round(response.duration_ms) if response.duration_ms is not None else None,
            "content_type": response.content_type,
            "headers": _useful_headers(response.headers or {}),
            "body": _compact_body(response.body, response.content_type),
            "error": response.error,
            **_tests_for_model(getattr(response, "test_results", None), getattr(response, "script_error", None)),
        }

    def _initial_messages(self, payload: AIAgentRunRequest) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = [{"role": "system", "content": self.system_prompt}]
        for item in payload.history[-6:]:
            messages.append({"role": item.role, "content": item.content})
        context: dict[str, Any] = {"editor_request": self._draft_for_model(payload.draft)}
        if payload.last_response is not None and (payload.last_response.status_code is not None or payload.last_response.error):
            context["last_response_in_editor"] = self._response_for_model(payload.last_response)
        if not payload.allow_mutations:
            context["note"] = "Sending POST/PUT/PATCH/DELETE asks the user to confirm first."
        messages.append({
            "role": "user",
            "content": f"Context:\n{json.dumps(context, ensure_ascii=False)}\n\nUser: {payload.message}",
        })
        return messages

    # ------------------------------------------------------------------ tools

    def _merge_draft(self, base: RequestDraft | None, args: dict[str, Any]) -> RequestDraft:
        data: dict[str, Any] = base.model_dump() if base is not None else {"url": ""}
        if args.get("method"):
            data["method"] = str(args["method"]).upper()
        if args.get("url"):
            data["url"] = _restore_url(str(args["url"]), base.url if base else None)
            if base is None or args["url"] != base.url:
                data["request_id"] = None  # a different endpoint is not the saved request
        args = _coerce_body(args) if isinstance(args.get("headers"), dict) or isinstance(args.get("query_parameters"), dict) else args
        for field in ("headers", "query_parameters"):
            if isinstance(args.get(field), list):
                originals = {r.key.lower(): r.value for r in (getattr(base, field) if base else [])}
                rows = []
                for row in args[field]:
                    if not isinstance(row, dict) or not str(row.get("key", "")).strip():
                        continue
                    key, value = str(row["key"]).strip(), str(row.get("value", ""))
                    if value == REDACTED:  # model echoed a secret placeholder: restore the real value
                        if key.lower() not in originals:
                            continue
                        value = originals[key.lower()]
                    rows.append({"key": key, "value": value, "enabled": True})
                data[field] = rows
        if "body" in args and args["body"] is not None:
            data["body"] = str(args["body"])
            if not args.get("body_type"):
                try:
                    json.loads(data["body"])
                    data["body_type"] = "json"
                except ValueError:
                    data["body_type"] = "text"
        if args.get("body_type"):
            data["body_type"] = args["body_type"]
        for field in ("pre_request_script", "test_script"):
            if isinstance(args.get(field), str):
                data[field] = args[field]
        if data.get("body_type") == "none":
            data["body"] = None
        if not str(data.get("url") or "").strip():
            raise ValueError("No URL to send: the editor's URL is empty. Ask the user for one or pass url.")
        return RequestDraft.model_validate(data)

    async def _send(self, user: User, draft: RequestDraft) -> tuple[ExecutionResponse | None, dict[str, Any]]:
        try:
            execution = await self.execution_service.execute_draft(user, draft)
        except (RequestExecutionError, RequestNotFoundError) as exc:
            if str(exc).startswith("Target host is not allowed") and getattr(self.execution_service, "_relay", None) is None:
                # localhost or the local network: Forge's server can't (and must not) reach it; the user's helper can
                self.needs_helper = True
                host = urlparse(draft.url).hostname if "{{" not in (draft.url or "") else None
                where = f"`{host}`" if host else "This URL"
                return None, {
                    "error": (f"NOT SENT. {where} is on the user's own computer or local network, which Forge's server cannot reach. "
                              "The Forge local helper sends such requests from the user's machine; it is not running. "
                              "Tell the user plainly the request was not sent and to start the helper (a Set up helper button is shown), then try again."),
                    "error_type": "NeedsLocalHelper", "not_sent": True,
                }
            return None, {"error": str(exc) or type(exc).__name__, "error_type": type(exc).__name__}
        except Exception as exc:  # defensive: report, don't crash the agent
            logger.exception("Agent request execution failed")
            return None, {"error": str(exc) or type(exc).__name__, "error_type": type(exc).__name__}
        return execution, self._response_for_model(execution)

    def _secret_values(self, user: User, draft: RequestDraft) -> set[str]:
        """Every secret value this request carries: auth fields, secret-named headers and query params,
        secret ?key=value pairs in the URL, and the active environment's secret variables."""
        values: set[str] = set()
        auth = getattr(draft, "authorization", None)
        if auth is not None:
            values |= {getattr(auth, f, None) or "" for f in ("token", "password", "api_key_value")}
        for row in [*(draft.headers or []), *(draft.query_parameters or [])]:
            if _is_secret_name(row.key):
                values.add(row.value or "")
        values |= {m.group(3) for m in _SECRET_QUERY.finditer(draft.url or "") if _is_secret_name(m.group(2))}
        try:
            env = self.execution_service.environment_service.repository.get_active_by_user(user)
        except Exception:  # never let secret collection break a send
            env = None
        for name, raw in ((env.variables or {}).items() if env else []):
            raw = raw if isinstance(raw, dict) else {"value": raw}
            if raw.get("secret") or _is_secret_name(name):
                values.add(str(raw.get("value") or ""))
        values |= {v.split(" ", 1)[1].strip() for v in list(values) if " " in v.strip()}  # "Bearer xyz" -> also "xyz"
        # Short or templated values would scrub ordinary text: only mask real secrets.
        return {v for v in values if len(v) >= 6 and "{{" not in v}

    def _list_environment(self, user: User) -> dict[str, Any]:
        env = self.execution_service.environment_service.repository.get_active_by_user(user)
        if env is None:
            return {"environment": None, "variables": [], "note": "No active environment."}
        variables = []
        for name, raw in (env.variables or {}).items():
            raw = raw if isinstance(raw, dict) else {"value": raw}
            secret = bool(raw.get("secret")) or _is_secret_name(name)
            variables.append({"name": name, "value": REDACTED if secret else raw.get("value"), "enabled": raw.get("enabled", True)})
        return {"environment": env.name, "variables": variables}

    def _search_requests(self, user: User, query: str) -> dict[str, Any]:
        q = query.lower().strip()
        matches = [
            {"name": r.name, "method": r.method, "url": r.url}
            for r in self.execution_service.repository.list_by_user(user)
            if q in r.name.lower() or q in r.url.lower()
        ]
        return {"requests": matches[:10], "total": len(matches)}

    # ------------------------------------------------------------------ loop

    def _workspace_note(self, user) -> str:
        """One system line: which workspace this is, who is in it and what the user may do there."""
        try:
            from app.models.workspace import Workspace, WorkspaceMember
            from app.models.user import User as UserRow
            from app.services import workspace_access as access
            ws_id = access.current_workspace_id(self.db, user)
            ws = self.db.get(Workspace, ws_id)
            role = access.current_role(self.db, user)
            if ws is None or ws.is_personal:
                return "Workspace: the user's personal workspace (only they can see it)."
            rows = (self.db.query(UserRow.username, WorkspaceMember.role).join(WorkspaceMember, WorkspaceMember.user_id == UserRow.id)
                    .filter(WorkspaceMember.workspace_id == ws.id).order_by(WorkspaceMember.joined_at).limit(30).all())
            people = ", ".join(f"{name} ({r})" for name, r in rows)
            rules = {
                "admin": "They can change everything and manage members.",
                "editor": "They can create, edit and delete collections, requests, environments and mocks, but not manage members.",
                "viewer": ("They are a VIEWER: they can open, send and run requests, but cannot save changes. When you suggest a change or "
                           "propose requests, say that saving needs edit access from a workspace admin (they can also save a copy to their personal workspace)."),
            }[role if role in ("admin", "editor", "viewer") else "editor"]
            return f"Workspace: team workspace \"{ws.name}\". The user's role: {role}. {rules} Members: {people}."
        except Exception:  # never let context lookup break an answer
            return ""

    async def run(self, user: User, payload: AIAgentRunRequest) -> AIAgentRunResponse:
        messages = self._initial_messages(payload)
        note = self._workspace_note(user)
        if note:
            messages.insert(1, {"role": "system", "content": note})
        state = RunState()
        final: dict[str, Any] | None = None
        provider_error: str | None = None
        malformed_retries = 0
        empty_retries = 0
        insist_on_final = False

        step = 0
        while step < self.max_steps and final is None:
            force_final = insist_on_final or step == self.max_steps - 1
            try:
                message = await self.provider.complete(
                    messages,
                    tools=self.tools,
                    # "auto": the model decides whether a tool is needed (see "When to use tools" in the prompt).
                    tool_choice=FINAL_ONLY if force_final else "auto",
                    max_tokens=self.step_max_tokens,
                )
            except GroqError as exc:
                # A 400 here means the model produced an invalid tool call: it answered in plain text
                # (e.g. to "hello"), invented a tool name (gpt-oss likes `answer`), or sent bad JSON.
                if exc.status_code == 400:
                    salvaged = _salvage_answer(exc.failed_generation)
                    if salvaged is not None:  # the rejected call already holds a complete answer
                        final = salvaged
                        break
                if exc.status_code == 400 and malformed_retries < 1:
                    malformed_retries += 1
                    insist_on_final = True  # forcing final_answer by name rules out both failure modes
                    continue
                if exc.status_code == 400:
                    final = await self._final_via_json(messages)
                    if final is not None:
                        break
                provider_error = str(exc)
                break
            step += 1

            tool_calls = message.get("tool_calls") or []
            if not tool_calls:
                text = (message.get("content") or "").strip()
                if text:  # the model chose to answer directly (greeting, general question)
                    final = _answer_from_text(text)
                    break
                if not state.steps and not empty_retries:
                    # gpt-oss sometimes returns nothing for small talk when tools are offered ("hi" ->
                    # reasoning "Need greeting.", content ""). Ask again as a plain chat: no tools to weigh,
                    # fewer tokens, and the model just answers.
                    empty_retries += 1
                    try:
                        plain = await self.provider.complete(messages, max_tokens=400)
                    except GroqError as exc:
                        provider_error = str(exc)
                        break
                    text = (plain.get("content") or "").strip()
                    if text:
                        final = _answer_from_text(text)
                        break
                # Empty reply (also seen with gpt-oss after tool results): force final_answer once,
                # then fall back to JSON mode.
                if empty_retries < 2:
                    empty_retries += 1
                    insist_on_final = True
                    continue
                final = await self._final_via_json(messages)
                if final is None:
                    provider_error = "The AI returned an empty answer. Try asking again."
                break

            messages.append({"role": "assistant", "content": message.get("content") or "", "tool_calls": tool_calls})
            # A final answer written in the same turn as other tool calls was written before their results existed:
            # run the tools, discard that answer, and let the model answer again having seen the results.
            other_tools = any((c.get("function") or {}).get("name") != "final_answer" for c in tool_calls)
            for call in tool_calls:
                fn = call.get("function") or {}
                name = fn.get("name", "")
                try:
                    args = json.loads(fn.get("arguments") or "{}") or {}
                    bad_args = not isinstance(args, dict)
                except ValueError:
                    args, bad_args = {}, True

                if name == "final_answer":
                    if other_tools:
                        messages.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": json.dumps({"note": "Answer ignored: it was written before the other tool results. Answer again using them."})})
                        continue
                    final = args if not bad_args else None
                    if final is not None:
                        break
                    messages.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": json.dumps({"error": "final_answer arguments were not valid JSON. Call final_answer again."})})
                    continue

                if bad_args:  # never fall back to defaults (e.g. sending the editor's request) on garbled arguments
                    messages.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": json.dumps({"error": f"The arguments for {name} were not valid JSON. Call it again with valid JSON."})})
                    continue

                result = await self._handle_tool(user, payload, name, args, state)
                if isinstance(result, AIAgentRunResponse):  # e.g. a confirmation is needed: stop here
                    return result
                messages.append({"role": "tool", "tool_call_id": call.get("id", ""), "content": _scrub(json.dumps(result, ensure_ascii=False, default=str), state.secrets)})

        return self._build_response(payload, final, state, provider_error)

    async def _handle_tool(self, user: User, payload: AIAgentRunRequest, name: str, args: dict[str, Any], state: "RunState") -> dict[str, Any] | AIAgentRunResponse:
        if name == "send_request":
            try:
                draft = self._merge_draft(payload.draft, args)
            except (ValueError, ValidationError) as exc:
                error = _validation_message(exc)
                state.steps.append(AgentStep(tool=name, summary="Could not build the request", error=error))
                return {"error": error}
            return await self._send_with_guard(user, payload, draft, state)
        if name == "run_tests":
            return await self._run_tests(user, payload, str(args.get("test_script") or ""), state)
        if name == "list_environment_variables":
            result = self._list_environment(user)
            state.steps.append(AgentStep(tool=name, summary=f"Read environment {result.get('environment') or '(none)'}"))
            return result
        if name == "search_saved_requests":
            result = self._search_requests(user, str(args.get("query", "")))
            state.steps.append(AgentStep(tool=name, summary=f"Searched saved requests for \"{args.get('query', '')}\" ({result['total']} found)"))
            return result
        return {"error": f"Unknown tool {name}"}

    async def _run_tests(self, user: User, payload: AIAgentRunRequest, script: str, state: "RunState") -> dict[str, Any]:
        """Run a test script against the latest response without sending again (nothing is saved)."""
        if not script.strip():
            return {"error": "test_script is empty."}
        source: ExecutionResponse | AgentLastResponse | None = state.last_execution or payload.last_response
        if source is None or source.status_code is None:
            return {"error": "There is no response to test yet. Send the request first."}
        env = self.execution_service._get_active_environment(user)
        draft = payload.draft
        result = await run_script_async(
            "test", script,
            request={"method": draft.method.value if draft else "GET", "url": draft.url if draft else "", "headers": [], "body": ""},
            response={
                "code": source.status_code, "status": source.reason_phrase or "", "headers": source.headers or {},
                "body": source.body or "", "responseTime": round(source.duration_ms or 0),
                "size": len((source.body or "").encode("utf-8")), "cookies": getattr(source, "cookies", None) or {},
            },
            environment=self.execution_service._env_values(env.variables if env else None),
            environment_name=env.name if env else None,
        )
        state.last_test_script = script
        summary = f"Ran {len(result.tests)} test{'s' if len(result.tests) != 1 else ''}: {result.passed} passed" + (f", {result.failed} failed" if result.failed else "")
        state.steps.append(AgentStep(tool="run_tests", summary=summary if not result.error else "Test script error", error=result.error))
        return {
            "passed": result.passed,
            "failed": result.failed,
            "tests": [{"name": t["name"], "passed": t["passed"], **({"error": t["error"]} if t.get("error") else {})} for t in result.tests[:30]],
            **({"script_error": result.error} if result.error else {}),
            **({"console": [l["message"] for l in result.logs[:10]]} if result.logs else {}),
        }

    def _needs_secret_confirmation(self, user: User, payload: AIAgentRunRequest, draft: RequestDraft) -> bool:
        """Guard against prompt injection: a response could tell the model to send your token elsewhere."""
        target = _host_of(draft.url)
        if target is None:  # {{base_url}}/... resolves to a host the user configured
            return False
        trusted = {_host_of(payload.draft.url)} if payload.draft else set()
        trusted |= {h.lower() for h in re.findall(r"https?://([A-Za-z0-9.-]+)", payload.message)}  # hosts the user typed
        if target in trusted:
            return False
        if not self._carries_secrets(user, draft):
            return False
        saved_hosts = {_host_of(r.url) for r in self.execution_service.repository.list_by_user(user)}
        if target in saved_hosts:
            return False
        confirmed = payload.confirmed_request
        return not (payload.allow_mutations and confirmed and confirmed.url.strip() == draft.url.strip() and confirmed.method.upper() == draft.method.value)

    def _carries_secrets(self, user: User, draft: RequestDraft) -> bool:
        auth = draft.authorization
        if auth is not None and any(getattr(auth, f, None) for f in ("token", "password", "api_key_value")):
            return True
        if any(_is_secret_name(r.key) and r.value for r in [*(draft.headers or []), *(draft.query_parameters or [])] if r.enabled):
            return True
        if any(_is_secret_name(m.group(2)) and m.group(3) for m in _SECRET_QUERY.finditer(draft.url or "")):
            return True
        texts = [draft.url or "", draft.body or "", *[r.value for r in [*(draft.headers or []), *(draft.query_parameters or [])]]]
        names = {n for t in texts for n in re.findall(r"\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}", t)}
        if not names:
            return False
        try:
            env = self.execution_service.environment_service.repository.get_active_by_user(user)
        except Exception:
            env = None
        variables = (env.variables or {}) if env else {}
        for name in names:
            raw = variables.get(name)
            raw = raw if isinstance(raw, dict) else {"value": raw}
            if _is_secret_name(name) or raw.get("secret"):
                return True
        return False

    @staticmethod
    def _mutation_allowed(payload: AIAgentRunRequest, draft: RequestDraft, state: "RunState") -> bool:
        """A confirmation covers exactly one request: the method and URL the user saw, sent once."""
        if not payload.allow_mutations or state.mutations_sent >= 1:
            return False
        confirmed = payload.confirmed_request
        if confirmed is None:  # older clients: one mutation per confirmation
            return True
        return confirmed.method.upper() == draft.method.value and confirmed.url.strip() == draft.url.strip()

    async def _send_with_guard(self, user: User, payload: AIAgentRunRequest, draft: RequestDraft, state: "RunState") -> dict[str, Any] | AIAgentRunResponse:
        """Send a request, unless it can change server data and the user has not confirmed yet."""
        method = draft.method.value
        if state.sends >= MAX_SENDS_PER_RUN:
            return {"error": f"Send limit reached ({MAX_SENDS_PER_RUN} requests per answer). Answer with what you have."}
        if method not in SAFE_METHODS and not self._mutation_allowed(payload, draft, state):
            return AIAgentRunResponse(
                reply=f"Confirm before sending {method} {draft.url}",
                verdict="info",
                title=f"Confirm: send {method} {draft.url}?",
                points=[AgentPoint(kind="warning", text=f"{method} can create, change or delete data on the server, so I need your OK before sending it.")],
                steps=state.steps,
                execution=state.last_execution,
                status_code=state.last_execution.status_code if state.last_execution else None,
                needs_confirmation=AgentConfirmation(method=method, url=draft.url),
            )
        if self._needs_secret_confirmation(user, payload, draft):
            return AIAgentRunResponse(
                reply=f"Confirm before sending credentials to {_host_of(draft.url)}",
                verdict="info",
                title=f"Confirm: send {method} {draft.url}?",
                points=[AgentPoint(kind="warning", text=(
                    f"This request carries credentials or secret variables, and {_host_of(draft.url) or 'this host'} is not a host "
                    "you are already working with. Check the URL is one you trust before sending it."))],
                steps=state.steps,
                execution=state.last_execution,
                status_code=state.last_execution.status_code if state.last_execution else None,
                needs_confirmation=AgentConfirmation(method=method, url=draft.url),
            )
        if method not in SAFE_METHODS:
            state.mutations_sent += 1
        state.sends += 1
        state.secrets |= self._secret_values(user, draft)
        execution, result = await self._send(user, draft)
        state.sent_anything = True
        state.last_execution, state.last_error = execution, result.get("error")
        state.last_error_type = result.get("error_type")
        state.steps.append(AgentStep(
            tool="send_request",
            summary=f"{method} {draft.url}",
            method=method,
            url=draft.url,
            status_code=execution.status_code if execution else None,
            duration_ms=round(execution.duration_ms) if execution else None,
            error=result.get("error"),
        ))
        return result

    async def _final_via_json(self, messages: list[dict[str, Any]]) -> dict[str, Any] | None:
        """Fallback when tool calling keeps failing: ask for the final_answer shape as plain JSON text.
        (Groq's strict JSON mode rejects long answers, so parse leniently instead.)"""
        instruction = (
            "Tool calling is unavailable now. Using only what you have seen so far, reply with ONLY a JSON object, no prose: "
            '{"title": str, "points": [{"kind": "cause|fix|insight|data|next_step|warning", "text": str, "code": str?}], '
            '"suggested_request": {...}?, "proposed_requests": [{"name","method","url","body"?,"body_type"?}]?, "proposed_collection": str?}'
        )
        try:
            message = await self.provider.complete(
                [*_without_tool_traffic(messages), {"role": "user", "content": instruction}],
                max_tokens=max(self.step_max_tokens, 2000),
            )
        except GroqError:
            logger.warning("JSON fallback for final answer failed", exc_info=True)
            return None
        data = _extract_json_object(message.get("content") or "")
        return data if isinstance(data, dict) and data.get("points") else None

    def _build_response(
        self,
        payload: AIAgentRunRequest,
        final: dict[str, Any] | None,
        state: "RunState",
        provider_error: str | None,
    ) -> AIAgentRunResponse:
        steps, execution, exec_error, sent_anything = state.steps, state.last_execution, state.last_error, state.sent_anything
        # The verdict comes from the real HTTP result, never from the model.
        if sent_anything:
            status_code = execution.status_code if execution else None
            verdict = verdict_for(status_code, exec_error or (execution.error if execution else None), state.last_error_type)
        elif payload.last_response is not None and (payload.last_response.status_code is not None or payload.last_response.error):
            status_code = payload.last_response.status_code
            verdict = verdict_for(status_code, payload.last_response.error)
        else:
            status_code, verdict = None, "info"

        if final is None:
            title = ("AI daily limit reached" if provider_error and "daily request limit" in provider_error
                     else "AI provider error" if provider_error else "The AI could not finish this answer")
            points = [AgentPoint(kind="warning", text=provider_error or "The agent ran out of steps before answering. Try a more specific question.")]
            if execution is not None:
                points.insert(0, AgentPoint(kind="insight", text=f"The request was sent and returned {execution.status_code}. See the response pane."))
            return AIAgentRunResponse(reply=title, verdict=verdict, title=title, points=points, status_code=status_code, steps=steps, execution=execution,
                                      needs_helper=self.needs_helper)

        points: list[AgentPoint] = []
        raw_points = final.get("points") or []
        if isinstance(raw_points, (str, dict)):
            raw_points = [raw_points]
        for raw in raw_points:
            if isinstance(raw, str):  # a bare string point, possibly "cause: ..."
                raw = _answer_from_text(raw)["points"][0] if _LABELLED.match(raw.strip()) else {"kind": "insight", "text": raw}
            if not isinstance(raw, dict) or not str(raw.get("text", "")).strip():
                continue
            kind = _normalise_kind(raw.get("kind"))
            code = raw.get("code")
            points.append(AgentPoint(kind=kind, text=str(raw["text"]).strip(), code=str(code).strip() if code else None))
        title = str(final.get("title") or "").strip() or (points[0].text if points else "Done")
        title = _fix_title_status(title, status_code, verdict)

        suggested = None
        raw_suggested = final.get("suggested_request")
        if isinstance(raw_suggested, dict) and any(raw_suggested.get(k) not in (None, "", []) for k in raw_suggested):
            try:
                suggested = AgentSuggestedRequest.model_validate(_coerce_body({
                    k: v for k, v in raw_suggested.items() if k in AgentSuggestedRequest.model_fields
                }))
            except ValidationError:
                suggested = None

        if state.last_test_script and not (suggested and suggested.test_script):
            # The model checked a test script but forgot to hand it over: offer the one it actually ran.
            suggested = (suggested or AgentSuggestedRequest()).model_copy(update={"test_script": state.last_test_script})

        proposed: list[AgentProposedRequest] = []
        for raw in final.get("proposed_requests") or []:
            if not isinstance(raw, dict):
                continue
            try:
                item = AgentProposedRequest.model_validate(_coerce_body(raw))
            except ValidationError:
                continue
            item.method = item.method.upper() if item.method.upper() in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"} else "GET"
            proposed.append(item)
        collection = final.get("proposed_collection")

        title = _scrub(title, state.secrets)
        points = [p.model_copy(update={"text": _scrub(p.text, state.secrets), "code": _scrub(p.code, state.secrets) if p.code else p.code}) for p in points]
        return AIAgentRunResponse(
            reply=title,
            verdict=verdict,
            title=title[:160],
            points=points[:8],
            status_code=status_code,
            steps=steps,
            execution=execution,
            suggested_request=suggested,
            proposed_requests=proposed[:20],
            proposed_collection=str(collection).strip()[:120] if collection and proposed else None,
            needs_helper=self.needs_helper,
        )


def _without_tool_traffic(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Turn tool calls/results into plain text so the conversation can be sent without tools."""
    flat: list[dict[str, Any]] = []
    for m in messages:
        if m.get("role") == "tool":
            flat.append({"role": "user", "content": f"Tool result: {m.get('content', '')}"})
        elif m.get("tool_calls"):
            calls = ", ".join(f"{c['function']['name']}({c['function'].get('arguments', '')})" for c in m["tool_calls"])
            flat.append({"role": "assistant", "content": f"Called: {calls}"})
        else:
            flat.append(m)
    return flat


def _salvage_answer(failed_generation: str | None) -> dict[str, Any] | None:
    """Recover a final answer from a tool call Groq rejected, e.g. {"name": "answer", "arguments": {title, points}},
    or from plain text the model wrote instead of calling a tool."""
    if not failed_generation or not failed_generation.strip():
        return None
    data = _extract_json_object(failed_generation)
    if isinstance(data, dict):
        args = data.get("arguments", data)
        if isinstance(args, str):
            args = _extract_json_object(args)
        if isinstance(args, dict) and isinstance(args.get("points"), list) and args["points"]:
            return args
        return None
    text = failed_generation.strip()
    if len(text) >= 20 and not text.startswith("{"):
        return {"title": text.split("\n", 1)[0][:120], "points": _points_from_text(text) or [{"kind": "insight", "text": text[:500]}]}
    return None


_KIND_ALIASES = {
    "cause": "cause", "error": "cause", "problem": "cause", "reason": "cause", "root_cause": "cause",
    "fix": "fix", "solution": "fix", "resolution": "fix", "action": "fix",
    "data": "data", "result": "data", "output": "data",
    "insight": "insight", "info": "insight", "note": "insight", "observation": "insight",
    "next_step": "next_step", "nextstep": "next_step", "next": "next_step", "suggestion": "next_step", "tip": "next_step",
    "warning": "warning", "warn": "warning", "risk": "warning", "caution": "warning",
}


def _normalise_kind(kind: Any) -> str:
    key = re.sub(r"[\s-]+", "_", str(kind or "").strip().lower())
    return _KIND_ALIASES.get(key, "insight")


def _fix_title_status(title: str, status_code: int | None, verdict: str) -> str:
    """The badge shows the real outcome; a title that claims another status code ("400: ..." for a request
    that was never sent) contradicts it. Drop or correct the number."""
    match = re.match(r"^\s*(?:HTTP\s*)?(\d{3})\b\s*[:\-\u2013\u2014]?\s*(?:[A-Z][A-Za-z ]{0,30}?:\s*)?", title)
    if not match:
        return title
    claimed = int(match.group(1))
    if status_code is not None and claimed == status_code:
        return title
    rest = title[match.end():].strip() or title
    if status_code is not None:
        return f"{status_code}: {rest}"
    return rest[:1].upper() + rest[1:] if rest[:1].isalpha() and "_" not in rest.split(" ")[0] else rest


_SECRET_QUERY = re.compile(r"([?&])([^=&#]+)=([^&#]*)")


def _redact_url(url: str) -> str:
    """Hide secret-looking query values written directly in the URL (?api_key=..., &token=...)."""
    return _SECRET_QUERY.sub(lambda m: f"{m.group(1)}{m.group(2)}={REDACTED}" if _is_secret_name(m.group(2)) and m.group(3) and "{{" not in m.group(3) else m.group(0), url)


def _restore_url(url: str, original: str | None) -> str:
    """The model echoes ***REDACTED*** back: put the real values from the editor's URL back in."""
    if REDACTED not in url:
        return url
    real = {m.group(2): m.group(3) for m in _SECRET_QUERY.finditer(original or "")}
    restored = _SECRET_QUERY.sub(lambda m: f"{m.group(1)}{m.group(2)}={real[m.group(2)]}" if m.group(3) == REDACTED and m.group(2) in real else m.group(0), url)
    return restored.replace(f"={REDACTED}", "=")  # unknown secret: send it empty rather than the placeholder


def _host_of(url: str | None) -> str | None:
    """Lower-case host of a URL; None when the host is a {{variable}} or missing."""
    if not url or url.strip().startswith("{{"):
        return None
    from urllib.parse import urlparse
    raw = url.strip() if "://" in url else f"https://{url.strip()}"
    try:
        host = urlparse(raw).hostname
    except ValueError:
        return None
    return host.lower() if host and "{{" not in host else None


def _scrub(text: str, secrets: set[str]) -> str:
    for value in sorted(secrets, key=len, reverse=True):
        if value in text:
            text = text.replace(value, REDACTED)
        quoted = json.dumps(value)[1:-1]  # the same value as it appears inside a JSON string
        if quoted != value and quoted in text:
            text = text.replace(quoted, REDACTED)
    return text


def _tests_for_model(results: list[Any] | None, script_error: str | None) -> dict[str, Any]:
    if not results and not script_error:
        return {}
    rows = [r.model_dump() if hasattr(r, "model_dump") else dict(r) for r in results or []]
    passed = sum(1 for r in rows if r.get("passed"))
    out: dict[str, Any] = {"tests": {
        "passed": passed,
        "failed": len(rows) - passed,
        "results": [{"name": r.get("name"), "passed": r.get("passed"), **({"error": r["error"]} if r.get("error") else {})} for r in rows[:20]],
    }}
    if script_error:
        out["tests"]["script_error"] = script_error
    return out


def _coerce_body(raw: dict[str, Any]) -> dict[str, Any]:
    """Models often send a JSON body as an object instead of a string; serialise it rather than drop it."""
    data = dict(raw)
    if isinstance(data.get("body"), (dict, list)):
        data["body"] = json.dumps(data["body"], indent=2)
        data.setdefault("body_type", "json")
    for key in ("headers", "query_parameters"):
        if isinstance(data.get(key), dict):  # {"Accept": "x"} -> [{"key": "Accept", "value": "x"}]
            data[key] = [{"key": str(k), "value": str(v)} for k, v in data[key].items()]
    return data


def _extract_json_object(text: str) -> Any:
    """Parse the outermost {...} in a model reply (tolerates code fences and stray prose)."""
    start, end = text.find("{"), text.rfind("}")
    if start == -1 or end <= start:
        return None
    try:
        return json.loads(text[start:end + 1])
    except ValueError:
        return None


def _clean_line(line: str) -> str:
    return line.strip().lstrip("#").strip().strip("*").strip()


_LABELLED = re.compile(r"^(?:[-*•]\s*)?\**(title|cause|fix|data|insight|next[_ ]step|warning|points?)\**\s*[:：]\s*(.*)$", re.IGNORECASE)


def _answer_from_text(text: str) -> dict[str, Any]:
    """A plain-text reply becomes a title plus points. Models sometimes write the answer shape as text
    ("title: ...", "points:", "- cause: ...") or as JSON instead of calling final_answer: honour both."""
    data = _extract_json_object(text) if "{" in text else None
    if isinstance(data, dict) and (data.get("title") or data.get("points")):
        return data
    title: str | None = None
    points: list[dict[str, str]] = []
    plain: list[str] = []
    for raw in text.splitlines():
        line = _clean_line(raw)
        if not line or line.startswith("```"):
            continue
        match = _LABELLED.match(line)
        if match:
            label, rest = match.group(1).lower().replace(" ", "_"), match.group(2).strip()
            if label == "title":
                title = rest or title
            elif label.startswith("point"):
                if rest:
                    plain.append(rest)
            elif rest:
                points.append({"kind": label, "text": rest})
            continue
        plain.append(line.lstrip("-*• ").strip())
    if title is None and plain:
        title = plain.pop(0)
    points = points + [{"kind": "insight", "text": l} for l in plain]
    return {"title": (title or "Done")[:300], "points": points[:8]}


def _points_from_text(text: str) -> list[dict[str, str]]:
    lines = [line.strip(" -*•\t") for line in text.splitlines()]
    return [{"kind": "insight", "text": line} for line in lines[1:] if line][:7]


def _validation_message(exc: Exception) -> str:
    if isinstance(exc, ValidationError):
        return "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors())
    return str(exc)


__all__ = ["RequestAgent", "verdict_for"]
