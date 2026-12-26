from datetime import datetime
from urllib.parse import urlparse

from app.utils.urls import with_default_scheme
from uuid import UUID

from typing import Any, Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.models.request import AuthorizationType, BodyType, HttpMethod


def _trim(value: str | None) -> str | None:
    if isinstance(value, str):
        return value.strip()
    return value


class RequestHeaderBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(..., min_length=1, max_length=255)
    value: str = Field(..., min_length=1, max_length=2048)
    description: str | None = Field(default=None, max_length=255)
    enabled: bool = True

    @field_validator("key", "value", "description", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        if not value or any(ch.isspace() for ch in value):
            raise ValueError("Header names cannot contain whitespace.")
        return value


class RequestQueryParameterBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    key: str = Field(..., min_length=1, max_length=255)
    value: str = Field(..., min_length=0, max_length=2048)
    description: str | None = Field(default=None, max_length=255)
    enabled: bool = True

    @field_validator("key", "value", "description", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @field_validator("key")
    @classmethod
    def validate_key(cls, value: str) -> str:
        if not value:
            raise ValueError("Query parameter name cannot be empty.")
        return value


def check_body(body_type, value: str | None) -> str | None:
    """Structured bodies (binary, form data, GraphQL) must be readable, and files within the size limit."""
    from app.utils.request_bodies import MAX_FILE_BYTES, BodyError, parse_file, parse_multipart
    import json as _json
    kind = getattr(body_type, "value", body_type)
    if not value or kind not in ("binary", "multipart", "graphql"):
        return value
    try:
        if kind == "graphql":
            data = _json.loads(value)
            if not isinstance(data, dict) or not isinstance(data.get("query", ""), str):
                raise ValueError
            return value
        files = [parse_file(_json.loads(value))] if kind == "binary" else [r["file"] for r in parse_multipart(value) if r["type"] == "file"]
    except (ValueError, BodyError):
        raise ValueError(f"The {kind} body is not in the expected format.") from None
    if kind == "binary" and files[0] is None:
        raise ValueError("A binary body needs a file name.")
    for f in files:
        if f and len(f["data"]) * 3 // 4 > MAX_FILE_BYTES:
            raise ValueError(f'"{f["name"]}" is larger than {MAX_FILE_BYTES // (1024 * 1024)} MB.')
    return value


class RequestAuthorizationBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: AuthorizationType = AuthorizationType.NONE
    token: str | None = Field(default=None, max_length=4096)
    username: str | None = Field(default=None, max_length=255)
    password: str | None = Field(default=None, max_length=255)
    api_key_name: str | None = Field(default=None, max_length=255)
    api_key_value: str | None = Field(default=None, max_length=4096)
    api_key_in: str | None = Field(default=None, max_length=20)
    options: dict[str, str] | None = None  # OAuth 2.0 / AWS Signature settings

    @field_validator("options", mode="before")
    @classmethod
    def validate_options(cls, value):
        from app.utils.auth_fields import OPTION_KEYS
        if value is None:
            return None
        if not isinstance(value, dict):
            raise ValueError("Auth options must be an object.")
        out: dict[str, str] = {}
        for key, item in value.items():
            if key not in OPTION_KEYS:
                raise ValueError(f"Unknown auth option: {key}.")
            if item is None or item == "":
                continue
            if not isinstance(item, (str, int, float, bool)):
                raise ValueError(f"Auth option {key} must be text.")
            text = str(item).strip()
            if len(text) > 4096:
                raise ValueError(f"Auth option {key} is too long.")
            out[key] = text
        return out or None

    @field_validator("token", "username", "password", "api_key_name", "api_key_value", "api_key_in", mode="before")
    @classmethod
    def trim_optional_strings(cls, value):
        return _trim(value)

    @field_validator("api_key_in")
    @classmethod
    def validate_api_key_in(cls, value: str | None) -> str | None:
        if value is None:
            return value
        if value not in {"header", "query"}:
            raise ValueError("API key location must be header or query.")
        return value


class WsMessage(BaseModel):
    """A saved WebSocket message, sent again with one click."""
    model_config = ConfigDict(extra="ignore")

    name: str = Field(default="Message", max_length=80)
    body: str = Field(default="", max_length=100_000)
    format: Literal["json", "text", "binary"] = "text"


class WsConfig(BaseModel):
    """A WebSocket request's saved messages and connection settings."""
    model_config = ConfigDict(extra="ignore")

    messages: list[WsMessage] = Field(default_factory=list, max_length=50)
    protocols: list[str] = Field(default_factory=list, max_length=10)
    reconnect: bool = False
    format: Literal["json", "text", "binary"] = "json"  # the composer's format


class RequestBase(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    method: HttpMethod
    url: str = Field(..., min_length=1, max_length=2048)
    body: str | None = Field(default=None)
    body_type: BodyType = BodyType.NONE
    timeout: int = Field(default=30, ge=1, le=300)
    follow_redirects: bool = True
    verify_ssl: bool = True
    is_favorite: bool = False
    pre_request_script: str | None = Field(default=None, max_length=100_000)
    test_script: str | None = Field(default=None, max_length=100_000)
    collection_id: UUID | None = None
    folder_id: UUID | None = None  # a folder of that collection
    environment_id: UUID | None = None
    headers: list[RequestHeaderBase] = Field(default_factory=list)
    query_parameters: list[RequestQueryParameterBase] = Field(default_factory=list)
    authorization: RequestAuthorizationBase = Field(default_factory=RequestAuthorizationBase)
    kind: Literal["http", "websocket"] = "http"
    ws_config: WsConfig | None = None

    @field_validator("name", "description", "body", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str) -> str:
        value = with_default_scheme(value)
        if "{{" in value:
            return value
        parsed = urlparse(value)
        if parsed.scheme not in {"http", "https", "ws", "wss"} or not parsed.netloc:
            raise ValueError("URL must be a valid http, https, ws or wss URL.")
        return value

    @model_validator(mode="after")
    def validate_body_and_type(self):
        check_body(self.body_type, self.body)
        return self


class RequestCreate(RequestBase):
    pass


class RequestUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)
    method: HttpMethod | None = None
    url: str | None = Field(default=None, max_length=2048)
    body: str | None = None
    body_type: BodyType | None = None
    timeout: int | None = Field(default=None, ge=1, le=300)
    follow_redirects: bool | None = None
    verify_ssl: bool | None = None
    is_favorite: bool | None = None
    pre_request_script: str | None = Field(default=None, max_length=100_000)
    test_script: str | None = Field(default=None, max_length=100_000)
    collection_id: UUID | None = None
    folder_id: UUID | None = None  # a folder of that collection
    environment_id: UUID | None = None
    headers: list[RequestHeaderBase] | None = None
    query_parameters: list[RequestQueryParameterBase] | None = None
    authorization: RequestAuthorizationBase | None = None
    kind: Literal["http", "websocket"] | None = None
    ws_config: WsConfig | None = None

    @field_validator("name", "description", "body", mode="before")
    @classmethod
    def trim_strings(cls, value):
        return _trim(value)

    @model_validator(mode="after")
    def validate_structured_body(self):
        if self.body_type is not None:
            check_body(self.body_type, self.body)
        return self

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str | None) -> str | None:
        if value is not None:
            value = with_default_scheme(value)
        if value is None or "{{" in value:
            return value
        parsed = urlparse(value)
        if parsed.scheme not in {"http", "https", "ws", "wss"} or not parsed.netloc:
            raise ValueError("URL must be a valid http, https, ws or wss URL.")
        return value


class DraftRow(BaseModel):
    """A key/value row from the editor. Lenient: blank keys are dropped and empty values allowed."""

    model_config = ConfigDict(extra="ignore")

    key: str = ""
    value: str = ""
    enabled: bool = True


class RequestDraft(BaseModel):
    """An unsaved request exactly as it sits in the editor, executable without saving."""

    model_config = ConfigDict(extra="ignore")

    request_id: UUID | None = None
    collection_id: UUID | None = None  # an unsaved request in a collection still uses its auth and variables
    folder_id: UUID | None = None  # ...and its folders' auth and scripts
    cookie_jar: bool = True  # send matching stored cookies and save the ones the server sets
    method: HttpMethod = HttpMethod.GET
    url: str = Field(..., min_length=1, max_length=2048)
    headers: list[DraftRow] = Field(default_factory=list)
    query_parameters: list[DraftRow] = Field(default_factory=list)
    body: str | None = None
    body_type: BodyType = BodyType.NONE
    authorization: RequestAuthorizationBase = Field(default_factory=RequestAuthorizationBase)
    timeout: int = Field(default=30, ge=1, le=300)
    follow_redirects: bool = True
    verify_ssl: bool = True
    pre_request_script: str | None = Field(default=None, max_length=100_000)
    test_script: str | None = Field(default=None, max_length=100_000)
    # "schema": the editor fetching a GraphQL schema. Sent like the request (auth, headers, helper), but kept out
    # of History and not run through the tests
    purpose: Literal["send", "schema"] = "send"

    @field_validator("url", mode="before")
    @classmethod
    def trim_url(cls, value):
        return _trim(value)

    @model_validator(mode="after")
    def validate_structured_body(self):
        check_body(self.body_type, self.body)
        return self


class RequestHeaderResponse(RequestHeaderBase):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    request_id: UUID


class RequestQueryParameterResponse(RequestQueryParameterBase):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    request_id: UUID


class RequestAuthorizationResponse(RequestAuthorizationBase):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    request_id: UUID


class RequestResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    user_id: UUID
    collection_id: UUID | None
    folder_id: UUID | None = None
    position: float | None = None
    workspace_id: UUID | None = None
    updated_by: UUID | None = None
    environment_id: UUID | None
    name: str
    description: str | None
    method: HttpMethod
    url: str
    body: str | None
    body_type: BodyType
    timeout: int
    follow_redirects: bool
    verify_ssl: bool
    is_favorite: bool
    pre_request_script: str | None = None
    test_script: str | None = None
    kind: str = "http"
    ws_config: dict | None = None
    created_at: datetime
    updated_at: datetime
    headers: list[RequestHeaderResponse] = Field(default_factory=list)
    query_parameters: list[RequestQueryParameterResponse] = Field(default_factory=list)
    authorization: RequestAuthorizationResponse | None = None


class ConsoleLog(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timestamp: datetime
    level: str  # INFO, REQUEST, SUCCESS, WARNING, ERROR
    message: str
    details: str | None = None


class TestResult(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str
    passed: bool
    skipped: bool = False
    error: str | None = None


class ExecutionResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status_code: int | None
    reason_phrase: str | None
    headers: dict[str, str]
    body: str | None
    response_size: int | None
    duration_ms: float
    content_type: str | None
    cookies: dict[str, str]
    redirect_count: int
    timestamp: datetime
    error: str | None = None
    console_logs: list[ConsoleLog] = Field(default_factory=list)
    test_results: list[TestResult] = Field(default_factory=list)
    script_error: str | None = None
    refreshed_auth: dict | None = None  # OAuth 2.0 token renewed before this send: {scope, token, options}


class ExecutionHistoryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True, extra="forbid")

    id: UUID
    request_id: UUID | None
    duration_ms: float
    status_code: int | None
    execution_status: str
    executed_at: datetime
    error: str | None


class ExecutionHistoryPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[ExecutionHistoryResponse]
    total: int
    limit: int
    offset: int


class GlobalHistoryResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: UUID
    request_id: UUID | None = None
    method: str
    url: str
    status_code: int | None = None
    duration_ms: float
    response_size: int | None = None
    environment_id: UUID | None = None
    executed_at: datetime
    execution_status: str


class GlobalHistoryDetailResponse(GlobalHistoryResponse):
    request_snapshot: dict[str, Any]
    response_snapshot: dict[str, Any] | None = None


class GlobalHistoryPage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    items: list[GlobalHistoryResponse]
    total: int
    limit: int
    offset: int
