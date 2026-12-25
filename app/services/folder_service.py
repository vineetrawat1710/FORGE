"""Folders inside collections: create, rename, settings, move, delete; and the chain a request inherits from."""
from __future__ import annotations

from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import CollectionAccessDeniedError, CollectionNotFoundError, FolderNotFoundError, FolderRuleError
from app.models.collection import Collection
from app.models.folder import Folder
from app.models.request import AuthorizationType, Request
from app.schemas.folder import MAX_DEPTH, FolderCreate, FolderResponse, FolderUpdate
from app.services import workspace_access as access


class FolderService:
    def __init__(self, db: Session):
        self.db = db

    # ---------------------------------------------------------------- lookups
    def _collection(self, user, collection_id: UUID, edit: bool = True) -> Collection:
        """A collection in one of the user's workspaces (editable unless edit=False)."""
        check = access.check_edit if edit else access.check_read
        return check(self.db, user, self.db.get(Collection, collection_id), CollectionNotFoundError("Collection not found."))

    def get_owned(self, user, folder_id: UUID, edit: bool = True) -> Folder:
        check = access.check_edit if edit else access.check_read
        return check(self.db, user, self.db.get(Folder, folder_id), FolderNotFoundError("Folder not found."))

    def _children(self, folder_id: UUID) -> list[Folder]:
        return self.db.query(Folder).filter(Folder.parent_id == folder_id).all()

    def subtree(self, folder: Folder) -> list[Folder]:
        """The folder and every folder under it."""
        out, todo = [], [folder]
        while todo:
            f = todo.pop()
            out.append(f)
            todo.extend(self._children(f.id))
        return out

    def _height(self, folder: Folder) -> int:
        kids = self._children(folder.id)
        return 1 + max((self._height(k) for k in kids), default=0)

    def depth(self, folder: Folder | None) -> int:
        n = 0
        while folder is not None:
            n += 1
            folder = self.db.get(Folder, folder.parent_id) if folder.parent_id else None
        return n

    def check_target(self, user, collection_id: UUID | None, folder_id: UUID | None) -> None:
        """A request may only sit in a folder of the same collection, owned by the same user."""
        if folder_id is None:
            return
        folder = self.get_owned(user, folder_id)
        if collection_id is None or folder.collection_id != collection_id:
            raise FolderRuleError("That folder is in another collection.")

    # ---------------------------------------------------------------- CRUD
    def list(self, user, collection_id: UUID | None = None) -> list[FolderResponse]:
        q = self.db.query(Folder).filter(access.in_current(self.db, user, Folder))
        if collection_id is not None:
            q = q.filter(Folder.collection_id == collection_id)
        return [FolderResponse.model_validate(f) for f in q.order_by(Folder.created_at.asc()).all()]

    def create(self, user, payload: FolderCreate) -> FolderResponse:
        collection = self._collection(user, payload.collection_id)
        parent = None
        if payload.parent_id is not None:
            parent = self.get_owned(user, payload.parent_id)
            if parent.collection_id != payload.collection_id:
                raise FolderRuleError("The parent folder is in another collection.")
            if self.depth(parent) >= MAX_DEPTH:
                raise FolderRuleError(f"Folders can be nested {MAX_DEPTH} levels deep.")
        folder = Folder(user_id=user.id, workspace_id=collection.workspace_id, collection_id=payload.collection_id, parent_id=payload.parent_id, name=payload.name, description=payload.description)
        self.db.add(folder)
        self.db.commit()
        self.db.refresh(folder)
        access.log(self.db, user, folder.workspace_id, "created", "folder", folder.name, folder.id, f"in {collection.name}")
        return FolderResponse.model_validate(folder)

    def update(self, user, folder_id: UUID, payload: FolderUpdate) -> FolderResponse:
        folder = self.get_owned(user, folder_id)
        data = payload.model_dump(exclude_unset=True)
        if data.get("name"):
            folder.name = data["name"]
        for field in ("description", "pre_request_script", "test_script"):
            if field in data:
                setattr(folder, field, data[field] or None)  # "" clears it
        if "auth" in data:
            auth = payload.auth
            folder.auth = None if auth is None or auth.type == AuthorizationType.INHERIT else auth.model_dump(mode="json")
        if "parent_id" in data or "collection_id" in data:
            self._move(user, folder, data.get("parent_id", folder.parent_id), data.get("collection_id"))
        self.db.commit()
        self.db.refresh(folder)
        access.log(self.db, user, folder.workspace_id, "updated", "folder", folder.name, folder.id)
        return FolderResponse.model_validate(folder)

    def _move(self, user, folder: Folder, parent_id: UUID | None, collection_id: UUID | None) -> None:
        parent = self.get_owned(user, parent_id) if parent_id else None
        target_collection = parent.collection_id if parent else (collection_id or folder.collection_id)
        target = self._collection(user, target_collection)
        if collection_id and parent and parent.collection_id != collection_id:
            raise FolderRuleError("The parent folder is in another collection.")
        moving = self.subtree(folder)
        if parent is not None and parent.id in {f.id for f in moving}:
            raise FolderRuleError("A folder cannot be moved into itself.")
        if self.depth(parent) + self._height(folder) > MAX_DEPTH:
            raise FolderRuleError(f"Folders can be nested {MAX_DEPTH} levels deep.")
        folder.parent_id = parent.id if parent else None
        if target_collection != folder.collection_id:  # the whole folder, with its requests, changes collection
            ids = [f.id for f in moving]
            for f in moving:
                f.collection_id = target_collection
                f.workspace_id = target.workspace_id
            self.db.query(Request).filter(Request.folder_id.in_(ids)).update(
                {Request.collection_id: target_collection, Request.workspace_id: target.workspace_id}, synchronize_session=False)

    def place(self, user, folder_id: UUID, collection_id: UUID, parent_id: UUID | None, before_id: UUID | None) -> FolderResponse:
        """Drag and drop: move the folder under `parent_id` (None = top of the collection), just before `before_id`."""
        folder = self.get_owned(user, folder_id)
        if (folder.parent_id, folder.collection_id) != (parent_id, collection_id):
            self._move(user, folder, parent_id, collection_id)
            self.db.flush()
        siblings = self.db.query(Folder).filter(Folder.collection_id == folder.collection_id, Folder.parent_id == folder.parent_id if folder.parent_id else Folder.parent_id.is_(None)).all()
        renumber(siblings, folder, before_id)
        self.db.commit()
        self.db.refresh(folder)
        return FolderResponse.model_validate(folder)

    def place_request(self, user, request_id: UUID, collection_id: UUID, folder_id: UUID | None, before_id: UUID | None) -> None:
        """Drag and drop a request: into a collection or folder, just before `before_id` (None = last)."""
        from app.core.exceptions import RequestNotFoundError
        request = access.check_edit(self.db, user, self.db.get(Request, request_id), RequestNotFoundError("Request not found."))
        target = self._collection(user, collection_id)
        self.check_target(user, collection_id, folder_id)
        request.collection_id, request.folder_id = collection_id, folder_id
        request.workspace_id = target.workspace_id or request.workspace_id
        access.touched(user, request)
        self.db.flush()
        q = self.db.query(Request).filter(Request.collection_id == collection_id)
        siblings = q.filter(Request.folder_id == folder_id).all() if folder_id else q.filter(Request.folder_id.is_(None)).all()
        renumber(siblings, request, before_id)
        self.db.commit()

    def delete(self, user, folder_id: UUID) -> int:
        """Deletes the folder, its folders and their requests (like Postman). Returns how many requests went."""
        folder = self.get_owned(user, folder_id)
        tree = self.subtree(folder)
        ids = [f.id for f in tree]
        requests = self.db.query(Request).filter(Request.folder_id.in_(ids)).all()
        ws, name, fid = folder.workspace_id, folder.name, folder.id
        for request in requests:
            self.db.delete(request)  # ORM cascade removes headers, params, auth and examples
        self.db.flush()
        for f in reversed(tree):  # children first, for databases without FK enforcement
            self.db.delete(f)
            self.db.flush()
        self.db.commit()
        access.log(self.db, user, ws, "deleted", "folder", name, fid, f"{len(requests)} request(s) with it" if requests else None)
        return len(requests)


