from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, field_validator

MAX_DELAY_MS = 5000


class MockCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    collection_id: UUID
    name: str | None = Field(default=None, max_length=120)
    delay_ms: int = Field(default=0, ge=0, le=MAX_DELAY_MS)
    is_private: bool = False

    @field_validator("name", mode="before")
    @classmethod
    def trim(cls, value):
        return (value.strip() or None) if isinstance(value, str) else value


class MockUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    delay_ms: int | None = Field(default=None, ge=0, le=MAX_DELAY_MS)
    is_active: bool | None = None
    is_private: bool | None = None
    regenerate_key: bool = False

    @field_validator("name", mode="before")
    @classmethod
    def trim(cls, value):
        return value.strip() if isinstance(value, str) else value


class MockExampleRef(BaseModel):
    id: UUID
    name: str
    status_code: int | None
    path: str  # the path this example answers when it differs from the request's own


class MockEndpoint(BaseModel):
    request_id: UUID
    request_name: str
    method: str
    path: str
    examples: list[MockExampleRef]


class MockCall(BaseModel):
    at: str
    method: str
    path: str
    status: int
    example: str | None = None
    example_id: str | None = None
    ms: int = 0


class MockResponse(BaseModel):
    id: UUID
    collection_id: UUID
    collection_name: str
    name: str
    slug: str
    url: str
    is_active: bool
    delay_ms: int
    is_private: bool
    mock_key: str | None
    endpoint_count: int
    example_count: int
    created_at: datetime


class MockDetail(MockResponse):
    endpoints: list[MockEndpoint]
    requests_without_examples: int
    calls: list[MockCall]
