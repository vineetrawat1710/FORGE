import secrets
import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, Integer, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


def new_slug() -> str:
    """The public part of the mock URL: /mock/<slug>/... Random, so mocks cannot be guessed."""
    return secrets.token_urlsafe(9).replace("-", "x").replace("_", "z").lower()


def new_mock_key() -> str:
    return "mk_" + secrets.token_urlsafe(24)


class MockServer(Base):
    """Serves a collection's saved examples at /mock/<slug>/<path> (Postman "mock servers")."""
    __tablename__ = "mock_servers"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True, nullable=True)
    collection_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("collections.id", ondelete="CASCADE"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    slug: Mapped[str] = mapped_column(String(32), unique=True, index=True, nullable=False, default=new_slug)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    delay_ms: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    # private mocks answer only when the x-mock-key header carries this key
    is_private: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    mock_key: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # the most recent calls, newest first: [{at, method, path, status, example, example_id, ms}]
    call_log: Mapped[list | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
