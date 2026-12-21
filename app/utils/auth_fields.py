"""One list of auth fields, so every copy (save, duplicate, history, import, inherit) keeps them all."""
from typing import Any

AUTH_COLUMNS = ("type", "token", "username", "password", "api_key_name", "api_key_value", "api_key_in", "options")

# options keys per auth type
OAUTH2_OPTIONS = ("header_prefix", "add_to", "grant_type", "token_url", "client_id", "client_secret", "scope",
                  "username", "password", "client_auth", "expires_at",
                  # authorization code (sign in) + refresh
                  "auth_url", "use_pkce", "provider", "refresh_token", "audience",
                  "builtin")  # builtin = "true": Forge's own GitHub/Google app (server-side client id + secret)
AWS_OPTIONS = ("access_key", "secret_key", "region", "service", "session_token")
OPTION_KEYS = frozenset(OAUTH2_OPTIONS + AWS_OPTIONS)


def auth_values(src: Any) -> dict[str, Any]:
    """Auth fields of a model, schema, namespace or dict (missing ones are None)."""
    if src is None:
        return {k: None for k in AUTH_COLUMNS}
    get = src.get if isinstance(src, dict) else lambda k: getattr(src, k, None)
    out = {k: get(k) for k in AUTH_COLUMNS}
    kind = out["type"]
    out["type"] = kind.value if hasattr(kind, "value") else kind
    out["options"] = dict(out["options"]) if isinstance(out["options"], dict) else None
    return out