# ---------------------------------------------------------------- order

def order_key(item) -> tuple:
    """Sidebar order: dragged items by position, then the rest oldest first (new ones at the bottom)."""
    created = item.created_at.replace(tzinfo=None) if getattr(item, "created_at", None) is not None else None
    return (item.position is None, item.position or 0.0, created or 0)


def renumber(items: list, moving, before_id) -> None:
    """Put `moving` before `before_id` (or last) among `items` (its future siblings) and number them 0..n."""
    ordered = sorted((i for i in items if i.id != moving.id), key=order_key)
    index = next((n for n, i in enumerate(ordered) if i.id == before_id), len(ordered))
    ordered.insert(index, moving)
    for n, item in enumerate(ordered):
        item.position = float(n)


# ---------------------------------------------------------------- what a request inherits

def folder_chain(db: Session, folder_id: UUID | None) -> list[Folder]:
    """The request's folders, outermost first."""
    chain: list[Folder] = []
    seen = set()
    while folder_id is not None and folder_id not in seen and len(chain) < MAX_DEPTH + 1:
        seen.add(folder_id)
        folder = db.get(Folder, folder_id)
        if folder is None:
            break
        chain.append(folder)
        folder_id = folder.parent_id
    return list(reversed(chain))


def inherited_auth(chain: list[Folder], collection: Collection | None) -> tuple[dict | None, str, object | None]:
    """Postman's rule: the nearest folder with its own auth, else the collection. -> (auth, where, holder)."""
    for folder in reversed(chain):
        if isinstance(folder.auth, dict) and folder.auth.get("type") not in (None, AuthorizationType.INHERIT.value):
            return folder.auth, f'folder "{folder.name}"', folder
    if collection is not None and isinstance(collection.auth, dict):
        return collection.auth, "the collection", collection
    return None, "the collection", None


