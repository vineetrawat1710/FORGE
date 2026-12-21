"""Forge's own OAuth apps for GitHub and Google: users sign in with nothing to register.

The client secrets live only in the server's settings. They are only ever sent to the provider's real token URL,
fixed here: a page cannot point a built-in sign-in at any other address."""
from __future__ import annotations

from dataclasses import dataclass

from app.core.config import get_settings
from app.core.exceptions import RequestExecutionError


@dataclass(frozen=True)
class Provider:
    label: str
    auth_url: str
    token_url: str
    default_scope: str


PROVIDERS = {
    "github": Provider("GitHub", "https://github.com/login/oauth/authorize", "https://github.com/login/oauth/access_token", "read:user user:email"),
    # offline + consent: Google only hands out a refresh token when asked like this
    "google": Provider("Google", "https://accounts.google.com/o/oauth2/v2/auth?access_type=offline&prompt=consent", "https://oauth2.googleapis.com/token", "openid email profile"),
}


def credentials(name: str) -> tuple[str, str] | None:
    settings = get_settings()
    client_id = getattr(settings, f"oauth_{name}_client_id", None)
    secret = getattr(settings, f"oauth_{name}_client_secret", None)
    return (client_id, secret) if client_id and secret else None


def available() -> dict[str, dict[str, str]]:
    """What the page may offer: providers whose app is configured on this server."""
    return {name: {"label": p.label, "scope": p.default_scope} for name, p in PROVIDERS.items() if credentials(name)}


def resolve(name: str | None) -> tuple[Provider, str, str]:
    provider = PROVIDERS.get(name or "")
    creds = credentials(name or "") if provider else None
    if provider is None or creds is None:
        raise RequestExecutionError("Forge's built-in sign-in is not set up for this provider. Use your own OAuth app instead.")
    return provider, creds[0], creds[1]
