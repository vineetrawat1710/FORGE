"""The workspace agent's tools for saved runs, monitors, API checks and documentation.

Reading is free. Anything that changes the workspace (a new monitor, written or published docs, tests added to
saved requests) first returns a confirmation card; the action runs only when the user confirms that exact card.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from app.ai.agent.request_agent import SAFE_METHODS, RunState, _fn, _truncate
from app.models.user import User
from app.schemas.ai import AgentConfirmation, AgentPoint, AIAgentRunRequest, AIAgentRunResponse, AgentStep

MAX_TEST_REQUESTS = 10
INTERVAL_CHOICES = [5, 15, 60, 360, 1440, 10080]

OPS_PROMPT = """
Saved runs, monitors, API checks and docs:
- Every collection run (manual, monitor, API check, AI) is saved. For "did last night's run pass?", "why did the monitor fail?"
  use list_monitors and collection_runs, then run_details on the failing run, and explain each failure with cause and fix.
  Only state what the saved runs show: a monitor with runs_so_far 0 has not run yet, so say that instead of a result.
- "Check my whole API": if list_api_checks shows checks, run the newest check's collection with run_collection; otherwise run
  each collection (at most 3). If the workspace has no requests, say that the API Check page reads API docs and builds the tests.
- create_monitor sets up a scheduled run of a collection; write_docs drafts the docs of a collection (and can publish them);
  add_tests writes tests for every request of a collection. Call them when the user asks: the user is shown a confirmation
  card and nothing changes until they confirm, so do not ask for permission in text first."""

OPS_TOOLS: list[dict[str, Any]] = [
    _fn(
        "collection_runs",
        "Saved collection runs of this workspace (manual, monitor, API check, AI), newest first: totals, pass/fail, who ran it.",
        {"collection": {"type": "string", "description": "Only runs of this collection (name)."},
         "source": {"type": "string", "enum": ["manual", "monitor", "check", "ai"]},
         "failures_only": {"type": "boolean"}, "limit": {"type": "integer", "minimum": 1, "maximum": 20}},
    ),
    _fn("run_details", "One saved run: every request's status, errors and failed tests.", {"run_id": {"type": "string"}}, ["run_id"]),
    _fn("list_monitors", "Monitors of this workspace: schedule, last status and error, recent results, the last failed run id.", {}),
    _fn("list_api_checks", "API checks of this workspace (built from API docs): endpoints, last result, their collection.", {}),
    _fn("api_check_details", "One API check: its endpoints, notes and the failures of its last run.", {"check_id": {"type": "string"}}, ["check_id"]),
    _fn(
        "create_monitor",
        "Create a monitor that runs a collection on a schedule and alerts on failure. The user confirms first.",
        {"collection": {"type": "string"},
         "interval_minutes": {"type": "integer", "enum": INTERVAL_CHOICES, "description": "5, 15, 60 (hourly), 360, 1440 (daily) or 10080 (weekly)."},
         "environment": {"type": "string", "description": "Environment name to run with (optional)."},
         "notify": {"type": "string", "enum": ["change", "failure", "always"]}},
        ["collection"],
    ),
    _fn(
        "write_docs",
        "Draft the missing docs of a collection (overview and endpoint descriptions) and save them; publish=true also makes a public page. The user confirms first.",
        {"collection": {"type": "string"}, "publish": {"type": "boolean"}},
        ["collection"],
    ),
    _fn(
        "add_tests",
        f"Write tests for the requests of a collection (up to {MAX_TEST_REQUESTS}) from their real responses and add them to the saved requests. The user confirms first.",
        {"collection": {"type": "string"}},
        ["collection"],
    ),
]

OPS_NAMES = {t["function"]["name"] for t in OPS_TOOLS}


class OpsTools:
    """Mixed into WorkspaceAgent (uses its db, provider, execution_service and _collection_names)."""

    # ------------------------------------------------------------------ helpers
    def _find_collection(self, user: User, name: str) -> tuple[UUID, str] | dict[str, Any]:
        wanted = str(name or "").strip().lower()
        names = self._collection_names(user)  # type: ignore[attr-defined]
        matches = [(cid, n) for cid, n in names.items() if n.lower() == wanted] or [(cid, n) for cid, n in names.items() if wanted and wanted in n.lower()]
        if len(matches) != 1:
            return {"error": "No collection with that name." if not matches else f"Several collections match: {[n for _, n in matches]}. Use the exact name.",
                    "collections": list(names.values())[:30]}
        return matches[0]

    @staticmethod
    def _confirmed(payload: AIAgentRunRequest, method: str, key: str) -> bool:
        c = payload.confirmed_request
        return bool(payload.allow_mutations and c and c.method == method and c.url == key)

    @staticmethod
    def _ask(state: RunState, method: str, key: str, title: str, summary: str, button: str, warning: str | None = None) -> AIAgentRunResponse:
        # the card itself says what happens; only a risk is worth a separate line
        points = [AgentPoint(kind="warning", text=warning)] if warning else []
        return AIAgentRunResponse(reply=title, verdict="info", title=title, points=points, steps=state.steps,
                                  needs_confirmation=AgentConfirmation(method=method, url=key, summary=summary, button=button))

    @staticmethod
    def _uuid(value: Any) -> UUID | None:
        try:
            return UUID(str(value))
        except (ValueError, TypeError):
            return None

    # ------------------------------------------------------------------ reading
    def _collection_runs(self, user: User, args: dict[str, Any], state: RunState) -> dict[str, Any]:
        from app.services.run_history import RunHistoryService
        collection_id = None
        if args.get("collection"):
            found = self._find_collection(user, args["collection"])
            if isinstance(found, dict):
                return found
            collection_id = found[0]
        runs = RunHistoryService(self.db).list(user, collection_id=collection_id, limit=60)  # type: ignore[attr-defined]
        if args.get("source"):
            runs = [r for r in runs if r["source"] == args["source"]]
        if args.get("failures_only"):
            runs = [r for r in runs if not r["passed"]]
        runs = runs[: max(1, min(int(args.get("limit") or 10), 20))]
        state.steps.append(AgentStep(tool="collection_runs", summary=f"Read {len(runs)} saved {'failed ' if args.get('failures_only') else ''}runs"))
        keep = ("id", "collection_name", "folder_name", "source", "environment", "total_requests", "failed_requests",
                "tests_passed", "tests_failed", "stopped_early", "passed", "run_by", "created_at")
        return {"runs": [{k: r.get(k) for k in keep} for r in runs]}

    def _run_details(self, user: User, args: dict[str, Any], state: RunState) -> dict[str, Any]:
        from app.services.run_history import RunHistoryService
        run_id = self._uuid(args.get("run_id"))
        if run_id is None:
            return {"error": "Unknown run id. Use collection_runs or list_monitors to find ids."}
        try:
            run = RunHistoryService(self.db).get(user, run_id)  # type: ignore[attr-defined]
        except Exception:
            return {"error": "Run not found in this workspace."}
        results = run.get("results") or []
        failing = [r for r in results if r.get("error") or (r.get("status_code") or 0) >= 400 or r.get("failed") or r.get("script_error")]
        state.steps.append(AgentStep(tool="run_details", summary=f"Opened the {run['collection_name']} run: {len(failing)} of {len(results)} requests had problems"))
        return {
            **{k: run.get(k) for k in ("collection_name", "source", "environment", "total_requests", "failed_requests", "tests_passed",
                                        "tests_failed", "stopped_early", "passed", "run_by", "created_at", "duration_ms")},
            "problems": [{"request": r.get("name"), "method": r.get("method"), "url": r.get("url"), "status_code": r.get("status_code"),
                          "error": _truncate(r.get("error"), 300), "script_error": _truncate(r.get("script_error"), 300),
                          "failed_tests": [{"name": t.get("name"), "error": _truncate(t.get("error"), 200)} for t in (r.get("tests") or []) if not t.get("passed")][:5]}
                         for r in failing[:15]],
            "passing_requests": [r.get("name") for r in results if r not in failing][:30],
        }

    def _list_monitors(self, user: User, state: RunState) -> dict[str, Any]:
        from app.services.monitor_service import MonitorService
        monitors = MonitorService(self.db).list(user)  # type: ignore[attr-defined]
        out = []
        for m in monitors:
            recent = m.get("recent") or []
            last_failed = next((r for r in reversed(recent) if not r["passed"]), None)
            out.append({"name": m["name"], "collection": m["collection_name"], "environment": m["environment_name"], "schedule": m["interval_label"],
                        "active": m["active"], "last_status": m["last_status"], "last_error": _truncate(m["last_error"], 200),
                        "last_run_at": m["last_run_at"] or "not run yet", "runs_so_far": len(recent), "recent_results": "".join("✓" if r["passed"] else "✗" for r in recent[-12:]),
                        "last_failed_run_id": last_failed["id"] if last_failed else None,
                        "last_failed_at": last_failed["created_at"] if last_failed else None})
        state.steps.append(AgentStep(tool="list_monitors", summary=f"Read {len(out)} monitor{'s' if len(out) != 1 else ''}"))
        return {"monitors": out} if out else {"monitors": [], "note": "No monitors yet. create_monitor can add one."}

    def _list_api_checks(self, user: User, state: RunState) -> dict[str, Any]:
        from app.services.api_check_service import ApiCheckService
        checks = ApiCheckService(self.db).list(user)  # type: ignore[attr-defined]
        state.steps.append(AgentStep(tool="list_api_checks", summary=f"Read {len(checks)} API check{'s' if len(checks) != 1 else ''}"))
        names = self._collection_names(user)  # type: ignore[attr-defined]
        rows = []
        for c in checks[:15]:
            full = ApiCheckService(self.db)._get(user, UUID(c["id"]))  # type: ignore[attr-defined]
            rows.append({"id": c["id"], "title": c["title"], "source": c["source"], "endpoints": c["endpoints"], "created_at": c["created_at"],
                         "collection": names.get(full.collection_id) if full.collection_id else None, "last_run": c["last_run"]})
        return {"checks": rows}

    def _api_check_details(self, user: User, args: dict[str, Any], state: RunState) -> dict[str, Any]:
        from app.services.api_check_service import ApiCheckService
        check_id = self._uuid(args.get("check_id"))
        if check_id is None:
            return {"error": "Unknown check id. Use list_api_checks."}
        try:
            check = ApiCheckService(self.db).get(user, check_id)  # type: ignore[attr-defined]
        except Exception:
            return {"error": "API check not found in this workspace."}
        run = check.get("run") or {}
        results = run.get("results") or []
        failing = [r for r in results if r.get("error") or (r.get("status_code") or 0) >= 400 or r.get("failed")]
        state.steps.append(AgentStep(tool="api_check_details", summary=f"Opened the API check `{check['title']}`"))
        return {"title": check["title"], "source": check["source"], "notes": check.get("notes") or [],
                "endpoints": [f"{e.get('method')} {e.get('url')}" for e in check["endpoints"]][:40],
                "last_run": {k: run.get(k) for k in ("total_requests", "failed_requests", "tests_failed", "created_at")} if run else None,
                "failures": [{"request": r.get("name"), "status_code": r.get("status_code"), "error": _truncate(r.get("error"), 200),
                              "failed_tests": [t.get("name") for t in (r.get("tests") or []) if not t.get("passed")][:5]} for r in failing[:15]]}

    # ------------------------------------------------------------------ changing (each asks first)
    def _create_monitor(self, user: User, payload: AIAgentRunRequest, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        from app.services.monitor_service import INTERVALS, MonitorService
        found = self._find_collection(user, args.get("collection", ""))
        if isinstance(found, dict):
            return found
        cid, cname = found
        interval = int(args.get("interval_minutes") or 60)
        if interval not in INTERVALS:
            interval = 60
        notify = args.get("notify") if args.get("notify") in ("change", "failure", "always") else "change"
        env_id, env_name = None, None
        if args.get("environment"):
            envs = self.execution_service.environment_service.repository.list_by_user(user)  # type: ignore[attr-defined]
            wanted = str(args["environment"]).strip().lower()
            match = [e for e in envs if e.name.lower() == wanted] or [e for e in envs if wanted in e.name.lower()]
            if len(match) != 1:
                return {"error": "No environment with that name." if not match else "Several environments match; use the exact name.", "environments": [e.name for e in envs]}
            env_id, env_name = match[0].id, match[0].name
        schedule = INTERVALS[interval].lower()
        key = f"{cname} · {schedule}" + (f" · {env_name}" if env_name else "")
        if not self._confirmed(payload, "MONITOR", key):
            alerts = {"change": "when it starts failing and when it recovers", "failure": "on every failed run", "always": "after every run"}[notify]
            return self._ask(state, "MONITOR", key, f"Create a monitor for {cname}?",
                             f"Runs {cname} {schedule}" + (f" with {env_name}" if env_name else "") + f", and alerts you {alerts}.", "Create monitor")
        try:
            m = MonitorService(self.db).create(user, {"collection_id": cid, "interval_minutes": interval, "notify": notify, "environment_id": env_id})  # type: ignore[attr-defined]
        except Exception as exc:
            return {"error": str(exc) or type(exc).__name__}
        state.steps.append(AgentStep(tool="create_monitor", summary=f"Created the monitor `{m['name']}` ({m['interval_label'].lower()})"))
        return {"created": True, "monitor": m["name"], "schedule": m["interval_label"], "environment": m["environment_name"],
                "note": "The first run happens within a few minutes. It is on the Monitors page."}

    async def _write_docs(self, user: User, payload: AIAgentRunRequest, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        from app.services.docs_service import DocsService
        found = self._find_collection(user, args.get("collection", ""))
        if isinstance(found, dict):
            return found
        cid, cname = found
        publish = bool(args.get("publish"))
        key = cname + (" · publish" if publish else "")
        if not self._confirmed(payload, "DOCS", key):
            return self._ask(state, "DOCS", key, f"Write the docs for {cname}?",
                             f"Drafts the overview and the missing endpoint descriptions of {cname} and saves them"
                             + (", then publishes a public docs page." if publish else ". You can edit them on the Docs page."),
                             "Publish docs" if publish else "Write docs",
                             "A public page can be read by anyone with the link. Secret values are never shown on it." if publish else None)
        service = DocsService(self.db)  # type: ignore[attr-defined]
        try:
            draft = await service.draft(user, cid, provider=self.provider)  # type: ignore[attr-defined]
            written = 0
            if draft.get("overview") or draft.get("descriptions"):
                service.save(user, cid, draft.get("overview"), {d["id"]: d["description"] for d in draft.get("descriptions") or []})
                written = len(draft.get("descriptions") or [])
            public = service.publish(user, cid)["public_id"] if publish else None
        except Exception as exc:
            return {"error": str(exc) or type(exc).__name__}
        state.steps.append(AgentStep(tool="write_docs", summary=f"Wrote docs for `{cname}`" + (" and published them" if publish else "")))
        return {"collection": cname, "overview_written": bool(draft.get("overview")), "descriptions_written": written,
                "message": draft.get("message"), "public_path": f"/documentation/{public}" if public else None}

    async def _add_tests(self, user: User, payload: AIAgentRunRequest, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        from sqlalchemy import select

        from app.ai.test_writer import write_tests
        from app.models.request import Request, RequestExecutionHistory
        from app.services import workspace_access as access
        found = self._find_collection(user, args.get("collection", ""))
        if isinstance(found, dict):
            return found
        cid, cname = found
        requests = [r for r in self._requests(user) if r.collection_id == cid]  # type: ignore[attr-defined]
        if not requests:
            return {"error": f"{cname} has no requests."}
        picked = requests[:MAX_TEST_REQUESTS]
        if not self._confirmed(payload, "TESTS", cname):
            return self._ask(state, "TESTS", cname, f"Add tests to {cname}?",
                             (f"Writes tests for the request in {cname} from its last good response and adds them to its Tests. " if len(picked) == 1 else
                              f"Writes tests for {len(picked)} requests of {cname} from their last good responses and adds them to each request's Tests. ") + "GET requests that were never sent are sent once; other requests need a send first.",
                             "Add tests")
        ws = access.current_workspace_id(self.db, user)  # type: ignore[attr-defined]
        report = []
        for request in picked:
            if not access.can_edit(self.db, user, request):  # type: ignore[attr-defined]
                report.append({"request": request.name, "skipped": "you can't edit it"})
                continue
            row = self.db.execute(select(RequestExecutionHistory).where(  # type: ignore[attr-defined]
                RequestExecutionHistory.request_id == request.id, RequestExecutionHistory.workspace_id == ws,
                RequestExecutionHistory.status_code >= 200, RequestExecutionHistory.status_code < 400,
            ).order_by(RequestExecutionHistory.executed_at.desc()).limit(1)).scalar_one_or_none()
            if row is None and request.method in SAFE_METHODS:
                try:
                    await self.execution_service.execute(user, request.id)  # type: ignore[attr-defined]
                except Exception as exc:
                    report.append({"request": request.name, "skipped": f"sending it failed: {_truncate(str(exc), 120)}"})
                    continue
                row = self.db.execute(select(RequestExecutionHistory).where(  # type: ignore[attr-defined]
                    RequestExecutionHistory.request_id == request.id, RequestExecutionHistory.status_code >= 200,
                    RequestExecutionHistory.status_code < 400).order_by(RequestExecutionHistory.executed_at.desc()).limit(1)).scalar_one_or_none()
            if row is None:
                report.append({"request": request.name, "skipped": "no successful response yet" + ("" if request.method in SAFE_METHODS else " (send it once first)")})
                continue
            try:
                snap = json.loads(row.response_snapshot or "{}")
            except ValueError:
                snap = {}
            response = {"code": row.status_code, "status": snap.get("reason_phrase") or "", "headers": snap.get("headers") or {},
                        "body": snap.get("body") or "", "responseTime": round(row.duration_ms or 0), "size": len((snap.get("body") or "").encode())}
            try:
                written = await write_tests(self.provider, request.method, request.url, response, request.test_script)  # type: ignore[attr-defined]
            except Exception as exc:
                report.append({"request": request.name, "skipped": f"the AI failed: {_truncate(str(exc), 120)}"})
                continue
            if not written["tests"]:
                report.append({"request": request.name, "skipped": "no test passed on its response"})
                continue
            fresh = self.db.get(Request, request.id)  # type: ignore[attr-defined]
            fresh.test_script = ((fresh.test_script or "").rstrip() + "\n\n" + written["script"]).strip()
            access.touched(user, fresh)
            self.db.commit()  # type: ignore[attr-defined]
            report.append({"request": request.name, "tests_added": [t["name"] for t in written["tests"]]})
        added = sum(1 for r in report if r.get("tests_added"))
        if added:
            access.log(self.db, user, ws, "updated", "collection", cname, cid, f"AI added tests to {added} requests")  # type: ignore[attr-defined]
        state.steps.append(AgentStep(tool="add_tests", summary=f"Added tests to {added} of {len(picked)} requests in `{cname}`"))
        return {"collection": cname, "requests": report, "not_covered": max(0, len(requests) - len(picked))}

    async def _ops_tool(self, user: User, payload: AIAgentRunRequest, name: str, args: dict[str, Any], state: RunState) -> dict[str, Any] | AIAgentRunResponse:
        if name == "collection_runs":
            return self._collection_runs(user, args, state)
        if name == "run_details":
            return self._run_details(user, args, state)
        if name == "list_monitors":
            return self._list_monitors(user, state)
        if name == "list_api_checks":
            return self._list_api_checks(user, state)
        if name == "api_check_details":
            return self._api_check_details(user, args, state)
        if name == "create_monitor":
            return self._create_monitor(user, payload, args, state)
        if name == "write_docs":
            return await self._write_docs(user, payload, args, state)
        return await self._add_tests(user, payload, args, state)
