"""Who can see and change what: one place for every workspace permission check.

A row (collection, folder, request, example, environment, mock) belongs to a workspace. Any member can read it,
send it and run it; admins and editors can change it. Rows without a workspace (made before workspaces existed)
belong to their creator only.

The current workspace comes from the X-Workspace-Id header (see app.dependencies). Code that runs without it
(tests, background jobs) uses the user's personal workspace.
"""
from __future__ import annotations

from typing import Any
from uuid import UUID

from sqlalchemy import and_, or_
from sqlalchemy.orm import Session

from app.core.exceptions import WorkspacePermissionError
from app.models.workspace import Workspace, WorkspaceActivity, WorkspaceMember

ROLES = ("admin", "editor", "viewer")
EDIT_ROLES = frozenset({"admin", "editor"})
VIEWER_MESSAGE = "You're a viewer in this workspace, so you can't change it. Ask an admin for edit access."


def as_user(user_or_id: Any) -> Any:
    """A user object from a user or a bare id (a bare id works in the user's personal workspace)."""
    if hasattr(user_or_id, "id"):
        return user_or_id
    from types import SimpleNamespace
    return SimpleNamespace(id=user_or_id)


def _cache(db: Session) -> dict:
    return db.info.setdefault("workspace_access", {})


def personal_workspace(db: Session, user_id: UUID) -> Workspace:
    """The user's personal workspace, made on first use (new accounts, and code paths without a header)."""
    cache = _cache(db)
    key = ("personal", user_id)
    if key in cache:
        return cache[key]
    ws = db.query(Workspace).filter(Workspace.is_personal.is_(True), Workspace.created_by == user_id).first()
    if ws is None:
        ws = Workspace(name="Personal workspace", is_personal=True, created_by=user_id)
        db.add(ws)
        db.flush()
        db.add(WorkspaceMember(workspace_id=ws.id, user_id=user_id, role="admin"))
        db.commit()
    cache[key] = ws
    return ws


def member(db: Session, user_id: UUID, workspace_id: UUID | None) -> WorkspaceMember | None:
    if workspace_id is None:
        return None
    cache = _cache(db)
    key = ("member", user_id, workspace_id)
    if key not in cache:
        cache[key] = db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == workspace_id, WorkspaceMember.user_id == user_id).first()
    return cache[key]


def forget(db: Session) -> None:
    """Drop cached memberships (after a role change, a removal, ...)."""
    db.info.pop("workspace_access", None)


def role_in(db: Session, user: Any, workspace_id: UUID | None) -> str | None:
    row = member(db, user.id, workspace_id)
    return row.role if row is not None else None


def set_current(user: Any, workspace_id: UUID, role: str) -> None:
    """Remember the request's workspace on the user object (a private attribute on UserResponse)."""
    try:
        user._workspace_id = workspace_id
        user._workspace_role = role
    except (AttributeError, ValueError):  # pragma: no cover - an object that refuses attributes
        pass


def current_workspace_id(db: Session, user: Any) -> UUID:
    ws = getattr(user, "_workspace_id", None)
    if ws is not None:
        return ws
    return personal_workspace(db, user.id).id


def current_role(db: Session, user: Any) -> str:
    role = getattr(user, "_workspace_role", None)
    if role:
        return role
    return role_in(db, user, current_workspace_id(db, user)) or "admin"


def workspace(db: Session, workspace_id: UUID) -> Workspace | None:
    cache = _cache(db)
    key = ("ws", workspace_id)
    if key not in cache:
        cache[key] = db.get(Workspace, workspace_id)
    return cache[key]


def is_personal(db: Session, workspace_id: UUID | None) -> bool:
    ws = workspace(db, workspace_id) if workspace_id else None
    return bool(ws and ws.is_personal)


# ---------------------------------------------------------------- rows

def can_read(db: Session, user: Any, obj: Any) -> bool:
    if obj is None:
        return False
    ws = getattr(obj, "workspace_id", None)
    if ws is None:
        return getattr(obj, "user_id", None) == user.id
    return member(db, user.id, ws) is not None


def can_edit(db: Session, user: Any, obj: Any) -> bool:
    if obj is None:
        return False
    ws = getattr(obj, "workspace_id", None)
    if ws is None:
        return getattr(obj, "user_id", None) == user.id
    return role_in(db, user, ws) in EDIT_ROLES


def check_read(db: Session, user: Any, obj: Any, not_found: Exception) -> Any:
    """The row, if this user may see it; otherwise `not_found` (never says it exists)."""
    if not can_read(db, user, obj):
        raise not_found
    return obj


def check_edit(db: Session, user: Any, obj: Any, not_found: Exception) -> Any:
    """The row, if this user may change it. Unseen rows -> not_found; a viewer -> WorkspacePermissionError."""
    check_read(db, user, obj, not_found)
    if not can_edit(db, user, obj):
        raise WorkspacePermissionError(VIEWER_MESSAGE)
    return obj


def check_can_create(db: Session, user: Any, workspace_id: UUID | None = None) -> UUID:
    """The workspace new rows go into (the current one unless given), if this user may add to it."""
    ws = workspace_id or current_workspace_id(db, user)
    if role_in(db, user, ws) not in EDIT_ROLES:
        if role_in(db, user, ws) is None:
            from app.core.exceptions import WorkspaceNotFoundError
            raise WorkspaceNotFoundError("Workspace not found.")
        raise WorkspacePermissionError(VIEWER_MESSAGE)
    return ws


def in_current(db: Session, user: Any, model: Any):
    """SQLAlchemy filter: rows of `model` in the current workspace (plus the user's own old rows in their personal one)."""
    ws = current_workspace_id(db, user)
    clause = model.workspace_id == ws
    if is_personal(db, ws) and hasattr(model, "user_id"):
        clause = or_(clause, and_(model.workspace_id.is_(None), model.user_id == user.id))
    return clause


def touched(user: Any, obj: Any) -> None:
    """Record who last changed a row that keeps it."""
    if hasattr(obj, "updated_by"):
        obj.updated_by = user.id


# ---------------------------------------------------------------- activity

def log(db: Session, user: Any, workspace_id: UUID | None, action: str, target_type: str, target_name: str,
        target_id: Any = None, detail: str | None = None, commit: bool = True) -> None:
    """Add a line to a team workspace's activity feed (personal workspaces keep none)."""
    if workspace_id is None or is_personal(db, workspace_id):
        return
    if action == "updated" and target_id:  # autosave: one line per person and item every 10 minutes
        from datetime import datetime, timedelta, timezone
        since = datetime.now(timezone.utc) - timedelta(minutes=10)
        recent = db.query(WorkspaceActivity).filter(
            WorkspaceActivity.workspace_id == workspace_id, WorkspaceActivity.user_id == getattr(user, "id", None),
            WorkspaceActivity.target_id == str(target_id), WorkspaceActivity.action == "updated", WorkspaceActivity.created_at >= since,
        ).first()
        if recent is not None:
            recent.created_at = datetime.now(timezone.utc)
            recent.target_name = (target_name or "")[:160]
            if commit:
                db.commit()
            return
    db.add(WorkspaceActivity(
        workspace_id=workspace_id, user_id=getattr(user, "id", None), action=action[:20], target_type=target_type[:20],
        target_id=str(target_id) if target_id else None, target_name=(target_name or "")[:160], detail=(detail or None) and detail[:255],
    ))
    if commit:
        db.commit()
