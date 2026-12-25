"""Sidebar actions on collections and folders: duplicate (a full copy), pin to top (per person) and the overview.

A duplicate copies everything a collection holds: folders (nested), requests with their headers, params, auth,
scripts and saved examples, plus the collection's auth, variables, scripts, overview and tags. It does not copy
what belongs to the original's life: published docs, monitors, run history, fork links.
"""
from __future__ import annotations

import copy
from typing import Any
from uuid import UUID

from sqlalchemy import inspect as sa_inspect
from sqlalchemy.orm import Session

from app.core.exceptions import CollectionNotFoundError, FolderNotFoundError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.folder import Folder
from app.models.request import Request
from app.models.run import CollectionPin, CollectionRun, Monitor
from app.models.user import User as UserRow
from app.services import workspace_access as access

_SKIP = {"id", "created_at", "updated_at"}
MAX_COPY_REQUESTS = 2000


def _clone(row, **overrides):
    """A new row of the same model with the same column values (JSON values deep-copied), minus id and timestamps."""
    cls = type(row)
    data = {a.key: copy.deepcopy(getattr(row, a.key)) for a in sa_inspect(cls).mapper.column_attrs if a.key not in _SKIP}
    data.update(overrides)
    return cls(**data)


def _free_name(db: Session, workspace_id, name: str, limit: int = 120) -> str:
    base = f"{name[: limit - 5]} copy"
    candidate, n = base, 2
    while db.query(Collection.id).filter(Collection.workspace_id == workspace_id, Collection.name == candidate).first():
        candidate, n = f"{base[: limit - 4]} {n}", n + 1
    return candidate


def _copy_name(name: str, limit: int = 120) -> str:
    return f"{name[: limit - 5]} copy"