def chained_script(chain: list[Folder], own: str | None, kind: str, collection: Collection | None = None) -> str | None:
    """Collection script, then folder scripts (outermost first), then the request's own, as in Postman.
    Each runs in its own block, so names declared in one do not clash with another."""
    parts = []
    if collection is not None:
        text = (getattr(collection, "pre_request_script", None) if kind == "prerequest" else getattr(collection, "test_script", None)) or ""
        if text.strip():
            parts.append(f'// Collection "{collection.name}"\n{{\n{text.strip()}\n}}')
    for folder in chain:
        text = (folder.pre_request_script if kind == "prerequest" else folder.test_script) or ""
        if text.strip():
            parts.append(f'// Folder "{folder.name}"\n{{\n{text.strip()}\n}}')
    if not parts:
        return own
    if own and own.strip():
        parts.append(f"// This request\n{{\n{own.strip()}\n}}")
    return "\n\n".join(parts)


def sidebar_order(db: Session, collection_id: UUID, requests: list[Request], folder_id: UUID | None = None) -> list[Request]:
    """Requests grouped as the sidebar groups them: each folder's folders first (oldest first), then its own
    requests (in the order given). With folder_id, only that folder and what is under it."""
    folders = sorted(db.query(Folder).filter(Folder.collection_id == collection_id).all(), key=order_key)
    known = {f.id for f in folders}
    if folder_id is not None and folder_id not in known:
        raise FolderNotFoundError("Folder not found in this collection.")
    kids: dict = {}
    for f in folders:
        kids.setdefault(f.parent_id, []).append(f)
    loose: dict = {}
    for r in requests:
        loose.setdefault(r.folder_id if r.folder_id in known else None, []).append(r)
    out: list[Request] = []

    def walk(parent):
        for f in kids.get(parent, []):
            walk(f.id)
        out.extend(loose.get(parent, []))

    for key in loose:
        loose[key].sort(key=order_key)
    walk(folder_id)
    return out
