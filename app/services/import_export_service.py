from __future__ import annotations

import re
from datetime import datetime, timedelta, timezone
import shlex
from types import SimpleNamespace

from app.utils import postman_examples, request_bodies
from app.utils.auth_fields import AUTH_COLUMNS, auth_values

import json
from uuid import UUID
from urllib.parse import urljoin, urlparse

from sqlalchemy.orm import Session

from app.core.exceptions import ExportError, ImportLimitExceededError, ImportValidationError
from app.models.collection import Collection
from app.models.request import AuthorizationType, BodyType, Request, RequestAuthorization, RequestExample, RequestHeader, RequestQueryParameter
from app.models.user import User
from app.schemas.import_export import ImportSummary, PostmanPreviewResponse
from app.schemas.request import RequestAuthorizationBase, RequestCreate, RequestHeaderBase, RequestQueryParameterBase
from app.services.collection_service import CollectionService
from app.services import workspace_access as access
from app.utils.curl_parser import parse_curl_command
from app.utils.openapi_parser import parse_openapi_document
from app.utils.postman_parser import parse_postman_collection


class ImportExportService:
    _import_ws = None

    def __init__(self, db: Session):
        self.db = db
        self.collection_service = CollectionService(db)
        self._pending_examples: dict[int, tuple] = {}  # Postman examples waiting for their request row
        self._pending_folders: dict[int, tuple] = {}  # folder key of each request, until the folders exist

    def _limit_requests(self, count: int, limit: int = 100) -> None:
        if count > limit:
            raise ImportLimitExceededError(f"This has {count} requests; one import can bring in at most {limit}.")

    def _build_request(self, user: User, collection_id: UUID | None, parsed) -> RequestCreate:
        kind, body = request_bodies.from_postman(parsed.body)
        body_type = BodyType(kind)
        examples = [e for e in (postman_examples.from_postman(r) for r in getattr(parsed, "examples", []) or []) if e]
        auth = auth_from_postman(parsed.authorization)
        # the database keeps names to 120 characters and descriptions to 255: cut long ones from big specs/collections
        name = (parsed.name or "Request").strip()
        description = (parsed.description or "").strip()
        payload = RequestCreate(
            name=name if len(name) <= 120 else name[:119].rstrip() + "…",
            description=(description if len(description) <= 255 else description[:254].rstrip() + "…") or None,
            method=parsed.method,
            url=parsed.url,
            body=body,
            body_type=body_type,
            headers=[RequestHeaderBase(**header) for header in parsed.headers],
            query_parameters=[RequestQueryParameterBase(**param) for param in parsed.query_parameters],
            authorization=auth,
            collection_id=collection_id,
            pre_request_script=parsed.pre_request_script,
            test_script=parsed.test_script,
        )
        if examples:
            self._pending_examples[id(payload)] = (payload, examples)
        if getattr(parsed, "folder", None):
            self._pending_folders[id(payload)] = (payload, parsed.folder)
        return payload

    def _apply_collection_settings(self, user: User, collection_id: UUID, parsed) -> None:
        """A new collection keeps its collection-level auth and variables (from Postman or an OpenAPI spec)."""
        collection = self.db.get(Collection, collection_id)
        if not access.can_edit(self.db, user, collection):
            return
        auth = auth_from_postman(parsed.auth) if parsed.auth else None
        if auth is not None and auth.type not in (AuthorizationType.NONE, AuthorizationType.INHERIT):
            collection.auth = auth.model_dump(mode="json")
        rows = [
            {"key": key, "value": "" if meta.get("value") is None else str(meta.get("value")), "enabled": meta.get("enabled", True) is not False}
            for key, meta in (parsed.variables or {}).items()
            if re.fullmatch(r"[A-Za-z0-9_]+", key)
        ]
        collection.variables = rows[:200] or None
        collection.pre_request_script = getattr(parsed, "pre_request_script", None) or None
        collection.test_script = getattr(parsed, "test_script", None) or None
        self.db.commit()

    def _normalize_url(self, base_url: str | None, url: str) -> str:
        if url.startswith("http://") or url.startswith("https://"):
            return url
        return urljoin((base_url or "https://example.com").rstrip("/") + "/", url.lstrip("/"))

    def _create_folders(self, user: User, collection_id: UUID, folders) -> dict[str, UUID]:
        """Folders of an import (parents listed before children). Oldest first is the sidebar's order, so stamp ascending."""
        from app.models.folder import Folder
        ids: dict[str, UUID] = {}
        start = datetime.now(timezone.utc)
        for index, parsed in enumerate(folders or []):
            auth = auth_from_postman(parsed.auth) if parsed.auth else None
            text = (parsed.description or "").strip()
            folder = Folder(
                created_at=start + timedelta(milliseconds=index),
                user_id=user.id, workspace_id=self._import_ws, collection_id=collection_id,
                parent_id=ids.get(parsed.parent) if parsed.parent else None,
                name=(parsed.name or "Folder").strip()[:120] or "Folder",
                description=(text if len(text) <= 255 else text[:254].rstrip() + "…") or None,
                auth=auth.model_dump(mode="json") if auth is not None and auth.type != AuthorizationType.INHERIT else None,
                pre_request_script=parsed.pre_request_script or None,
                test_script=parsed.test_script or None,
            )
            self.db.add(folder)
            self.db.flush()
            ids[parsed.key] = folder.id
        return ids

    def _persist_collection_and_requests(
        self, user: User, collection_name: str, description: str | None, requests: list[RequestCreate], collection_id: UUID | None = None,
        folders=None,
    ) -> UUID:
        from app.core.exceptions import CollectionNotFoundError
        if collection_id:
            collection = access.check_edit(self.db, user, self.db.get(Collection, collection_id), CollectionNotFoundError("Collection not found."))
            self._import_ws = collection.workspace_id or access.current_workspace_id(self.db, user)
        else:
            self._import_ws = access.check_can_create(self.db, user)
            base_name = collection_name
            name = base_name
            counter = 2
            while self.db.query(Collection).filter(Collection.workspace_id == self._import_ws, Collection.name == name).first():
                name = f"{base_name} {counter}"
                counter += 1
            text = (description or "").strip()  # the column keeps 255 characters (long spec descriptions are common)
            collection = Collection(user_id=user.id, workspace_id=self._import_ws, updated_by=user.id, name=name[:120], description=(text if len(text) <= 255 else text[:254].rstrip() + "…") or None, is_favorite=False)
            self.db.add(collection)
            self.db.flush()
        folder_ids = self._create_folders(user, collection.id, folders)
        # The sidebar and the runner list oldest first (new requests go to the bottom, as in Postman): keep the file's order.
        start = datetime.now(timezone.utc)
        for index, payload in enumerate(requests):
            folder_key = self._pending_folders.pop(id(payload), (None, None))[1]
            request = Request(
                created_at=start + timedelta(milliseconds=index),
                user_id=user.id,
                workspace_id=self._import_ws,
                collection_id=collection.id,
                folder_id=folder_ids.get(folder_key) if folder_key else None,
                environment_id=payload.environment_id,
                name=payload.name,
                description=payload.description,
                method=payload.method.value,
                url=str(payload.url),
                body=payload.body,
                body_type=payload.body_type.value,
                timeout=payload.timeout,
                follow_redirects=payload.follow_redirects,
                verify_ssl=payload.verify_ssl,
                is_favorite=payload.is_favorite,
                pre_request_script=payload.pre_request_script,
                test_script=payload.test_script,
            )
            self.db.add(request)
            self.db.flush()
            for header in payload.headers:
                self.db.add(RequestHeader(request_id=request.id, key=header.key, value=header.value, enabled=header.enabled, description=header.description))
            for query_parameter in payload.query_parameters:
                self.db.add(
                    RequestQueryParameter(
                        request_id=request.id,
                        key=query_parameter.key,
                        value=query_parameter.value,
                        enabled=query_parameter.enabled,
                        description=query_parameter.description,
                    )
                )
            if payload.authorization.type != AuthorizationType.NONE:
                auth = RequestAuthorization(request_id=request.id, **auth_values(payload.authorization))
                self.db.add(auth)
            for example in self._pending_examples.pop(id(payload), (None, []))[1]:
                self.db.add(RequestExample(request_id=request.id, user_id=user.id, workspace_id=self._import_ws, **example))
        self.db.commit()
        if not collection_id:
            if not getattr(self, "quiet", False):
                access.log(self.db, user, self._import_ws, "created", "collection", collection.name, collection.id, f"imported, {len(requests)} request(s)")
        return collection.id

    def import_postman_preview(self, user: User, content: str) -> PostmanPreviewResponse:
        parsed = parse_postman_collection(content)
        return PostmanPreviewResponse(
            name=parsed.name,
            requests_count=len(parsed.requests),
            folders_count=parsed.folders_count,
            variables_count=len(parsed.variables)
        )

    def import_postman(self, user: User, content: str, collection_name: str | None = None, collection_id: UUID | None = None) -> ImportSummary:
        parsed = parse_postman_collection(content)
        self._limit_requests(len(parsed.requests))
        if collection_id and (parsed.pre_request_script or parsed.test_script):
            # into a collection that already exists: its own scripts stay, the file's go onto each request
            from app.utils.postman_parser import _join_scripts
            for item in parsed.requests:
                item.pre_request_script = _join_scripts(("From collection", parsed.pre_request_script), ("", item.pre_request_script))
                item.test_script = _join_scripts(("From collection", parsed.test_script), ("", item.test_script))
        request_payloads = [self._build_request(user, None, item) for item in parsed.requests]

        created_col_id = self._persist_collection_and_requests(user, collection_name or parsed.name, parsed.description, request_payloads, collection_id, folders=parsed.folders)
        if not collection_id:
            self._apply_collection_settings(user, created_col_id, parsed)
            
        return ImportSummary(
            source_type="postman", 
            collections_created=0 if collection_id else 1, 
            requests_created=len(request_payloads),
            environments_created=0,
            skipped_items=0, 
            collection_id=str(created_col_id),
            environment_id=None
        )

    OPENAPI_LIMIT = 300

    def import_openapi_preview(self, user: User, content: str, source_url: str | None = None) -> dict:
        parsed = parse_openapi_document(content, source_url)
        auth = auth_from_postman(parsed.auth) if parsed.auth else None
        return {
            "name": parsed.name,
            "requests_count": len(parsed.requests),
            "base_url": parsed.base_url,
            "auth": auth.type.value if auth is not None else "none",
            "variables": [k for k in parsed.variables if k != "baseUrl"][:30],
            "examples_count": sum(len(r.examples) for r in parsed.requests),
            "limit": self.OPENAPI_LIMIT,
        }

    def import_openapi(self, user: User, content: str, collection_name: str | None = None, collection_id: UUID | None = None, source_url: str | None = None) -> ImportSummary:
        parsed = parse_openapi_document(content, source_url)
        self._limit_requests(len(parsed.requests), self.OPENAPI_LIMIT)
        request_payloads = [self._build_request(user, None, item) for item in parsed.requests]
        created = self._persist_collection_and_requests(user, collection_name or parsed.name, parsed.description, request_payloads, collection_id, folders=parsed.folders)
        if not collection_id:
            self._apply_collection_settings(user, created, parsed)
        return ImportSummary(source_type="openapi", collections_created=0 if collection_id else 1, requests_created=len(request_payloads),
                             environments_created=0, skipped_items=0, collection_id=str(created), environment_id=None)

    def parse_curl(self, user: User, content: str) -> dict:
        """Parse a cURL command into request fields without saving anything (Import cURL fills the editor)."""
        payload = self._build_request(user, None, parse_curl_command(content))
        return payload.model_dump(mode="json")

    def import_curl(self, user: User, content: str, collection_id: UUID | None = None) -> ImportSummary:
        parsed = parse_curl_command(content)
        payload = self._build_request(user, collection_id, parsed)
        from app.services.request_service import RequestService
        workspace_id = RequestService(self.db)._workspace_for(user, payload.collection_id)
        request = Request(
            user_id=user.id,
            workspace_id=workspace_id,
            updated_by=user.id,
            collection_id=payload.collection_id,
            environment_id=payload.environment_id,
            name=payload.name,
            description=payload.description,
            method=payload.method.value,
            url=str(payload.url),
            body=payload.body,
            body_type=payload.body_type.value,
            timeout=payload.timeout,
            follow_redirects=payload.follow_redirects,
            verify_ssl=payload.verify_ssl,
            is_favorite=payload.is_favorite,
        )
        self.db.add(request)
        self.db.flush()
        for header in payload.headers:
            self.db.add(RequestHeader(request_id=request.id, key=header.key, value=header.value, enabled=header.enabled))
        for query_parameter in payload.query_parameters:
            self.db.add(RequestQueryParameter(request_id=request.id, key=query_parameter.key, value=query_parameter.value, enabled=query_parameter.enabled))
        if payload.authorization.type != AuthorizationType.NONE:
            auth = RequestAuthorization(request_id=request.id, **auth_values(payload.authorization))
            self.db.add(auth)
        self.db.commit()
        return ImportSummary(source_type="curl", collections_created=0, requests_created=1, skipped_items=0, collection_id=str(collection_id) if collection_id else None)

    def export_postman(self, user: User, collection_id: UUID) -> dict:
        collection = self.collection_service.get(user, collection_id)
        requests = self.db.query(Request).filter(Request.collection_id == collection_id).order_by(Request.created_at.asc()).all()
        from app.models.folder import Folder
        from app.services.folder_service import order_key
        folders = sorted(self.db.query(Folder).filter(Folder.collection_id == collection_id).all(), key=order_key)
        known = {f.id for f in folders}
        loose: dict = {}  # folder id (None = top) -> request items, in sidebar order
        for request in requests:
            if request.collection_id != collection_id:
                continue
                
            postman_req = {
                "method": request.method,
                "header": [{"key": header.key, "value": header.value, "disabled": not header.enabled} for header in request.headers],
                "url": {
                    "raw": request.url,
                    "host": [request.url],
                    "query": [{"key": qp.key, "value": qp.value, "disabled": not qp.enabled} for qp in request.query_parameters],
                },
            }
            
            if request.description:
                postman_req["description"] = request.description
                
            postman_body = request_bodies.to_postman(request.body_type, request.body) if request.body else None
            if postman_body is not None:
                postman_req["body"] = postman_body

            request_auth = postman_auth(request.authorization)
            if request_auth is not None:
                postman_req["auth"] = request_auth

            item: dict = {"name": request.name, "request": postman_req}
            if request.examples:
                item["response"] = [postman_examples.to_postman(e) for e in request.examples]
            events = [
                {"listen": listen, "script": {"type": "text/javascript", "exec": source.splitlines()}}
                for listen, source in (("prerequest", request.pre_request_script), ("test", request.test_script))
                if source and source.strip()
            ]
            if events:
                item["event"] = events
            loose.setdefault(request.folder_id if request.folder_id in known else None, []).append((request, item))

        def scripts_of(node) -> list[dict]:
            return [
                {"listen": listen, "script": {"type": "text/javascript", "exec": source.splitlines()}}
                for listen, source in (("prerequest", node.pre_request_script), ("test", node.test_script))
                if source and source.strip()
            ]

        def items_in(parent_id) -> list[dict]:
            out = []
            for folder in (f for f in folders if f.parent_id == parent_id):
                entry: dict = {"name": folder.name, "item": items_in(folder.id)}
                if folder.description:
                    entry["description"] = folder.description
                folder_auth = postman_auth(SimpleNamespace(**{k: folder.auth.get(k) for k in AUTH_FIELDS})) if folder.auth else None
                if folder_auth is not None:
                    entry["auth"] = folder_auth
                if scripts_of(folder):
                    entry["event"] = scripts_of(folder)
                out.append(entry)
            return out + [item for _, item in sorted(loose.get(parent_id, []), key=lambda pair: order_key(pair[0]))]

        items = items_in(None)
        document: dict = {
            "info": {"name": collection.name, "_postman_id": str(collection.id), "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json"},
            "item": items,
        }
        collection_auth = postman_auth(SimpleNamespace(**{k: (collection.auth or {}).get(k) for k in AUTH_FIELDS})) if collection.auth else None
        if collection_auth is not None:
            document["auth"] = collection_auth
        collection_row = self.db.get(Collection, collection_id)
        if collection_row is not None and scripts_of(collection_row):
            document["event"] = scripts_of(collection_row)
        if collection.variables:
            document["variable"] = [
                {"key": v["key"], "value": v.get("value", ""), "type": "string", **({"disabled": True} if not v.get("enabled", True) else {})}
                for v in collection.variables
            ]
        return document

    def export_openapi(self, user: User, collection_id: UUID) -> dict:
        collection = self.collection_service.get(user, collection_id)
        requests = self.db.query(Request).filter(Request.collection_id == collection_id).all()
        paths: dict[str, dict[str, object]] = {}
        from app.models.folder import Folder
        from app.services.folder_service import folder_chain
        folder_names = {f.id: f.name for f in self.db.query(Folder).filter(Folder.collection_id == collection_id).order_by(Folder.created_at.asc())}
        tags: list[str] = []
        for request in requests:
            if request.collection_id != collection_id:
                continue
            chain = folder_chain(self.db, request.folder_id) if request.folder_id in folder_names else []
            tag = chain[0].name if chain else None  # the top folder is the tag, as on import
            if tag and tag not in tags:
                tags.append(tag)
            raw = re.sub(r"^\{\{[^}]+\}\}", "", request.url.split("?")[0])  # {{baseUrl}}/pets -> /pets
            path = (urlparse(raw).path if raw.startswith(("http://", "https://")) else raw) or "/"
            path = re.sub(r"\{\{\s*([A-Za-z0-9_]+)\s*\}\}", r"{\1}", path)  # {{petId}} -> {petId}
            if not path.startswith("/"):
                path = "/" + path
            paths.setdefault(path, {})[request.method.lower()] = {
                "summary": request.name,
                "description": request.description,
                **({"tags": [tag]} if tag else {}),
                "responses": {"200": {"description": "Success"}},
            }
        base = next((v.get("value") for v in (collection.variables or []) if isinstance(v, dict) and v.get("key") in ("baseUrl", "base_url") and v.get("value")), None)
        document = {"openapi": "3.0.3", "info": {"title": collection.name, "version": "1.0.0"}, "paths": paths}
        if tags:
            document["tags"] = [{"name": name} for name in [n for n in folder_names.values() if n in tags]]
        if base:
            document["servers"] = [{"url": base}]
        return document

    def export_curl(self, user: User, request_id: UUID) -> str:
        request = self.db.query(Request).filter(Request.id == request_id).one_or_none()
        if request is None:
            raise ExportError("Request not found.")
        if not access.can_read(self.db, user, request):
            raise ExportError("Request not found.")
        q = shlex.quote
        parts = ["curl", q(request.url), "-X", request.method]
        for header in request.headers:
            parts.extend(["-H", q(f"{header.key}: {header.value}")])
        if request.body and request.body_type != BodyType.NONE.value:
            parts.extend(request_bodies.curl_args(request.body_type, request.body))
        auth = request.authorization
        if auth and auth.type == AuthorizationType.BEARER.value and auth.token:
            parts.extend(["-H", f"'Authorization: Bearer {auth.token}'"])
        elif auth and auth.type == AuthorizationType.BASIC.value and auth.username and auth.password:
            parts.extend(["-u", f"'{auth.username}:{auth.password}'"])
        return " ".join(parts)


