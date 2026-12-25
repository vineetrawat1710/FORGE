"""Run Postman-style pre-request and test scripts in an isolated V8 context.

Every run gets a fresh context that is closed afterwards. The context has no network, file system,
timers or `require`, and is limited in CPU time and memory, so a script cannot reach the host or
stall the server. The `pm` API lives in prelude.js.
"""
from __future__ import annotations

import asyncio
import json
import logging
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Awaitable, Callable, Literal

logger = logging.getLogger("app.scripting")

PRELUDE = (Path(__file__).with_name("prelude.js")).read_text(encoding="utf-8")

SCRIPT_TIMEOUT_SECONDS = 3.0
SCRIPT_MAX_MEMORY = 128 * 1024 * 1024
MAX_SCRIPT_CHARS = 100_000
MAX_BODY_CHARS = 2_000_000

Phase = Literal["prerequest", "test"]


@dataclass
class ScriptResult:
    tests: list[dict[str, Any]] = field(default_factory=list)
    logs: list[dict[str, str]] = field(default_factory=list)
    env_set: dict[str, str] = field(default_factory=dict)
    env_unset: list[str] = field(default_factory=list)
    variables: dict[str, str] = field(default_factory=dict)
    globals_set: dict[str, str] = field(default_factory=dict)
    globals_unset: list[str] = field(default_factory=list)
    collection_set: dict[str, str] = field(default_factory=dict)
    collection_unset: list[str] = field(default_factory=list)
    request: dict[str, Any] | None = None
    error: str | None = None
    next_request_set: bool = False  # setNextRequest() was called (collection runner flow control)
    next_request: str | None = None  # None with next_request_set = stop the run
    send_calls: list[dict[str, Any]] = field(default_factory=list)  # pm.sendRequest calls that still need an answer
    sent: int = 0  # how many pm.sendRequest calls Forge made for this script

    @property
    def passed(self) -> int:
        return sum(1 for t in self.tests if t.get("passed") and not t.get("skipped"))

    @property
    def failed(self) -> int:
        return sum(1 for t in self.tests if not t.get("passed"))


def has_script(script: str | None) -> bool:
    return bool(script and script.strip())


def run_script(
    phase: Phase,
    script: str,
    *,
    request: dict[str, Any],
    response: dict[str, Any] | None = None,
    environment: dict[str, str] | None = None,
    environment_name: str | None = None,
    variables: dict[str, str] | None = None,
    globals_vars: dict[str, str] | None = None,
    collection_vars: dict[str, str] | None = None,
    request_name: str | None = None,
    iteration_data: dict[str, str] | None = None,
    iteration: int = 0,
    iteration_count: int = 1,
    timeout_seconds: float = SCRIPT_TIMEOUT_SECONDS,
    send_answers: list[dict[str, Any]] | None = None,
) -> ScriptResult:
    """Run one script synchronously. Never raises for script problems: they come back in `error`."""
    if len(script) > MAX_SCRIPT_CHARS:
        return ScriptResult(error=f"Script is too long ({len(script)} characters, limit {MAX_SCRIPT_CHARS}).")

    if response and isinstance(response.get("body"), str) and len(response["body"]) > MAX_BODY_CHARS:
        response = {**response, "body": response["body"][:MAX_BODY_CHARS]}

    payload = {
        "phase": phase,
        "request": request,
        "response": response,
        "environment": environment or {},
        "environment_name": environment_name,
        "variables": variables or {},
        "globals": globals_vars or {},
        "collection_variables": collection_vars or {},
        "request_name": request_name or "",
        "iteration_data": iteration_data or {},
        "iteration": iteration,
        "iteration_count": iteration_count,
        "send_answers": send_answers or [],
    }

    from py_mini_racer import MiniRacer  # imported lazily: V8 startup is only paid when a script exists

    ctx = MiniRacer()
    try:
        ctx.eval(PRELUDE)
        raw = ctx.call("__run", json.dumps(payload), script, timeout_sec=timeout_seconds, max_memory=SCRIPT_MAX_MEMORY)
        data = json.loads(raw)
    except Exception as exc:  # timeout, out-of-memory, engine errors
        name = type(exc).__name__
        if "Timeout" in name:
            message = f"Script stopped: it ran longer than {timeout_seconds:g}s (infinite loop?)."
        elif "OOM" in name or "Memory" in name:
            message = "Script stopped: it used too much memory."
        else:
            message = f"Script could not run: {exc}"
        return ScriptResult(error=message)
    finally:
        try:
            ctx.close()
        except Exception:  # pragma: no cover - closing a broken context
            logger.debug("Could not close script context", exc_info=True)

    return ScriptResult(
        tests=[t for t in data.get("tests", []) if isinstance(t, dict)][:500],
        logs=[l for l in data.get("logs", []) if isinstance(l, dict)],
        env_set={str(k): str(v) for k, v in (data.get("env_set") or {}).items()},
        env_unset=[str(k) for k in data.get("env_unset") or []],
        variables={str(k): str(v) for k, v in (data.get("variables") or {}).items()},
        globals_set={str(k): str(v) for k, v in (data.get("globals_set") or {}).items()},
        globals_unset=[str(k) for k in data.get("globals_unset") or []],
        collection_set={str(k): str(v) for k, v in (data.get("collection_set") or {}).items()},
        collection_unset=[str(k) for k in data.get("collection_unset") or []],
        request=data.get("request"),
        error=data.get("error"),
        next_request_set=bool(data.get("next_request_set")),
        next_request=data.get("next_request"),
        send_calls=[c for c in data.get("send_calls") or [] if isinstance(c, dict)],
    )


MAX_SEND_REQUESTS = 10  # pm.sendRequest calls per script
MAX_SEND_ROUNDS = 6


async def run_script_async(phase: Phase, script: str, *, send_request: Callable[[dict[str, Any]], Awaitable[dict[str, Any]]] | None = None, **kwargs: Any) -> ScriptResult:
    """Run a script off the event loop so a slow script never blocks other requests.

    pm.sendRequest: the sandbox has no network, so the script runs in rounds. Each round reports the calls it
    could not answer; `send_request` sends them and the script runs again with the answers, until no new call
    is made. Only the last round's effects count (tests, variables, logs)."""
    answers: list[dict[str, Any]] = []
    result = await asyncio.to_thread(run_script, phase, script, send_answers=answers, **kwargs)
    rounds = 1
    while result.send_calls and rounds < MAX_SEND_ROUNDS:
        if len(answers) >= MAX_SEND_REQUESTS:
            result.error = result.error or f"pm.sendRequest: a script can send at most {MAX_SEND_REQUESTS} requests."
            break
        for call in result.send_calls[: MAX_SEND_REQUESTS - len(answers)]:
            if send_request is None:
                answers.append({"error": "pm.sendRequest is not available here."})
            else:
                try:
                    answers.append(await send_request(call))
                except Exception as exc:  # a failed send is the callback's error, never a crash
                    answers.append({"error": str(exc) or type(exc).__name__})
        result = await asyncio.to_thread(run_script, phase, script, send_answers=answers, **kwargs)
        rounds += 1
    result.sent = len(answers)
    return result
