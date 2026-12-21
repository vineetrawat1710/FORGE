"""Add pre-request and test scripts to requests

Revision ID: 20261220_add_request_scripts
Revises: 20261004_add_ai_models
Create Date: 2026-12-20 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


revision = "20261220_add_request_scripts"
down_revision = "20261004_add_ai_models"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("requests", sa.Column("pre_request_script", sa.Text(), nullable=True))
    op.add_column("requests", sa.Column("test_script", sa.Text(), nullable=True))
    # Runs of unsaved requests have no saved request to point at.
    op.alter_column("request_execution_history", "request_id", existing_type=sa.Uuid(), nullable=True)


def downgrade() -> None:
    op.drop_column("requests", "test_script")
    op.drop_column("requests", "pre_request_script")