AUTH_FIELDS = AUTH_COLUMNS


def auth_from_postman(raw: dict | None) -> RequestAuthorizationBase:
    """Postman auth ({"type": "bearer", "bearer": [{"key": "token", ...}]}) or the flat form the cURL
    parser uses ({"type": "bearer", "token": ...}) -> our auth. "inherit" stays inherit; noauth -> none."""
    if not raw:
        return RequestAuthorizationBase(type=AuthorizationType.NONE)
    kind = str(raw.get("type") or "none").lower()

    def prop(name: str, flat: str | None = None):
        items = raw.get(kind)
        if isinstance(items, list):
            for entry in items:
                if isinstance(entry, dict) and entry.get("key") == name:
                    value = entry.get("value")
                    return None if value is None else str(value)
        value = raw.get(flat or name)
        return None if value is None else str(value)

    if kind == "inherit":
        return RequestAuthorizationBase(type=AuthorizationType.INHERIT)
    if kind == "bearer" and prop("token"):
        return RequestAuthorizationBase(type=AuthorizationType.BEARER, token=prop("token"))
    if kind == "basic" and (prop("username") or prop("password")):
        return RequestAuthorizationBase(type=AuthorizationType.BASIC, username=prop("username"), password=prop("password"))
    if kind in ("apikey", "api_key") and (prop("key", "api_key_name") or prop("value", "api_key_value")):
        where = (prop("in", "api_key_in") or "header").lower()
        return RequestAuthorizationBase(type=AuthorizationType.API_KEY, api_key_name=prop("key", "api_key_name"),
                                        api_key_value=prop("value", "api_key_value"), api_key_in=where if where in ("header", "query") else "header")
    if kind == "digest" and (prop("username") or prop("password")):
        return RequestAuthorizationBase(type=AuthorizationType.DIGEST, username=prop("username"), password=prop("password"))
    if kind == "awsv4":
        opts = {ours: prop(theirs) for ours, theirs in _AWS_KEYS}
        return RequestAuthorizationBase(type=AuthorizationType.AWS_V4, options={k: v for k, v in opts.items() if v})
    if kind == "oauth2":
        opts = {ours: prop(theirs) for ours, theirs in _OAUTH2_KEYS}
        opts["add_to"] = "query" if (opts.get("add_to") or "").lower().startswith("query") else None
        grant = (opts.get("grant_type") or "").lower()
        opts["grant_type"] = "password" if grant.startswith("password") else "client_credentials" if grant else None
        opts["client_auth"] = "body" if (opts.get("client_auth") or "").lower() == "body" else None
        return RequestAuthorizationBase(type=AuthorizationType.OAUTH2, token=prop("accessToken"), options={k: v for k, v in opts.items() if v})
    return RequestAuthorizationBase(type=AuthorizationType.NONE)


