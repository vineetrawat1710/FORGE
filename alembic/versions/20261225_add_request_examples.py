"""Add saved examples (responses saved against a request)

Revision ID: 20261225_add_request_examples
Revises: 20261224_add_auth_options
Create Date: 2026-12-25 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261225_add_request_examples"
down_revision = "20261224_add_auth_options"
branch_labels = None
depends_on = None

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "request_examples",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("request_id", sa.Uuid(), sa.ForeignKey("requests.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("status_code", sa.Integer(), nullable=True),
        sa.Column("reason_phrase", sa.String(120), nullable=True),
        sa.Column("response_headers", JSON, nullable=True),
        sa.Column("response_body", sa.Text(), nullable=True),
        sa.Column("request_snapshot", JSON, nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_request_examples_id", "request_examples", ["id"])
    op.create_index("ix_request_examples_request_id", "request_examples", ["request_id"])
    op.create_index("ix_request_examples_user_id", "request_examples", ["user_id"])


def downgrade() -> None:
    op.drop_table("request_examples")
