"""WebSocket requests: the page connects here and Forge's server opens the real connection (see ws_proxy)."""
import asyncio
from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Body, Depends, WebSocket
from pydantic import ValidationError
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.dependencies import attach_workspace, get_current_user
from app.schemas.request import RequestDraft
from app.schemas.user import UserResponse
from app.services import ws_proxy

router = APIRouter(prefix="/api/v1/ws", tags=["websocket"])


def _draft(raw: dict) -> RequestDraft:
    data = {k: v for k, v in (raw or {}).items() if k != "protocols"}
    data.update({"method": "GET", "body": None, "body_type": "none", "pre_request_script": None, "test_script": None})
    return RequestDraft.model_validate(data)


@router.post("/resolve")
def resolve(request: dict = Body(..., embed=True), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    """For a connection the browser makes itself (localhost): the URL with variables and params filled in."""
    return {"url": ws_proxy.resolve_url_only(db, current_user, _draft(request))}


@router.websocket("/connect")
async def connect(page: WebSocket, db: Session = Depends(get_db)) -> None:
    await page.accept()

    async def fail(message: str) -> None:
        try:
            await page.send_json({"type": "error", "message": message, "at": datetime.now(timezone.utc).isoformat()})
            await page.close(1000)
        except Exception:
            pass

    try:
        first = await asyncio.wait_for(page.receive_json(), 15)
    except Exception:
        return await fail("No connect message arrived.")
    if not isinstance(first, dict) or first.get("type") != "connect":
        return await fail("Expected a connect message first.")

    # who is asking (a browser WebSocket can't send an Authorization header, so the token comes in the first message)
    from app.core.exceptions import InvalidTokenError
    from app.core.security import decode_token
    from app.services.user_service import UserService
    try:
        payload = decode_token(str(first.get("token") or ""), get_settings().secret_key, "access")
        user = UserService(db).get_user_by_id(UUID(str(payload.get("sub"))))
    except (InvalidTokenError, ValueError, TypeError):
        user = None
    if user is None or not user.is_active:
        db.close()
        return await fail("Your session expired. Sign in again.")
    current = UserResponse.model_validate(user)
    attach_workspace(db, current, first.get("workspace_id"))

    raw = first.get("request") if isinstance(first.get("request"), dict) else {}
    try:
        prepared = ws_proxy.prepare(db, current, _draft(raw), [str(p) for p in raw.get("protocols") or []][:10])
    except ValidationError as exc:
        db.close()
        return await fail("The request is not valid: " + "; ".join(e.get("msg", "") for e in exc.errors()[:3]))
    except Exception as exc:  # bad URL, blocked address, unknown variable, ...
        db.close()
        return await fail(str(exc) or type(exc).__name__)
    db.close()  # nothing more to read: don't hold a database connection for the whole session

    key = str(current.id)
    if not ws_proxy.acquire(key):
        return await fail(f"You already have {ws_proxy.MAX_SESSIONS_PER_USER} WebSocket connections open. Disconnect one first.")
    try:
        try:
            target = await ws_proxy.connect(prepared)
        except Exception as exc:
            return await fail(ws_proxy._close_reason(exc))
        response = getattr(target, "response", None)
        headers = {k: v for k, v in (response.headers.raw_items() if response is not None and hasattr(response.headers, "raw_items") else [])}
        await page.send_json({"type": "open", "protocol": target.subprotocol, "headers": headers, "at": datetime.now(timezone.utc).isoformat()})
        await ws_proxy.relay(page, target, prepared)
    finally:
        ws_proxy.release(key)
        try:
            await page.close(1000)
        except Exception:
            pass
