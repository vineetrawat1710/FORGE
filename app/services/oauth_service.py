"""OAuth 2.0 "Get new access token".

Grants: authorization code with PKCE (RFC 6749 4.1 + RFC 7636: the "Sign in with ..." flow), client credentials
(4.4), password (4.3) and refresh token (6). The browser opens the provider's sign-in page and receives the
code on Forge's callback page; this server swaps the code for a token, so a client secret never has to live in
the page. Expired tokens are refreshed here too, just before a send (see refresh_if_expired)."""
import base64
import json
import time
from urllib.parse import parse_qsl, quote, urlencode, urlsplit, urlunsplit

import httpx

from app.core.exceptions import RequestExecutionError
from app.models.user import User
from app.schemas.oauth import OAuth2AuthorizeRequest, OAuth2TokenRequest, OAuth2TokenResponse
from app.services.execution_service import ExecutionService, _layer_under, _with_collection_variables, _with_default_scheme


class OAuthService:
    def __init__(self, db, client: httpx.AsyncClient | None = None):
        self.db = db
        self.execution = ExecutionService(db, client=client)

    def _resolver(self, user, collection_id):
        ex = self.execution
        env = ex._get_active_environment(user.id)
        variables = env.variables if env else None
        collection = ex._collection_for(type("R", (), {"collection_id": collection_id})(), user)
        owner = self.db.get(User, user.id)
        variables = _layer_under(owner.global_variables if owner is not None else None, _with_collection_variables(collection, variables))
        return lambda text: ex._resolve_nested(text, variables).strip() if text else ""  # noqa: E731

    def authorize_url(self, user, payload: OAuth2AuthorizeRequest) -> str:
        """The provider's sign-in link: response_type=code, our callback, the state, and the PKCE challenge."""
        r = self._resolver(user, payload.collection_id)
        if payload.builtin:  # Forge's own app: fixed provider URL and our client id
            from app.utils import builtin_oauth
            provider, client_id, _secret = builtin_oauth.resolve(payload.builtin)
            payload = payload.model_copy(update={"auth_url": provider.auth_url, "client_id": client_id, "scope": payload.scope or provider.default_scope})
            r = lambda text: text.strip() if text else ""  # noqa: E731  (nothing user-written left to fill in)
        base = _with_default_scheme(r(payload.auth_url))
        parts = urlsplit(base)
        if parts.scheme not in ("http", "https") or not parts.netloc:
            raise RequestExecutionError("The authorization URL must start with https:// (or http:// for a local server).")
        if not r(payload.client_id):
            raise RequestExecutionError("Enter the client ID from your OAuth app.")
        query = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True)
                 if k not in ("response_type", "client_id", "redirect_uri", "scope", "state", "code_challenge", "code_challenge_method")]
        query += [("response_type", "code"), ("client_id", r(payload.client_id)), ("redirect_uri", payload.redirect_uri)]
        if payload.scope:
            query.append(("scope", r(payload.scope)))
        if payload.audience:
            query.append(("audience", r(payload.audience)))
        query.append(("state", payload.state))
        if payload.code_challenge:
            query += [("code_challenge", payload.code_challenge), ("code_challenge_method", "S256")]
        return urlunsplit((parts.scheme, parts.netloc, parts.path, urlencode(query), ""))

    async def fetch_token(self, user, payload: OAuth2TokenRequest) -> OAuth2TokenResponse:
        ex = self.execution
        url, form, headers = self.prepare(user, payload)
        ex._validate_url(url)  # same internal-address rules as a normal send
        return await self._post(url, form, headers, payload.verify_ssl)

    async def prepare_local(self, user, payload: OAuth2TokenRequest) -> dict:
        if payload.builtin:
            raise RequestExecutionError("Forge's built-in sign-in talks to GitHub or Google directly.")
        """For a token server on the user's own computer (Keycloak on localhost...): the ready-made token request,
        variables filled in, for the page to send through the Forge local helper. Only for local addresses."""
        from app.services.local_relay import is_private_target
        url, form, headers = self.prepare(user, payload)
        host = urlsplit(url).hostname or ""
        if not await is_private_target(host):
            raise RequestExecutionError("Only a token URL on your own computer or network goes through the local helper.")
        return {"url": url, "body": urlencode(form), "headers": {**headers, "Content-Type": "application/x-www-form-urlencoded"}}

    def prepare(self, user, payload: OAuth2TokenRequest) -> tuple[str, dict, dict]:
        r = self._resolver(user, payload.collection_id)
        if payload.builtin:
            # Forge's secret goes to the provider's real token URL and nowhere else, whatever the page sent
            from app.utils import builtin_oauth
            provider, client_id, secret = builtin_oauth.resolve(payload.builtin)
            payload = payload.model_copy(update={"token_url": provider.token_url, "client_id": client_id, "client_secret": secret, "client_auth": "body"})
            resolve_user = r
            r = lambda text: text.strip() if text else ""  # noqa: E731
            if payload.grant_type == "refresh_token":
                payload = payload.model_copy(update={"refresh_token": resolve_user(payload.refresh_token)})
        url = _with_default_scheme(r(payload.token_url))
        client_id, client_secret = r(payload.client_id), r(payload.client_secret)
        form = {"grant_type": payload.grant_type}
        if payload.scope:
            form["scope"] = r(payload.scope)
        if payload.grant_type == "password":
            if not payload.username:
                raise RequestExecutionError("The password grant needs a username.")
            form["username"], form["password"] = r(payload.username), r(payload.password)
        elif payload.grant_type == "authorization_code":
            if not payload.code or not payload.redirect_uri:
                raise RequestExecutionError("Sign in first: there is no authorization code yet.")
            form.pop("scope", None)  # the scope was granted at sign-in
            form["code"], form["redirect_uri"] = payload.code, payload.redirect_uri
            if payload.code_verifier:
                form["code_verifier"] = payload.code_verifier
        elif payload.grant_type == "refresh_token":
            if not payload.refresh_token:
                raise RequestExecutionError("There is no refresh token: sign in again.")
            form["refresh_token"] = r(payload.refresh_token)
        headers = {"Accept": "application/json"}
        if client_id and not client_secret:
            form["client_id"] = client_id  # a public client (PKCE, no secret) names itself in the body
        elif client_id and payload.client_auth == "header":
            # RFC 6749 2.3.1: form-encode each part before Basic
            pair = f"{quote(client_id, safe='')}:{quote(client_secret, safe='')}"
            headers["Authorization"] = "Basic " + base64.b64encode(pair.encode("utf-8")).decode("ascii")
        elif client_id:
            form["client_id"] = client_id
            if client_secret:
                form["client_secret"] = client_secret

        return url, form, headers

    async def _post(self, url: str, form: dict, headers: dict, verify_ssl: bool) -> OAuth2TokenResponse:
        ex = self.execution
        client = await ex._get_client(verify=verify_ssl)
        try:
            response = await client.post(url, data=form, headers=headers, follow_redirects=False)
            raw = await response.aread()
        except httpx.HTTPError as exc:
            raise RequestExecutionError(f"Could not reach the token URL: {exc.__class__.__name__}.") from exc
        finally:
            if ex._client is None:
                await client.aclose()

        return parse_token_answer(response.status_code, raw)


