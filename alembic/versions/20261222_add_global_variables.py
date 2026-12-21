"""Add per-user global variables

Revision ID: 20261222_add_global_variables
Revises: 20261221_collection_auth_vars
Create Date: 2026-12-22 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261222_add_global_variables"
down_revision = "20261221_collection_auth_vars"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("global_variables", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "global_variables")
