"""Collection documentation: one page per collection (folders, endpoints, params, bodies, example responses).

- Members of the workspace read it in the app; editors write it (overview + endpoint descriptions), or let the AI
  draft what's missing and review the drafts before saving.
- Publishing gives the collection an unguessable public id: /docs/<id> is then readable by anyone with the link.
  Public docs never carry secrets: auth values, secret-looking headers and variable values are hidden.
"""
from __future__ import annotations

import json
import logging
import re
import secrets
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.exceptions import CollectionNotFoundError, WorkspaceRuleError
from app.models.collection import Collection
from app.models.folder import Folder
from app.models.request import Request, RequestExample
from app.services import workspace_access as access

logger = logging.getLogger(__name__)

SECRET_KEY = re.compile(r"(authorization|cookie|token|secret|password|passwd|api[-_]?key|apikey|x-api-key|session|signature|credential|private)", re.I)
VARIABLE = re.compile(r"^\s*\{\{[^}]+\}\}\s*$")
HIDDEN = "••••••"
MAX_DRAFT = 60
DESCRIPTION_MAX = 250  # requests keep 255 characters


def _order_key(row) -> tuple:
    pos = getattr(row, "position", None)
    return (0 if pos is not None else 1, pos if pos is not None else 0, row.created_at.isoformat() if row.created_at else "")


def _hide(key: str, value: str, public: bool) -> str:
    """Values stay when they are {{variables}} (they name the secret, not reveal it)."""
    if not public or not value or VARIABLE.match(value):
        return value
    return HIDDEN if SECRET_KEY.search(key or "") else value


def _auth_summary(auth: dict | None) -> dict | None:
    if not auth or not isinstance(auth, dict):
        return None
    kind = str(auth.get("type") or "none")
    if kind in ("none", "noauth", "inherit"):
        return None
    out: dict[str, Any] = {"type": kind}
    if kind in ("api_key", "apikey"):
        out["type"] = "api_key"
        out["name"] = auth.get("api_key_name") or auth.get("key")
        out["in"] = auth.get("api_key_in") or "header"
    return out


def _example_body(text: str | None) -> str | None:
    if not text:
        return None
    text = text[:6000]
    try:  # pretty JSON reads better in docs
        return json.dumps(json.loads(text), indent=2)[:6000]
    except (ValueError, TypeError):
        return text


