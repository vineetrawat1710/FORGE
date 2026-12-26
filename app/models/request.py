import uuid
from datetime import datetime, timezone
from enum import Enum

from sqlalchemy import JSON, Boolean, DateTime, ForeignKey, String, Text, UniqueConstraint
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base
from app.models.collection import Collection


class HttpMethod(str, Enum):
    GET = "GET"
    POST = "POST"
    PUT = "PUT"
    PATCH = "PATCH"
    DELETE = "DELETE"
    HEAD = "HEAD"
    OPTIONS = "OPTIONS"


class BodyType(str, Enum):
    NONE = "none"
    JSON = "json"
    TEXT = "text"
    FORM = "form"
    MULTIPART = "multipart"
    XML = "xml"
    GRAPHQL = "graphql"  # {"query", "variables"} as JSON text
    BINARY = "binary"    # one file: {"name", "type", "size", "data" (base64)}


class AuthorizationType(str, Enum):
    NONE = "none"
    BEARER = "bearer"
    BASIC = "basic"
    API_KEY = "api_key"
    INHERIT = "inherit"  # use the collection's auth (Postman: "Inherit auth from parent")
    OAUTH2 = "oauth2"    # access token (+ how to get one) in options
    DIGEST = "digest"    # username/password, challenge-response
    AWS_V4 = "awsv4"     # AWS Signature Version 4; keys and scope in options


class Request(Base):
    __tablename__ = "requests"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    collection_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("collections.id", ondelete="SET NULL"), index=True, nullable=True)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True, nullable=True)
    updated_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    folder_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("folders.id", ondelete="SET NULL"), index=True, nullable=True)
    # place among its siblings after a drag; None = not reordered yet (then oldest first, after the placed ones)
    position: Mapped[float | None] = mapped_column(nullable=True)
    environment_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("environments.id", ondelete="SET NULL"), index=True, nullable=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    method: Mapped[str] = mapped_column(String(10), nullable=False)
    url: Mapped[str] = mapped_column(String(2048), nullable=False)
    # "http" (GraphQL is an http request with a graphql body) or "websocket": then `body` is the message being written
    # and ws_config holds the saved messages and connection settings
    kind: Mapped[str] = mapped_column(String(16), nullable=False, default="http", server_default="http")
    ws_config: Mapped[dict | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    body_type: Mapped[str] = mapped_column(String(20), nullable=False, default=BodyType.NONE.value)
    timeout: Mapped[int] = mapped_column(nullable=False, default=30)
    follow_redirects: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    verify_ssl: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    is_favorite: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Postman-style scripts (JavaScript), run in the sandbox in app/scripting.
    pre_request_script: Mapped[str | None] = mapped_column(Text, nullable=True)
    test_script: Mapped[str | None] = mapped_column(Text, nullable=True)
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

    headers = relationship("RequestHeader", cascade="all, delete-orphan", passive_deletes=True)
    query_parameters = relationship("RequestQueryParameter", cascade="all, delete-orphan", passive_deletes=True)
    authorization = relationship("RequestAuthorization", uselist=False, cascade="all, delete-orphan", passive_deletes=True)
    examples = relationship("RequestExample", cascade="all, delete-orphan", passive_deletes=True, order_by="RequestExample.created_at")


class RequestHeader(Base):
    __tablename__ = "request_headers"
    __table_args__ = (UniqueConstraint("request_id", "key", name="uq_request_headers_request_id_key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("requests.id", ondelete="CASCADE"), index=True, nullable=False)
    key: Mapped[str] = mapped_column(String(255), nullable=False)
    value: Mapped[str] = mapped_column(String(2048), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class RequestQueryParameter(Base):
    __tablename__ = "request_query_parameters"
    __table_args__ = (UniqueConstraint("request_id", "key", name="uq_request_query_parameters_request_id_key"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("requests.id", ondelete="CASCADE"), index=True, nullable=False)
    key: Mapped[str] = mapped_column(String(255), nullable=False)
    value: Mapped[str] = mapped_column(String(2048), nullable=False)
    description: Mapped[str | None] = mapped_column(String(255), nullable=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)


class RequestAuthorization(Base):
    __tablename__ = "request_authorizations"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("requests.id", ondelete="CASCADE"), unique=True, index=True, nullable=False)
    type: Mapped[str] = mapped_column(String(20), nullable=False, default=AuthorizationType.NONE.value)
    token: Mapped[str | None] = mapped_column(String(4096), nullable=True)
    username: Mapped[str | None] = mapped_column(String(255), nullable=True)
    password: Mapped[str | None] = mapped_column(String(255), nullable=True)
    api_key_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    api_key_value: Mapped[str | None] = mapped_column(String(4096), nullable=True)
    api_key_in: Mapped[str | None] = mapped_column(String(20), nullable=True)
    # extra settings for oauth2 / awsv4 (see app/utils/auth_fields.py for the keys)
    options: Mapped[dict | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)


class RequestExecutionHistory(Base):
    __tablename__ = "request_execution_history"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    # the workspace it was sent in: History lists only the open workspace's sends
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True, nullable=True)
    request_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("requests.id", ondelete="SET NULL"), index=True, nullable=True)
    request_snapshot: Mapped[str] = mapped_column(Text, nullable=False)
    response_snapshot: Mapped[str | None] = mapped_column(Text, nullable=True)
    duration_ms: Mapped[float] = mapped_column(nullable=False)
    status_code: Mapped[int | None] = mapped_column(nullable=True)
    execution_status: Mapped[str] = mapped_column(String(30), nullable=False)
    executed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(timezone.utc),
        nullable=False,
    )
    error: Mapped[str | None] = mapped_column(Text, nullable=True)


class RequestExample(Base):
    """A saved response for a request (Postman "examples"): documents what the API returns."""
    __tablename__ = "request_examples"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4, index=True)
    request_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("requests.id", ondelete="CASCADE"), index=True, nullable=False)
    workspace_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("workspaces.id", ondelete="CASCADE"), index=True, nullable=True)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=False)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    status_code: Mapped[int | None] = mapped_column(nullable=True)
    reason_phrase: Mapped[str | None] = mapped_column(String(120), nullable=True)
    response_headers: Mapped[list | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)  # [{"key", "value"}]
    response_body: Mapped[str | None] = mapped_column(Text, nullable=True)
    # the request as it was sent: method, url, headers, query_parameters, body_type, body (no file contents)
    request_snapshot: Mapped[dict | None] = mapped_column(JSON().with_variant(JSONB, "postgresql"), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), nullable=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc), onupdate=lambda: datetime.now(timezone.utc), nullable=False)
from app.models.folder import Folder  # noqa: E402,F401  (requests.folder_id points at it)
