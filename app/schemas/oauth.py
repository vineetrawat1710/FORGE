from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class OAuth2TokenRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    grant_type: Literal["client_credentials", "password"] = "client_credentials"
    token_url: str = Field(..., min_length=1, max_length=2048)
    client_id: str = Field(default="", max_length=4096)
    client_secret: str = Field(default="", max_length=4096)
    scope: str = Field(default="", max_length=4096)
    username: str = Field(default="", max_length=4096)
    password: str = Field(default="", max_length=4096)
    client_auth: Literal["header", "body"] = "header"
    collection_id: UUID | None = None  # its variables (and globals, the active environment) fill {{...}}
    verify_ssl: bool = True


class OAuth2TokenResponse(BaseModel):
    access_token: str
    token_type: str | None = None
    expires_in: int | None = None
    expires_at: int | None = None  # unix seconds
    refresh_token: str | None = None
    scope: str | None = None