class DocsService:
    def __init__(self, db: Session):
        self.db = db

    # ------------------------------------------------------------------ reading
    def _collection(self, user, collection_id: UUID, edit: bool = False) -> Collection:
        collection = self.db.get(Collection, collection_id)
        not_found = CollectionNotFoundError("Collection not found.")
        return access.check_edit(self.db, user, collection, not_found) if edit else access.check_read(self.db, user, collection, not_found)

    def get(self, user, collection_id: UUID) -> dict[str, Any]:
        collection = self._collection(user, collection_id)
        out = self._build(collection, public=False)
        out["can_edit"] = access.can_edit(self.db, user, collection)
        return out

    def get_public(self, public_id: str) -> dict[str, Any]:
        collection = self.db.execute(select(Collection).where(Collection.docs_public_id == public_id)).scalars().first() if public_id else None
        if collection is None:
            raise CollectionNotFoundError("These docs are not published (or the link changed).")
        out = self._build(collection, public=True)
        out["can_edit"] = False
        return out

    def _build(self, c: Collection, public: bool) -> dict[str, Any]:
        folders = sorted(self.db.query(Folder).filter(Folder.collection_id == c.id).all(), key=_order_key)
        requests = sorted(self.db.query(Request).filter(Request.collection_id == c.id).all(), key=_order_key)
        examples: dict[UUID, list[RequestExample]] = {}
        if requests:
            for ex in self.db.query(RequestExample).filter(RequestExample.request_id.in_([r.id for r in requests])).order_by(RequestExample.created_at).all():
                examples.setdefault(ex.request_id, []).append(ex)
        folder_ids = {f.id for f in folders}
        variables = []
        for v in c.variables or []:
            if not isinstance(v, dict) or not v.get("key"):
                continue
            value = str(v.get("value") or "")
            variables.append({"key": v["key"], "value": (HIDDEN if value else "") if public else value})

        def req(r: Request) -> dict[str, Any]:
            auth_row = r.authorization
            auth = None
            if auth_row is not None and auth_row.type not in ("none", "inherit"):
                auth = {"type": auth_row.type}
                if auth_row.type == "api_key":
                    auth.update({"name": auth_row.api_key_name, "in": auth_row.api_key_in or "header"})
            elif auth_row is not None and auth_row.type == "inherit":
                auth = {"type": "inherit"}
            return {
                "id": str(r.id), "folder_id": str(r.folder_id) if r.folder_id in folder_ids else None,
                "name": r.name, "method": r.method, "url": r.url, "description": r.description,
                "headers": [{"key": h.key, "value": _hide(h.key, h.value, public), "description": h.description}
                            for h in r.headers if h.enabled and h.key and h.key.lower() != "authorization"],
                "query": [{"key": q.key, "value": q.value, "description": q.description, "enabled": q.enabled} for q in r.query_parameters if q.key],
                "body": (r.body or None) if r.body_type not in ("none", "binary") else None,
                "body_type": r.body_type,
                "auth": auth,
                "examples": [{"name": e.name, "status_code": e.status_code, "reason": e.reason_phrase,
                              "body": _example_body(e.response_body)} for e in examples.get(r.id, [])[:4]],
            }

        return {
            "collection": {
                "id": str(c.id), "name": c.name, "description": c.description, "overview": c.overview,
                "auth": _auth_summary(c.auth), "variables": variables,
                "updated_at": c.updated_at.isoformat() if c.updated_at else None,
                "public_id": None if public else c.docs_public_id,
            },
            "folders": [{"id": str(f.id), "parent_id": str(f.parent_id) if f.parent_id in folder_ids else None, "name": f.name, "description": f.description} for f in folders],
            "requests": [req(r) for r in requests],
        }

    # ------------------------------------------------------------------ writing
    def save(self, user, collection_id: UUID, overview: str | None, descriptions: dict[str, str]) -> dict[str, Any]:
        collection = self._collection(user, collection_id, edit=True)
        changed = 0
        if overview is not None:
            collection.overview = overview.strip()[:20000] or None
            changed += 1
        if descriptions:
            rows = {str(r.id): r for r in self.db.query(Request).filter(Request.collection_id == collection.id).all()}
            for rid, text in descriptions.items():
                r = rows.get(str(rid))
                if r is None:
                    continue
                text = (text or "").strip()
                r.description = (text if len(text) <= 255 else text[:254].rstrip() + "…") or None
                changed += 1
        self.db.commit()
        access.log(self.db, user, collection.workspace_id, "updated", "collection", collection.name, collection.id, "documentation")
        return {"saved": changed}

    def publish(self, user, collection_id: UUID) -> dict[str, Any]:
        collection = self._collection(user, collection_id, edit=True)
        if not collection.docs_public_id:
            collection.docs_public_id = secrets.token_urlsafe(12)[:16]
            self.db.commit()
            access.log(self.db, user, collection.workspace_id, "published", "collection", collection.name, collection.id, "public docs")
        return {"public_id": collection.docs_public_id}

    def unpublish(self, user, collection_id: UUID) -> None:
        collection = self._collection(user, collection_id, edit=True)
        if collection.docs_public_id:
            collection.docs_public_id = None
            self.db.commit()
            access.log(self.db, user, collection.workspace_id, "unpublished", "collection", collection.name, collection.id, "public docs")

    # ------------------------------------------------------------------ AI drafts
    async def draft(self, user, collection_id: UUID, provider: Any = None) -> dict[str, Any]:
        """Drafts for what's missing: the collection overview and endpoint descriptions. Nothing is saved here."""
        collection = self._collection(user, collection_id, edit=True)
        docs = self._build(collection, public=True)
        missing = [r for r in docs["requests"] if not (r["description"] or "").strip()][:MAX_DRAFT]
        want_overview = not (collection.overview or "").strip()
        if not missing and not want_overview:
            return {"overview": None, "descriptions": [], "message": "Every endpoint already has a description."}
        if provider is None:
            try:
                from app.ai.providers.groq_provider import GroqProvider
                from app.core.config import get_settings
                provider = GroqProvider(model=get_settings().ai_chat_model)
            except Exception as exc:
                raise WorkspaceRuleError("The AI is not configured.") from exc
        from app.ai.agent.request_agent import _extract_json_object

        def brief(r: dict) -> dict:
            ex = next((e for e in r["examples"] if e.get("body")), None)
            return {"id": r["id"], "method": r["method"], "name": r["name"], "url": r["url"],
                    "query": [q["key"] for q in r["query"]][:12], "body": (r["body"] or "")[:600] or None,
                    "example_response": (ex["body"] or "")[:600] if ex else None}

        names = {r["id"]: r["name"] for r in docs["requests"]}
        out: dict[str, str] = {}
        overview: str | None = None
        batches = [missing[i:i + 15] for i in range(0, len(missing), 15)] or [[]]
        for index, batch in enumerate(batches):
            ask_overview = want_overview and index == 0
            payload = {
                "collection": collection.name,
                "all_endpoints": [f"{r['method']} {r['url']}" for r in docs["requests"]][:80] if ask_overview else None,
                "describe": [brief(r) for r in batch],
            }
            try:
                message = await provider.complete([
                    {"role": "system", "content": DRAFT_PROMPT + ("" if ask_overview else "\nReturn \"overview\": null.")},
                    {"role": "user", "content": json.dumps(payload, ensure_ascii=False)},
                ], max_tokens=3000)
            except Exception:
                logger.warning("Docs draft failed on batch %s", index + 1, exc_info=True)
                continue
            data = _extract_json_object(message.get("content") or "") or {}
            if not isinstance(data, dict):
                continue
            if ask_overview and isinstance(data.get("overview"), str) and data["overview"].strip():
                overview = data["overview"].strip()[:4000]
            for item in data.get("descriptions") or []:
                if isinstance(item, dict) and str(item.get("id")) in names and isinstance(item.get("description"), str):
                    text = item["description"].strip()
                    if text:
                        out[str(item["id"])] = text if len(text) <= DESCRIPTION_MAX else text[:DESCRIPTION_MAX - 1].rstrip() + "…"
        if not out and not overview:
            raise WorkspaceRuleError("The AI could not draft the docs right now. Try again in a minute.")
        return {"overview": overview, "descriptions": [{"id": k, "name": names[k], "description": v} for k, v in out.items()]}


DRAFT_PROMPT = f"""You write API reference documentation. You get a collection's endpoints. Reply with ONLY JSON:
{{"overview": str|null, "descriptions": [{{"id": str, "description": str}}]}}
- descriptions: one per endpoint in "describe" (use its id). One or two plain sentences, at most {DESCRIPTION_MAX} characters:
  what it does and what it returns, mentioning required inputs when clear. No marketing words, no "This endpoint".
- overview: Markdown, 60-180 words: what the API is for, how auth works if it is visible (e.g. a bearer {{{{token}}}} or an API key header),
  the main resources, and a short "Getting started" list (2-4 steps). Only what the endpoints show; never invent URLs or features.
- Keep {{{{variables}}}} as written. Never include secret values."""
