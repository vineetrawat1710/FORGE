from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from uuid import UUID
from pydantic import BaseModel, ConfigDict, Field

from app.schemas.collection import CollectionResponse
from app.schemas.environment import EnvironmentResponse
from app.schemas.import_export import ExportResponse
from app.schemas.request import ExecutionResponse, RequestDraft, RequestResponse


class AIChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(..., min_length=1)
    context_request_id: str | None = None
    context_collection_id: str | None = None
    context_environment_id: str | None = None
    task: str | None = None
    input_size: int = Field(default=0, ge=0)
    is_openapi: bool = False
    conversation_id: str | None = None


class AIConversationCreate(BaseModel):
    title: str | None = Field(default="New Conversation", max_length=255)
    agent_type: str = Field(default="forge")
    workspace_id: str = Field(default="default")


class AIMessageResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    conversation_id: UUID
    role: str
    content: str
    # Read from the ORM attribute `metadata_` (plain `metadata` is SQLAlchemy's table MetaData), send as "metadata".
    metadata_: dict | None = Field(default=None, validation_alias="metadata_", serialization_alias="metadata")
    created_at: datetime


class AIConversationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    user_id: UUID
    workspace_id: str
    title: str | None = None
    agent_type: str
    created_at: datetime
    updated_at: datetime
    messages: list[AIMessageResponse] = Field(default_factory=list)


class AIGenerateRequestRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(..., min_length=1)


class AIWriteTestsResponse(BaseModel):
    """The response the tests are written for (what the user sees in the response panel)."""
    model_config = ConfigDict(extra="ignore")

    status_code: int = Field(ge=100, le=999)
    reason_phrase: str | None = Field(default=None, max_length=200)
    headers: dict[str, str] = Field(default_factory=dict)
    body: str | None = Field(default=None, max_length=2_000_000)
    duration_ms: float = 0
    cookies: dict[str, str] = Field(default_factory=dict)


class AIWriteTestsRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    method: str = Field(min_length=1, max_length=16)
    url: str = Field(min_length=1, max_length=8000)
    response: AIWriteTestsResponse
    existing_tests: str | None = Field(default=None, max_length=100_000)


class AIGraphQLQueryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    prompt: str = Field(min_length=1, max_length=2000)
    schema_sdl: str = Field(min_length=1, max_length=200_000)
    query: str | None = Field(default=None, max_length=20_000)
    errors: list[str] | None = Field(default=None, max_length=20)


class AIWebSocketMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    dir: str = Field(max_length=16)
    data: str = Field(default="", max_length=20_000)


class AIWebSocketRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    mode: Literal["explain", "write"]
    url: str = Field(min_length=1, max_length=2048)
    messages: list[AIWebSocketMessage] = Field(default_factory=list, max_length=200)
    prompt: str | None = Field(default=None, max_length=2000)


class AIExplainResponseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status_code: int
    headers: dict[str, str] = Field(default_factory=dict)
    body: str | None = None
    response: ExecutionResponse | None = None


class AIGenerateCodeRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: RequestResponse
    language: str = Field(..., min_length=2)


class AIDocumentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: RequestResponse
    response: ExecutionResponse | None = None


class AISearchRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(..., min_length=1)


class AIToolResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: str
    result: dict[str, object]


class AIChatResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reply: str
    tools: list[AIToolResponse] = Field(default_factory=list)


class AIGenerateRequestResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: dict[str, object]


class AISearchResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    requests: list[RequestResponse] = Field(default_factory=list)
    collections: list[CollectionResponse] = Field(default_factory=list)
    environments: list[EnvironmentResponse] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Request agent: "type a URL, ask the AI" flow
# ---------------------------------------------------------------------------

AgentVerdict = Literal["success", "redirect", "client_error", "server_error", "network_error", "not_sent", "info"]
AgentPointKind = Literal["cause", "fix", "insight", "data", "next_step", "warning"]


class AgentHistoryMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: Literal["user", "assistant"]
    content: str = Field(..., max_length=4000)


class AgentLastResponse(BaseModel):
    """The response currently shown in the response pane, if any."""

    model_config = ConfigDict(extra="ignore")

    status_code: int | None = None
    reason_phrase: str | None = None
    headers: dict[str, str] = Field(default_factory=dict)
    body: str | None = None
    duration_ms: float | None = None
    content_type: str | None = None
    test_results: list[dict[str, Any]] = Field(default_factory=list)
    script_error: str | None = None
    error: str | None = None


class AIAgentRunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(..., min_length=1, max_length=4000)
    draft: RequestDraft | None = None
    last_response: AgentLastResponse | None = None
    history: list[AgentHistoryMessage] = Field(default_factory=list, max_length=20)
    allow_mutations: bool = False
    # The one POST/PUT/PATCH/DELETE the user confirmed. With it, only that exact request may be sent.
    confirmed_request: "AgentConfirmation | None" = None


class AgentPoint(BaseModel):
    model_config = ConfigDict(extra="forbid")

    kind: AgentPointKind
    text: str
    code: str | None = None


class AgentStep(BaseModel):
    model_config = ConfigDict(extra="forbid")

    tool: str
    summary: str
    method: str | None = None
    url: str | None = None
    status_code: int | None = None
    duration_ms: float | None = None
    error: str | None = None


class AgentSuggestedRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    method: str | None = None
    url: str | None = None
    headers: list[dict[str, str]] | None = None
    query_parameters: list[dict[str, str]] | None = None
    body: str | None = None
    body_type: str | None = None
    pre_request_script: str | None = None
    test_script: str | None = None


class AgentConfirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    method: str
    url: str
    # for actions that aren't an HTTP send (create a monitor, write docs, add tests): what happens, and the button's label
    summary: str | None = None
    button: str | None = None


class AgentProposedRequest(BaseModel):
    """A request the AI proposes; nothing is saved until the user clicks to create it."""

    model_config = ConfigDict(extra="ignore")

    name: str = Field(..., min_length=1, max_length=120)
    method: str = "GET"
    url: str = Field(..., min_length=1, max_length=2048)
    description: str | None = Field(default=None, max_length=255)
    headers: list[dict[str, str]] | None = None
    query_parameters: list[dict[str, str]] | None = None
    body: str | None = None
    body_type: str | None = None
    pre_request_script: str | None = None
    test_script: str | None = None


class AIWorkspaceAgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(..., min_length=1, max_length=4000)
    conversation_id: str | None = None
    allow_mutations: bool = False
    confirmed_request: "AgentConfirmation | None" = None
    display_text: str | None = Field(default=None, max_length=300)


class AIAgentRunResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")

    reply: str
    verdict: AgentVerdict
    title: str
    points: list[AgentPoint] = Field(default_factory=list)
    status_code: int | None = None
    steps: list[AgentStep] = Field(default_factory=list)
    execution: ExecutionResponse | None = None
    suggested_request: AgentSuggestedRequest | None = None
    needs_confirmation: AgentConfirmation | None = None
    proposed_requests: list[AgentProposedRequest] = Field(default_factory=list)
    proposed_collection: str | None = None
    conversation_id: str | None = None
    # a request to localhost / the local network was not sent: the Forge local helper is needed (the UI offers to set it up)
    needs_helper: bool = False


AIAgentRunRequest.model_rebuild()
AIWorkspaceAgentRequest.model_rebuild()


class AIDiagnoseLog(BaseModel):
    model_config = ConfigDict(extra="ignore")

    level: str = Field(default="INFO", max_length=20)
    message: str = Field(default="", max_length=4000)


class AIDiagnoseTest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(default="", max_length=500)
    passed: bool = True
    error: str | None = Field(default=None, max_length=4000)


class AIDiagnoseResponse(BaseModel):
    """What the send produced: a response, or the error that stopped it."""
    model_config = ConfigDict(extra="ignore")

    status_code: int | None = Field(default=None, ge=100, le=999)
    reason_phrase: str | None = Field(default=None, max_length=200)
    headers: dict[str, str] = Field(default_factory=dict)
    body: str | None = Field(default=None, max_length=2_000_000)
    error: str | None = Field(default=None, max_length=4000)
    duration_ms: float = 0
    console_logs: list[AIDiagnoseLog] = Field(default_factory=list, max_length=500)
    test_results: list[AIDiagnoseTest] = Field(default_factory=list, max_length=500)
    script_error: str | None = Field(default=None, max_length=4000)


class AIDiagnoseRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    request: RequestDraft
    response: AIDiagnoseResponse
