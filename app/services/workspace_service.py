"""Team workspaces: create, members and roles, invite links, activity, moving work between workspaces.

Permission checks for rows live in workspace_access; this module manages the workspaces themselves.
"""
from __future__ import annotations

import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.orm import Session

from app.core.exceptions import CollectionNotFoundError, EnvironmentNotFoundError, WorkspaceNotFoundError, WorkspacePermissionError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.environment import Environment
from app.models.folder import Folder
from app.models.mock import MockServer
from app.models.request import Request, RequestExample
from app.models.user import User
from app.models.workspace import Workspace, WorkspaceActivity, WorkspaceInvite, WorkspaceMember
from app.schemas.workspace import (
    ActivityOut, InviteCreate, InviteCreated, InviteOut, InvitePreview, MemberOut, MyInvite, WorkspaceCreate, WorkspaceDetail,
    WorkspaceSummary, WorkspaceUpdate,
)
from app.services import workspace_access as access

INVITE_DAYS = 7
MAX_WORKSPACES = 20  # team workspaces one person can create
MAX_MEMBERS = 50
ACTIVITY_DAYS = 30


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


class WorkspaceService:
    def __init__(self, db: Session):
        self.db = db

    # ---------------------------------------------------------------- lookups
    def _workspace(self, user, workspace_id: UUID) -> tuple[Workspace, WorkspaceMember]:
        ws = self.db.get(Workspace, workspace_id)
        row = access.member(self.db, user.id, workspace_id) if ws is not None else None
        if ws is None or row is None:
            raise WorkspaceNotFoundError("Workspace not found.")
        return ws, row

    def _admin(self, user, workspace_id: UUID) -> tuple[Workspace, WorkspaceMember]:
        ws, row = self._workspace(user, workspace_id)
        if row.role != "admin":
            raise WorkspacePermissionError("Only a workspace admin can do that.")
        return ws, row

    def _team(self, ws: Workspace) -> None:
        if ws.is_personal:
            raise WorkspaceRuleError("Your personal workspace is just for you. Create a team workspace to work with others.")

    def _members(self, workspace_id: UUID) -> list[WorkspaceMember]:
        return self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == workspace_id).order_by(WorkspaceMember.joined_at).all()

    def _names(self, ids) -> dict[UUID, User]:
        ids = {i for i in ids if i}
        return {u.id: u for u in self.db.query(User).filter(User.id.in_(ids)).all()} if ids else {}

    def _summary(self, ws: Workspace, role: str) -> WorkspaceSummary:
        count = self.db.query(func.count(WorkspaceMember.id)).filter(WorkspaceMember.workspace_id == ws.id).scalar() or 0
        return WorkspaceSummary(id=ws.id, name=ws.name, description=ws.description, is_personal=ws.is_personal, role=role,
                                member_count=count, created_at=ws.created_at)

    def _invite_out(self, invite: WorkspaceInvite, names: dict) -> InviteOut:
        by = names.get(invite.invited_by)
        return InviteOut(id=invite.id, email=invite.email, role=invite.role, invited_by=by.username if by else None,
                         created_at=invite.created_at, expires_at=invite.expires_at, expired=_aware(invite.expires_at) < _now())

    # ---------------------------------------------------------------- workspaces
    def list(self, user) -> list[WorkspaceSummary]:
        access.personal_workspace(self.db, user.id)
        rows = (self.db.query(Workspace, WorkspaceMember.role).join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
                .filter(WorkspaceMember.user_id == user.id).all())
        rows.sort(key=lambda r: (not r[0].is_personal, r[0].name.lower()))  # personal first, then by name
        return [self._summary(ws, role) for ws, role in rows]

    def create(self, user, payload: WorkspaceCreate) -> WorkspaceSummary:
        made = self.db.query(func.count(Workspace.id)).filter(Workspace.created_by == user.id, Workspace.is_personal.is_(False)).scalar() or 0
        if made >= MAX_WORKSPACES:
            raise WorkspaceRuleError(f"You can create up to {MAX_WORKSPACES} team workspaces.")
        ws = Workspace(name=payload.name, description=payload.description or None, is_personal=False, created_by=user.id)
        self.db.add(ws)
        self.db.flush()
        self.db.add(WorkspaceMember(workspace_id=ws.id, user_id=user.id, role="admin"))
        self.db.commit()
        access.forget(self.db)
        access.log(self.db, user, ws.id, "created", "workspace", ws.name, ws.id)
        return self._summary(ws, "admin")

    def detail(self, user, workspace_id: UUID) -> WorkspaceDetail:
        ws, me = self._workspace(user, workspace_id)
        members = self._members(ws.id)
        invites = []
        if me.role == "admin":
            invites = (self.db.query(WorkspaceInvite).filter(WorkspaceInvite.workspace_id == ws.id, WorkspaceInvite.accepted_at.is_(None),
                                                             WorkspaceInvite.revoked_at.is_(None), WorkspaceInvite.declined_at.is_(None))
                       .order_by(WorkspaceInvite.created_at.desc()).all())
        names = self._names([m.user_id for m in members] + [i.invited_by for i in invites])
        counts = {
            "collections": self.db.query(func.count(Collection.id)).filter(Collection.workspace_id == ws.id).scalar() or 0,
            "requests": self.db.query(func.count(Request.id)).filter(Request.workspace_id == ws.id).scalar() or 0,
            "environments": self.db.query(func.count(Environment.id)).filter(Environment.workspace_id == ws.id).scalar() or 0,
            "mocks": self.db.query(func.count(MockServer.id)).filter(MockServer.workspace_id == ws.id).scalar() or 0,
        }
        out_members = [
            MemberOut(user_id=m.user_id, username=names[m.user_id].username if m.user_id in names else "Former member",
                      email=names[m.user_id].email if m.user_id in names else "", role=m.role, joined_at=m.joined_at, is_you=m.user_id == user.id)
            for m in members
        ]
        return WorkspaceDetail(**self._summary(ws, me.role).model_dump(), members=out_members,
                               invites=[self._invite_out(i, names) for i in invites], counts=counts)

    def update(self, user, workspace_id: UUID, payload: WorkspaceUpdate) -> WorkspaceSummary:
        ws, me = self._admin(user, workspace_id)
        data = payload.model_dump(exclude_unset=True)
        if data.get("name"):
            ws.name = data["name"]
        if "description" in data:
            ws.description = data["description"] or None
        self.db.commit()
        access.log(self.db, user, ws.id, "updated", "workspace", ws.name, ws.id)
        return self._summary(ws, me.role)

    def delete(self, user, workspace_id: UUID) -> dict[str, int]:
        ws, _ = self._admin(user, workspace_id)
        self._team(ws)
        counts = delete_workspace_contents(self.db, ws.id)
        self.db.query(WorkspaceActivity).filter(WorkspaceActivity.workspace_id == ws.id).delete(synchronize_session=False)
        self.db.query(WorkspaceInvite).filter(WorkspaceInvite.workspace_id == ws.id).delete(synchronize_session=False)
        self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == ws.id).delete(synchronize_session=False)
        self.db.delete(ws)
        self.db.commit()
        access.forget(self.db)
        return counts

    def leave(self, user, workspace_id: UUID) -> None:
        ws, me = self._workspace(user, workspace_id)
        self._team(ws)
        if me.role == "admin" and self._admin_count(ws.id) == 1:
            others = [m for m in self._members(ws.id) if m.user_id != user.id]
            if others:
                raise WorkspaceRuleError("You're the only admin. Make someone else an admin before you leave.")
            raise WorkspaceRuleError("You're the only member. Delete the workspace instead.")
        self.db.delete(me)
        self.db.commit()
        access.forget(self.db)
        access.log(self.db, user, ws.id, "left", "member", getattr(user, "username", "") or "", user.id)

    def _admin_count(self, workspace_id: UUID) -> int:
        return self.db.query(func.count(WorkspaceMember.id)).filter(WorkspaceMember.workspace_id == workspace_id, WorkspaceMember.role == "admin").scalar() or 0

    # ---------------------------------------------------------------- members
    def set_role(self, user, workspace_id: UUID, member_id: UUID, role: str) -> MemberOut:
        ws, _ = self._admin(user, workspace_id)
        self._team(ws)
        row = self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == ws.id, WorkspaceMember.user_id == member_id).first()
        if row is None:
            raise WorkspaceNotFoundError("That person is not in this workspace.")
        if row.role == "admin" and role != "admin" and self._admin_count(ws.id) == 1:
            raise WorkspaceRuleError("A workspace needs at least one admin. Make someone else an admin first.")
        old, row.role = row.role, role
        self.db.commit()
        access.forget(self.db)
        person = self.db.get(User, member_id)
        if old != role:
            access.log(self.db, user, ws.id, "role", "member", person.username if person else "", member_id, f"{old} → {role}")
        return MemberOut(user_id=row.user_id, username=person.username if person else "", email=person.email if person else "",
                         role=row.role, joined_at=row.joined_at, is_you=row.user_id == user.id)

    def remove_member(self, user, workspace_id: UUID, member_id: UUID) -> None:
        if member_id == user.id:
            return self.leave(user, workspace_id)
        ws, _ = self._admin(user, workspace_id)
        self._team(ws)
        row = self.db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == ws.id, WorkspaceMember.user_id == member_id).first()
        if row is None:
            raise WorkspaceNotFoundError("That person is not in this workspace.")
        if row.role == "admin" and self._admin_count(ws.id) == 1:
            raise WorkspaceRuleError("A workspace needs at least one admin.")
        person = self.db.get(User, member_id)
        self.db.delete(row)
        self.db.commit()
        access.forget(self.db)
        access.log(self.db, user, ws.id, "removed", "member", person.username if person else "", member_id)

    # ---------------------------------------------------------------- invites
    def invite(self, user, workspace_id: UUID, payload: InviteCreate) -> InviteCreated:
        ws, _ = self._admin(user, workspace_id)
        self._team(ws)
        email = str(payload.email).strip().lower()
        existing_user = self.db.query(User).filter(func.lower(User.email) == email).first()
        if existing_user is not None and access.member(self.db, existing_user.id, ws.id) is not None:
            raise WorkspaceRuleError(f"{email} is already in this workspace.")
        if len(self._members(ws.id)) >= MAX_MEMBERS:
            raise WorkspaceRuleError(f"A workspace can have up to {MAX_MEMBERS} members.")
        # a new invite to the same email replaces the old one (a fresh link, a fresh 7 days)
        for old in self.db.query(WorkspaceInvite).filter(WorkspaceInvite.workspace_id == ws.id, func.lower(WorkspaceInvite.email) == email,
                                                         WorkspaceInvite.accepted_at.is_(None), WorkspaceInvite.revoked_at.is_(None)).all():
            old.revoked_at = _now()
        token = secrets.token_urlsafe(32)
        invite = WorkspaceInvite(workspace_id=ws.id, email=email, role=payload.role, token_hash=_hash(token), invited_by=user.id,
                                 expires_at=_now() + timedelta(days=INVITE_DAYS))
        self.db.add(invite)
        self.db.commit()
        access.log(self.db, user, ws.id, "invited", "member", email, None, payload.role)
        out = self._invite_out(invite, self._names([user.id]))
        return InviteCreated(**out.model_dump(), token=token)

    def revoke(self, user, workspace_id: UUID, invite_id: UUID) -> None:
        ws, _ = self._admin(user, workspace_id)
        invite = self.db.get(WorkspaceInvite, invite_id)
        if invite is None or invite.workspace_id != ws.id:
            raise WorkspaceNotFoundError("Invite not found.")
        invite.revoked_at = _now()
        self.db.commit()

    def _open_invite(self, invite: WorkspaceInvite | None) -> WorkspaceInvite:
        if invite is None or invite.revoked_at is not None or invite.declined_at is not None:
            raise WorkspaceRuleError("This invite is no longer valid. Ask the workspace admin for a new link.")
        if invite.accepted_at is not None:
            raise WorkspaceRuleError("This invite has already been used.")
        if _aware(invite.expires_at) < _now():
            raise WorkspaceRuleError("This invite has expired. Ask the workspace admin for a new link.")
        return invite

    def _by_token(self, token: str) -> WorkspaceInvite | None:
        return self.db.query(WorkspaceInvite).filter(WorkspaceInvite.token_hash == _hash(token.strip())).first()

    def preview(self, user, token: str) -> InvitePreview:
        invite = self._open_invite(self._by_token(token))
        ws = self.db.get(Workspace, invite.workspace_id)
        by = self.db.get(User, invite.invited_by) if invite.invited_by else None
        return InvitePreview(workspace_name=ws.name if ws else "", role=invite.role, invited_by=by.username if by else None,
                             email=invite.email, email_matches=invite.email.lower() == str(user.email).lower(),
                             already_member=access.member(self.db, user.id, invite.workspace_id) is not None)

    def accept_token(self, user, token: str) -> WorkspaceSummary:
        return self._accept(user, self._open_invite(self._by_token(token)))

    def accept_id(self, user, invite_id: UUID) -> WorkspaceSummary:
        invite = self.db.get(WorkspaceInvite, invite_id)
        if invite is None or invite.email.lower() != str(user.email).lower():
            raise WorkspaceNotFoundError("Invite not found.")
        return self._accept(user, self._open_invite(invite))

    def _accept(self, user, invite: WorkspaceInvite) -> WorkspaceSummary:
        if invite.email.lower() != str(user.email).lower():
            raise WorkspaceRuleError(f"This invite is for {invite.email}. You're signed in as {user.email}: sign in with that email to join.")
        ws = self.db.get(Workspace, invite.workspace_id)
        if ws is None:
            raise WorkspaceNotFoundError("Workspace not found.")
        row = access.member(self.db, user.id, ws.id)
        if row is None:
            row = WorkspaceMember(workspace_id=ws.id, user_id=user.id, role=invite.role)
            self.db.add(row)
        invite.accepted_at = _now()
        self.db.commit()
        access.forget(self.db)
        access.log(self.db, user, ws.id, "joined", "member", getattr(user, "username", "") or "", user.id, invite.role)
        return self._summary(ws, row.role)

    def decline(self, user, invite_id: UUID) -> None:
        invite = self.db.get(WorkspaceInvite, invite_id)
        if invite is None or invite.email.lower() != str(user.email).lower():
            raise WorkspaceNotFoundError("Invite not found.")
        invite.declined_at = _now()
        self.db.commit()

    def my_invites(self, user) -> list[MyInvite]:
        rows = (self.db.query(WorkspaceInvite).filter(func.lower(WorkspaceInvite.email) == str(user.email).lower(),
                                                      WorkspaceInvite.accepted_at.is_(None), WorkspaceInvite.revoked_at.is_(None),
                                                      WorkspaceInvite.declined_at.is_(None)).all())
        rows = [r for r in rows if _aware(r.expires_at) >= _now() and access.member(self.db, user.id, r.workspace_id) is None]
        names = self._names([r.invited_by for r in rows])
        out = []
        for r in rows:
            ws = self.db.get(Workspace, r.workspace_id)
            if ws is not None:
                by = names.get(r.invited_by)
                out.append(MyInvite(id=r.id, workspace_id=ws.id, workspace_name=ws.name, role=r.role, invited_by=by.username if by else None,
                                    created_at=r.created_at, expires_at=r.expires_at))
        return out

    # ---------------------------------------------------------------- activity
    def activity(self, user, workspace_id: UUID, limit: int = 100, target_id: str | None = None) -> list[ActivityOut]:
        ws, _ = self._workspace(user, workspace_id)
        q = self.db.query(WorkspaceActivity).filter(WorkspaceActivity.workspace_id == ws.id,
                                                    WorkspaceActivity.created_at >= _now() - timedelta(days=ACTIVITY_DAYS))
        if target_id:
            q = q.filter(WorkspaceActivity.target_id == target_id)
        rows = q.order_by(WorkspaceActivity.created_at.desc()).limit(max(1, min(limit, 200))).all()
        names = self._names([r.user_id for r in rows])
        return [ActivityOut(id=r.id, user_id=r.user_id, username=names[r.user_id].username if r.user_id in names else None,
                            action=r.action, target_type=r.target_type, target_id=r.target_id, target_name=r.target_name,
                            detail=r.detail, created_at=r.created_at) for r in rows]

    # ---------------------------------------------------------------- moving work
    def move_collection(self, user, collection_id: UUID, target_id: UUID, mode: str = "move") -> dict[str, Any]:
        collection = self.db.get(Collection, collection_id)
        if mode == "copy":
            access.check_read(self.db, user, collection, CollectionNotFoundError("Collection not found."))
        else:
            access.check_edit(self.db, user, collection, CollectionNotFoundError("Collection not found."))
        target, _ = self._workspace(user, target_id)
        access.check_can_create(self.db, user, target.id)
        source_ws = collection.workspace_id
        if source_ws == target.id and mode == "move":
            return {"collection_id": str(collection.id), "workspace_id": str(target.id), "name": collection.name}
        if mode == "copy":
            from app.services.import_export_service import ImportExportService
            import json
            exporter = ImportExportService(self.db)
            document = exporter.export_postman(user, collection.id)
            previous = (getattr(user, "_workspace_id", None), getattr(user, "_workspace_role", None))
            access.set_current(user, target.id, access.role_in(self.db, user, target.id) or "editor")
            try:
                importer = ImportExportService(self.db)
                importer.quiet = True  # the copy is logged once, as "copied", below
                summary = importer.import_postman(user, json.dumps(document), collection_name=collection.name)
            finally:
                if previous[0] is not None:
                    access.set_current(user, previous[0], previous[1] or "admin")
                else:
                    user._workspace_id = None
                    user._workspace_role = None
            copy = self.db.get(Collection, UUID(str(summary.collection_id)))
            copy_name = copy.name if copy is not None else collection.name
            access.log(self.db, user, target.id, "copied", "collection", copy_name, summary.collection_id,
                       f"from {self._ws_name(source_ws)}")
            return {"collection_id": summary.collection_id, "workspace_id": str(target.id), "name": copy_name}
        name = self._free_name(Collection, target.id, collection.name)
        collection.name, collection.workspace_id = name, target.id
        access.touched(user, collection)
        for model in (Folder, Request, MockServer):
            self.db.query(model).filter(model.collection_id == collection.id).update({model.workspace_id: target.id}, synchronize_session=False)
        request_ids = [r for (r,) in self.db.query(Request.id).filter(Request.collection_id == collection.id).all()]
        if request_ids:
            self.db.query(RequestExample).filter(RequestExample.request_id.in_(request_ids)).update({RequestExample.workspace_id: target.id}, synchronize_session=False)
        self.db.commit()
        access.log(self.db, user, source_ws, "moved", "collection", name, collection.id, f"to {target.name}")
        access.log(self.db, user, target.id, "moved", "collection", name, collection.id, f"from {self._ws_name(source_ws)}")
        return {"collection_id": str(collection.id), "workspace_id": str(target.id), "name": name}

    def move_environment(self, user, environment_id: UUID, target_id: UUID, mode: str = "move") -> dict[str, Any]:
        env = self.db.get(Environment, environment_id)
        check = access.check_read if mode == "copy" else access.check_edit
        check(self.db, user, env, EnvironmentNotFoundError("Environment not found."))
        target, _ = self._workspace(user, target_id)
        access.check_can_create(self.db, user, target.id)
        source_ws = env.workspace_id
        name = self._free_name(Environment, target.id, env.name, limit=100)
        if mode == "copy":
            values = env.variables or {}
            if not access.can_edit(self.db, user, env):  # a viewer's copy leaves secret values out
                values = {k: ({**v, "value": ""} if isinstance(v, dict) and v.get("secret") else v) for k, v in values.items()}
            copy = Environment(user_id=user.id, workspace_id=target.id, name=name, description=env.description, variables=values, is_active=False)
            self.db.add(copy)
            self.db.commit()
            access.log(self.db, user, target.id, "copied", "environment", name, copy.id, f"from {self._ws_name(source_ws)}")
            return {"environment_id": str(copy.id), "workspace_id": str(target.id), "name": name}
        self.db.query(WorkspaceMember).filter(WorkspaceMember.active_environment_id == env.id).update(
            {WorkspaceMember.active_environment_id: None}, synchronize_session=False)
        env.name, env.workspace_id, env.is_active = name, target.id, False
        self.db.commit()
        access.forget(self.db)
        access.log(self.db, user, source_ws, "moved", "environment", name, env.id, f"to {target.name}")
        access.log(self.db, user, target.id, "moved", "environment", name, env.id, f"from {self._ws_name(source_ws)}")
        return {"environment_id": str(env.id), "workspace_id": str(target.id), "name": name}

    def _ws_name(self, workspace_id) -> str:
        ws = self.db.get(Workspace, workspace_id) if workspace_id else None
        return ws.name if ws else "another workspace"

    def _free_name(self, model, workspace_id: UUID, name: str, limit: int = 120) -> str:
        candidate, n = name, 2
        while self.db.query(model).filter(model.workspace_id == workspace_id, model.name == candidate).first():
            candidate, n = f"{name[: limit - 4]} {n}", n + 1
        return candidate


