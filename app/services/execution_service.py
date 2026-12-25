from __future__ import annotations

import asyncio
import base64
import ipaddress
import json
import sys
from types import SimpleNamespace
import socket
import ssl
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import TYPE_CHECKING, Any
from urllib.parse import urlencode, urlparse, urlunparse
import uuid
import uuid
from uuid import UUID
import httpx
import re
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.exceptions import (
    ConnectionFailureError,
    DNSResolutionError,
    EnvironmentAccessDeniedError,
    EnvironmentNotFoundError,
    InvalidRequestURLError,
    RedirectLimitExceededError,
    RequestCancelledError,
    RequestExecutionError,
    RequestNotFoundError,
    RequestTimeoutError,
    ResponseTooLargeError,
    SSLVerificationError,
)
from app.models.collection import Collection
from app.utils import aws_sigv4, request_bodies
from app.utils.auth_fields import auth_values
from app.utils.cookie_jar import jar_from_rows, names_for, new_jar, rows_from_jar
from app.models.request import AuthorizationType, BodyType, Request, RequestExecutionHistory, RequestHeader, RequestQueryParameter, RequestAuthorization
from app.core.net import BlockedTargetError, SafeTransport, is_blocked_ip
from app.services.local_relay import RelayContext, chain, looks_local_name
from app.services.mock_service import answer_locally, is_local_mock_url
from app.scripting.sandbox import ScriptResult, has_script, run_script_async
from app.models.user import User
from app.repositories.request_repository import RequestRepository
from app.schemas.request import ExecutionResponse, ConsoleLog, RequestDraft
from app.services.environment_service import EnvironmentService

settings = get_settings()
from app.core.logging import get_logger

if TYPE_CHECKING:  # annotations only: importing the model here would pin it across test reloads
    from app.models.environment import Environment

from app.utils.urls import with_default_scheme

logger = get_logger("execution")


_with_default_scheme = with_default_scheme


@dataclass
class PreparedRequest:
    method: str
    url: str
    headers: dict[str, str]
    query_params: list[tuple[str, str]]
    content: bytes | None
    timeout: float
    follow_redirects: bool
    verify_ssl: bool
    cookies: dict[str, str]
    auth: Any = None  # an httpx auth flow (Digest answers the server's challenge)


@dataclass
class RunContext:
    """State a collection run carries from one request to the next."""
    data: dict[str, str] = field(default_factory=dict)  # this iteration's data-file row
    variables: dict[str, str] = field(default_factory=dict)  # pm.variables, kept for the whole run
    iteration: int = 0
    iteration_count: int = 1
    use_environment: bool = False  # True: use `environment` (may be None) instead of the active one
    environment: "Environment | None" = None
    next_request_set: bool = False
    next_request: str | None = None

    def absorb(self, result: ScriptResult) -> None:
        self.variables.update(result.variables)
        if result.next_request_set:
            self.next_request_set, self.next_request = True, result.next_request


def _rows_to_vars(rows: list | None) -> dict[str, dict[str, Any]]:
    return {str(v.get("key")): {"value": str(v.get("value", "")), "enabled": bool(v.get("enabled", True))}
            for v in (rows or []) if isinstance(v, dict) and v.get("key")}


def _layer_under(rows: list | None, variables: dict[str, dict[str, Any]] | None) -> dict[str, dict[str, Any]] | None:
    """Put a lower scope (globals, collection) under `variables` (Postman scope order): an enabled value
    above wins; a disabled one does not hide the value below."""
    base = _rows_to_vars(rows)
    if not base:
        return variables
    merged = dict(base)
    for key, value in (variables or {}).items():
        if not isinstance(value, dict) or value.get("enabled", True) or key not in base:
            merged[key] = value
    return merged


def _with_collection_variables(collection: "Collection | None", variables: dict[str, dict[str, Any]] | None) -> dict[str, dict[str, Any]] | None:
    return _layer_under(collection.variables if collection is not None else None, variables)


def _enabled_values(rows: list | None) -> dict[str, str]:
    return {k: v["value"] for k, v in _rows_to_vars(rows).items() if v["enabled"]}


def _upsert_rows(rows: list | None, sets: dict[str, str], unsets: list[str]) -> list | None:
    out = [dict(r) for r in (rows or []) if isinstance(r, dict) and r.get("key") not in unsets]
    index = {r["key"]: r for r in out}
    for key, value in sets.items():
        if key in index:
            index[key]["value"] = value
            index[key]["enabled"] = True
        else:
            out.append({"key": key, "value": value, "enabled": True})
    return out or None


def _attach_run_details(exc: BaseException | None, console_logs: list[ConsoleLog], duration_ms: float) -> None:
    """Keep the console of a failed send so the UI can show what happened before the failure."""
    if isinstance(exc, RequestExecutionError):
        exc.console_logs = console_logs  # type: ignore[attr-defined]
        exc.duration_ms = duration_ms  # type: ignore[attr-defined]


