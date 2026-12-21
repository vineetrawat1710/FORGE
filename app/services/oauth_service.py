"""OAuth 2.0 "Get new access token": client credentials and password grants (RFC 6749 4.3, 4.4)."""
import base64
import json
import time
from urllib.parse import quote

import httpx

from app.core.exceptions import RequestExecutionError
from app.models.user import User
from app.schemas.oauth import OAuth2TokenRequest, OAuth2TokenResponse
from app.services.execution_service import ExecutionService, _layer_under, _with_collection_variables, _with_default_scheme


class OAuthService:
    def __init__(self, db, client: httpx.AsyncClient | None = None):
        self.db = db
        self.execution = ExecutionService(db, client=client)

    async def fetch_token(self, user, payload: OAuth2TokenRequest) -> OAuth2TokenResponse:
        ex = self.execution
        env = ex._get_active_environment(user.id)
        variables = env.variables if env else None
        collection = ex._collection_for(type("R", (), {"collection_id": payload.collection_id})(), user)
        owner = self.db.get(User, user.id)
        variables = _layer_under(owner.global_variables if owner is not None else None, _with_collection_variables(collection, variables))
        r = lambda text: ex._resolve_nested(text, variables).strip() if text else ""  # noqa: E731

        url = _with_default_scheme(r(payload.token_url))
        ex._validate_url(url)  # same internal-address rules as a normal send
        client_id, client_secret = r(payload.client_id), r(payload.client_secret)
        form = {"grant_type": payload.grant_type}
        if payload.scope:
            form["scope"] = r(payload.scope)
        if payload.grant_type == "password":
            if not payload.username:
                raise RequestExecutionError("The password grant needs a username.")
            form["username"], form["password"] = r(payload.username), r(payload.password)
        headers = {"Accept": "application/json"}
        if client_id and payload.client_auth == "header":
            # RFC 6749 2.3.1: form-encode each part before Basic
            pair = f"{quote(client_id, safe='')}:{quote(client_secret, safe='')}"
            headers["Authorization"] = "Basic " + base64.b64encode(pair.encode("utf-8")).decode("ascii")
        elif client_id:
            form["client_id"] = client_id
            if client_secret:
                form["client_secret"] = client_secret

        client = await ex._get_client(verify=payload.verify_ssl)
        try:
            response = await client.post(url, data=form, headers=headers, follow_redirects=False)
            raw = await response.aread()
        except httpx.HTTPError as exc:
            raise RequestExecutionError(f"Could not reach the token URL: {exc.__class__.__name__}.") from exc
        finally:
            if ex._client is None:
                await client.aclose()

        try:
            data = json.loads(raw[:200_000] or b"{}")
        except ValueError:
            data = {}
        if not isinstance(data, dict):
            data = {}
        if response.status_code >= 400 or "error" in data:
            reason = data.get("error_description") or data.get("error") or f"HTTP {response.status_code}"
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
