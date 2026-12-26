"""Forks: a copy of a collection that remembers its original, so changes can go back (merge) or come in (pull).

A fork keeps `fork_base`: the original as it was when forked or last synced, plus which item of the fork is which
item of the original ({"snapshot": ..., "folders": {original_id: fork_id}, "requests": {original_id: fork_id}}).
With that base each side's changes are told apart (a three-way compare):

- the fork's changes: fork now vs base (what Merge sends to the original);
- the original's changes: original now vs base (what Pull brings into the fork);
- a conflict: the same item changed on both sides, differently. Nothing in conflict is applied unless picked.
"""
from __future__ import annotations

import copy
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from sqlalchemy.orm import Session

from app.core.exceptions import CollectionNotFoundError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.folder import Folder
from app.models.request import Request, RequestAuthorization, RequestHeader, RequestQueryParameter
from app.services import workspace_access as access
from app.services.collection_tools import CollectionTools

COLLECTION_FIELDS = ("description", "overview", "auth", "variables", "pre_request_script", "test_script")
FOLDER_FIELDS = ("name", "description", "parent", "auth", "pre_request_script", "test_script")
REQUEST_FIELDS = ("name", "method", "url", "description", "folder", "body", "body_type", "headers", "query", "auth",
                  "pre_request_script", "test_script", "timeout", "follow_redirects", "verify_ssl", "kind", "ws_config")
AUTH_FIELDS = ("type", "token", "username", "password", "api_key_name", "api_key_value", "api_key_in", "options")
FIELD_LABEL = {"pre_request_script": "pre-request script", "test_script": "tests", "body_type": "body type", "follow_redirects": "redirects",
               "verify_ssl": "SSL check", "kind": "request type", "ws_config": "saved messages and settings", "query": "query params", "parent": "parent folder", "folder": "folder"}


def _now() -> datetime:
    return datetime.now(timezone.utc)


# ---------------------------------------------------------------- snapshots (comparable, plain JSON)

def _request_state(r: Request, folder_key) -> dict[str, Any]:
    a = r.authorization
    return {
        "name": r.name, "method": r.method, "url": r.url, "description": r.description or None,
        "folder": folder_key(r.folder_id), "body": r.body or None, "body_type": r.body_type,
        "headers": [[h.key, h.value or "", bool(h.enabled), h.description or None] for h in r.headers],
        "query": [[q.key, q.value or "", bool(q.enabled), q.description or None] for q in r.query_parameters],
        "auth": {f: copy.deepcopy(getattr(a, f)) for f in AUTH_FIELDS} if a is not None and a.type != "none" else None,
        "pre_request_script": r.pre_request_script or None, "test_script": r.test_script or None,
        "timeout": r.timeout, "follow_redirects": bool(r.follow_redirects), "verify_ssl": bool(r.verify_ssl),
        # only WebSocket requests carry these, so forks made before they existed see no change
        "kind": r.kind if (r.kind or "http") != "http" else None,
        "ws_config": copy.deepcopy(r.ws_config) if r.ws_config else None,
    }


def snapshot(db: Session, c: Collection, key_folder=None, key_request=None) -> dict[str, Any]:
    """The collection's content keyed by item id (or by key_folder/key_request, to key a fork by its original's ids)."""
    kf = key_folder or (lambda i: str(i) if i else None)
    kr = key_request or (lambda i: str(i))
    folders = db.query(Folder).filter(Folder.collection_id == c.id).all()
    requests = db.query(Request).filter(Request.collection_id == c.id).all()
    return {
        "collection": {"name": c.name, **{f: copy.deepcopy(getattr(c, f)) or None for f in COLLECTION_FIELDS}},
        "folders": {kf(f.id): {"name": f.name, "description": f.description or None, "parent": kf(f.parent_id), "auth": copy.deepcopy(f.auth),
                               "pre_request_script": f.pre_request_script or None, "test_script": f.test_script or None} for f in folders},
        "requests": {kr(r.id): _request_state(r, kf) for r in requests},
    }


def _changed_fields(a: dict | None, b: dict | None, fields) -> list[str]:
    if a is None or b is None:
        return []
    return [f for f in fields if a.get(f) != b.get(f)]


