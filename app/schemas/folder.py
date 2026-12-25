from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

from app.schemas.request import RequestAuthorizationBase

MAX_DEPTH = 5


def _trim(value):
    return value.strip() if isinstance(value, str) else value


class FolderCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    collection_id: UUID
    parent_id: UUID | None = None
    name: str = Field(..., min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)

    _trim_name = field_validator("name", "description", mode="before")(classmethod(lambda cls, v: _trim(v)))


class FolderUpdate(BaseModel):
    """Rename, settings, or move: a new parent (null = top of the collection) and/or another collection."""
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    auth: RequestAuthorizationBase | None = None  # type "inherit" (or null) = use the parent's
    pre_request_script: str | None = Field(default=None, max_length=100_000)
    test_script: str | None = Field(default=None, max_length=100_000)
    parent_id: UUID | None = None
    collection_id: UUID | None = None

    _trim_name = field_validator("name", "description", mode="before")(classmethod(lambda cls, v: _trim(v)))


class PlaceFolder(BaseModel):
    """Where a dragged folder lands: under parent_id (null = top of the collection), before before_id (null = last)."""
    model_config = ConfigDict(extra="forbid")

    collection_id: UUID
    parent_id: UUID | None = None
    before_id: UUID | None = None


class PlaceRequest(BaseModel):
    """Where a dragged request lands: in folder_id (null = top of the collection), before before_id (null = last)."""
    model_config = ConfigDict(extra="forbid")

    collection_id: UUID
    folder_id: UUID | None = None
    before_id: UUID | None = None


class FolderResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    collection_id: UUID
    parent_id: UUID | None
    name: str
    description: str | None
    auth: dict | None
    pre_request_script: str | None
    test_script: str | None
    position: float | None = None
    workspace_id: UUID | None = None
    created_at: datetime
    updated_at: datetime
