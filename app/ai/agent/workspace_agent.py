"""Forge workspace agent: answers questions about the user's whole workspace (collections, saved
requests, run history, environments) using real data, can run saved requests, and can propose new
requests that the user saves with one click. Shares the tool loop and answer format with RequestAgent."""

from __future__ import annotations

import json
from collections import Counter
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from app.ai.agent.ops_tools import OPS_NAMES, OPS_PROMPT, OPS_TOOLS, OpsTools
from app.ai.agent.request_agent import _ROWS, MAX_SENDS_PER_RUN, POINT_KINDS, SAFE_METHODS, RequestAgent, RunState, _fn, _truncate
from app.core.exceptions import RequestNotFoundError
from app.models.request import Request
from app.models.user import User
from app.repositories.collection_repository import CollectionRepository
from app.schemas.ai import AgentConfirmation, AgentPoint, AIAgentRunRequest, AIAgentRunResponse, AgentStep
from app.schemas.request import RequestDraft

WORKSPACE_PROMPT = """You are Forge AI, the workspace agent of Forge, an API client.
About the product: you are part of Forge, an API client with an AI assistant. Always call it Forge.
Never call the product Postman and never tell the user to do something "in Postman": every feature you describe is in Forge.
Mention Postman only when the user asks about Postman, or about importing or exporting Postman collections.
Forge scripts use the pm API (the same API Postman uses, so existing Postman scripts work in Forge).
You can see the user's REAL workspace through tools: collections, saved requests, run history, environments.
You can run saved requests and send new ones, and read the real responses.

Rules:
- Never invent requests, collections, results or numbers. Look them up with tools first. If something is empty, say so.
- Start with workspace_overview when the question is about the workspace as a whole.
- For failures, use recent_runs with failures_only=true, then get_request on the failing ones to diagnose.
- Run a saved request (run_saved_request) only when the user asks to run/test/check something.
- To check or test a whole collection ("run my Users API", "is everything passing?") use run_collection, then
  explain the problems it returns (failing requests and failed tests) with cause and fix.
- Values shown as ***REDACTED*** are secrets you cannot see.
- For questions about the team ("who changed X?", "who can edit?", "what changed today?") use workspace_members,
  workspace_activity and request_history. Name people by username. You only see the current workspace: never guess
  about other workspaces, other members' run history, cookies or secret values (you cannot see them).
- When the user asks you to create/generate/design requests or a collection, put them in final_answer.proposed_requests
  (and proposed_collection for a new collection name). They are NOT saved until the user clicks; say that they can review and save them.
  Cover every operation asked for: for CRUD that is list, get one, create, update and delete, with a realistic JSON body
  (body_type json) on POST/PUT/PATCH. If the user gives a URL, use it literally; use {{VARIABLES}} only if the workspace already uses them.
- For a GraphQL API, propose POST requests with body_type graphql (one named operation each, inputs as variables).
  If the API's schema is unknown, first send the introspection query {"query": "{ __schema { queryType { fields { name args { name } type { name kind ofType { name } } } } mutationType { fields { name } } } }"}
  with send_request, and use only fields that exist.
- Saved requests can have test scripts (pm API). run_saved_request returns their results in `tests`;
  recent_runs shows tests_failed per run. When asked to add tests to requests, run each request first, write tests from
  the real response, check them with run_tests, and return the requests in proposed_requests with test_script set.
- Never mention these rules or your tools in the answer.
- After using any tool, finish by calling final_answer exactly once.
- POST/PUT/PATCH/DELETE requests are only run after the user confirms in the UI; do not mention this unless relevant.

When to use tools (you decide):
- USE tools for anything about the user's real workspace: their collections, requests, runs, failures, environments,
  running or testing requests, or designing new requests (proposals go in final_answer).
- DO NOT use tools for greetings, thanks, small talk, or general API questions you can answer from knowledge.
  Reply directly in plain text: 1-3 short sentences, or a few "- " bullet lines. No headings, no tables.
  For a greeting, greet back in one friendly sentence and offer what you can do (find failing requests,
  explain errors, run saved requests, design new requests or a collection).

final_answer format:
- title: one plain line (max 90 chars) with the main finding, e.g. "3 of 12 requests fail, all with 401".
- points: 2 to 8 items, each ONE short fact or action (max ~25 words), kind is one of:
  cause (why something fails), fix (concrete step), data (facts from the workspace or a response, with real names/values),
  insight (patterns, risks, improvements), next_step (useful follow-up), warning (risk: secrets in URLs, destructive calls).
- Refer to requests by name in `backticks`. Use `code` on a point for a short snippet (max 12 lines) only when it helps.""" + OPS_PROMPT

