from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, ConfigDict, Field

from app.dependencies import get_current_user
from app.schemas.user import UserResponse
from app.services import local_relay

router = APIRouter(prefix="/api/v1/relay", tags=["local helper"])


class RelayAnswer(BaseModel):
    """What the Forge local helper got back for one hop (body is base64)."""
    model_config = ConfigDict(extra="forbid")

    status: int | None = Field(default=None, ge=100, le=999)
    reason: str = Field(default="", max_length=200)
    headers: list[tuple[str, str]] = Field(default_factory=list, max_length=500)
    body: str = Field(default="", max_length=14_000_000)  # ~10 MB once decoded
    error: str | None = Field(default=None, max_length=500)


@router.post("/{relay_id}", status_code=status.HTTP_204_NO_CONTENT)
async def answer_relay(relay_id: str, answer: RelayAnswer, current_user: UserResponse = Depends(get_current_user)) -> None:
    if answer.error is None and answer.status is None:
        raise HTTPException(status_code=422, detail="Send a status or an error.")
    try:
        local_relay.deliver(relay_id, current_user.id, answer.model_dump())
    except local_relay.RelayError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
