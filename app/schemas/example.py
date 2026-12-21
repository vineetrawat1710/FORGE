from datetime import datetime
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_EXAMPLE_BODY = 1_000_000  # characters; bigger responses are cut with a note


class ExampleHeader(BaseModel):
    model_config = ConfigDict(extra="ignore")
    key: str = Field(..., min_length=1, max_length=256)
    value: str = Field(default="", max_length=8192)


class ExampleBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=120)
    status_code: int | None = Field(default=200, ge=100, le=599)
    reason_phrase: str | None = Field(default=None, max_length=120)
    response_headers: list[ExampleHeader] = Field(default_factory=list, max_length=200)
    response_body: str | None = Field(default=None, max_length=MAX_EXAMPLE_BODY)

    @field_validator("name", mode="before")
    @classmethod
    def trim_name(cls, value):
        return value.strip() if isinstance(value, str) else value


class ExampleCreate(ExampleBase):
    # what was sent; omit it to use the request as it is saved now
    request_snapshot: dict[str, Any] | None = None


class ExampleUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    status_code: int | None = Field(default=None, ge=100, le=599)
    reason_phrase: str | None = Field(default=None, max_length=120)
    response_headers: list[ExampleHeader] | None = Field(default=None, max_length=200)
    response_body: str | None = Field(default=None, max_length=MAX_EXAMPLE_BODY)


class ExampleSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    request_id: UUID
    name: str
    status_code: int | None
    created_at: datetime


class ExampleResponse(ExampleSummary):
    reason_phrase: str | None
    response_headers: list[dict[str, str]] = Field(default_factory=list)
    response_body: str | None
    request_snapshot: dict[str, Any] | None
    updated_at: datetime

    @field_validator("response_headers", mode="before")
    @classmethod
    def none_to_list(cls, value):
        return value or []