# (our option, Postman key)
_AWS_KEYS = (("access_key", "accessKey"), ("secret_key", "secretKey"), ("region", "region"), ("service", "service"), ("session_token", "sessionToken"))
_OAUTH2_KEYS = (("header_prefix", "headerPrefix"), ("add_to", "addTokenTo"), ("grant_type", "grant_type"), ("token_url", "accessTokenUrl"),
                ("client_id", "clientId"), ("client_secret", "clientSecret"), ("scope", "scope"), ("username", "username"),
                ("password", "password"), ("client_auth", "client_authentication"))


def _postman_list(pairs) -> list[dict]:
    return [{"key": k, "value": v, "type": "string"} for k, v in pairs if v not in (None, "")]


def postman_auth(auth) -> dict | None:
    """Our auth -> Postman's. None means "inherit" (Postman leaves the key out); no auth is "noauth"."""
    kind = getattr(auth, "type", None) or AuthorizationType.NONE.value
    kind = kind.value if hasattr(kind, "value") else kind
    if kind == AuthorizationType.INHERIT.value:
        return None
    if kind == AuthorizationType.BEARER.value:
        return {"type": "bearer", "bearer": [{"key": "token", "value": auth.token or "", "type": "string"}]}
    if kind == AuthorizationType.BASIC.value:
        return {"type": "basic", "basic": [{"key": "username", "value": auth.username or "", "type": "string"},
                                           {"key": "password", "value": auth.password or "", "type": "string"}]}
    if kind == AuthorizationType.API_KEY.value:
        return {"type": "apikey", "apikey": [{"key": "key", "value": auth.api_key_name or "", "type": "string"},
                                             {"key": "value", "value": auth.api_key_value or "", "type": "string"},
                                             {"key": "in", "value": auth.api_key_in or "header", "type": "string"}]}
    options = getattr(auth, "options", None) or {}
    if kind == AuthorizationType.DIGEST.value:
        return {"type": "digest", "digest": _postman_list([("username", auth.username), ("password", auth.password), ("algorithm", "MD5")])}
    if kind == AuthorizationType.AWS_V4.value:
        return {"type": "awsv4", "awsv4": _postman_list([(theirs, options.get(ours)) for ours, theirs in _AWS_KEYS])}
    if kind == AuthorizationType.OAUTH2.value:
        mapped = {"add_to": "queryParams" if options.get("add_to") == "query" else "header",
                  "grant_type": "password_credentials" if options.get("grant_type") == "password" else "client_credentials",
                  "client_auth": "body" if options.get("client_auth") == "body" else "header"}
        pairs = [("accessToken", auth.token)] + [(theirs, mapped.get(ours, options.get(ours))) for ours, theirs in _OAUTH2_KEYS]
        return {"type": "oauth2", "oauth2": _postman_list(pairs)}
    return {"type": "noauth"}


