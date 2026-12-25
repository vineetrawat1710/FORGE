"""Monitors: run a collection on a schedule, keep every run, and tell people when it fails or recovers.

Render's free plan sleeps when idle, so nothing in this process can be trusted to wake up on time. Supabase's
pg_cron calls POST /internal/monitors/tick every few minutes (with a shared secret); each tick runs the monitors
that are due. The tick also works from any other scheduler (cron, GitHub Actions, ...)."""
from __future__ import annotations

import logging
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Any
from uuid import UUID

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import CollectionNotFoundError, EnvironmentNotFoundError, WorkspaceNotFoundError, WorkspacePermissionError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.environment import Environment
from app.models.run import ApiCheck, CollectionRun, Monitor, Notification
from app.models.user import User as UserRow
from app.models.workspace import Workspace, WorkspaceMember
from app.services import workspace_access as access

logger = logging.getLogger(__name__)

INTERVALS = {5: "Every 5 minutes", 15: "Every 15 minutes", 60: "Every hour", 360: "Every 6 hours", 1440: "Every day", 10080: "Every week"}
MAX_MONITORS_PER_WORKSPACE = 10
MAX_PER_TICK = 8


class MonitorNotFoundError(WorkspaceNotFoundError):
    pass


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value


def _check_webhook(url: str | None) -> str | None:
    url = (url or "").strip()
    if not url:
        return None
    from urllib.parse import urlparse
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise WorkspaceRuleError("The webhook must be an https:// link (Slack, Discord, Teams or your own endpoint).")
    if len(url) > 500:
        raise WorkspaceRuleError("The webhook link is too long.")
    return url


