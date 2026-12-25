import re
from datetime import datetime
from uuid import UUID

from app.models.request import AuthorizationType
from app.schemas.request import RequestAuthorizationBase
from pydantic import BaseModel, ConfigDict, Field, field_validator


def _trim(value: str | None) -> str | None:
    if isinstance(value, str):
        return value.strip()
    return value


class CollectionVariable(BaseModel):
    model_config = ConfigDict(extra="ignore")

    key: str = Field(..., min_length=1, max_length=255)
    value: str = Field(default="", max_length=10_000)
    enabled: bool = True

    @field_validator("key", mode="before")
    @classmethod
    def clean_key(cls, value):
        value = _trim(value)
        if value and not re.fullmatch(r"[A-Za-z0-9_]+", value):
            raise ValueError("Variable names can use letters, numbers and underscores only.")
        return value


class CollectionAuth(RequestAuthorizationBase):
    @field_validator("type")
    @classmethod
    def no_inherit(cls, value):
        if value == AuthorizationType.INHERIT:
            raise ValueError("A collection cannot inherit auth.")
        return value


def _unique_variables(value: list[CollectionVariable] | None) -> list[CollectionVariable] | None:
    if value is None:
        return value
    seen: dict[str, CollectionVariable] = {}
    for item in value:
        seen[item.key] = item  # the last one wins, like the editor shows
    return list(seen.values())


class CollectionBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    is_favorite: bool = False
    tags: list[str] = Field(default_factory=list)
    auth: CollectionAuth | None = None
    variables: list[CollectionVariable] = Field(default_factory=list, max_length=200)

    @field_validator("variables")
    @classmethod
    def unique_variables(cls, value):
        return _unique_variables(value)

    @field_validator("name", "description", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: list[str]) -> list[str]:
        cleaned = []
        for tag in value:
            if not tag or not isinstance(tag, str):
                continue
            tag = tag.strip()
            if tag:
                cleaned.append(tag)
        return list(dict.fromkeys(cleaned))


class CollectionCreate(CollectionBase):
    pass


class CollectionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    is_favorite: bool | None = None
    tags: list[str] | None = None
    auth: CollectionAuth | None = None
    variables: list[CollectionVariable] | None = Field(default=None, max_length=200)
    pre_request_script: str | None = Field(default=None, max_length=100_000)
    test_script: str | None = Field(default=None, max_length=100_000)

    @field_validator("variables")
    @classmethod
    def unique_variables(cls, value):
        return _unique_variables(value)

    @field_validator("name", "description", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @field_validator("tags")
    @classmethod
    def validate_tags(cls, value: list[str] | None) -> list[str] | None:
        if value is None:
            return value
        cleaned = []
        for tag in value:
            if not tag or not isinstance(tag, str):
                continue
            tag = tag.strip()
            if tag:
                cleaned.append(tag)
        return list(dict.fromkeys(cleaned))


class CollectionTagResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    collection_id: UUID
    name: str


class CollectionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    user_id: UUID
    workspace_id: UUID | None = None
    updated_by: UUID | None = None
    name: str
    description: str | None
    is_favorite: bool
    created_at: datetime
    updated_at: datetime
    tags: list[CollectionTagResponse] = Field(default_factory=list)
    auth: dict | None = None
    variables: list[dict] = Field(default_factory=list)
    pre_request_script: str | None = None
    test_script: str | None = None

    @field_validator("variables", mode="before")
    @classmethod
    def none_to_list(cls, value):
        return value or []
