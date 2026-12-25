"""Collection scripts; positions for reordering requests and folders

Revision ID: 20261229_collection_scripts_positions
Revises: 20261228_add_folders
Create Date: 2026-12-29 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = "20261229_collection_scripts_positions"
down_revision = "20261228_add_folders"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("collections", sa.Column("pre_request_script", sa.Text(), nullable=True))
    op.add_column("collections", sa.Column("test_script", sa.Text(), nullable=True))
    op.add_column("requests", sa.Column("position", sa.Float(), nullable=True))
    op.add_column("folders", sa.Column("position", sa.Float(), nullable=True))


def downgrade() -> None:
    op.drop_column("folders", "position")
    op.drop_column("requests", "position")
    op.drop_column("collections", "test_script")
    op.drop_column("collections", "pre_request_script")