class CollectionTools:
    def __init__(self, db: Session):
        self.db = db

    def _collection(self, user, collection_id: UUID, edit: bool = False) -> Collection:
        collection = self.db.get(Collection, collection_id)
        not_found = CollectionNotFoundError("Collection not found.")
        return access.check_edit(self.db, user, collection, not_found) if edit else access.check_read(self.db, user, collection, not_found)

    # ------------------------------------------------------------------ copying
    def _copy_requests(self, user, requests: list[Request], collection_id: UUID, folder_map: dict[UUID, UUID], workspace_id) -> dict[UUID, UUID]:
        mapping: dict[UUID, UUID] = {}
        for r in requests:
            new = _clone(r, collection_id=collection_id, folder_id=folder_map.get(r.folder_id) if r.folder_id else None,
                         workspace_id=workspace_id, user_id=user.id, updated_by=user.id, is_favorite=False)
            self.db.add(new)
            self.db.flush()
            for h in r.headers:
                self.db.add(_clone(h, request_id=new.id))
            for q in r.query_parameters:
                self.db.add(_clone(q, request_id=new.id))
            if r.authorization is not None:
                self.db.add(_clone(r.authorization, request_id=new.id))
            for e in r.examples:
                self.db.add(_clone(e, request_id=new.id, workspace_id=workspace_id, user_id=user.id))
            mapping[r.id] = new.id
        return mapping

    def _copy_folders(self, user, folders: list[Folder], collection_id: UUID, root_parent: UUID | None, roots: set[UUID], workspace_id,
                      rename_roots: bool = False) -> dict[UUID, UUID]:
        """Copies folders parents-first; folders in `roots` go under `root_parent`."""
        ids = {f.id for f in folders}
        mapping: dict[UUID, UUID] = {}
        pending = list(folders)
        while pending:
            progressed = False
            for f in list(pending):
                is_root = f.id in roots or f.parent_id not in ids
                if not is_root and f.parent_id not in mapping:
                    continue
                parent = root_parent if is_root else mapping[f.parent_id]
                new = _clone(f, collection_id=collection_id, parent_id=parent, workspace_id=workspace_id, user_id=user.id,
                             name=_copy_name(f.name) if (is_root and rename_roots) else f.name)
                if hasattr(new, "updated_by"):
                    new.updated_by = user.id
                self.db.add(new)
                self.db.flush()
                mapping[f.id] = new.id
                pending.remove(f)
                progressed = True
            if not progressed:  # a broken parent chain: put what's left at the top
                for f in pending:
                    roots.add(f.id)
        return mapping

    def copy_collection(self, user, source: Collection, workspace_id, name: str) -> tuple[Collection, dict[UUID, UUID], dict[UUID, UUID]]:
        """A full copy of `source` in `workspace_id` (not committed). Returns it with folder and request id maps (original → copy)."""
        requests = self.db.query(Request).filter(Request.collection_id == source.id).all()
        if len(requests) > MAX_COPY_REQUESTS:
            raise WorkspaceRuleError(f"This collection is too big to copy here ({len(requests)} requests).")
        dup = _clone(source, name=name, workspace_id=workspace_id, user_id=user.id, updated_by=user.id, is_favorite=False, docs_public_id=None,
                     forked_from_id=None, fork_base=None, forked_at=None)
        self.db.add(dup)
        self.db.flush()
        for tag in source.tags:
            self.db.add(_clone(tag, collection_id=dup.id))
        folders = self.db.query(Folder).filter(Folder.collection_id == source.id).all()
        folder_map = self._copy_folders(user, folders, dup.id, None, {f.id for f in folders if f.parent_id is None}, workspace_id)
        request_map = self._copy_requests(user, requests, dup.id, folder_map, workspace_id)
        return dup, folder_map, request_map

    def duplicate_collection(self, user, collection_id: UUID) -> dict[str, Any]:
        source = self._collection(user, collection_id)
        access.check_can_create(self.db, user, source.workspace_id)
        name = _free_name(self.db, source.workspace_id, source.name)
        dup, folder_map, request_map = self.copy_collection(user, source, source.workspace_id, name)
        self.db.commit()
        access.log(self.db, user, source.workspace_id, "duplicated", "collection", name, dup.id, f"from {source.name}")
        return {"collection_id": str(dup.id), "name": name, "requests": len(request_map), "folders": len(folder_map)}

    def duplicate_folder(self, user, folder_id: UUID) -> dict[str, Any]:
        folder = self.db.get(Folder, folder_id)
        collection = self.db.get(Collection, folder.collection_id) if folder else None
        if folder is None or collection is None:
            raise FolderNotFoundError("Folder not found.")
        access.check_edit(self.db, user, collection, FolderNotFoundError("Folder not found."))
        everything = self.db.query(Folder).filter(Folder.collection_id == collection.id).all()
        children: dict[UUID | None, list[Folder]] = {}
        for f in everything:
            children.setdefault(f.parent_id, []).append(f)
        subtree, stack = [], [folder]
        while stack:  # the folder and everything inside it
            node = stack.pop()
            subtree.append(node)
            stack.extend(children.get(node.id, []))
        ids = [f.id for f in subtree]
        requests = self.db.query(Request).filter(Request.folder_id.in_(ids)).all()
        if len(requests) > MAX_COPY_REQUESTS:
            raise WorkspaceRuleError(f"This folder is too big to duplicate ({len(requests)} requests).")
        mapping = self._copy_folders(user, subtree, collection.id, folder.parent_id, {folder.id}, collection.workspace_id, rename_roots=True)
        # place the copy right after the original
        new_root = self.db.get(Folder, mapping[folder.id])
        if folder.position is not None:
            for sibling in children.get(folder.parent_id, []):
                if sibling.position is not None and sibling.position > folder.position:
                    sibling.position += 1
            new_root.position = folder.position + 1
        count = len(self._copy_requests(user, requests, collection.id, mapping, collection.workspace_id))
        access.touched(user, collection)
        self.db.commit()
        access.log(self.db, user, collection.workspace_id, "duplicated", "folder", new_root.name, new_root.id, f"in {collection.name}")
        return {"folder_id": str(new_root.id), "name": new_root.name, "requests": count, "folders": len(mapping)}

    # ------------------------------------------------------------------ pins (each person's own)
    def pins(self, user) -> list[str]:
        rows = self.db.query(CollectionPin).filter(CollectionPin.user_id == user.id).order_by(CollectionPin.created_at).all()
        return [str(r.collection_id) for r in rows]

    def pin(self, user, collection_id: UUID, on: bool) -> list[str]:
        collection = self._collection(user, collection_id)
        row = self.db.query(CollectionPin).filter(CollectionPin.user_id == user.id, CollectionPin.collection_id == collection.id).first()
        if on and row is None:
            self.db.add(CollectionPin(user_id=user.id, collection_id=collection.id))
        elif not on and row is not None:
            self.db.delete(row)
        self.db.commit()
        return self.pins(user)

    # ------------------------------------------------------------------ overview
    def overview(self, user, collection_id: UUID) -> dict[str, Any]:
        from app.services.run_history import to_summary
        c = self._collection(user, collection_id)
        requests = self.db.query(Request.method).filter(Request.collection_id == c.id).all()
        methods: dict[str, int] = {}
        for (m,) in requests:
            methods[m] = methods.get(m, 0) + 1
        folders = self.db.query(Folder.id).filter(Folder.collection_id == c.id).count()
        described = self.db.query(Request.id).filter(Request.collection_id == c.id, Request.description.isnot(None), Request.description != "").count()
        runs = self.db.query(CollectionRun).filter(CollectionRun.collection_id == c.id).order_by(CollectionRun.created_at.desc()).limit(10).all()
        monitors = self.db.query(Monitor).filter(Monitor.collection_id == c.id).order_by(Monitor.created_at).all()
        user_ids = {i for i in [c.user_id, c.updated_by, *[r.user_id for r in runs]] if i}
        names = {u.id: u.username for u in self.db.query(UserRow).filter(UserRow.id.in_(user_ids)).all()} if user_ids else {}
        pinned = self.db.query(CollectionPin.id).filter(CollectionPin.user_id == user.id, CollectionPin.collection_id == c.id).first() is not None
        return {
            "id": str(c.id), "name": c.name, "description": c.description, "overview": c.overview,
            "created_at": c.created_at.isoformat() if c.created_at else None, "created_by": names.get(c.user_id),
            "updated_at": c.updated_at.isoformat() if c.updated_at else None, "updated_by": names.get(c.updated_by) if c.updated_by else None,
            "requests": len(requests), "folders": folders, "described": described, "methods": methods,
            "auth": (c.auth or {}).get("type") if isinstance(c.auth, dict) else None,
            "variables": len([v for v in (c.variables or []) if isinstance(v, dict) and v.get("key")]),
            "has_scripts": bool((c.pre_request_script or "").strip() or (c.test_script or "").strip()),
            "docs_public_id": c.docs_public_id,
            "runs": [to_summary(self.db, r, names) for r in runs],
            "monitors": [{"id": str(m.id), "name": m.name, "interval_minutes": m.interval_minutes, "active": m.active,
                          "last_status": m.last_status, "last_run_at": m.last_run_at.isoformat() if m.last_run_at else None} for m in monitors],
            "pinned": pinned, "can_edit": access.can_edit(self.db, user, c),
            "forked_from": self._origin(user, c),
            "forks": sum(1 for f in self.db.query(Collection).filter(Collection.forked_from_id == c.id).all() if access.can_read(self.db, user, f)),
        }

    def _origin(self, user, c: Collection) -> dict[str, Any] | None:
        if not c.forked_from_id and not c.fork_base:
            return None
        original = self.db.get(Collection, c.forked_from_id) if c.forked_from_id else None
        if original is None or not access.can_read(self.db, user, original):
            return {"id": None, "name": None, "available": False}
        from app.models.workspace import Workspace
        ws = self.db.get(Workspace, original.workspace_id) if original.workspace_id else None
        return {"id": str(original.id), "name": original.name, "workspace": ws.name if ws else None, "available": True}