class ExecutionService:
    def __init__(self, db: Session, client: httpx.AsyncClient | None = None, relay: "RelayContext | None" = None):
        self._relay = relay  # set when the user's local helper sends local-address hops
        self.db = db
        self.repository = RequestRepository(db)
        self.environment_service = EnvironmentService(db)
        self._client = client

    def _load_request(self, request_id: UUID) -> Request:
        request = self.repository.get_by_id(request_id)
        if request is None:
            raise RequestNotFoundError("Request not found.")
        return request

    def _verify_owner(self, request: Request, user) -> None:
        """Any member of the request's workspace may send it (viewers too)."""
        from app.services import workspace_access as access
        access.check_read(self.db, access.as_user(user), request, RequestNotFoundError("Request not found."))

    def _collection_for(self, request: Request, user: User) -> "Collection | None":
        if not request.collection_id:
            return None
        from app.services import workspace_access as access
        collection = self.db.get(Collection, request.collection_id)
        if not access.can_read(self.db, user, collection):
            return None  # a collection outside your workspaces (or deleted) lends nothing
        return collection

    def _get_active_environment(self, user_id: UUID) -> Environment | None:
        return self.environment_service.repository.get_active_by_user(user_id)

    def _resolve_nested(self, text: str, variables: dict[str, dict[str, Any]] | None, console_logs: list[ConsoleLog] | None = None, mask_secrets: bool = False) -> str:
        if not text or "{{" not in text:
            return text
            
        current = text
        for _ in range(10):
            previous = current
            matches = list(re.finditer(r"\{\{([a-zA-Z0-9_]+)\}\}", current))
            if not matches:
                break
                
            for match in matches:
                var_name = match.group(1)
                
                if variables is None:
                    msg = f"Variable '{var_name}' cannot be resolved because no environment is active. Select an environment or replace {{{{{var_name}}}}} with a literal value."
                    if console_logs is not None:
                        console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=msg))
                    raise RequestExecutionError(msg)
                    
                var_dict = variables.get(var_name)
                if not var_dict:
                    msg = f"Variable '{var_name}' was not found in the active environment or the collection's variables."
                    if console_logs is not None:
                        console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=msg))
                    raise RequestExecutionError(msg)
                    
                if not var_dict.get("enabled", True):
                    msg = f"Variable '{var_name}' is disabled in the active environment."
                    if console_logs is not None:
                        console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message=msg))
                    raise RequestExecutionError(msg)
                    
                if console_logs is not None:
                    console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Resolved variable: {var_name}"))
                    
                val = str(var_dict.get("value", ""))
                if mask_secrets and var_dict.get("secret", False):
                    val = "••••••••"
                current = current.replace(match.group(0), val)
                
            if current == previous:
                break
        else:
            msg = "Circular reference detected in environment variables."
            if console_logs is not None:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=msg))
            raise RequestExecutionError(msg)
            
        return current

    # ------------------------------------------------------------------ scripts
    @staticmethod
    def _env_values(variables: dict[str, dict[str, Any]] | None) -> dict[str, str]:
        if not variables:
            return {}
        return {k: str(v.get("value", "")) for k, v in variables.items() if isinstance(v, dict) and v.get("enabled", True)}

    @staticmethod
    def _script_request_view(request: Request) -> dict[str, Any]:
        """What pm.request shows: the request as written (variables unresolved), like Postman."""
        return {
            "method": request.method,
            "url": request.url,
            "headers": [{"key": h.key, "value": h.value} for h in (request.headers or []) if h.enabled],
            "body": request_bodies.describe(request.body_type, request.body) or "",
        }

    def _apply_script_effects(
        self,
        result: ScriptResult,
        active_env: Environment | None,
        variables: dict[str, dict[str, Any]] | None,
        console_logs: list[ConsoleLog],
        label: str,
        owner: User | None = None,
        collection: "Collection | None" = None,
    ) -> dict[str, dict[str, Any]] | None:
        """Console output, pm.environment changes (saved to the active environment) and pm.variables
        (this run only). Returns the variables to resolve {{...}} with from here on."""
        now = lambda: datetime.now(timezone.utc)  # noqa: E731
        for entry in result.logs:
            level = {"ERROR": "ERROR", "WARNING": "WARNING"}.get(entry.get("level", ""), "INFO")
            console_logs.append(ConsoleLog(timestamp=now(), level=level, message=f"[{label}] {entry.get('message', '')}"))
        if result.error:
            console_logs.append(ConsoleLog(timestamp=now(), level="ERROR", message=f"{label} error: {result.error}"))

        merged: dict[str, dict[str, Any]] = {k: dict(v) for k, v in (variables or {}).items()}
        if result.env_set or result.env_unset:
            from app.services import workspace_access as access
            if active_env is None:
                console_logs.append(ConsoleLog(timestamp=now(), level="WARNING", message=f"{label}: pm.environment changes apply to this run only (no active environment)."))
            elif owner is not None and not access.can_edit(self.db, owner, active_env):
                console_logs.append(ConsoleLog(timestamp=now(), level="WARNING", message=f"{label}: pm.environment changes apply to this run only (viewers can't change the shared environment \"{active_env.name}\")."))
            else:
                stored = {k: dict(v) for k, v in (active_env.variables or {}).items()}
                for key, value in result.env_set.items():
                    entry = stored.get(key, {"enabled": True, "secret": False})
                    entry["value"] = value
                    stored[key] = entry
                for key in result.env_unset:
                    stored.pop(key, None)
                active_env.variables = stored  # new object so SQLAlchemy sees the change
                self.db.add(active_env)
                self.db.commit()
                names = ", ".join(list(result.env_set) + [f"-{k}" for k in result.env_unset])
                console_logs.append(ConsoleLog(timestamp=now(), level="INFO", message=f"{label} updated environment \"{active_env.name}\": {names}"))
            for key, value in result.env_set.items():
                merged[key] = {**merged.get(key, {}), "value": value, "enabled": True}
            for key in result.env_unset:
                merged.pop(key, None)
        # pm.collectionVariables / pm.globals: saved, and used from here on unless a higher scope has the name
        shadowing = set(_enabled_values([{"key": k, **v} for k, v in (active_env.variables or {}).items()]) if active_env else []) | set(result.variables)
        from app.services import workspace_access as access
        if (result.collection_set or result.collection_unset) and collection is not None and owner is not None and not access.can_edit(self.db, owner, collection):
            console_logs.append(ConsoleLog(timestamp=now(), level="WARNING", message=f"{label}: pm.collectionVariables changes apply to this run only (viewers can't change the shared collection)."))
            for key, value in result.collection_set.items():
                if key not in shadowing:
                    merged[key] = {"value": value, "enabled": True}
        elif (result.collection_set or result.collection_unset) and collection is not None:
            collection.variables = _upsert_rows(collection.variables, result.collection_set, result.collection_unset)
            self.db.add(collection)
            self.db.commit()
            names = ", ".join(list(result.collection_set) + [f"-{k}" for k in result.collection_unset])
            console_logs.append(ConsoleLog(timestamp=now(), level="INFO", message=f"{label} updated collection variables in \"{collection.name}\": {names}"))
            for key, value in result.collection_set.items():
                if key not in shadowing:
                    merged[key] = {"value": value, "enabled": True}
        elif result.collection_set or result.collection_unset:
            console_logs.append(ConsoleLog(timestamp=now(), level="WARNING", message=f"{label}: pm.collectionVariables changes were not saved (this request is not in a collection)."))
        if (result.globals_set or result.globals_unset) and owner is not None:
            owner.global_variables = _upsert_rows(owner.global_variables, result.globals_set, result.globals_unset)
            self.db.add(owner)
            self.db.commit()
            names = ", ".join(list(result.globals_set) + [f"-{k}" for k in result.globals_unset])
            console_logs.append(ConsoleLog(timestamp=now(), level="INFO", message=f"{label} updated globals: {names}"))
            above = shadowing | set(_enabled_values(collection.variables if collection is not None else None))
            for key, value in result.globals_set.items():
                if key not in above:
                    merged[key] = {"value": value, "enabled": True}
        for key, value in result.variables.items():
            merged[key] = {"value": value, "enabled": True}
        if variables is None and not merged:
            return None
        return merged

    def _apply_script_request(
        self,
        prepared: PreparedRequest,
        request: Request,
        changed: dict[str, Any],
        variables: dict[str, dict[str, Any]] | None,
        console_logs: list[ConsoleLog],
    ) -> None:
        """Apply pm.request edits from a pre-request script to the prepared request."""
        original = self._script_request_view(request)
        method = str(changed.get("method") or prepared.method).upper()
        if method in {"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"}:
            prepared.method = method
        new_url = str(changed.get("url") or "")
        if new_url and new_url != original["url"]:
            resolved = _with_default_scheme(self._resolve_nested(new_url.strip(), variables, console_logs))
            self._validate_url(resolved)  # same SSRF rules as any other URL
            prepared.url = resolved
        before = {h["key"].lower(): h for h in original["headers"]}
        after = {str(h.get("key", "")).lower(): h for h in changed.get("headers") or [] if h.get("key")}
        for lower in before.keys() - after.keys():
            for key in [k for k in prepared.headers if k.lower() == lower]:
                del prepared.headers[key]
        for lower, header in after.items():
            if lower in before and before[lower]["value"] == header.get("value"):
                continue
            for key in [k for k in prepared.headers if k.lower() == lower]:
                del prepared.headers[key]
            prepared.headers[str(header["key"])] = self._resolve_nested(str(header.get("value", "")), variables, console_logs)
        body = changed.get("body")
        if body is not None and body != original["body"]:
            prepared.content = self._resolve_nested(str(body), variables, console_logs).encode("utf-8")
        console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message="Pre-request script modified the request"))

    def _validate_url(self, raw_url: str) -> str:
        parsed = urlparse(raw_url)
        logger.info(f"validate_url: parsed_hostname={parsed.hostname} scheme={parsed.scheme} port={parsed.port}")
        if parsed.scheme not in {"http", "https"}:
            raise InvalidRequestURLError("Only http and https URLs are allowed.")
        if not parsed.hostname:
            raise InvalidRequestURLError("Invalid URL.")
        if is_local_mock_url(raw_url):
            return raw_url  # one of our mock servers: answered inside Forge, never over the network
        if self._relay is not None and looks_local_name(parsed.hostname):
            return raw_url  # localhost & co: the user's local helper sends it, from their own machine
        try:
            infos = socket.getaddrinfo(parsed.hostname, parsed.port)
        except socket.gaierror as exc:
            raise DNSResolutionError("DNS resolution failed.") from exc
        logger.info(f"validate_url: resolved {parsed.hostname} -> {[info[4][0] for info in infos]}")
        for info in infos:
            ip = ipaddress.ip_address(info[4][0])
            flags = {"is_loopback": ip.is_loopback, "is_private": ip.is_private, "is_link_local": ip.is_link_local}
            logger.info(f"validate_url: checking ip={ip} flags={flags} allow_localhost_targets={settings.allow_localhost_targets_enabled()}")
            if is_blocked_ip(ip):
                if self._relay is not None:
                    continue  # private address: the local helper sends it, never this server
                # Allow localhost/loopback/private targets only when explicitly enabled
                if not settings.allow_localhost_targets_enabled():
                    logger.info(f"validate_url: rejecting ip={ip} for url={raw_url}")
                    raise InvalidRequestURLError("Target host is not allowed.")
        return raw_url

    def _serialize_headers(self, request: Request, variables: dict[str, dict[str, Any]] | None, console_logs: list[ConsoleLog] | None = None) -> dict[str, str]:
        headers: dict[str, str] = {}
        for item in request.headers:
            if item.enabled:
                headers[item.key] = self._resolve_nested(item.value, variables, console_logs)
        return headers

    def _serialize_query_parameters(self, request: Request, variables: dict[str, dict[str, Any]] | None, console_logs: list[ConsoleLog] | None = None) -> list[tuple[str, str]]:
        params: list[tuple[str, str]] = []
        for item in request.query_parameters:
            if item.enabled:
                params.append((item.key, self._resolve_nested(item.value, variables, console_logs)))
        return params

    def _serialize_body(self, request: Request, variables: dict[str, dict[str, Any]] | None, console_logs: list[ConsoleLog] | None = None) -> tuple[bytes | None, dict[str, str]]:
        if request.body is None or request.body_type == BodyType.NONE.value:
            return None, {}
        try:
            content, content_type = request_bodies.encode(request.body_type, request.body, lambda text: self._resolve_nested(text, variables, console_logs))
        except request_bodies.BodyError as exc:
            if console_logs is not None:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=str(exc)))
            raise RequestExecutionError(str(exc)) from exc
        if console_logs is not None and request.body_type in ("binary", "multipart", "graphql"):
            what = {"binary": "file", "multipart": "form data", "graphql": "GraphQL query"}[request.body_type]
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Body: {what}, {len(content or b'')} bytes"))
        return content, ({"Content-Type": content_type} if content_type else {})

    def _effective_auth(self, request: Request, inherited_auth: dict | None, console_logs: list[ConsoleLog] | None, inherited_from: str = "the collection") -> Any:
        auth: Any = request.authorization
        if auth is not None and auth.type == AuthorizationType.INHERIT.value:
            if not inherited_auth or inherited_auth.get("type") in (None, AuthorizationType.NONE.value, AuthorizationType.INHERIT.value):
                return None  # nothing to inherit: no auth, like Postman
            auth = SimpleNamespace(**auth_values(inherited_auth))
            if console_logs is not None:
                label = {"api_key": "API key", "oauth2": "OAuth 2.0", "awsv4": "AWS Signature"}.get(auth.type, auth.type)
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Auth inherited from {inherited_from} ({label})"))
        if auth is None or auth.type == AuthorizationType.NONE.value:
            return None
        return auth

    def _apply_authorization(
        self,
        auth: Any,
        headers: dict[str, str],
        params: list[tuple[str, str]],
        variables: dict[str, dict[str, Any]] | None,
        console_logs: list[ConsoleLog] | None = None,
    ) -> tuple[dict[str, str], list[tuple[str, str]], Any]:
        """Adds header/query auth. Returns an httpx auth flow for Digest, and the resolved AWS settings
        (signing needs the final URL and body, so _build_request does it last)."""
        if auth is None:
            return headers, params, None
        resolve = lambda text: self._resolve_nested(text, variables, console_logs)  # noqa: E731
        options = auth.options or {}

        def skipped(what: str, written: str) -> tuple[dict[str, str], list[tuple[str, str]], Any]:
            # e.g. {{token}} from an imported spec that nobody has filled in yet: send without it and say so,
            # rather than a malformed "Bearer " header that the HTTP library refuses outright
            if console_logs is not None:
                hint = f" {written} has no value yet: set it in the collection's Variables or your environment." if "{{" in written else ""
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message=f"{what} is empty, so it was not sent.{hint}"))
            return headers, params, None

        if auth.type == AuthorizationType.BEARER.value:
            if not auth.token:
                raise RequestExecutionError("Bearer token is required.")
            token = resolve(auth.token).strip()
            if not token:
                return skipped("The bearer token", auth.token)
            headers["Authorization"] = f"Bearer {token}"
            return headers, params, None
        if auth.type == AuthorizationType.BASIC.value:
            if not auth.username or not auth.password:
                raise RequestExecutionError("Basic authentication requires username and password.")
            if not resolve(auth.username).strip() and not resolve(auth.password).strip():
                return skipped("Basic auth (username and password)", f"{auth.username} / {auth.password}")
            token = base64.b64encode(f"{resolve(auth.username)}:{resolve(auth.password)}".encode("utf-8")).decode("ascii")
            headers["Authorization"] = f"Basic {token}"
            return headers, params, None
        if auth.type == AuthorizationType.API_KEY.value:
            if not auth.api_key_name or not auth.api_key_value or not auth.api_key_in:
                raise RequestExecutionError("API key authentication requires name, value, and location.")
            key, value = resolve(auth.api_key_name), resolve(auth.api_key_value)
            if not value.strip():
                return skipped(f"The API key ({key})", auth.api_key_value)
            if auth.api_key_in == "header":
                headers[key] = value
            else:
                params.append((key, value))
            return headers, params, None
        if auth.type == AuthorizationType.DIGEST.value:
            if not auth.username or not auth.password:
                raise RequestExecutionError("Digest authentication requires username and password.")
            if console_logs is not None:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message="Digest auth: answering the server's challenge (the first try gets a 401)"))
            return headers, params, httpx.DigestAuth(resolve(auth.username), resolve(auth.password))
        if auth.type == AuthorizationType.OAUTH2.value:
            token = resolve(auth.token or "").strip()
            if not token:
                raise RequestExecutionError("OAuth 2.0: there is no access token yet. Open Authorization and click Get new access token, or paste one.")
            expires_at = options.get("expires_at")
            if expires_at and expires_at.isdigit() and int(expires_at) < datetime.now(timezone.utc).timestamp() and console_logs is not None:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message="OAuth 2.0: the access token has expired. Get a new one if the server rejects it."))
            if options.get("add_to") == "query":
                params.append(("access_token", token))
            else:
                prefix = options.get("header_prefix", "Bearer")
                headers["Authorization"] = f"{resolve(prefix)} {token}".strip()
            return headers, params, None
        if auth.type == AuthorizationType.AWS_V4.value:
            aws = {k: resolve(options.get(k, "")).strip() for k in ("access_key", "secret_key", "region", "service", "session_token")}
            missing = [label for key, label in (("access_key", "access key"), ("secret_key", "secret key"), ("region", "region"), ("service", "service name")) if not aws[key]]
            if missing:
                raise RequestExecutionError(f"AWS Signature needs: {', '.join(missing)}.")
            return headers, params, SimpleNamespace(aws=aws)
        raise RequestExecutionError("Unsupported authorization configuration.")

    def _build_request(self, request: Request, variables: dict[str, dict[str, Any]] | None, console_logs: list[ConsoleLog] | None = None, inherited_auth: dict | None = None, inherited_from: str = "the collection") -> PreparedRequest:
        # Same rule as the editor: a missing scheme is added after variables are filled in, so a
        # saved request (collection runner, agent) behaves exactly like the one you sent by hand.
        url = _with_default_scheme(self._resolve_nested((request.url or "").strip(), variables, console_logs))
        self._validate_url(url)
        if console_logs is not None:
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message="URL security validation passed"))
        headers = self._serialize_headers(request, variables, console_logs)
        params = self._serialize_query_parameters(request, variables, console_logs)
        auth = self._effective_auth(request, inherited_auth, console_logs, inherited_from)
        headers, params, flow = self._apply_authorization(auth, headers, params, variables, console_logs)
        body, body_headers = self._serialize_body(request, variables, console_logs)
        for key, value in body_headers.items():
            mine = [k for k in headers if k.lower() == key.lower()]
            if request.body_type == BodyType.MULTIPART.value:
                # form data needs its generated boundary: a Content-Type you typed would make it unreadable
                for k in mine:
                    if console_logs is not None and headers[k] != value:
                        console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message=f"Ignored your Content-Type header ({headers[k]}): form data is sent as multipart/form-data"))
                    del headers[k]
                headers[key] = value
            elif not mine:  # a default: your own Content-Type header wins
                headers[key] = value
        if params:
            # merge Params rows (and query auth) into the URL's own ?query; passing params= to httpx would replace it
            url, params = str(httpx.URL(url).copy_merge_params(params)), []
        if isinstance(flow, SimpleNamespace):  # AWS: sign the exact URL and body that will be sent
            final, aws = httpx.URL(url), flow.aws
            headers.update(aws_sigv4.sign(request.method, final, body, access_key=aws["access_key"], secret_key=aws["secret_key"],
                                          region=aws["region"], service=aws["service"], session_token=aws["session_token"] or None))
            if console_logs is not None:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Signed with AWS Signature v4 ({aws['service']}, {aws['region']})"))
            flow = None
        return PreparedRequest(
            method=request.method,
            url=url,
            headers=headers,
            query_params=params,
            content=body,
            timeout=float(request.timeout),
            follow_redirects=request.follow_redirects,
            verify_ssl=request.verify_ssl,
            cookies={},
            auth=flow,
        )

    async def _script_send(self, spec: dict[str, Any], console_logs: list[ConsoleLog]) -> dict[str, Any]:
        """pm.sendRequest from a script: same URL checks and safe transport as a normal send, no cookies, capped body."""
        method = str(spec.get("method") or "GET").upper()
        url = _with_default_scheme(str(spec.get("url") or "").strip())
        label = f"pm.sendRequest {method} {url}"
        try:
            await asyncio.to_thread(self._validate_url, url)
        except Exception as exc:
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message=f"{label}: {exc}"))
            return {"error": str(exc) or "That URL is not allowed."}
        headers = {str(h.get("key")): str(h.get("value", "")) for h in spec.get("headers") or [] if isinstance(h, dict) and h.get("key")}
        body = spec.get("body")
        client = await self._get_client()
        started = asyncio.get_running_loop().time()
        try:
            response = await client.request(method, url, headers=headers, content=body.encode("utf-8") if isinstance(body, str) else None, timeout=min(30.0, float(settings.request_timeout_seconds)))
            raw = response.content[:1_000_000]
            elapsed = round((asyncio.get_running_loop().time() - started) * 1000)
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"{label} -> {response.status_code} ({elapsed} ms)"))
            return {"code": response.status_code, "status": response.reason_phrase, "headers": dict(response.headers),
                    "body": raw.decode(response.encoding or "utf-8", errors="replace"), "responseTime": elapsed, "size": len(response.content)}
        except httpx.HTTPError as exc:
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="WARNING", message=f"{label} failed: {exc}"))
            return {"error": str(exc) or type(exc).__name__}
        finally:
            if self._client is None:
                await client.aclose()

    async def _get_client(self, verify: bool = True) -> httpx.AsyncClient:
        if self._client is not None:
            return self._client
        return httpx.AsyncClient(
            timeout=httpx.Timeout(settings.request_timeout_seconds),
            follow_redirects=True,
            max_redirects=settings.max_redirects,
            # every hop (redirects included) is re-checked and pinned to the checked IP
            transport=SafeTransport(verify=verify, allow_private=settings.allow_localhost_targets_enabled(), local=chain(answer_locally, self._relay)),
            trust_env=False,  # never route user requests through the server's own proxy settings
        )

    def _snapshot_request(self, request: Request, active_env_id: UUID | None) -> str:
        return json.dumps(
            {
                "id": str(request.id) if request.id else None,
                "method": request.method,
                "url": request.url,
                "body": request_bodies.without_file_data(request.body_type, request.body),  # history keeps file names, not contents
                "body_type": request.body_type,
                "timeout": request.timeout,
                "follow_redirects": request.follow_redirects,
                "verify_ssl": request.verify_ssl,
                "pre_request_script": request.pre_request_script,
                "test_script": request.test_script,
                "headers": [{"key": h.key, "value": h.value, "enabled": h.enabled} for h in request.headers],
                "query_parameters": [{"key": q.key, "value": q.value, "enabled": q.enabled} for q in request.query_parameters],
                "authorization": None if request.authorization is None else auth_values(request.authorization),
                "environment_id": str(active_env_id) if active_env_id else None,
            }
        )

    def _store_history(
        self,
        user: User,
        request: Request,
        active_env_id: UUID | None,
        duration_ms: float,
        status_code: int | None,
        response_snapshot: dict[str, Any] | None,
        execution_status: str,
        error: str | None,
    ) -> None:
        if getattr(request, "_purpose", "send") == "schema":
            return  # schema fetches stay out of History
        from app.services import workspace_access as access
        history = RequestExecutionHistory(
            user_id=user.id,
            workspace_id=request.workspace_id or access.current_workspace_id(self.db, user),
            request_id=request.id,
            request_snapshot=self._snapshot_request(request, active_env_id),
            response_snapshot=json.dumps(response_snapshot) if response_snapshot is not None else None,
            duration_ms=duration_ms,
            status_code=status_code,
            execution_status=execution_status,
            executed_at=datetime.now(timezone.utc),
            error=error,
        )
        try:
            self.repository.create_history(history)
        except Exception:
            # History is a record of the run, not part of it: a failed write must never turn a
            # successful HTTP call into an error (the user would lose the response they got).
            self.db.rollback()
            logger.exception("Could not store execution history; returning the response anyway")

    async def replay(self, user: User, history_id: UUID) -> ExecutionResponse:
        history_item = self.repository.get_history_item(history_id)
        if not history_item or history_item.user_id != user.id:
            raise RequestNotFoundError("History item not found.")
            
        try:
            req_snap = json.loads(history_item.request_snapshot)
        except Exception:
            raise RequestExecutionError("Invalid request snapshot in history.")

        # Reconstruct an in-memory Request object
        request = Request(
            id=UUID(req_snap.get("id")) if req_snap.get("id") else history_item.request_id or uuid.uuid4(),
            user_id=user.id,
            environment_id=UUID(req_snap.get("environment_id")) if req_snap.get("environment_id") else None,
            method=req_snap.get("method", "GET"),
            url=req_snap.get("url", ""),
            body=req_snap.get("body"),
            body_type=req_snap.get("body_type", BodyType.NONE.value),
            timeout=req_snap.get("timeout", 30),
            follow_redirects=req_snap.get("follow_redirects", True),
            verify_ssl=req_snap.get("verify_ssl", True),
            pre_request_script=req_snap.get("pre_request_script"),
            test_script=req_snap.get("test_script"),
        )
        request.headers = [RequestHeader(key=h["key"], value=h["value"], enabled=h.get("enabled", True)) for h in req_snap.get("headers", [])]
        request.query_parameters = [RequestQueryParameter(key=q["key"], value=q["value"], enabled=q.get("enabled", True)) for q in req_snap.get("query_parameters", [])]
        
        auth_snap = req_snap.get("authorization")
        if auth_snap:
            request.authorization = RequestAuthorization(**{**auth_values(auth_snap), "type": auth_snap.get("type") or AuthorizationType.NONE.value})
            
        return await self._execute_request_obj(user, request)

    async def execute(self, user: User, request_id: UUID) -> ExecutionResponse:
        request = self._load_request(request_id)
        self._verify_owner(request, user)
        return await self._execute_request_obj(user, request)

    def _own_folder(self, user: User, collection_id, folder_id):
        if folder_id is None or collection_id is None:
            return None
        from app.models.folder import Folder
        from app.services import workspace_access as access
        folder = self.db.get(Folder, folder_id)
        return folder.id if folder is not None and access.can_read(self.db, user, folder) and folder.collection_id == collection_id else None

    def build_transient_request(self, user: User, draft: RequestDraft) -> Request:
        """In-memory Request (never added to the session) built from editor state. If the draft
        belongs to a saved request, history is linked to it after an ownership check."""
        request_id = None
        if draft.request_id is not None:
            saved = self._load_request(draft.request_id)
            self._verify_owner(saved, user)
            request_id = saved.id
        request = Request(
            id=request_id,
            user_id=user.id,
            collection_id=draft.collection_id,
            folder_id=self._own_folder(user, draft.collection_id, draft.folder_id),
            method=draft.method.value if hasattr(draft.method, "value") else str(draft.method),
            url=_with_default_scheme(draft.url),
            body=draft.body if draft.body_type != BodyType.NONE else None,
            body_type=draft.body_type.value if hasattr(draft.body_type, "value") else str(draft.body_type),
            timeout=draft.timeout,
            follow_redirects=draft.follow_redirects,
            verify_ssl=draft.verify_ssl,
            pre_request_script=draft.pre_request_script,
            test_script=draft.test_script,
        )
        request.headers = [RequestHeader(key=r.key.strip(), value=r.value, enabled=r.enabled) for r in draft.headers if r.key.strip()]
        request.query_parameters = [RequestQueryParameter(key=r.key.strip(), value=r.value, enabled=r.enabled) for r in draft.query_parameters if r.key.strip()]
        auth = draft.authorization
        request.authorization = RequestAuthorization(**auth_values(auth))
        request._use_cookie_jar = draft.cookie_jar  # type: ignore[attr-defined]  (not a column: this send only)
        request._purpose = draft.purpose  # type: ignore[attr-defined]
        return request

    async def execute_draft(self, user: User, draft: RequestDraft) -> ExecutionResponse:
        return await self._execute_request_obj(user, self.build_transient_request(user, draft))
        
    async def _execute_request_obj(self, user: User, request: Request, run: "RunContext | None" = None) -> ExecutionResponse:
        if run is not None and run.use_environment:
            active_env = run.environment
        else:
            active_env = self._get_active_environment(user)
        variables = active_env.variables if active_env else None
        collection = self._collection_for(request, user)
        from app.services.folder_service import chained_script, folder_chain, inherited_auth
        folder_id = getattr(request, "folder_id", None)
        chain = folder_chain(self.db, folder_id) if collection is not None and folder_id is not None else []
        from app.services import workspace_access as access
        chain = [f for f in chain if access.can_read(self.db, user, f) and f.collection_id == collection.id] if chain else []
        parent_auth, parent_label, auth_holder = inherited_auth(chain, collection)
        pre_script = chained_script(chain, request.pre_request_script, "prerequest", collection)
        test_script = chained_script(chain, request.test_script, "test", collection)
        if getattr(request, "_purpose", "send") == "schema":
            test_script = None  # a schema fetch is not the request: its tests would only fail on it
        owner = self.db.get(User, user.id)  # globals live on the account row
        variables = _layer_under(owner.global_variables if owner is not None else None, _with_collection_variables(collection, variables))
        if run is not None:
            # Postman precedence: run variables > iteration data > environment
            run.next_request_set, run.next_request = False, None
            overlay = {**run.data, **run.variables}
            if overlay:
                variables = {**{k: dict(v) for k, v in (variables or {}).items()}, **{k: {"value": v, "enabled": True} for k, v in overlay.items()}}
        run_kwargs: dict[str, Any] = {}
        if run is not None:
            run_kwargs = {"iteration_data": run.data, "iteration": run.iteration, "iteration_count": run.iteration_count}
        
        console_logs: list[ConsoleLog] = []
        started_at = datetime.now(timezone.utc)
        console_logs.append(ConsoleLog(timestamp=started_at, level="REQUEST", message=f"{request.method} {request.url}"))
        
        if active_env:
            console_logs.append(ConsoleLog(timestamp=started_at, level="INFO", message=f"Environment: {active_env.name}"))
        else:
            console_logs.append(ConsoleLog(timestamp=started_at, level="INFO", message="No active environment"))
        if owner is not None and owner.global_variables:
            n = len(_enabled_values(owner.global_variables))
            console_logs.append(ConsoleLog(timestamp=started_at, level="INFO", message=f"Globals: {n} variable{'s' if n != 1 else ''}"))
        if collection is not None and (collection.variables or collection.auth):
            n = len([v for v in (collection.variables or []) if v.get("enabled", True)])
            console_logs.append(ConsoleLog(timestamp=started_at, level="INFO", message=f"Collection: {collection.name} ({n} variable{'s' if n != 1 else ''})"))

        # ---- pre-request script: may set variables and change the outgoing request
        test_results: list[dict[str, Any]] = []
        script_error: str | None = None
        pre_result: ScriptResult | None = None
        if chain:
            console_logs.append(ConsoleLog(timestamp=started_at, level="INFO", message="Folder: " + " / ".join(f.name for f in chain)))
        if has_script(pre_script):
            pre_result = await run_script_async(
                "prerequest", pre_script,
                request=self._script_request_view(request),
                environment=self._env_values(variables),
                environment_name=active_env.name if active_env else None,
                variables=dict(run.variables) if run else None,
                globals_vars=_enabled_values(owner.global_variables if owner is not None else None),
                collection_vars=_enabled_values(collection.variables if collection is not None else None),
                request_name=request.name,
                send_request=lambda spec: self._script_send(spec, console_logs),
                **run_kwargs,
            )
            variables = self._apply_script_effects(pre_result, active_env, variables, console_logs, "Pre-request script", owner=owner, collection=collection)
            if run is not None:
                run.absorb(pre_result)

        status_code: int | None = None
        reason_phrase: str | None = None
        response_headers: dict[str, str] = {}
        response_body: str | None = None
        response_size: int | None = None
        content_type: str | None = None
        cookies: dict[str, str] = {}
        redirect_count = 0
        error_text: str | None = None
        execution_status = "success"
        duration_ms = 0.0
        
        from app.services.oauth_service import refresh_if_expired  # here: oauth_service imports this module
        refreshed_auth = await refresh_if_expired(self, user, request, auth_holder, console_logs)
        if auth_holder is not None and isinstance(getattr(auth_holder, "auth", None), dict):
            parent_auth = auth_holder.auth  # a refresh saved a new token there
        try:
            if pre_result is not None and pre_result.error:
                raise RequestExecutionError(f"Pre-request script error: {pre_result.error}")
            prepared = self._build_request(request, variables, console_logs, inherited_auth=parent_auth, inherited_from=parent_label)
            if pre_result is not None and pre_result.request:
                self._apply_script_request(prepared, request, pre_result.request, variables, console_logs)
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="REQUEST", message="Request sent"))
        except Exception as exc:
            error_text = str(exc)
            execution_status = "failed"
            # console_logs already appended the error during _build_request
            self._store_history(
                user=user,
                request=request,
                active_env_id=active_env.id if active_env else None,
                duration_ms=0,
                status_code=None,
                response_snapshot={"error": error_text, "timestamp": started_at.isoformat()},
                execution_status=execution_status,
                error=error_text,
            )
            if not console_logs or console_logs[-1].level != "ERROR":
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=error_text))
            _attach_run_details(exc, console_logs, 0.0)
            raise exc

        loop = asyncio.get_running_loop()
        start_perf = loop.time()
        client = await self._get_client(verify=request.verify_ssl is not False)
        should_close = self._client is None
        use_jar = owner is not None and getattr(request, "_use_cookie_jar", True)
        jar = jar_from_rows(owner.cookie_jar) if use_jar else new_jar()
        known_cookies = names_for(jar)
        client.cookies = httpx.Cookies(jar)  # httpx sends matching cookies on every hop and collects Set-Cookie
        
        try:
            response = await client.request(
                prepared.method,
                prepared.url,
                headers=prepared.headers,
                params=prepared.query_params or None,
                content=prepared.content,
                timeout=prepared.timeout,
                follow_redirects=prepared.follow_redirects,
                **({"auth": prepared.auth} if prepared.auth is not None else {}),
            )
            status_code = response.status_code
            reason_phrase = response.reason_phrase
            if self._relay is not None and self._relay.used:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message="Sent from your computer through the Forge local helper"))
            response_headers = dict(response.headers)
            content_type = response.headers.get("content-type")
            cookies = {}
            for hop in [*response.history, response]:  # a login often sets its cookie on a redirect
                cookies.update(hop.cookies)
            redirect_count = len(response.history)
            first_request = response.history[0].request if response.history else response.request
            sent_cookie = first_request.headers.get("cookie")
            if sent_cookie:
                names = [part.split("=", 1)[0].strip() for part in sent_cookie.split(";") if part.strip()]
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Cookies sent: {', '.join(names[:20])}"))
            if use_jar:
                saved_jar = client.cookies.jar
                new = [c for c in saved_jar if (c.domain.lstrip("."), c.path, c.name) not in known_cookies]
                rows = rows_from_jar(saved_jar)
                if rows != (owner.cookie_jar or []):
                    owner.cookie_jar = rows or None
                    self.db.add(owner)
                    self.db.commit()
                for c in new[:20]:
                    console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="INFO", message=f"Saved cookie {c.name} for {c.domain.lstrip('.')}"))
            body_bytes = await response.aread()
            response_size = len(body_bytes)
            if response_size > settings.max_response_size:
                raise ResponseTooLargeError("Response too large.")
            response_body = body_bytes.decode(response.encoding or "utf-8", errors="replace")

            if has_script(test_script):
                test_result = await run_script_async(
                    "test", test_script,
                    request=self._script_request_view(request),
                    response={
                        "code": status_code, "status": reason_phrase, "headers": response_headers,
                        "body": response_body, "responseTime": round((loop.time() - start_perf) * 1000),
                        "size": response_size, "cookies": cookies,
                    },
                    environment=self._env_values(variables),
                    environment_name=active_env.name if active_env else None,
                    variables=dict(run.variables) if run else (pre_result.variables if pre_result else None),
                    globals_vars=_enabled_values(owner.global_variables if owner is not None else None),
                    collection_vars=_enabled_values(collection.variables if collection is not None else None),
                    request_name=request.name,
                    send_request=lambda spec: self._script_send(spec, console_logs),
                    **run_kwargs,
                )
                variables = self._apply_script_effects(test_result, active_env, variables, console_logs, "Test script", owner=owner, collection=collection)
                if run is not None:
                    run.absorb(test_result)
                test_results = test_result.tests
                script_error = test_result.error
                passed = sum(1 for t in test_results if t.get("passed"))
                if test_results:
                    console_logs.append(ConsoleLog(
                        timestamp=datetime.now(timezone.utc),
                        level="SUCCESS" if passed == len(test_results) else "WARNING",
                        message=f"Tests: {passed}/{len(test_results)} passed",
                    ))
        except httpx.TimeoutException as exc:
            execution_status = "failed"
            error_text = "Request timed out."
            raise RequestTimeoutError(error_text) from exc
        except httpx.TooManyRedirects as exc:
            execution_status = "failed"
            error_text = "Too many redirects."
            raise RedirectLimitExceededError(error_text) from exc
        except BlockedTargetError as exc:
            execution_status = "failed"
            error_text = "Target host is not allowed: it (or a redirect) points to a private or internal address."
            raise InvalidRequestURLError(error_text) from exc
        except httpx.ConnectError as exc:
            execution_status = "failed"
            error_text = "Connection failed."
            raise ConnectionFailureError(error_text) from exc
        except httpx.ReadTimeout as exc:
            execution_status = "failed"
            error_text = "Request timed out."
            raise RequestTimeoutError(error_text) from exc
        except httpx.UnsupportedProtocol as exc:
            execution_status = "failed"
            error_text = "Invalid URL."
            raise InvalidRequestURLError(error_text) from exc
        except httpx.LocalProtocolError as exc:
            execution_status = "failed"
            error_text = "Invalid request configuration."
            raise RequestExecutionError(error_text) from exc
        except ssl.SSLError as exc:
            execution_status = "failed"
            error_text = "SSL verification failed."
            raise SSLVerificationError(error_text) from exc
        except asyncio.CancelledError as exc:
            execution_status = "failed"
            error_text = "Request cancelled."
            raise RequestCancelledError(error_text) from exc
        except Exception as exc:
            execution_status = "failed"
            error_text = str(exc)
            console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=error_text))
            raise
        finally:
            duration_ms = (loop.time() - start_perf) * 1000
            _attach_run_details(sys.exc_info()[1], console_logs, duration_ms)  # same list: entries added below still show
            if error_text:
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="ERROR", message=error_text))
            elif status_code is not None:
                kb = round((response_size or 0) / 1024, 1)
                size_str = f"{kb} KB" if kb >= 1 else f"{response_size} B"
                dur = round(duration_ms)
                msg = f"{status_code} {reason_phrase} · {dur}ms · {size_str}"
                
                safe_url = self._resolve_nested(request.url, variables, mask_secrets=True)
                details = f"Method:\n{prepared.method}\n\nURL:\n{safe_url}\n\nEnvironment:\n{active_env.name if active_env else 'None'}\n\nStatus:\n{status_code} {reason_phrase}\n\nDuration:\n{dur} ms\n\nResponse size:\n{size_str}"
                console_logs.append(ConsoleLog(timestamp=datetime.now(timezone.utc), level="SUCCESS", message=msg, details=details))

            response_snapshot = None
            if status_code is not None:
                response_snapshot = {
                    "status_code": status_code,
                    "reason_phrase": reason_phrase,
                    "headers": response_headers,
                    "body": response_body,
                    "response_size": response_size,
                    "content_type": content_type,
                    "cookies": cookies,
                    "redirect_count": redirect_count,
                    "timestamp": started_at.isoformat(),
                    "error": error_text,
                    "test_results": test_results,
                    "script_error": script_error,
                }
            self._store_history(
                user=user,
                request=request,
                active_env_id=active_env.id if active_env else None,
                duration_ms=duration_ms,
                status_code=status_code,
                response_snapshot=response_snapshot,
                execution_status=execution_status,
                error=error_text,
            )
            if should_close:
                await client.aclose()

        return ExecutionResponse(
            status_code=status_code,
            reason_phrase=reason_phrase,
            headers=response_headers,
            body=response_body,
            response_size=response_size,
            duration_ms=duration_ms,
            content_type=content_type,
            cookies=cookies,
            redirect_count=redirect_count,
            timestamp=started_at,
            error=error_text,
            console_logs=console_logs,
            test_results=test_results,
            script_error=script_error,
            refreshed_auth=refreshed_auth,
        )

    def execute_sync(self, user: User, request_id: UUID) -> ExecutionResponse:
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(self.execute(user, request_id))
        raise RuntimeError("execute_sync cannot be called from within a running event loop.")

    def list_history(
        self,
        user: User,
        request_id: UUID,
        search: str | None = None,
        status_code: int | None = None,
        execution_status: str | None = None,
        limit: int = 20,
        offset: int = 0,
    ) -> tuple[list[RequestExecutionHistory], int]:
        request = self._load_request(request_id)
        self._verify_owner(request, user)
        return self.repository.list_history(
            request_id,
            search=search,
            status_code=status_code,
            execution_status=execution_status,
            limit=limit,
            offset=offset,
        )

    def list_global_history(
        self,
        user: User,
        search: str | None = None,
        methods: list[str] | None = None,
        status_classes: list[str] | None = None,
        duration_min: int | None = None,
        duration_max: int | None = None,
        date_min: datetime | None = None,
        collection_id: UUID | None = None,
        environment_id: UUID | None = None,
        execution_status: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict[str, Any]], int]:
        from app.services import workspace_access as access
        db_items, total = self.repository.list_global_history(
            user.id,
            workspace_id=access.current_workspace_id(self.db, user),
            search=search,
            methods=methods,
            status_classes=status_classes,
            duration_min=duration_min,
            duration_max=duration_max,
            date_min=date_min,
            collection_id=collection_id,
            environment_id=environment_id,
            execution_status=execution_status,
            limit=limit,
            offset=offset,
        )

        parsed_items = []
        for item in db_items:
            req_snap = {}
            res_snap = {}
            try:
                if item.request_snapshot:
                    req_snap = json.loads(item.request_snapshot)
            except json.JSONDecodeError:
                pass
            
            try:
                if item.response_snapshot:
                    res_snap = json.loads(item.response_snapshot)
            except json.JSONDecodeError:
                pass

            parsed_items.append({
                "id": item.id,
                "request_id": item.request_id,
                "method": req_snap.get("method", "UNKNOWN"),
                "url": req_snap.get("url", "UNKNOWN"),
                "status_code": item.status_code,
                "duration_ms": item.duration_ms,
                "response_size": res_snap.get("response_size"),
                "environment_id": req_snap.get("environment_id"),
                "executed_at": item.executed_at,
                "execution_status": item.execution_status,
            })

        return parsed_items, total

    def delete_history_item(self, user: User, history_id: UUID) -> None:
        item = self.repository.get_history_item(history_id)
        if not item or item.user_id != user.id:
            raise RequestNotFoundError("History item not found.")
        self.repository.delete_history_item(item)

    def clear_history(self, user: User, failed_only: bool = False) -> int:
        from app.services import workspace_access as access
        return self.repository.delete_history_for_user(user.id, failed_only=failed_only,
                                                       workspace_id=access.current_workspace_id(self.db, user))

    def get_global_history_item(self, user: User, history_id: UUID) -> dict[str, Any]:
        item = self.repository.get_history_item(history_id)
        if not item or item.user_id != user.id:
            raise RequestNotFoundError("History item not found.")
            
        req_snap = {}
        res_snap = None
        try:
            if item.request_snapshot:
                req_snap = json.loads(item.request_snapshot)
        except json.JSONDecodeError:
            pass
            
        try:
            if item.response_snapshot:
                res_snap = json.loads(item.response_snapshot)
        except json.JSONDecodeError:
            pass
            
        return {
            "id": item.id,
            "request_id": item.request_id,
            "method": req_snap.get("method", "GET"),
            "url": req_snap.get("url", ""),
            "status_code": item.status_code,
            "duration_ms": item.duration_ms,
            "response_size": res_snap.get("response_size") if res_snap else None,
            "environment_id": req_snap.get("environment_id"),
            "executed_at": item.executed_at,
            "execution_status": item.execution_status,
            "request_snapshot": req_snap,
            "response_snapshot": res_snap,
        }