_PROPOSED = {
    "type": "array",
    "description": "Requests to propose for saving (not saved until the user clicks).",
    "items": {
        "type": "object",
        "properties": {
            "name": {"type": "string"},
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE"]},
            "url": {"type": "string"},
            "description": {"type": "string"},
            "headers": _ROWS,
            "query_parameters": _ROWS,
            "body": {"type": "string"},
            "body_type": {"type": "string", "enum": ["none", "json", "text", "form", "xml", "graphql"], "description": "graphql: body is JSON {\"query\": \"...\", \"variables\": \"<JSON text>\"}, method POST"},
            "test_script": {"type": "string", "description": "Tests (pm API) for this request."},
            "pre_request_script": {"type": "string"},
        },
        "required": ["name", "method", "url"],
    },
}

WORKSPACE_TOOLS: list[dict[str, Any]] = [
    _fn("workspace_overview", "Counts and names of collections, environments, and a summary of recent runs.", {}),
    _fn(
        "list_requests",
        "List saved requests (id, name, method, url, collection). Optional filters.",
        {"query": {"type": "string", "description": "Match on name or URL."}, "collection": {"type": "string", "description": "Collection name."}},
    ),
    _fn("get_request", "Full details of one saved request: headers, params, body, auth type (secrets redacted).", {"request_id": {"type": "string"}}, ["request_id"]),
    _fn(
        "recent_runs",
        "Recent executions across the workspace with status codes and errors.",
        {"failures_only": {"type": "boolean"}, "limit": {"type": "integer", "minimum": 1, "maximum": 30}},
    ),
    _fn("run_saved_request", "Execute a saved request now and return the real response.", {"request_id": {"type": "string"}}, ["request_id"]),
    _fn(
        "run_collection",
        "Run every request of a collection in order with the collection runner (scripts, tests, variables carried between requests). Returns totals and the failures.",
        {"collection": {"type": "string", "description": "Collection name."}, "iterations": {"type": "integer", "minimum": 1, "maximum": 5}},
        ["collection"],
    ),
    _fn(
        "send_request",
        "Send an ad-hoc HTTP request (not saved) and return the real response.",
        {
            "method": {"type": "string", "enum": ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]},
            "url": {"type": "string"},
            "headers": _ROWS,
            "query_parameters": _ROWS,
            "body": {"type": "string"},
            "body_type": {"type": "string", "enum": ["none", "json", "text", "form", "xml", "graphql"], "description": "graphql: body is JSON {\"query\": \"...\", \"variables\": \"<JSON text>\"}, method POST"},
        },
        ["url"],
    ),
    _fn(
        "run_tests",
        "Run a test script against the latest response from run_saved_request/send_request (no new request). Returns each test's result.",
        {"test_script": {"type": "string"}},
        ["test_script"],
    ),
    _fn("list_environment_variables", "List the active environment's variable names and non-secret values.", {}),
    _fn("workspace_members", "The people in the current workspace, their roles (admin, editor, viewer) and the user's own role.", {}),
    _fn(
        "workspace_activity",
        "Recent changes in the current team workspace: who created, edited, deleted or moved what, and who joined. Newest first.",
        {"about": {"type": "string", "description": "Only changes to items whose name contains this."},
         "person": {"type": "string", "description": "Only changes by this member (username)."},
         "limit": {"type": "integer", "minimum": 1, "maximum": 50}},
    ),
    _fn("request_history", "Who created a saved request, who edited it last and when, and its recent changes.", {"request_id": {"type": "string"}}, ["request_id"]),
    *OPS_TOOLS,
    _fn(
        "final_answer",
        "Give the final answer as a title plus typed points. Call exactly once, last.",
        {
            "title": {"type": "string"},
            "points": {
                "type": "array",
                "items": {
                    "type": "object",
                    "properties": {"kind": {"type": "string", "enum": sorted(POINT_KINDS)}, "text": {"type": "string"}, "code": {"type": "string"}},
                    "required": ["kind", "text"],
                },
            },
            "proposed_requests": _PROPOSED,
            "proposed_collection": {"type": "string", "description": "Name for a new collection holding proposed_requests."},
        },
        ["title", "points"],
    ),
]


