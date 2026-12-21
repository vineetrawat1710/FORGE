from __future__ import annotations

import datetime
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field


class AIError(BaseModel):
    model_config = ConfigDict(extra="forbid")
    code: str
    message: str
    details: dict[str, Any] | None = None


class AIToolCall(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    name: str
    arguments: dict[str, Any]


class AIToolResult(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    name: str
    result: Any
    error: str | None = None


class AIAction(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: str = Field(..., description="Action type like 'create_request'")
    payload: dict[str, Any]


class AIMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    conversation_id: str
    role: str
    content: str
    metadata: dict[str, Any] | None = Field(default=None, alias="metadata_")
    created_at: datetime.datetime


class AIConversation(BaseModel):
    model_config = ConfigDict(extra="forbid")
    id: str
    user_id: str
    workspace_id: str
    title: str | None = None
    agent_type: str
    created_at: datetime.datetime
    updated_at: datetime.datetime
    messages: list[AIMessage] = Field(default_factory=list)


class AIChatRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str = Field(..., min_length=1)
    conversation_id: str | None = None
    workspace_id: str
    agent_type: Literal["forge", "request"] = "forge"


class AIChatResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    conversation_id: str
    message: AIMessage
    actions: list[AIAction] = Field(default_factory=list)
    error: AIError | None = None