def parse_token_answer(status_code: int, raw: bytes) -> OAuth2TokenResponse:
    """A token endpoint's answer (RFC 6749 5.1 / 5.2) -> our token, or a readable error."""
    try:
        data = json.loads(raw[:200_000] or b"{}")
    except ValueError:
        data = {}
    if not isinstance(data, dict):
        data = {}
    if status_code >= 400 or "error" in data:
        reason = data.get("error_description") or data.get("error") or f"HTTP {status_code}"
        raise RequestExecutionError(f"The token server refused: {str(reason)[:300]}")
    token = data.get("access_token")
    if not isinstance(token, str) or not token:
        raise RequestExecutionError("The token server answered without an access_token. Check the token URL.")
    expires_in = data.get("expires_in")
    try:
        expires_in = int(expires_in) if expires_in is not None else None
    except (TypeError, ValueError):
        expires_in = None
    return OAuth2TokenResponse(
        access_token=token,
        token_type=str(data["token_type"]) if data.get("token_type") else None,
        expires_in=expires_in,
        expires_at=int(time.time()) + expires_in if expires_in else None,
        refresh_token=str(data["refresh_token"]) if data.get("refresh_token") else None,
        scope=str(data["scope"]) if data.get("scope") else None,
    )


def oauth_source(request, collection) -> tuple[str, object] | None:
    """Where the OAuth 2.0 auth of a send lives: the request itself, or the folder or collection it inherits from
    (`collection` is whatever the request inherits from: a Folder or a Collection)."""
    auth = getattr(request, "authorization", None)
    kind = getattr(auth, "type", None)
    kind = kind.value if hasattr(kind, "value") else kind
    if kind == "oauth2":
        return "request", auth
    if kind == "inherit" and collection is not None and isinstance(collection.auth, dict) and collection.auth.get("type") == "oauth2":
        from app.models.folder import Folder
        return ("folder" if isinstance(collection, Folder) else "collection"), collection
    return None


