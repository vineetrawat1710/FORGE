"""Saved collection runs: every run (manual, AI, monitor, API check) is kept for the workspace, so the whole
team sees results and can open old reports. The newest KEEP_PER_WORKSPACE are kept."""
from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import WorkspaceNotFoundError
from app.models.run import CollectionRun
from app.models.user import User as UserRow
from app.services import workspace_access as access

KEEP_PER_WORKSPACE = 300


class RunNotFoundError(WorkspaceNotFoundError):
    pass


def _uuid(value):
    if value is None or isinstance(value, UUID):
        return value
    try:
        return UUID(str(value))
    except ValueError:
        return None


def save_run(db: Session, user, summary: dict[str, Any], results: list[dict[str, Any]], *, source: str = "manual",
             workspace_id: UUID | None = None, monitor_id: UUID | None = None, folder_name: str | None = None) -> CollectionRun:
    run = CollectionRun(
        workspace_id=workspace_id or access.current_workspace_id(db, user),
        collection_id=_uuid(summary.get("collection_id")),
        collection_name=str(summary.get("collection_name") or "Collection")[:120],
        folder_name=folder_name[:120] if folder_name else None,
        user_id=getattr(user, "id", None),
        source=source,
        monitor_id=monitor_id,
        environment=(summary.get("environment") or None) and str(summary["environment"])[:100],
        iterations=int(summary.get("iterations") or 1),
        total_requests=int(summary.get("total_requests") or 0),
        failed_requests=int(summary.get("failed_requests") or 0),
        tests_passed=int(summary.get("tests_passed") or 0),
        tests_failed=int(summary.get("tests_failed") or 0),
        duration_ms=float(summary.get("duration_ms") or 0),
        stopped_early=(summary.get("stopped_early") or None) and str(summary["stopped_early"])[:255],
        results=results[:1000],
    )
    db.add(run)
    db.commit()
    _prune(db, run.workspace_id)
    return run


def _prune(db: Session, workspace_id) -> None:
    old = db.execute(select(CollectionRun.id).where(CollectionRun.workspace_id == workspace_id)
                     .order_by(CollectionRun.created_at.desc()).offset(KEEP_PER_WORKSPACE)).scalars().all()
    if old:
        db.query(CollectionRun).filter(CollectionRun.id.in_(old)).delete(synchronize_session=False)
        db.commit()


def passed(run: CollectionRun) -> bool:
    return run.failed_requests == 0 and run.tests_failed == 0 and not run.stopped_early


def to_summary(db: Session, run: CollectionRun, names: dict | None = None) -> dict[str, Any]:
    if names is None:
        names = {u.id: u.username for u in db.query(UserRow).filter(UserRow.id == run.user_id).all()} if run.user_id else {}
    return {
        "id": str(run.id), "collection_id": str(run.collection_id) if run.collection_id else None,
        "collection_name": run.collection_name, "folder_name": run.folder_name, "source": run.source,
        "monitor_id": str(run.monitor_id) if run.monitor_id else None, "environment": run.environment,
        "iterations": run.iterations, "total_requests": run.total_requests, "failed_requests": run.failed_requests,
        "tests_passed": run.tests_passed, "tests_failed": run.tests_failed, "duration_ms": run.duration_ms,
        "stopped_early": run.stopped_early, "passed": passed(run),
        "run_by": names.get(run.user_id) if run.user_id else None,
        "created_at": run.created_at.isoformat() if run.created_at else None,
        "has_ai_summary": bool(run.ai_summary),
    }


class RunHistoryService:
    def __init__(self, db: Session):
        self.db = db

    def list(self, user, *, collection_id: UUID | None = None, monitor_id: UUID | None = None, limit: int = 30) -> list[dict[str, Any]]:
        ws = access.current_workspace_id(self.db, user)
        q = select(CollectionRun).where(CollectionRun.workspace_id == ws)
        if collection_id:
            q = q.where(CollectionRun.collection_id == collection_id)
        if monitor_id:
            q = q.where(CollectionRun.monitor_id == monitor_id)
        runs = self.db.execute(q.order_by(CollectionRun.created_at.desc()).limit(max(1, min(limit, 100)))).scalars().all()
        ids = {r.user_id for r in runs if r.user_id}
        names = {u.id: u.username for u in self.db.query(UserRow).filter(UserRow.id.in_(ids)).all()} if ids else {}
        return [to_summary(self.db, r, names) for r in runs]

    def get_row(self, user, run_id: UUID) -> CollectionRun:
        run = self.db.get(CollectionRun, run_id)
        if run is None or access.role_in(self.db, user, run.workspace_id) is None:
            raise RunNotFoundError("Run not found.")
        return run

    def get(self, user, run_id: UUID) -> dict[str, Any]:
        run = self.get_row(user, run_id)
        return {**to_summary(self.db, run), "results": run.results or [], "ai_summary": run.ai_summary}

    def delete(self, user, run_id: UUID) -> None:
        run = self.get_row(user, run_id)
        if access.role_in(self.db, user, run.workspace_id) == "viewer":
            from app.core.exceptions import WorkspacePermissionError
            raise WorkspacePermissionError(access.VIEWER_MESSAGE)
        self.db.delete(run)
        self.db.commit()
