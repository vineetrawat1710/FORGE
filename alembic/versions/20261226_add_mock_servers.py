"""Add mock servers (serve a collection's saved examples)

Revision ID: 20261226_add_mock_servers
Revises: 20261225_add_request_examples
Create Date: 2026-12-26 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261226_add_mock_servers"
down_revision = "20261225_add_request_examples"
branch_labels = None
depends_on = None

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "mock_servers",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("slug", sa.String(32), nullable=False),
        sa.Column("is_active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("delay_ms", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("is_private", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("mock_key", sa.String(64), nullable=True),
        sa.Column("call_log", JSON, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_mock_servers_id", "mock_servers", ["id"])
    op.create_index("ix_mock_servers_user_id", "mock_servers", ["user_id"])
    op.create_index("ix_mock_servers_collection_id", "mock_servers", ["collection_id"])
    op.create_index("ix_mock_servers_slug", "mock_servers", ["slug"], unique=True)


def downgrade() -> None:
    op.drop_table("mock_servers")