# ---------------------------------------------------------------- Postman environment files

def import_postman_environment(db: Session, user: User, content: str) -> ImportSummary:
    """A Postman environment file (.postman_environment.json) -> a new environment. Secret values stay secret."""
    from app.models.environment import Environment
    from app.schemas.environment import EnvironmentCreate
    from app.services.environment_service import EnvironmentService
    try:
        doc = json.loads(content)
    except ValueError as exc:
        raise ImportValidationError("That file is not valid JSON.") from exc
    if not isinstance(doc, dict) or not isinstance(doc.get("values"), list):
        raise ImportValidationError("That is not a Postman environment file (it needs a \"values\" list).")
    base = str(doc.get("name") or "Imported environment").strip()[:90] or "Imported environment"
    name, n = base, 2
    workspace_id = access.check_can_create(db, user)
    while db.query(Environment).filter(Environment.workspace_id == workspace_id, Environment.name == name).first():
        name, n = f"{base} {n}", n + 1
    variables: dict[str, dict[str, object]] = {}
    skipped = 0
    for row in doc["values"][:500]:
        key = str(row.get("key") or "").strip() if isinstance(row, dict) else ""
        if not key or len(key) > 255:
            skipped += 1
            continue
        value = row.get("value")
        variables[key] = {
            "value": "" if value is None else (value if isinstance(value, str) else json.dumps(value)),
            "enabled": row.get("enabled", True) is not False,
            "secret": str(row.get("type") or "").lower() == "secret",
        }
    created = EnvironmentService(db).create(user, EnvironmentCreate(name=name, variables=variables))
    notes = [f"{len(variables)} variable{'' if len(variables) == 1 else 's'} imported."]
    if skipped:
        notes.append(f"{skipped} row{'' if skipped == 1 else 's'} without a name skipped.")
    return ImportSummary(source_type="postman_environment", environments_created=1, environment_id=str(created.id), skipped_items=skipped, notes=notes)


def export_postman_environment(db: Session, user: User, environment_id: UUID, include_secrets: bool = False) -> tuple[str, dict]:
    """An environment -> Postman's environment file. Secret values are left empty unless asked for."""
    from app.core.exceptions import EnvironmentAccessDeniedError, EnvironmentNotFoundError
    from app.models.environment import Environment
    env = access.check_read(db, user, db.get(Environment, environment_id), EnvironmentNotFoundError("Environment not found."))
    if include_secrets and not access.can_edit(db, user, env):
        include_secrets = False  # viewers never get secret values
    values = []
    for key, meta in (env.variables or {}).items():
        meta = meta if isinstance(meta, dict) else {"value": meta}
        secret = meta.get("secret") is True
        value = meta.get("value")
        values.append({
            "key": key,
            "value": ("" if secret and not include_secrets else ("" if value is None else str(value))),
            "type": "secret" if secret else "default",
            "enabled": meta.get("enabled", True) is not False,
        })
    return env.name, {"id": str(env.id), "name": env.name, "values": values, "_postman_variable_scope": "environment"}