def _side_changes(base: dict, now: dict) -> dict[str, dict[str, dict]]:
    """What changed from base to now, per kind: {kind: {key: {"change": added|changed|removed, "fields": [...]}}}."""
    out: dict[str, dict[str, dict]] = {"folders": {}, "requests": {}, "collection": {}}
    for kind, fields in (("folders", FOLDER_FIELDS), ("requests", REQUEST_FIELDS)):
        b, n = base.get(kind, {}), now.get(kind, {})
        for key, item in n.items():
            if key not in b:
                out[kind][key] = {"change": "added", "fields": []}
            else:
                diff = _changed_fields(b[key], item, fields)
                if diff:
                    out[kind][key] = {"change": "changed", "fields": diff}
        for key in b:
            if key not in n:
                out[kind][key] = {"change": "removed", "fields": []}
    diff = _changed_fields(base.get("collection"), now.get("collection"), COLLECTION_FIELDS)
    if diff:
        out["collection"]["settings"] = {"change": "changed", "fields": diff}
    return out


class ForkService:
    def __init__(self, db: Session):
        self.db = db
        self.tools = CollectionTools(db)

    # ------------------------------------------------------------------ forking
    def fork(self, user, collection_id: UUID, workspace_id: UUID | None, name: str | None) -> dict[str, Any]:
        source = self.tools._collection(user, collection_id)
        target = workspace_id or self._personal(user)
        access.check_can_create(self.db, user, target)
        wanted = (name or source.name).strip()[:120] or source.name
        name = self._free(target, wanted)
        base = snapshot(self.db, source)
        fork, folder_map, request_map = self.tools.copy_collection(user, source, target, name)
        fork.forked_from_id, fork.forked_at = source.id, _now()
        fork.fork_base = {"snapshot": base, "folders": {str(k): str(v) for k, v in folder_map.items()},
                          "requests": {str(k): str(v) for k, v in request_map.items()}}
        self.db.commit()
        access.log(self.db, user, target, "forked", "collection", name, fork.id, f"from {source.name}")
        if source.workspace_id != target:
            access.log(self.db, user, source.workspace_id, "forked", "collection", source.name, source.id, f"as {name}")
        return {"collection_id": str(fork.id), "workspace_id": str(target), "name": name}

    def _personal(self, user) -> UUID:
        from app.models.workspace import Workspace, WorkspaceMember
        row = (self.db.query(Workspace).join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
               .filter(WorkspaceMember.user_id == user.id, Workspace.is_personal.is_(True)).first())
        if row is None:
            raise WorkspaceRuleError("Pick a workspace for the fork.")
        return row.id

    def _free(self, workspace_id, name: str) -> str:
        candidate, n = name, 2
        while self.db.query(Collection.id).filter(Collection.workspace_id == workspace_id, Collection.name == candidate).first():
            candidate, n = f"{name[:112]} fork{'' if n == 2 else f' {n - 1}'}", n + 1
        return candidate

    def forks_of(self, user, collection_id: UUID) -> list[dict[str, Any]]:
        source = self.tools._collection(user, collection_id)
        rows = self.db.query(Collection).filter(Collection.forked_from_id == source.id).order_by(Collection.forked_at.desc()).all()
        from app.models.user import User as UserRow
        names = {u.id: u.username for u in self.db.query(UserRow).filter(UserRow.id.in_({r.user_id for r in rows})).all()} if rows else {}
        return [{"id": str(r.id), "name": r.name, "by": names.get(r.user_id), "workspace": self._ws_name(r.workspace_id),
                 "forked_at": r.forked_at.isoformat() if r.forked_at else None} for r in rows if access.can_read(self.db, user, r)]

    def _ws_name(self, workspace_id) -> str | None:
        from app.models.workspace import Workspace
        ws = self.db.get(Workspace, workspace_id) if workspace_id else None
        return ws.name if ws else None

    # ------------------------------------------------------------------ comparing
    def _pair(self, user, fork_id: UUID) -> tuple[Collection, Collection]:
        fork = self.tools._collection(user, fork_id)
        if not isinstance(fork.fork_base, dict):
            raise WorkspaceRuleError("This collection is not a fork.")
        original = self.db.get(Collection, fork.forked_from_id) if fork.forked_from_id else None
        if original is None or not access.can_read(self.db, user, original):
            raise CollectionNotFoundError("The original collection was deleted, or you no longer have access to it.")
        return fork, original

    def _states(self, fork: Collection, original: Collection) -> tuple[dict, dict, dict, dict[str, str], dict[str, str]]:
        base = fork.fork_base.get("snapshot") or {}
        fmap = {v: k for k, v in (fork.fork_base.get("folders") or {}).items()}  # fork id -> original id
        rmap = {v: k for k, v in (fork.fork_base.get("requests") or {}).items()}
        mine = snapshot(self.db, fork, key_folder=lambda i: (fmap.get(str(i), f"new:{i}") if i else None), key_request=lambda i: rmap.get(str(i), f"new:{i}"))
        theirs = snapshot(self.db, original)
        return base, mine, theirs, fmap, rmap

    def compare(self, user, fork_id: UUID) -> dict[str, Any]:
        fork, original = self._pair(user, fork_id)
        base, mine, theirs, _, _ = self._states(fork, original)
        ours, other = _side_changes(base, mine), _side_changes(base, theirs)

        def item(kind: str, key: str, info: dict, state_now: dict, other_side: dict) -> dict[str, Any]:
            before = (base.get(kind, {}) if kind != "collection" else {"settings": base.get("collection")}).get(key)
            after = (state_now.get(kind, {}) if kind != "collection" else {"settings": state_now.get("collection")}).get(key)
            twin = other_side[kind].get(key)
            conflict = False
            if twin is not None:
                other_now = (theirs if state_now is mine else mine)
                other_after = (other_now.get(kind, {}) if kind != "collection" else {"settings": other_now.get("collection")}).get(key)
                conflict = other_after != after  # both sides changed it, and not the same way
            label = (after or before or {}).get("name") if kind != "collection" else "Collection settings"
            method = (after or before or {}).get("method") if kind == "requests" else None
            return {"key": f"{kind}:{key}", "kind": kind[:-1] if kind != "collection" else "collection", "name": label or "", "method": method,
                    "change": info["change"], "fields": [{"field": f, "label": FIELD_LABEL.get(f, f), "before": (before or {}).get(f), "after": (after or {}).get(f)} for f in info["fields"]],
                    "before": before if info["change"] == "removed" else None, "after": after if info["change"] == "added" else None,
                    "conflict": conflict}

        def listing(changes: dict, state_now: dict, other_side: dict) -> list[dict]:
            out = []
            for kind in ("collection", "folders", "requests"):
                for key, info in changes[kind].items():
                    out.append(item(kind, key, info, state_now, other_side))
            return out

        can_merge = access.can_edit(self.db, user, original)
        return {
            "fork": {"id": str(fork.id), "name": fork.name, "workspace": self._ws_name(fork.workspace_id), "can_edit": access.can_edit(self.db, user, fork)},
            "original": {"id": str(original.id), "name": original.name, "workspace": self._ws_name(original.workspace_id), "can_edit": can_merge},
            "synced_at": (fork.fork_base.get("synced_at") or (fork.forked_at.isoformat() if fork.forked_at else None)),
            "folder_names": {k: v["name"] for state in (base, theirs, mine) for k, v in state.get("folders", {}).items()},
            "yours": listing(ours, mine, other),
            "theirs": listing(other, theirs, ours),
        }

    # ------------------------------------------------------------------ applying
    def merge(self, user, fork_id: UUID, keys: list[str] | None) -> dict[str, Any]:
        """The fork's changes into the original (needs edit rights on the original)."""
        fork, original = self._pair(user, fork_id)
        access.check_edit(self.db, user, original, CollectionNotFoundError("Collection not found."))
        report = self.compare(user, fork_id)
        picked = self._pick(report["yours"], keys)
        base, mine, theirs, fmap, rmap = self._states(fork, original)
        # original id <- fork item: for items the fork added, the original gets new rows
        folder_link = dict(fork.fork_base.get("folders") or {})   # original id -> fork id
        request_link = dict(fork.fork_base.get("requests") or {})
        applied, created = self._apply(user, picked, src_state=mine, dst=original, dst_is_original=True,
                                       folder_link=folder_link, request_link=request_link)
        access.touched(user, original)
        self._resync(fork, original, picked, created, folder_link, request_link)
        self.db.commit()
        access.log(self.db, user, original.workspace_id, "merged", "collection", original.name, original.id, f"{applied} change{'s' if applied != 1 else ''} from {fork.name}")
        return {"applied": applied}

    def pull(self, user, fork_id: UUID, keys: list[str] | None) -> dict[str, Any]:
        """The original's changes into the fork (needs edit rights on the fork)."""
        fork, original = self._pair(user, fork_id)
        access.check_edit(self.db, user, fork, CollectionNotFoundError("Collection not found."))
        report = self.compare(user, fork_id)
        picked = self._pick(report["theirs"], keys)
        base, mine, theirs, fmap, rmap = self._states(fork, original)
        folder_link = dict(fork.fork_base.get("folders") or {})
        request_link = dict(fork.fork_base.get("requests") or {})
        applied, created = self._apply(user, picked, src_state=theirs, dst=fork, dst_is_original=False,
                                       folder_link=folder_link, request_link=request_link)
        access.touched(user, fork)
        self._resync(fork, original, picked, created, folder_link, request_link)
        self.db.commit()
        access.log(self.db, user, fork.workspace_id, "pulled", "collection", fork.name, fork.id, f"{applied} change{'s' if applied != 1 else ''} from {original.name}")
        return {"applied": applied}

    @staticmethod
    def _pick(changes: list[dict], keys: list[str] | None) -> list[dict]:
        if keys is None:  # everything that isn't in conflict
            return [c for c in changes if not c["conflict"]]
        wanted = set(keys)
        return [c for c in changes if c["key"] in wanted]

    def _apply(self, user, picked: list[dict], src_state: dict, dst: Collection, dst_is_original: bool,
               folder_link: dict[str, str], request_link: dict[str, str]) -> tuple[int, dict[str, str]]:
        """Applies picked changes to dst. Keys are original ids, or "new:<fork id>" for what the fork added."""
        def src_id(link: dict[str, str], key: str) -> str:
            # the source row of a key: in the fork (merge) it's the linked fork id; in the original (pull) the key itself
            if key.startswith("new:"):
                return key[4:]
            return link.get(key, key) if dst_is_original else key

        def dst_id(link: dict[str, str], key: str) -> str | None:
            if key.startswith("new:"):
                return None
            return key if dst_is_original else link.get(key)

        def dst_folder_for(key: str | None) -> UUID | None:
            """The destination folder id for a folder key (None = top level, or a folder that isn't there)."""
            if key is None:
                return None
            if dst_is_original:
                target = key if not key.startswith("new:") else created.get(f"folders:{key}")
            else:
                target = folder_link.get(key) or created.get(f"folders:{key}")
            row = self.db.get(Folder, UUID(target)) if target else None
            return row.id if row is not None and row.collection_id == dst.id else None

        created: dict[str, str] = {}  # "kind:key" -> the destination row made for it
        applied = 0
        order = {"collection": 0, "folder": 1, "request": 2}
        # folders parents-first, removals last
        picked = sorted(picked, key=lambda c: (c["change"] == "removed", order[c["kind"]], self._depth(src_state, c)))
        for change in picked:
            kind, key = change["kind"], change["key"].split(":", 1)[1]
            if kind == "collection":
                state = src_state["collection"]
                for f in change["fields"]:
                    setattr(dst, f["field"], copy.deepcopy(state.get(f["field"])))
                applied += 1
            elif kind == "folder":
                if change["change"] == "removed":
                    target = dst_id(folder_link, key)
                    row = self.db.get(Folder, UUID(target)) if target else None
                    if row is not None and row.collection_id == dst.id:
                        self._delete_folder(row)
                        applied += 1
                    continue
                state = src_state["folders"][key]
                target = dst_id(folder_link, key)
                row = self.db.get(Folder, UUID(target)) if target else None
                if row is None or row.collection_id != dst.id:
                    row = Folder(user_id=user.id, collection_id=dst.id, workspace_id=dst.workspace_id, name=state["name"])
                    self.db.add(row)
                    self.db.flush()
                    self._link(folder_link, created, f"folders:{key}", key, str(row.id), src_id(folder_link, key), dst_is_original)
                row.name, row.description = state["name"], state["description"]
                row.auth, row.pre_request_script, row.test_script = copy.deepcopy(state["auth"]), state["pre_request_script"], state["test_script"]
                row.parent_id = dst_folder_for(state["parent"])
                applied += 1
            else:
                if change["change"] == "removed":
                    target = dst_id(request_link, key)
                    row = self.db.get(Request, UUID(target)) if target else None
                    if row is not None and row.collection_id == dst.id:
                        self.db.delete(row)
                        applied += 1
                    continue
                state = src_state["requests"][key]
                target = dst_id(request_link, key)
                row = self.db.get(Request, UUID(target)) if target else None
                if row is None or row.collection_id != dst.id:
                    row = Request(user_id=user.id, collection_id=dst.id, workspace_id=dst.workspace_id, name=state["name"], method=state["method"], url=state["url"])
                    self.db.add(row)
                    self.db.flush()
                    self._link(request_link, created, f"requests:{key}", key, str(row.id), src_id(request_link, key), dst_is_original)
                self._write_request(row, state, dst_folder_for(state["folder"]))
                access.touched(user, row)
                applied += 1
        self.db.flush()
        return applied, created

    @staticmethod
    def _link(link: dict[str, str], created: dict[str, str], created_key: str, key: str, new_dst_id: str, source_row_id: str, dst_is_original: bool) -> None:
        """Remembers which fork item is which original item, for rows made while applying."""
        if dst_is_original:  # merge: a fork addition got an original row
            link[new_dst_id] = source_row_id
        else:  # pull: an original addition got a fork row
            link[key] = new_dst_id
        created[created_key] = new_dst_id

    def _delete_folder(self, folder: Folder) -> None:
        """The folder with its folders and requests (through the ORM, so headers, auth and examples go too)."""
        stack, rows = [folder], []
        while stack:
            node = stack.pop()
            rows.append(node)
            stack.extend(self.db.query(Folder).filter(Folder.parent_id == node.id).all())
        ids = [f.id for f in rows]
        for r in self.db.query(Request).filter(Request.folder_id.in_(ids)).all():
            self.db.delete(r)
        self.db.flush()
        for f in reversed(rows):
            self.db.delete(f)
            self.db.flush()

    @staticmethod
    def _depth(state: dict, change: dict) -> int:
        if change["kind"] != "folder":
            return 0
        folders, key, depth = state.get("folders", {}), change["key"].split(":", 1)[1], 0
        while key in folders and folders[key].get("parent") and depth < 10:
            key, depth = folders[key]["parent"], depth + 1
        return depth

    def _write_request(self, row: Request, state: dict, folder_id: UUID | None) -> None:
        for f in ("description", "body", "pre_request_script", "test_script", "ws_config"):
            setattr(row, f, state.get(f))
        row.kind = state.get("kind") or "http"
        for f in ("name", "method", "url", "body_type", "timeout", "follow_redirects", "verify_ssl"):
            if state.get(f) is not None:
                setattr(row, f, state.get(f))
        row.folder_id = folder_id
        for h in list(row.headers):
            self.db.delete(h)
        for q in list(row.query_parameters):
            self.db.delete(q)
        self.db.flush()
        for key, value, enabled, description in state.get("headers") or []:
            self.db.add(RequestHeader(request_id=row.id, key=key, value=value, enabled=enabled, description=description))
        for key, value, enabled, description in state.get("query") or []:
            self.db.add(RequestQueryParameter(request_id=row.id, key=key, value=value, enabled=enabled, description=description))
        auth = state.get("auth")
        if row.authorization is not None:
            self.db.delete(row.authorization)
            self.db.flush()
        if auth:
            self.db.add(RequestAuthorization(request_id=row.id, **{f: copy.deepcopy(auth.get(f)) for f in AUTH_FIELDS}))

    def _resync(self, fork: Collection, original: Collection, picked: list[dict], created: dict[str, str],
                folder_link: dict[str, str], request_link: dict[str, str]) -> None:
        """Moves the base forward only for what was merged or pulled, so the rest still compares the same way.

        Changes not applied stay pending on their side: an unpulled change in the original must not look like the
        fork's edit (or a later merge would undo it)."""
        self.db.flush()
        self.db.expire_all()
        now = snapshot(self.db, original)
        old = fork.fork_base or {}
        base = copy.deepcopy(old.get("snapshot") or {"collection": {}, "folders": {}, "requests": {}})
        base.setdefault("folders", {}); base.setdefault("requests", {}); base.setdefault("collection", {})
        for change in picked:
            kind, key = change["kind"], change["key"].split(":", 1)[1]
            if kind == "collection":
                for f in change["fields"]:
                    base["collection"][f["field"]] = copy.deepcopy(now["collection"].get(f["field"]))
                continue
            bucket = "folders" if kind == "folder" else "requests"
            if key.startswith("new:"):  # merged a fork addition: it now has an original id
                made = created.get(f"{bucket}:{key}")
                key = made if made else None
            if key is None:
                continue
            if key in now[bucket]:
                base[bucket][key] = copy.deepcopy(now[bucket][key])
            else:
                base[bucket].pop(key, None)
        orig_folders = {str(i) for (i,) in self.db.query(Folder.id).filter(Folder.collection_id == original.id).all()}
        fork_folders = {str(i) for (i,) in self.db.query(Folder.id).filter(Folder.collection_id == fork.id).all()}
        orig_requests = {str(i) for (i,) in self.db.query(Request.id).filter(Request.collection_id == original.id).all()}
        fork_requests = {str(i) for (i,) in self.db.query(Request.id).filter(Request.collection_id == fork.id).all()}
        links = {"folders": {k: v for k, v in folder_link.items() if k in orig_folders and v in fork_folders},
                 "requests": {k: v for k, v in request_link.items() if k in orig_requests and v in fork_requests}}
        for bucket in ("folders", "requests"):  # gone on both sides: nothing left to compare
            for key in [k for k in base[bucket] if k not in now[bucket] and k not in links[bucket]]:
                base[bucket].pop(key, None)
        fork.fork_base = {"snapshot": base, **links, "synced_at": _now().isoformat()}
