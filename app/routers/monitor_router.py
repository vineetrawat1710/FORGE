import hmac
from uuid import UUID

from fastapi import APIRouter, BackgroundTasks, Body, Depends, Header, HTTPException, status
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.database import get_db
from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.services.monitor_service import INTERVALS, MonitorService, NotificationService

router = APIRouter(prefix="/api/v1/monitors", tags=["monitors"])
notifications_router = APIRouter(prefix="/api/v1/notifications", tags=["notifications"])
internal_router = APIRouter(prefix="/internal", include_in_schema=False)


@router.get("/schedules")
def schedules() -> list[dict]:
    return [{"minutes": k, "label": v} for k, v in INTERVALS.items()]


@router.get("")
def list_monitors(collection_id: UUID | None = None, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> list[dict]:
    return MonitorService(db).list(current_user, collection_id)


@router.post("", status_code=status.HTTP_201_CREATED)
def create_monitor(payload: dict = Body(...), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    data = {k: payload.get(k) for k in ("collection_id", "name", "interval_minutes", "environment_id", "webhook_url", "notify") if k in payload}
    for key in ("collection_id", "environment_id"):
        if data.get(key):
            try:
                data[key] = UUID(str(data[key]))
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=f"{key} is not a valid id.") from exc
    return MonitorService(db).create(current_user, data)


@router.get("/{monitor_id}")
def get_monitor(monitor_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return MonitorService(db).get(current_user, monitor_id)


@router.patch("/{monitor_id}")
def update_monitor(monitor_id: UUID, payload: dict = Body(...), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    data = dict(payload)
    if data.get("environment_id"):
        data["environment_id"] = UUID(str(data["environment_id"]))
    return MonitorService(db).update(current_user, monitor_id, data)


@router.delete("/{monitor_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_monitor(monitor_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> None:
    MonitorService(db).delete(current_user, monitor_id)


@router.post("/{monitor_id}/run")
async def run_monitor_now(monitor_id: UUID, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return await MonitorService(db).run_now(current_user, monitor_id)


@notifications_router.get("")
def list_notifications(limit: int = 30, current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    return NotificationService(db).list(current_user, limit)


@notifications_router.post("/read")
def mark_notifications_read(payload: dict = Body(default={}), current_user: UserResponse = Depends(get_current_user), db: Session = Depends(get_db)) -> dict:
    nid = payload.get("id") if isinstance(payload, dict) else None
    NotificationService(db).mark_read(current_user, UUID(str(nid)) if nid else None)
    return {"ok": True}


_ticking = False


async def _tick_in_background() -> None:
    global _ticking
    if _ticking:  # one tick at a time; the next call picks up whatever is still due
        return
    _ticking = True
    from app.core import database
    db = database.SessionLocal()
    try:
        await MonitorService(db).tick()
    finally:
        db.close()
        _ticking = False


@internal_router.post("/monitors/tick")
async def monitors_tick(background: BackgroundTasks, x_monitor_secret: str | None = Header(default=None)) -> dict:
    """Called by the scheduler (Supabase pg_cron) every few minutes. Answers at once; due monitors run after."""
    secret = get_settings().monitor_tick_secret
    if not secret or not x_monitor_secret or not hmac.compare_digest(secret, x_monitor_secret):
        raise HTTPException(status_code=404, detail="Not found.")
    background.add_task(_tick_in_background)
    return {"accepted": True}
