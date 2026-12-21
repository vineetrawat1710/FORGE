"""Send requests to the user's own localhost / local network through the Forge local helper.

The server can never reach a user's localhost (and must not reach its own private network). When the
browser says a local helper is paired, requests run in "relay" mode: every hop that targets a private
address is handed to the browser, which passes it to the helper on the user's machine and posts the
raw answer back. Everything else (variables, auth, scripts, cookies, tests, history) still runs here,
once, exactly as for any other request.

Pending hops live in memory: the app runs as one process, and a hop only waits as long as the request's
own timeout."""
from __future__ import annotations

import asyncio
import base64
import ipaddress
import secrets
import socket
from dataclasses import dataclass
from typing import Any, Awaitable, Callable
from uuid import UUID

import httpx

from app.core.net import is_blocked_ip

# Names that only mean something on the user's own machine or network
LOCAL_SUFFIXES = (".localhost", ".local", ".internal", ".lan", ".home.arpa")
RELAY_EXTRA_WAIT = 15.0  # seconds on top of the request timeout for the browser and helper round trip


def _is_private_literal(host: str) -> bool | None:
    try:
        return is_blocked_ip(ipaddress.ip_address(host.strip("[]").split("%")[0]))
    except ValueError:
        return None


def looks_local_name(host: str) -> bool:
    host = host.lower().rstrip(".")
    return host == "localhost" or host.endswith(LOCAL_SUFFIXES) or "." not in host


async def is_private_target(host: str) -> bool:
    """True for loopback, private and link-local addresses, and for names that resolve to one
    (or that only resolve on the user's own network, like `myservice` or `printer.local`)."""
    if not host:
        return False
    literal = _is_private_literal(host)
    if literal is not None:
        return literal
    if looks_local_name(host):
        return True
    try:
        infos = await asyncio.to_thread(socket.getaddrinfo, host, None, 0, socket.SOCK_STREAM)
    except socket.gaierror:
        return False  # a public-looking name that does not resolve: let the normal path report it
    return any(is_blocked_ip(ipaddress.ip_address(info[4][0].split("%")[0])) for info in infos)


@dataclass
class _Pending:
    user_id: UUID
    future: asyncio.Future


_PENDING: dict[str, _Pending] = {}


class RelayError(Exception):
    pass


def deliver(relay_id: str, user_id: UUID, answer: dict[str, Any]) -> None:
    """The browser posts the helper's answer for one hop."""
    pending = _PENDING.get(relay_id)
    if pending is None or pending.user_id != user_id or pending.future.done():
        raise RelayError("No request is waiting for this answer.")
    pending.future.set_result(answer)


class RelayContext:
    """Used as a transport hook: returns None for public targets (normal path), or the helper's answer."""

    def __init__(self, user_id: UUID, emit: Callable[[dict[str, Any]], Awaitable[None]]):
        self.user_id = user_id
        self.emit = emit
        self.used = False

    async def __call__(self, request: httpx.Request) -> httpx.Response | None:
        if not await is_private_target(request.url.host):
            return None
        self.used = True
        relay_id = secrets.token_urlsafe(18)
        future: asyncio.Future = asyncio.get_running_loop().create_future()
        _PENDING[relay_id] = _Pending(self.user_id, future)
        timeout = (request.extensions.get("timeout") or {}).get("read") or 30.0
        try:
            body = await request.aread()
            await self.emit({
                "type": "relay",
                "id": relay_id,
                "method": request.method,
                "url": str(request.url),
                "headers": [[k, v] for k, v in request.headers.multi_items()],
                "body": base64.b64encode(body).decode() if body else "",
                "timeout_ms": int(timeout * 1000),
            })
            try:
                answer = await asyncio.wait_for(future, timeout=timeout + RELAY_EXTRA_WAIT)
            except asyncio.TimeoutError as exc:
                raise httpx.ReadTimeout("The local helper did not answer in time.", request=request) from exc
        finally:
            _PENDING.pop(relay_id, None)

        if answer.get("error"):
            raise httpx.ConnectError(f"Local helper: {answer['error']}", request=request)
        try:
            content = base64.b64decode(answer.get("body") or "", validate=True)
        except ValueError as exc:
            raise httpx.RemoteProtocolError("The local helper sent an unreadable body.", request=request) from exc
        headers = [(str(k), str(v)) for k, v in (answer.get("headers") or [])]
        reason = str(answer.get("reason") or "")
        return httpx.Response(
            int(answer.get("status") or 502),
            headers=headers,
            content=content,
            request=request,
            extensions={"reason_phrase": reason.encode("latin-1", "replace")} if reason else {},
        )


def chain(*hooks):
    """Several transport hooks in order; the first that answers wins."""
    async def run(request: httpx.Request) -> httpx.Response | None:
        for hook in hooks:
            if hook is None:
                continue
            answered = await hook(request)
            if answered is not None:
                return answered
        return None
    return run
