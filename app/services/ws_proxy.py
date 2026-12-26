"""WebSocket requests, sent from Forge's server.

Browsers cannot put headers or auth on a WebSocket, so the page talks to Forge over one WebSocket and Forge opens the
real one: with the request's headers, auth (its own or the collection's), query params and {{variables}}, after the
same URL checks as an HTTP send. The connection goes to the address that passed those checks (no DNS rebinding).

Page -> Forge (JSON text frames):
  {"type": "connect", "token", "workspace_id", "request": {...RequestDraft fields, "protocols": [...]}}   first, once
  {"type": "send", "data": str, "binary": bool}        binary data is base64
  {"type": "close", "code"?, "reason"?}
Forge -> page:
  {"type": "open", "protocol", "headers"}   {"type": "message", "data", "binary", "size", "at"}
  {"type": "sent", "data", "binary", "size", "at"}   {"type": "closed", "code", "reason", "by"}   {"type": "error", "message"}
"""
from __future__ import annotations

import asyncio
import base64
import ipaddress
import logging
import socket
import ssl
import time
from datetime import datetime, timezone
from typing import Any
from urllib.parse import urlparse

import httpx

from app.core.config import get_settings
from app.core.net import is_blocked_ip

logger = logging.getLogger(__name__)

MAX_SESSION_SECONDS = 30 * 60
MAX_MESSAGE_BYTES = 1024 * 1024
MAX_SENDS = 5000
MAX_SESSIONS_PER_USER = 3
DROP_HEADERS = {"host", "connection", "upgrade", "content-length", "content-type", "sec-websocket-key", "sec-websocket-version",
                "sec-websocket-extensions", "sec-websocket-protocol", "transfer-encoding"}

_open: dict[str, int] = {}


class WsError(Exception):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def to_http(url: str) -> str:
    low = url.lower()
    if low.startswith("wss://"):
        return "https://" + url[6:]
    if low.startswith("ws://"):
        return "http://" + url[5:]
    return url


def to_ws(url: str) -> str:
    low = url.lower()
    if low.startswith("https://"):
        return "wss://" + url[8:]
    if low.startswith("http://"):
        return "ws://" + url[7:]
    return url


class Prepared:
    def __init__(self, url: str, headers: dict[str, str], protocols: list[str], timeout: float, verify_ssl: bool, resolve):
        self.url, self.headers, self.protocols, self.timeout, self.verify_ssl, self.resolve = url, headers, protocols, timeout, verify_ssl, resolve


def prepare(db, user, draft, protocols: list[str]) -> Prepared:
    """The final URL and headers, exactly as an HTTP send of this request would build them."""
    from app.models.user import User
    from app.services import workspace_access as access
    from app.services.execution_service import ExecutionService, _layer_under, _with_collection_variables
    from app.services.folder_service import folder_chain, inherited_auth

    svc = ExecutionService(db)
    request = svc.build_transient_request(user, draft)
    active_env = svc._get_active_environment(user)
    variables = active_env.variables if active_env else None
    collection = svc._collection_for(request, user)
    folder_id = getattr(request, "folder_id", None)
    chain = folder_chain(db, folder_id) if collection is not None and folder_id is not None else []
    chain = [f for f in chain if access.can_read(db, user, f) and f.collection_id == collection.id] if chain else []
    parent_auth, parent_label, _ = inherited_auth(chain, collection)
    owner = db.get(User, user.id)
    variables = _layer_under(owner.global_variables if owner is not None else None, _with_collection_variables(collection, variables))

    url = svc._resolve_nested((request.url or "").strip(), variables, None)
    if not url.lower().startswith(("ws://", "wss://", "http://", "https://")):
        if "://" in url:
            raise WsError("WebSocket URLs start with ws:// or wss://.")
        url = "wss://" + url
    request.url = to_http(url)
    request.body, request.body_type = None, "none"
    prepared = svc._build_request(request, variables, None, inherited_auth=parent_auth, inherited_from=parent_label)
    if prepared.auth is not None:
        raise WsError("Digest auth can't be used for a WebSocket. Use a header, Bearer, Basic or API key auth.")
    headers: dict[str, str] = {}
    wanted = [p.strip() for p in protocols if p and p.strip()]
    for k, v in prepared.headers.items():
        if k.lower() == "sec-websocket-protocol":
            wanted += [p.strip() for p in str(v).split(",") if p.strip()]
        elif k.lower() not in DROP_HEADERS:
            headers[k] = v
    final = str(httpx.URL(prepared.url).copy_merge_params(prepared.query_params)) if prepared.query_params else prepared.url
    return Prepared(to_ws(final), headers, wanted[:10], float(request.timeout or 30), bool(request.verify_ssl),
                    lambda text: svc._resolve_nested(text, variables, None))


