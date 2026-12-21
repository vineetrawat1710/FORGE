"""Collection runner. Runs saved requests in order through the normal execution pipeline (scripts, history,
SSRF checks), carrying pm.variables between requests, with iterations / data rows, delay, setNextRequest
and stop-on-failure, like Postman's runner. Yields events so the UI can show progress live."""
from __future__ import annotations

import asyncio
import time
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import (
    CollectionAccessDeniedError,
    CollectionNotFoundError,
    EnvironmentAccessDeniedError,
    EnvironmentNotFoundError,
    RequestExecutionError,
    RequestNotFoundError,
)
from app.models.collection import Collection
from app.models.request import Request
from app.models.user import User
from app.schemas.runner import MAX_RUN_EXECUTIONS, CollectionRunRequest, RunResultItem, RunSummary, RunTestResult
from app.services.execution_service import ExecutionService, RunContext


def _cell(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return value if isinstance(value, str) else __import__("json").dumps(value)


class CollectionRunner:
    def __init__(self, db: Session, execution_service: ExecutionService | None = None):
        self.db = db
        self.execution_service = execution_service or ExecutionService(db)

    # ------------------------------------------------------------------ setup
    def _load(self, user: User, collection_id: UUID, options: CollectionRunRequest) -> tuple[Collection, list[Request]]:
        collection = self.db.get(Collection, collection_id)
        if collection is None:
            raise CollectionNotFoundError("Collection not found.")
        if collection.user_id != user.id:
            raise CollectionAccessDeniedError("You do not own this collection.")
        in_collection = list(self.db.execute(
            select(Request).where(Request.collection_id == collection_id, Request.user_id == user.id).order_by(Request.created_at.asc())
        ).scalars())
        from app.services.folder_service import sidebar_order
        in_collection = sidebar_order(self.db, collection_id, in_collection, options.folder_id)
        if options.request_ids:
            by_id = {r.id: r for r in in_collection}
            missing = [str(i) for i in options.request_ids if i not in by_id]
            if missing:
                raise RequestNotFoundError("Some requests are not in this collection.")
            requests = [by_id[i] for i in options.request_ids]
        else:
            requests = in_collection
        if not requests:
            raise RequestExecutionError("This collection has no requests to run.")
        return collection, requests

    def _environment(self, user: User, options: CollectionRunRequest) -> tuple[bool, Any]:
        if options.use_no_environment:
            return True, None
        if options.environment_id is None:
            return False, None  # the active environment, looked up per request
        repo = self.execution_service.environment_service.repository
        env = repo.get_by_id(options.environment_id)
        if env is None:
            raise EnvironmentNotFoundError("Environment not found.")
        if env.user_id != user.id:
            raise EnvironmentAccessDeniedError("You do not own this environment.")
        return True, env

    def plan(self, user: User, collection_id: UUID, options: CollectionRunRequest) -> tuple[Collection, list[Request], int, tuple[bool, Any]]:
        """Validate everything before the first request is sent, so errors come back as normal HTTP errors."""
        collection, requests = self._load(user, collection_id, options)
        iterations = len(options.data) if options.data else options.iterations
        if iterations * len(requests) > MAX_RUN_EXECUTIONS:
            raise RequestExecutionError(f"Run too large: {iterations} iterations x {len(requests)} requests is over {MAX_RUN_EXECUTIONS}.")
        return collection, requests, iterations, self._environment(user, options)

    # ------------------------------------------------------------------ run
    async def events(self, user: User, collection_id: UUID, options: CollectionRunRequest, planned=None) -> AsyncIterator[dict[str, Any]]:
        collection, requests, iterations, (use_env, env) = planned or self.plan(user, collection_id, options)
        active = env if use_env else self.execution_service._get_active_environment(user.id)
        summary = RunSummary(collection_id=collection.id, collection_name=collection.name, environment=active.name if active else None, iterations=iterations)
        yield {"type": "start", "collection": collection.name, "environment": summary.environment, "iterations": iterations,
               "requests": [{"id": str(r.id), "name": r.name, "method": r.method} for r in requests]}

        started = time.monotonic()
        run_vars: dict[str, str] = {}  # pm.variables survive across requests and iterations, like Postman
        names = {r.name: i for i, r in enumerate(requests)}
        sent = 0
        stop: str | None = None
        for iteration in range(iterations):
            row = {str(k): _cell(v) for k, v in (options.data[iteration].items() if options.data else [])}
            index, hops = 0, 0
            while index < len(requests):
                request = requests[index]
                hops += 1
                if hops > len(requests) * 10:  # setNextRequest loop guard
                    stop = "Stopped: setNextRequest looped more than 10x the collection size."
                    break
                if sent and options.delay_ms:
                    await asyncio.sleep(options.delay_ms / 1000)
                ctx = RunContext(data=row, variables=run_vars, iteration=iteration, iteration_count=iterations, use_environment=use_env, environment=env)
                item = await self._run_one(user, request, ctx, iteration)
                sent += 1
                summary.results.append(item)
                summary.total_requests += 1
                summary.tests_passed += item.passed
                summary.tests_failed += item.failed
                request_failed = item.error is not None or (item.status_code or 0) >= 400 or item.failed > 0
                if item.error is not None or (item.status_code or 0) >= 400:
                    summary.failed_requests += 1
                yield {"type": "result", **item.model_dump(mode="json")}

                if options.stop_on_failure and request_failed:
                    stop = f"Stopped on failure: {item.name}"
                    break
                if sent >= MAX_RUN_EXECUTIONS:
                    stop = f"Stopped: reached the {MAX_RUN_EXECUTIONS}-request limit."
                    break
                if ctx.next_request_set:
                    if ctx.next_request is None:
                        break  # setNextRequest(null): end this iteration
                    if ctx.next_request not in names:
                        stop = f"setNextRequest(\"{ctx.next_request}\"): no request with that name in this run."
                        break
                    index = names[ctx.next_request]
                else:
                    index += 1
            if stop:
                break

        summary.duration_ms = round((time.monotonic() - started) * 1000, 1)
        summary.stopped_early = stop
        yield {"type": "done", "summary": summary.model_dump(mode="json", exclude={"results"})}

    async def run(self, user: User, collection_id: UUID, options: CollectionRunRequest) -> RunSummary:
        """Whole run as one summary (used by the AI)."""
        summary: RunSummary | None = None
        results: list[RunResultItem] = []
        async for event in self.events(user, collection_id, options):
            if event["type"] == "result":
                results.append(RunResultItem.model_validate({k: v for k, v in event.items() if k != "type"}))
            elif event["type"] == "done":
                summary = RunSummary.model_validate({**event["summary"], "results": []})
        assert summary is not None
        summary.results = results
        return summary

    async def _run_one(self, user: User, request: Request, ctx: RunContext, iteration: int) -> RunResultItem:
        loaded = self.execution_service._load_request(request.id)
        base = {"iteration": iteration, "request_id": request.id, "name": request.name, "method": request.method, "url": request.url}
        try:
            execution = await self.execution_service._execute_request_obj(user, loaded, run=ctx)
        except Exception as exc:  # a failed request is a result, not the end of the run
            return RunResultItem(**base, error=str(exc) or type(exc).__name__)
        raw_tests = [t.model_dump() if hasattr(t, "model_dump") else dict(t) for t in execution.test_results or []]
        tests = [RunTestResult(name=str(t.get("name", "")), passed=bool(t.get("passed")), skipped=bool(t.get("skipped")), error=t.get("error")) for t in raw_tests]
        return RunResultItem(
            **base,
            status_code=execution.status_code,
            duration_ms=round(execution.duration_ms or 0, 1),
            response_size=execution.response_size,
            error=execution.error,
            script_error=execution.script_error,
            tests=tests,
            passed=sum(1 for t in tests if t.passed and not t.skipped),
            failed=sum(1 for t in tests if not t.passed),
        )