async def refresh_if_expired(service, user, request, collection, console_logs) -> dict | None:
    """A token that has expired (or will within 30 s) and came with a refresh token is renewed before the send,
    and saved where it lives, like a website keeping its users signed in. Returns what changed, for the page."""
    from datetime import datetime, timezone

    from app.schemas.request import ConsoleLog

    source = oauth_source(request, collection)
    if source is None:
        return None
    where, holder = source
    auth = holder.auth if where in ("collection", "folder") else holder
    options = dict((auth.get("options") if isinstance(auth, dict) else auth.options) or {})
    expires_at = str(options.get("expires_at") or "")
    builtin = options.get("provider") if options.get("builtin") == "true" and options.get("provider") in ("github", "google") else None
    if not (expires_at.isdigit() and int(expires_at) <= time.time() + 30 and options.get("refresh_token") and (options.get("token_url") or builtin)):
        return None
    payload = OAuth2TokenRequest(
        grant_type="refresh_token", token_url=options.get("token_url") or "https://builtin.invalid", client_id=options.get("client_id", ""), builtin=builtin,
        client_secret=options.get("client_secret", ""), refresh_token=options["refresh_token"],
        client_auth="body" if options.get("client_auth") == "body" else "header",
        collection_id=getattr(request, "collection_id", None),
    )
    now = datetime.now(timezone.utc)
    try:
        fresh = await OAuthService(service.db, client=service._client).fetch_token(user, payload)
    except RequestExecutionError as exc:
        console_logs.append(ConsoleLog(timestamp=now, level="WARNING", message=f"OAuth 2.0: the token expired and could not be refreshed ({exc}). Sign in again."))
        return None
    options["refresh_token"] = fresh.refresh_token or options["refresh_token"]  # many providers send a new one each time
    if fresh.expires_at:
        options["expires_at"] = str(fresh.expires_at)
    else:
        options.pop("expires_at", None)
    if where in ("collection", "folder"):
        holder.auth = {**holder.auth, "token": fresh.access_token, "options": options}
    else:
        auth.token, auth.options = fresh.access_token, options
        saved_id = getattr(request, "id", None)
        if saved_id is not None:  # write it to the saved request too, not only this send's copy
            from app.models.request import RequestAuthorization
            row = service.db.query(RequestAuthorization).filter(RequestAuthorization.request_id == saved_id).first()
            if row is not None and row is not auth and row.type == "oauth2":
                row.token, row.options = fresh.access_token, dict(options)
    try:
        service.db.commit()
    except Exception:  # pragma: no cover - the send still goes out with the new token
        service.db.rollback()
    console_logs.append(ConsoleLog(timestamp=now, level="INFO", message=f"OAuth 2.0: the access token had expired, so Forge refreshed it ({'this request' if where == 'request' else where})."))
    return {"scope": where, "token": fresh.access_token, "options": options}
