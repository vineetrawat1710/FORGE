"""Add collection-level auth and variables

Revision ID: 20261221_collection_auth_vars
Revises: 20261220_add_request_scripts
Create Date: 2026-12-21 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261221_collection_auth_vars"
down_revision = "20261220_add_request_scripts"
branch_labels = None
depends_on = None


def _json():
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.add_column("collections", sa.Column("auth", _json(), nullable=True))
    op.add_column("collections", sa.Column("variables", _json(), nullable=True))


def downgrade() -> None:
    op.drop_column("collections", "variables")
    op.drop_column("collections", "auth")