def resolve_url_only(db, user, draft) -> str:
    """For a connection the browser makes itself (localhost): the URL with variables and query params filled in."""
    from app.services.execution_service import ExecutionService, _with_collection_variables
    svc = ExecutionService(db)
    request = svc.build_transient_request(user, draft)
    env = svc._get_active_environment(user)
    variables = _with_collection_variables(svc._collection_for(request, user), env.variables if env else None)
    url = svc._resolve_nested((request.url or "").strip(), variables, None)
    params = [(q.key, svc._resolve_nested(q.value or "", variables, None)) for q in request.query_parameters if q.enabled]
    if params:
        url = to_ws(str(httpx.URL(to_http(url)).copy_merge_params(params)))
    return url


async def _pinned_socket(url: str, timeout: float) -> socket.socket:
    """A TCP connection to an address that passes the same checks as HTTP sends."""
    parsed = urlparse(url)
    host = parsed.hostname or ""
    port = parsed.port or (443 if parsed.scheme == "wss" else 80)
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise WsError(f"Could not find {host} (DNS lookup failed).") from exc
    allow_local = get_settings().allow_localhost_targets_enabled()
    addresses = [info[4] for info in infos if allow_local or not is_blocked_ip(ipaddress.ip_address(info[4][0]))]
    if not addresses:
        raise WsError("That address is on a private network, which Forge's server can't reach. Local addresses connect from your browser instead.")
    last: Exception | None = None
    for addr in addresses[:3]:
        try:
            return await asyncio.wait_for(asyncio.to_thread(socket.create_connection, addr[:2], timeout), timeout + 1)
        except (OSError, asyncio.TimeoutError) as exc:
            last = exc
    raise WsError(f"Could not connect to {host}:{port} ({type(last).__name__ if last else 'no answer'}).")


async def connect(p: Prepared):
    from websockets.asyncio.client import connect as ws_connect
    parsed = urlparse(p.url)
    sock = await _pinned_socket(p.url, p.timeout)
    ctx = None
    if parsed.scheme == "wss":
        ctx = ssl.create_default_context()
        if not p.verify_ssl:
            ctx.check_hostname = False
            ctx.verify_mode = ssl.CERT_NONE
    return await ws_connect(p.url, sock=sock, ssl=ctx, server_hostname=parsed.hostname if ctx else None,
                            additional_headers=p.headers, subprotocols=p.protocols or None, open_timeout=p.timeout,
                            max_size=MAX_MESSAGE_BYTES, user_agent_header="Forge (WebSocket)", ping_interval=20, ping_timeout=20)


def _close_reason(exc: Exception) -> str:
    text = str(exc) or type(exc).__name__
    if "HTTP 401" in text or "HTTP 403" in text:
        return f"The server refused the connection ({text.split(':')[-1].strip()}). Check the request's auth and headers."
    if "server rejected WebSocket connection" in text:
        return f"The server didn't accept a WebSocket here ({text.split(':')[-1].strip()}). Check the URL."
    if isinstance(exc, (asyncio.TimeoutError, TimeoutError)):
        return "The server didn't answer in time."
    if isinstance(exc, ssl.SSLError):
        return f"The secure connection failed ({exc.reason or text}). Turn off SSL verification in Settings if it's a self-signed certificate."
    return text