def draft_from_saved(request: Request) -> RequestDraft:
    auth = request.authorization
    return RequestDraft.model_validate({
        "request_id": request.id,
        "method": request.method,
        "url": request.url,
        "headers": [{"key": h.key, "value": h.value, "enabled": h.enabled} for h in request.headers],
        "query_parameters": [{"key": q.key, "value": q.value, "enabled": q.enabled} for q in request.query_parameters],
        "body": request.body,
        "body_type": request.body_type,
        "timeout": request.timeout,
        "follow_redirects": request.follow_redirects,
        "verify_ssl": request.verify_ssl,
        "pre_request_script": request.pre_request_script,
        "test_script": request.test_script,
        "authorization": {
            "type": auth.type if auth else "none",
            "token": auth.token if auth else None,
            "username": auth.username if auth else None,
            "password": auth.password if auth else None,
            "api_key_name": auth.api_key_name if auth else None,
            "api_key_value": auth.api_key_value if auth else None,
            "api_key_in": auth.api_key_in if auth else None,
            "options": auth.options if auth else None,
        },
    })


ACTION_KINDS = {"MONITOR": "create_monitor", "DOCS": "write_docs", "TESTS": "add_tests", "RUN": "run_collection"}


class WorkspaceAgent(OpsTools, RequestAgent):
    system_prompt = WORKSPACE_PROMPT
    tools = WORKSPACE_TOOLS
    step_max_tokens = 2200  # proposals with request bodies need room

    def __init__(self, db: Session, provider: Any | None = None, max_steps: int | None = None, relay: Any | None = None):
        super().__init__(db, provider=provider, max_steps=max_steps or 8, relay=relay)
        self.collections = CollectionRepository(db)

    def _initial_messages(self, payload: AIAgentRunRequest) -> list[dict[str, Any]]:
        messages: list[dict[str, Any]] = [{"role": "system", "content": self.system_prompt}]
        for item in payload.history[-6:]:
            messages.append({"role": item.role, "content": item.content})
        messages.append({"role": "user", "content": payload.message})
        c = payload.confirmed_request
        if payload.allow_mutations and c and c.method in ACTION_KINDS:
            # the same prompt comes back after the user confirmed the card: do exactly that action now
            messages.append({"role": "system", "content": f"The user confirmed: {ACTION_KINDS[c.method]} ({c.url}). "
                             "Call that tool again now with the same arguments, then report the result."})
        return messages

    # ------------------------------------------------------------------ data helpers

    def _requests(self, user: User) -> list[Request]:
        return self.execution_service.repository.list_by_user(user)

    def _collection_names(self, user: User) -> dict[UUID, str]:
        return {c.id: c.name for c in self.collections.list_by_user(user)}

    def _runs(self, user: User, limit: int = 50) -> list[dict[str, Any]]:
        from app.services import workspace_access as access
        items, _ = self.execution_service.repository.list_global_history(
            user.id, workspace_id=access.current_workspace_id(self.db, user), limit=limit, offset=0)
        names = {r.id: r.name for r in self._requests(user)}
        runs = []
        for item in items:
            try:
                snap = json.loads(item.request_snapshot or "{}")
            except ValueError:
                snap = {}
            try:
                tests = (json.loads(item.response_snapshot or "{}") or {}).get("test_results") or []
            except ValueError:
                tests = []
            runs.append({
                "request": names.get(item.request_id, "(unsaved or deleted)"),
                "request_id": str(item.request_id) if item.request_id else None,
                "method": snap.get("method"),
                "url": snap.get("url"),
                "status_code": item.status_code,
                "ok": item.execution_status == "success" and (item.status_code or 0) < 400,
                "error": _truncate(item.error, 200),
                "duration_ms": round(item.duration_ms or 0),
                **({"tests_passed": sum(1 for t in tests if t.get("passed")), "tests_failed": sum(1 for t in tests if not t.get("passed"))} if tests else {}),
                "at": item.executed_at.isoformat() if item.executed_at else None,
            })
        return runs

    def _load_owned(self, user: User, request_id: str) -> Request:
        try:
            rid = UUID(str(request_id))
        except ValueError as exc:
            raise RequestNotFoundError("Unknown request id. Use list_requests to find ids.") from exc
        request = self.execution_service._load_request(rid)
        self.execution_service._verify_owner(request, user)
        return request

    # ------------------------------------------------------------------ tools

    async def _run_collection(self, user: User, payload: AIAgentRunRequest, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        from app.schemas.runner import CollectionRunRequest
        from app.services.runner_service import CollectionRunner

        wanted = str(args.get("collection") or "").strip().lower()
        names = self._collection_names(user)
        matches = [(cid, n) for cid, n in names.items() if n.lower() == wanted] or [(cid, n) for cid, n in names.items() if wanted and wanted in n.lower()]
        if len(matches) != 1:
            return {"error": "No collection with that name." if not matches else f"Several collections match: {[n for _, n in matches]}. Use the exact name."}
        collection_id, collection_name = matches[0]
        requests = [r for r in self._requests(user) if r.collection_id == collection_id]
        if state.sends >= MAX_SENDS_PER_RUN:
            return {"error": "Send limit reached for this answer."}
        mutating = sorted({r.method for r in requests if r.method not in SAFE_METHODS})
        confirmed = payload.confirmed_request
        if mutating and not (payload.allow_mutations and confirmed and confirmed.method == "RUN" and confirmed.url == collection_name):
            return AIAgentRunResponse(
                reply=f"Confirm before running {collection_name}",
                verdict="info",
                title=f"Confirm: run the collection \"{collection_name}\"?",
                points=[AgentPoint(kind="warning", text=f"{', '.join(mutating)} requests can change data on the server.")],
                steps=state.steps,
                needs_confirmation=AgentConfirmation(method="RUN", url=collection_name, button="Run collection",
                                                     summary=f"Runs every request of {collection_name} once, including its {', '.join(mutating)} requests."),
            )
        state.sends += 1
        iterations = max(1, min(int(args.get("iterations") or 1), 5))
        try:
            summary = await CollectionRunner(self.db, self.execution_service).run(user, collection_id, CollectionRunRequest(iterations=iterations))
        except Exception as exc:  # empty collection, too large, ...
            return {"error": str(exc) or type(exc).__name__}
        problems = [
            {"request": r.name, "method": r.method, "status_code": r.status_code, "error": r.error, "script_error": r.script_error,
             "failed_tests": [{"name": t.name, "error": t.error} for t in r.tests if not t.passed][:5]}
            for r in summary.results if r.error or (r.status_code or 0) >= 400 or r.failed or r.script_error
        ]
        state.steps.append(AgentStep(
            tool="run_collection",
            summary=(f"Ran collection `{collection_name}`: {summary.total_requests} requests, {summary.failed_requests} failed, "
                     f"tests {summary.tests_passed} passed / {summary.tests_failed} failed"),
        ))
        return {
            "collection": collection_name, "environment": summary.environment, "iterations": summary.iterations,
            "requests_run": summary.total_requests, "failed_requests": summary.failed_requests,
            "tests_passed": summary.tests_passed, "tests_failed": summary.tests_failed,
            "duration_ms": summary.duration_ms, "stopped_early": summary.stopped_early, "problems": problems[:15],
        }

    def _team_tool(self, user: User, name: str, args: dict[str, Any], state: RunState) -> dict[str, Any]:
        """Members, activity and request history of the CURRENT workspace only (never another one)."""
        from app.models.workspace import Workspace
        from app.services import workspace_access as access
        from app.services.workspace_service import WorkspaceService
        ws_id = access.current_workspace_id(self.db, user)
        ws = self.db.get(Workspace, ws_id)
        service = WorkspaceService(self.db)
        if name == "workspace_members":
            if ws is None or ws.is_personal:
                state.steps.append(AgentStep(tool=name, summary="Checked the workspace: personal, only you"))
                return {"workspace": "Personal workspace", "personal": True, "your_role": "owner", "members": [],
                        "note": "Only the user can see this workspace. Team workspaces are created from the workspace menu."}
            detail = service.detail(user, ws.id)
            state.steps.append(AgentStep(tool=name, summary=f"Read the {len(detail.members)} members of {ws.name}"))
            return {"workspace": ws.name, "personal": False, "your_role": detail.role,
                    "members": [{"name": m.username, "role": m.role, "joined": _ago(m.joined_at), "is_you": m.is_you} for m in detail.members],
                    "pending_invites": len(detail.invites) if detail.role == "admin" else None}
        if ws is None or ws.is_personal:
            return {"note": "This is the user's personal workspace: it keeps no activity feed (only team workspaces do)."}
        if name == "workspace_activity":
            about = str(args.get("about") or "").lower().strip()
            who = str(args.get("person") or "").lower().strip()
            rows = [a for a in service.activity(user, ws.id, 200)
                    if (not about or about in a.target_name.lower()) and (not who or who in (a.username or "").lower())]
            rows = rows[: max(1, min(int(args.get("limit") or 20), 50))]
            state.steps.append(AgentStep(tool=name, summary=f"Read {len(rows)} recent changes in {ws.name}"))
            return {"workspace": ws.name, "changes": [{"who": a.username or "a former member", "action": a.action, "what": a.target_type,
                                                       "name": a.target_name, "detail": a.detail, "when": _ago(a.created_at)} for a in rows]}
        try:
            request = self._load_owned(user, args.get("request_id", ""))
        except RequestNotFoundError as exc:
            return {"error": str(exc)}
        from app.models.user import User as UserRow
        names = {u.id: u.username for u in self.db.query(UserRow).filter(UserRow.id.in_([i for i in (request.user_id, request.updated_by) if i])).all()}
        changes = service.activity(user, ws.id, 20, target_id=str(request.id))
        state.steps.append(AgentStep(tool=name, summary=f"Read the history of `{request.name}`"))
        return {"request": request.name, "created_by": names.get(request.user_id, "a former member"), "created_at": _ago(request.created_at),
                "last_edited_by": names.get(request.updated_by) if request.updated_by else names.get(request.user_id),
                "last_edited_at": _ago(request.updated_at),
                "changes": [{"who": a.username, "action": a.action, "detail": a.detail, "when": _ago(a.created_at)} for a in changes]}

    async def _handle_tool(self, user: User, payload: AIAgentRunRequest, name: str, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        if name == "workspace_overview":
            requests = self._requests(user)
            collections = self._collection_names(user)
            per_collection = Counter(r.collection_id for r in requests)
            envs = self.execution_service.environment_service.repository.list_by_user(user)
            active_env = self.execution_service.environment_service.repository.get_active_by_user(user)
            runs = self._runs(user, 50)
            failing = [r for r in runs if not r["ok"]]
            result = {
                "requests_total": len(requests),
                "collections": [{"name": n, "requests": per_collection.get(cid, 0)} for cid, n in collections.items()],
                "requests_without_collection": per_collection.get(None, 0),
                "environments": [{"name": e.name, "active": active_env is not None and e.id == active_env.id, "variables": len(e.variables or {})} for e in envs],
                "recent_runs": {"count": len(runs), "failures": len(failing), "status_codes": dict(Counter(str(r["status_code"]) for r in runs))},
            }
            state.steps.append(AgentStep(tool=name, summary=f"Read workspace: {len(requests)} requests, {len(collections)} collections, {len(envs)} environments"))
            return result

        if name == "list_requests":
            query = str(args.get("query") or "").lower().strip()
            collection = str(args.get("collection") or "").lower().strip()
            names = self._collection_names(user)
            rows = []
            for r in self._requests(user):
                cname = names.get(r.collection_id, "")
                if query and query not in r.name.lower() and query not in r.url.lower():
                    continue
                if collection and collection not in cname.lower():
                    continue
                rows.append({"id": str(r.id), "name": r.name, "method": r.method, "url": r.url, "collection": cname or None})
            state.steps.append(AgentStep(tool=name, summary=f"Listed saved requests ({len(rows)} found)"))
            return {"requests": rows[:40], "total": len(rows)}

        if name == "get_request":
            try:
                request = self._load_owned(user, args.get("request_id", ""))
            except RequestNotFoundError as exc:
                return {"error": str(exc)}
            details = self._draft_for_model(draft_from_saved(request)) or {}
            details.update({"id": str(request.id), "name": request.name, "description": request.description})
            state.steps.append(AgentStep(tool=name, summary=f"Opened `{request.name}`"))
            return details

        if name == "recent_runs":
            limit = max(1, min(int(args.get("limit") or 15), 30))
            runs = self._runs(user, 50)
            if args.get("failures_only"):
                runs = [r for r in runs if not r["ok"]]
            runs = runs[:limit]
            state.steps.append(AgentStep(tool=name, summary=f"Read {len(runs)} recent {'failed ' if args.get('failures_only') else ''}runs"))
            return {"runs": runs}

        if name == "run_saved_request":
            try:
                request = self._load_owned(user, args.get("request_id", ""))
            except RequestNotFoundError as exc:
                return {"error": str(exc)}
            result = await self._send_with_guard(user, payload, draft_from_saved(request), state)
            if isinstance(result, dict) and state.steps:
                state.steps[-1].summary = f"Ran `{request.name}`"
            return result

        if name == "run_collection":
            return await self._run_collection(user, payload, args, state)

        if name == "send_request":
            return await super()._handle_tool(user, payload, name, args, state)

        if name in ("list_environment_variables", "run_tests"):
            return await super()._handle_tool(user, payload, name, args, state)

        if name in ("workspace_members", "workspace_activity", "request_history"):
            return self._team_tool(user, name, args, state)

        if name in OPS_NAMES:
            return await self._ops_tool(user, payload, name, args, state)

        return {"error": f"Unknown tool {name}"}


def _ago(when) -> str | None:
    return when.isoformat() if when is not None else None


__all__ = ["WorkspaceAgent", "draft_from_saved"]
