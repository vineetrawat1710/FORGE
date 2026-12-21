"""Add folders inside collections

Revision ID: 20261228_add_folders
Revises: 20261227_add_user_identities
Create Date: 2026-12-28 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261228_add_folders"
down_revision = "20261227_add_user_identities"
branch_labels = None
depends_on = None

JSON = sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "folders",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("parent_id", sa.Uuid(), sa.ForeignKey("folders.id", ondelete="CASCADE"), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.String(255), nullable=True),
        sa.Column("auth", JSON, nullable=True),
        sa.Column("pre_request_script", sa.Text(), nullable=True),
        sa.Column("test_script", sa.Text(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_folders_id", "folders", ["id"])
    op.create_index("ix_folders_user_id", "folders", ["user_id"])
    op.create_index("ix_folders_collection_id", "folders", ["collection_id"])
    op.create_index("ix_folders_parent_id", "folders", ["parent_id"])
    op.add_column("requests", sa.Column("folder_id", sa.Uuid(), sa.ForeignKey("folders.id", ondelete="SET NULL"), nullable=True))
    op.create_index("ix_requests_folder_id", "requests", ["folder_id"])


def downgrade() -> None:
    op.drop_index("ix_requests_folder_id", table_name="requests")
    op.drop_column("requests", "folder_id")
    op.drop_table("folders")
