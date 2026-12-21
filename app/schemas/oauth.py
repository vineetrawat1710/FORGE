from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class OAuth2TokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grant_type: Literal["client_credentials", "password", "authorization_code", "refresh_token"] = "client_credentials"
    token_url: str = Field(..., min_length=1, max_length=2048)
    client_id: str = Field(default="", max_length=4096)
    client_secret: str = Field(default="", max_length=4096)
    scope: str = Field(default="", max_length=4096)
    username: str = Field(default="", max_length=4096)
    password: str = Field(default="", max_length=4096)
    client_auth: Literal["header", "body"] = "header"
    # authorization code: what the sign-in page sent back, and the PKCE secret that proves this browser started it
    code: str = Field(default="", max_length=4096)
    code_verifier: str = Field(default="", max_length=128)
    redirect_uri: str = Field(default="", max_length=2048)
    refresh_token: str = Field(default="", max_length=4096)
    builtin: Literal["github", "google"] | None = None  # Forge's own app: URLs and credentials come from the server
    collection_id: UUID | None = None  # its variables (and globals, the active environment) fill {{...}}
    verify_ssl: bool = True


class OAuth2AuthorizeRequest(BaseModel):
    """Builds the provider's sign-in link with {{variables}} filled in, like every other field."""
    model_config = ConfigDict(extra="forbid")

    auth_url: str = Field(default="", max_length=2048)  # not needed for a built-in app
    client_id: str = Field(default="", max_length=4096)
    scope: str = Field(default="", max_length=4096)
    audience: str = Field(default="", max_length=2048)
    redirect_uri: str = Field(..., min_length=1, max_length=2048)
    state: str = Field(..., min_length=16, max_length=128)
    code_challenge: str = Field(default="", max_length=128)
    collection_id: UUID | None = None
    builtin: Literal["github", "google"] | None = None


class OAuth2TokenResponse(BaseModel):
    access_token: str
    token_type: str | None = None
    expires_in: int | None = None
    expires_at: int | None = None  # unix seconds
    refresh_token: str | None = None
    scope: str | None = None


class OAuth2HelperAnswer(BaseModel):
    """What the local helper got back from a token server on the user's computer (body base64)."""
    model_config = ConfigDict(extra="forbid")

    status: int = Field(..., ge=100, le=999)
    body: str = Field(default="", max_length=300_000)
