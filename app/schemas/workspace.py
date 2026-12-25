from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, EmailStr, Field, field_validator

Role = Literal["admin", "editor", "viewer"]


def _trim(value):
    return value.strip() if isinstance(value, str) else value


class WorkspaceCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(..., min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)

    @field_validator("name", "description", mode="before")
    @classmethod
    def trim(cls, value):
        return _trim(value)


class WorkspaceUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = Field(default=None, max_length=255)

    @field_validator("name", "description", mode="before")
    @classmethod
    def trim(cls, value):
        return _trim(value)


class WorkspaceSummary(BaseModel):
    """A workspace in the switcher: yours, with your role."""
    id: UUID
    name: str
    description: str | None
    is_personal: bool
    role: Role
    member_count: int
    created_at: datetime


class MemberOut(BaseModel):
    user_id: UUID
    username: str
    email: str
    role: Role
    joined_at: datetime
    is_you: bool


class InviteOut(BaseModel):
    id: UUID
    email: str
    role: Role
    invited_by: str | None
    created_at: datetime
    expires_at: datetime
    expired: bool


class InviteCreated(InviteOut):
    """Only when an invite is made: the link's token (it is stored hashed, so it can't be shown again)."""
    token: str
    emailed: bool = False


class WorkspaceDetail(WorkspaceSummary):
    members: list[MemberOut]
    invites: list[InviteOut]  # admins only; empty for others
    counts: dict[str, int]


class InviteCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    email: EmailStr
    role: Role = "editor"


class MemberUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Role


class InviteAccept(BaseModel):
    model_config = ConfigDict(extra="forbid")

    token: str = Field(..., min_length=10, max_length=200)


class MyInvite(BaseModel):
    """An invite waiting for the signed-in user (matched by email)."""
    id: UUID
    workspace_id: UUID
    workspace_name: str
    role: Role
    invited_by: str | None
    created_at: datetime
    expires_at: datetime


class InvitePreview(BaseModel):
    """What an invite link is for, shown before joining."""
    workspace_name: str
    role: Role
    invited_by: str | None
    email: str
    email_matches: bool
    already_member: bool


class ActivityOut(BaseModel):
    id: UUID
    user_id: UUID | None
    username: str | None
    action: str
    target_type: str
    target_id: str | None
    target_name: str
    detail: str | None
    created_at: datetime


class MoveToWorkspace(BaseModel):
    model_config = ConfigDict(extra="forbid")

    workspace_id: UUID
    mode: Literal["move", "copy"] = "move"