class MonitorService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------ views
    def _out(self, m: Monitor, role: str | None = None, last_runs: list[CollectionRun] | None = None) -> dict[str, Any]:
        collection = self.db.get(Collection, m.collection_id)
        env = self.db.get(Environment, m.environment_id) if m.environment_id else None
        can_see_hook = role in ("admin", "editor")
        hook = m.webhook_url
        return {
            "id": str(m.id), "name": m.name, "collection_id": str(m.collection_id), "collection_name": collection.name if collection else None,
            "environment_id": str(m.environment_id) if m.environment_id else None, "environment_name": env.name if env else None,
            "interval_minutes": m.interval_minutes, "interval_label": INTERVALS.get(m.interval_minutes, f"Every {m.interval_minutes} min"),
            "active": m.active, "notify": m.notify,
            "webhook_url": hook if can_see_hook else (hook and "•••• (hidden from viewers)"), "has_webhook": bool(hook),
            "last_run_at": m.last_run_at.isoformat() if m.last_run_at else None,
            "next_run_at": m.next_run_at.isoformat() if m.next_run_at and m.active else None,
            "last_status": m.last_status, "last_error": m.last_error,
            "recent": [{"id": str(r.id), "passed": r.failed_requests == 0 and r.tests_failed == 0 and not r.stopped_early,
                        "failed_requests": r.failed_requests, "tests_failed": r.tests_failed, "total_requests": r.total_requests,
                        "duration_ms": r.duration_ms, "created_at": r.created_at.isoformat()} for r in (last_runs or [])],
        }

    def _get(self, user, monitor_id: UUID, edit: bool = False) -> Monitor:
        m = self.db.get(Monitor, monitor_id)
        role = access.role_in(self.db, user, m.workspace_id) if m else None
        if m is None or role is None:
            raise MonitorNotFoundError("Monitor not found.")
        if edit and role == "viewer":
            raise WorkspacePermissionError(access.VIEWER_MESSAGE)
        return m

    def _recent(self, monitor_id, limit: int = 24) -> list[CollectionRun]:
        runs = self.db.execute(select(CollectionRun).where(CollectionRun.monitor_id == monitor_id)
                               .order_by(CollectionRun.created_at.desc()).limit(limit)).scalars().all()
        return list(reversed(runs))

    def list(self, user, collection_id: UUID | None = None) -> list[dict[str, Any]]:
        ws = access.current_workspace_id(self.db, user)
        role = access.role_in(self.db, user, ws)
        q = select(Monitor).where(Monitor.workspace_id == ws)
        if collection_id:
            q = q.where(Monitor.collection_id == collection_id)
        return [self._out(m, role, self._recent(m.id)) for m in self.db.execute(q.order_by(Monitor.created_at)).scalars()]

    def get(self, user, monitor_id: UUID) -> dict[str, Any]:
        m = self._get(user, monitor_id)
        return self._out(m, access.role_in(self.db, user, m.workspace_id), self._recent(m.id, 50))

    # ------------------------------------------------------------------ changes
    def _validate(self, user, data: dict[str, Any], workspace_id) -> None:
        if "interval_minutes" in data and data["interval_minutes"] not in INTERVALS:
            raise WorkspaceRuleError("Pick one of the schedules offered.")
        if "notify" in data and data["notify"] not in ("change", "failure", "always"):
            raise WorkspaceRuleError("Unknown notification setting.")
        if data.get("environment_id"):
            env = access.check_read(self.db, user, self.db.get(Environment, data["environment_id"]), EnvironmentNotFoundError("Environment not found."))
            if env.workspace_id not in (None, workspace_id):
                raise WorkspaceRuleError("Pick an environment from this workspace.")
        if "webhook_url" in data:
            data["webhook_url"] = _check_webhook(data["webhook_url"])

    def create(self, user, data: dict[str, Any]) -> dict[str, Any]:
        collection = access.check_read(self.db, user, self.db.get(Collection, data.get("collection_id")), CollectionNotFoundError("Collection not found."))
        access.check_edit(self.db, user, collection, CollectionNotFoundError("Collection not found."))
        ws = collection.workspace_id or access.current_workspace_id(self.db, user)
        if self.db.query(Monitor).filter(Monitor.workspace_id == ws).count() >= MAX_MONITORS_PER_WORKSPACE:
            raise WorkspaceRuleError(f"A workspace can have up to {MAX_MONITORS_PER_WORKSPACE} monitors. Delete one first.")
        data = {**data}
        data.setdefault("interval_minutes", 60)
        data.setdefault("notify", "change")
        self._validate(user, data, ws)
        m = Monitor(workspace_id=ws, collection_id=collection.id, environment_id=data.get("environment_id"),
                    name=(str(data.get("name") or "").strip() or f"{collection.name} monitor")[:120],
                    interval_minutes=data["interval_minutes"], notify=data["notify"], webhook_url=data.get("webhook_url"),
                    created_by=user.id, active=True, next_run_at=_now())  # first run on the next tick
        self.db.add(m)
        self.db.commit()
        access.log(self.db, user, ws, "created", "monitor", m.name, m.id, INTERVALS[m.interval_minutes].lower())
        return self._out(m, access.role_in(self.db, user, ws))

    def update(self, user, monitor_id: UUID, data: dict[str, Any]) -> dict[str, Any]:
        m = self._get(user, monitor_id, edit=True)
        data = {k: v for k, v in data.items() if k in ("name", "interval_minutes", "environment_id", "webhook_url", "notify", "active")}
        self._validate(user, data, m.workspace_id)
        for key, value in data.items():
            if key == "name":
                value = (str(value or "").strip() or m.name)[:120]
            setattr(m, key, value)
        if "interval_minutes" in data or ("active" in data and data["active"]):
            base = _aware(m.last_run_at) or _now()
            m.next_run_at = max(_now(), base + timedelta(minutes=m.interval_minutes))
        self.db.commit()
        access.log(self.db, user, m.workspace_id, "updated", "monitor", m.name, m.id)
        return self._out(m, access.role_in(self.db, user, m.workspace_id), self._recent(m.id))

    def delete(self, user, monitor_id: UUID) -> None:
        m = self._get(user, monitor_id, edit=True)
        name, ws = m.name, m.workspace_id
        self.db.delete(m)
        self.db.commit()
        access.log(self.db, user, ws, "deleted", "monitor", name, monitor_id)

    async def run_now(self, user, monitor_id: UUID) -> dict[str, Any]:
        m = self._get(user, monitor_id)
        run = await self._run(m, runner_user=user)
        return {"monitor": self._out(m, access.role_in(self.db, user, m.workspace_id), self._recent(m.id)), "run_id": str(run.id) if run else None}

    # ------------------------------------------------------------------ the schedule
    def _run_as(self, m: Monitor):
        """Runs happen as the monitor's creator while they are still in the workspace, else as one of its admins."""
        candidates = [m.created_by] if m.created_by else []
        candidates += [r.user_id for r in self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == m.workspace_id)
                       .order_by(WorkspaceMember.role, WorkspaceMember.joined_at).all()]
        for uid in candidates:
            role = access.role_in(self.db, SimpleNamespace(id=uid), m.workspace_id)
            row = self.db.get(UserRow, uid)
            if role and row is not None:
                person = SimpleNamespace(id=row.id, email=row.email, username=row.username)
                access.set_current(person, m.workspace_id, role)
                return person
        return None

    def _check_skips(self, collection_id) -> set[str]:
        """A collection made by an API check keeps the check's choice: destructive calls stay out unless it included them."""
        check = self.db.execute(select(ApiCheck).where(ApiCheck.collection_id == collection_id).order_by(ApiCheck.created_at.desc()).limit(1)).scalars().first()
        plan = (check.plan or {}) if check else {}
        if not check or plan.get("include_destructive"):
            return set()
        ids = plan.get("request_ids") or {}
        return {ids[e["key"]] for e in plan.get("endpoints") or [] if e.get("destructive") and e["key"] in ids}

    async def _run(self, m: Monitor, runner_user=None) -> CollectionRun | None:
        from app.schemas.runner import CollectionRunRequest
        from app.services.runner_service import CollectionRunner
        person = runner_user or self._run_as(m)
        m.last_run_at = _now()
        m.next_run_at = _now() + timedelta(minutes=m.interval_minutes)
        self.db.commit()
        previous = m.last_status
        if person is None:
            m.last_status, m.last_error, m.active = "error", "Nobody in the workspace can run it any more.", False
            self.db.commit()
            return None
        if runner_user is not None:
            access.set_current(runner_user, m.workspace_id, access.role_in(self.db, runner_user, m.workspace_id) or "viewer")
        options = CollectionRunRequest(environment_id=m.environment_id) if m.environment_id else CollectionRunRequest(use_no_environment=False)
        skip = self._check_skips(m.collection_id)
        if skip:
            from app.models.request import Request
            keep = [rid for (rid,) in self.db.query(Request.id).filter(Request.collection_id == m.collection_id).order_by(Request.position, Request.created_at).all()
                    if str(rid) not in skip]
            if keep:
                options = options.model_copy(update={"request_ids": keep})
        try:
            summary = await CollectionRunner(self.db).run(person, m.collection_id, options, source="monitor", monitor_id=m.id)
        except Exception as exc:  # empty collection, deleted environment, ...
            self.db.rollback()
            m = self.db.get(Monitor, m.id)
            m.last_status, m.last_error = "error", (str(exc) or type(exc).__name__)[:255]
            self.db.commit()
            await self._notify(m, None, previous, error=m.last_error)
            return None
        m = self.db.get(Monitor, m.id)
        run = self.db.get(CollectionRun, UUID(summary.run_id)) if summary.run_id else None
        ok = summary.failed_requests == 0 and summary.tests_failed == 0 and not summary.stopped_early
        m.last_status, m.last_error = ("pass" if ok else "fail"), None
        self.db.commit()
        if run is not None and not ok and previous != "fail":
            # the first failure gets the AI's explanation (later ones in a row repeat the same story)
            try:
                from app.ai.run_report import explain_run
                run.ai_summary = await explain_run({**summary.model_dump(mode="json", exclude={"results"})}, run.results or [])
                self.db.commit()
            except Exception:
                self.db.rollback()
        await self._notify(m, run, previous)
        return run

    async def _notify(self, m: Monitor, run: CollectionRun | None, previous: str | None, error: str | None = None) -> None:
        status = m.last_status
        changed = previous is not None and previous != status
        failing = status in ("fail", "error")
        if m.notify == "change" and not (changed or (previous is None and failing)):
            return
        if m.notify == "failure" and not (failing or (changed and status == "pass")):
            return
        collection = self.db.get(Collection, m.collection_id)
        cname = collection.name if collection else "collection"
        if status == "pass":
            kind, title = ("monitor_recovered" if previous in ("fail", "error") else "monitor_passed"), f"{m.name}: passing again" if previous in ("fail", "error") else f"{m.name}: all passed"
            body = f"{run.total_requests} requests, {run.tests_passed} tests passed." if run else None
        else:
            kind, title = "monitor_failed", f"{m.name}: failing"
            if error:
                body = error
            elif run is not None:
                summary = (run.ai_summary or {}).get("title")
                body = summary or f"{run.failed_requests} of {run.total_requests} requests failed, {run.tests_failed} tests failed."
            else:
                body = None
        link = f"run:{run.id}" if run else f"monitor:{m.id}"
        members = [r.user_id for r in self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == m.workspace_id).all()]
        for uid in members[:50]:
            self.db.add(Notification(user_id=uid, workspace_id=m.workspace_id, kind=kind, title=title[:200], body=(body or "")[:500] or None, link=link))
        self.db.commit()
        if kind in ("monitor_failed", "monitor_recovered"):  # email only when it breaks or comes back, never "all passed"
            await self._email(m, title, body, members, run)
        if m.webhook_url:
            ws = self.db.get(Workspace, m.workspace_id)
            text = f"{'✅' if status == 'pass' else '❌'} Forge monitor *{m.name}* ({cname}{' · ' + ws.name if ws and not ws.is_personal else ''}): {title.split(': ', 1)[-1]}"
            if body:
                text += f"\n{body}"
            await send_webhook(m.webhook_url, text, {"monitor": m.name, "collection": cname, "status": status, "run_id": str(run.id) if run else None})

    async def _email(self, m: Monitor, title: str, body: str | None, member_ids: list, run: CollectionRun | None) -> None:
        from app.core.config import get_settings
        from app.models.user import User
        from app.services import email_service
        if not email_service.enabled():
            return
        ws = self.db.get(Workspace, m.workspace_id)
        link = get_settings().public_url.rstrip("/") + "/"
        for person in self.db.query(User).filter(User.id.in_(member_ids[:20])).all():
            if person.email:
                await email_service.send_alert(person.email, title, body, None if ws is None or ws.is_personal else ws.name, link)

    async def tick(self) -> dict[str, Any]:
        due = self.db.execute(select(Monitor).where(Monitor.active.is_(True), Monitor.next_run_at <= _now())
                              .order_by(Monitor.next_run_at).limit(MAX_PER_TICK)).scalars().all()
        ran = []
        for m in due:
            try:
                run = await self._run(m)
                ran.append({"monitor": str(m.id), "run": str(run.id) if run else None})
            except Exception:
                logger.exception("Monitor %s failed to run", m.id)
                self.db.rollback()
        return {"due": len(due), "ran": ran}