# ---------------------------------------------------------------- shared helpers

def delete_workspace_contents(db: Session, workspace_id: UUID) -> dict[str, int]:
    """Everything in a workspace: requests (with their headers, params, auth, examples), folders, collections, mocks, environments."""
    requests = db.query(Request).filter(Request.workspace_id == workspace_id).all()
    for request in requests:
        db.delete(request)
    db.flush()
    db.query(RequestExample).filter(RequestExample.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(MockServer).filter(MockServer.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(Folder).filter(Folder.workspace_id == workspace_id).update({Folder.parent_id: None}, synchronize_session=False)
    db.query(Folder).filter(Folder.workspace_id == workspace_id).delete(synchronize_session=False)
    collections = db.query(Collection).filter(Collection.workspace_id == workspace_id).delete(synchronize_session=False)
    db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == workspace_id).update({WorkspaceMember.active_environment_id: None}, synchronize_session=False)
    environments = db.query(Environment).filter(Environment.workspace_id == workspace_id).delete(synchronize_session=False)
    return {"requests": len(requests), "collections": collections, "environments": environments}


def hand_over_before_account_delete(db: Session, user_id: UUID) -> None:
    """Someone deleting their account must not take the team's work with them.

    In each team workspace with other members, what they created is handed to an admin (made one if needed);
    a team workspace with no one else in it is deleted. Their personal workspace goes with the account.
    """
    for row in db.query(WorkspaceMember).filter(WorkspaceMember.user_id == user_id).all():
        ws = db.get(Workspace, row.workspace_id)
        if ws is None:
            continue
        others = (db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == ws.id, WorkspaceMember.user_id != user_id)
                  .order_by(WorkspaceMember.joined_at).all())
        if ws.is_personal or not others:
            delete_workspace_contents(db, ws.id)
            db.query(WorkspaceActivity).filter(WorkspaceActivity.workspace_id == ws.id).delete(synchronize_session=False)
            db.query(WorkspaceInvite).filter(WorkspaceInvite.workspace_id == ws.id).delete(synchronize_session=False)
            db.query(WorkspaceMember).filter(WorkspaceMember.workspace_id == ws.id).delete(synchronize_session=False)
            db.delete(ws)
            continue
        heir = next((m for m in others if m.role == "admin"), None)
        if heir is None:
            heir = others[0]
            heir.role = "admin"
        for model in (Collection, Folder, Request, RequestExample, Environment, MockServer):
            db.query(model).filter(model.workspace_id == ws.id, model.user_id == user_id).update({model.user_id: heir.user_id}, synchronize_session=False)
        if ws.created_by == user_id:
            ws.created_by = heir.user_id
        db.delete(row)
    db.flush()
    access.forget(db)