async def relay(page, target, p: Prepared) -> None:
    """Pass messages both ways until either side closes, the page leaves, or the session limit is hit."""
    started = time.monotonic()
    sends = 0
    closed_by = {"by": "server"}

    async def from_page():
        nonlocal sends
        while True:
            msg = await page.receive_json()
            kind = msg.get("type")
            if kind == "close":
                closed_by["by"] = "you"
                code = int(msg.get("code") or 1000)
                try:  # a server slow to finish the closing handshake must not keep "Disconnect" waiting
                    await asyncio.wait_for(target.close(code if 1000 <= code < 5000 else 1000, str(msg.get("reason") or "")[:120]), 3)
                except asyncio.TimeoutError:
                    pass
                return
            if kind != "send":
                continue
            sends += 1
            if sends > MAX_SENDS:
                await page.send_json({"type": "error", "message": f"Send limit reached ({MAX_SENDS} messages per connection)."})
                continue
            if msg.get("binary"):
                try:
                    data: bytes | str = base64.b64decode(str(msg.get("data") or ""), validate=True)
                except ValueError:
                    await page.send_json({"type": "error", "message": "Binary messages are written as base64."})
                    continue
            else:
                data = p.resolve(str(msg.get("data") or ""))
            size = len(data if isinstance(data, bytes) else data.encode())
            if size > MAX_MESSAGE_BYTES:
                await page.send_json({"type": "error", "message": "That message is over 1 MB."})
                continue
            await target.send(data)
            await page.send_json({"type": "sent", "data": base64.b64encode(data).decode() if isinstance(data, bytes) else data,
                                  "binary": isinstance(data, bytes), "size": size, "at": _now(), "id": msg.get("id")})

    async def from_target():
        async for data in target:
            binary = isinstance(data, bytes)
            await page.send_json({"type": "message", "data": base64.b64encode(data).decode() if binary else data, "binary": binary,
                                  "size": len(data if binary else data.encode()), "at": _now()})

    async def limit():
        await asyncio.sleep(max(1, MAX_SESSION_SECONDS - (time.monotonic() - started)))
        closed_by["by"] = "limit"
        await target.close(1000, "Session time limit")

    tasks = [asyncio.create_task(from_page()), asyncio.create_task(from_target()), asyncio.create_task(limit())]
    done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
    for t in done:
        exc = t.exception()
        if exc is not None and not t.cancelled():
            from starlette.websockets import WebSocketDisconnect
            if isinstance(exc, WebSocketDisconnect):
                closed_by["by"] = "page"
            else:
                logger.info("WebSocket relay stopped: %s", exc)
    for t in pending:
        t.cancel()
    try:
        await asyncio.wait_for(target.close(), 3)
    except Exception:
        pass
    if closed_by["by"] != "page":
        reason = target.close_reason or ("Closed after 30 minutes (the session limit)." if closed_by["by"] == "limit" else "")
        code = target.close_code or (1000 if closed_by["by"] in ("you", "limit") else 1006)
        try:
            await page.send_json({"type": "closed", "code": code, "reason": reason, "by": closed_by["by"], "at": _now()})
        except Exception:
            pass


def acquire(user_id: str) -> bool:
    if _open.get(user_id, 0) >= MAX_SESSIONS_PER_USER:
        return False
    _open[user_id] = _open.get(user_id, 0) + 1
    return True


def release(user_id: str) -> None:
    _open[user_id] = max(0, _open.get(user_id, 1) - 1)


__all__ = ["prepare", "resolve_url_only", "connect", "relay", "WsError", "acquire", "release", "_close_reason"]