async def send_webhook(url: str, text: str, extra: dict[str, Any]) -> bool:
    """Slack and Teams read `text`, Discord reads `content`; other endpoints get both plus the details."""
    from app.core.net import SafeTransport
    payload = {"text": text, "content": text[:1900], "forge": extra}
    try:
        async with httpx.AsyncClient(transport=SafeTransport(), timeout=10) as client:
            response = await client.post(url, json=payload)
            return response.status_code < 400
    except Exception:
        logger.info("Monitor webhook failed", exc_info=True)
        return False


class NotificationService:
    def __init__(self, db: Session):
        self.db = db

    def list(self, user, limit: int = 30) -> dict[str, Any]:
        rows = (self.db.query(Notification).filter(Notification.user_id == user.id)
                .order_by(Notification.created_at.desc()).limit(max(1, min(limit, 100))).all())
        unread = self.db.query(Notification).filter(Notification.user_id == user.id, Notification.read_at.is_(None)).count()
        names = {w.id: w.name for w in self.db.query(Workspace).filter(Workspace.id.in_({r.workspace_id for r in rows if r.workspace_id})).all()} if rows else {}
        return {"unread": unread, "items": [{
            "id": str(r.id), "kind": r.kind, "title": r.title, "body": r.body, "link": r.link,
            "workspace_id": str(r.workspace_id) if r.workspace_id else None, "workspace_name": names.get(r.workspace_id),
            "read": r.read_at is not None, "created_at": r.created_at.isoformat()} for r in rows]}

    def mark_read(self, user, notification_id: UUID | None = None) -> None:
        q = self.db.query(Notification).filter(Notification.user_id == user.id, Notification.read_at.is_(None))
        if notification_id:
            q = q.filter(Notification.id == notification_id)
        q.update({Notification.read_at: _now()}, synchronize_session=False)
        self.db.commit()
