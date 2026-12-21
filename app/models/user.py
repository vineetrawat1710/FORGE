import uuid
from datetime import datetime, timezone

from sqlalchemy import JSON, Boolean, DateTime, String
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    email: Mapped[str] = mapped_column(String(255), unique=True, index=True, nullable=False)
    username: Mapped[str] = mapped_column(String(50), unique=True, index=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Global variables: the lowest {{...}} scope, shared by every request [{"key", "value", "enabled"}]
    global_variables: Mapped[list | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    # Cookie jar: cookies servers set (Set-Cookie), sent back on matching requests like a browser
    cookie_jar: Mapped[list | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        onupdate=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
    identities: Mapped[list["UserIdentity"]] = relationship("UserIdentity", cascade="all, delete-orphan", lazy="selectin")

    @property
    def has_password(self) -> bool:
        """Accounts made with "Continue with GitHub / Google" have none until the user sets one."""
        return not self.password_hash.startswith("!")

    @property
    def linked_providers(self) -> list[str]:
        return sorted({identity.provider for identity in self.identities})

    ai_conversations: Mapped[list["AIConversation"]] = relationship(
        "AIConversation", back_populates="user", cascade="all, delete-orphan"
    )

from app.models.ai import AIConversation
from app.models.user_identity import UserIdentity  # noqa: E402
