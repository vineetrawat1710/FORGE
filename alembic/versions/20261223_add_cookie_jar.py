"""Add per-user cookie jar

Revision ID: 20261223_add_cookie_jar
Revises: 20261222_add_global_variables
Create Date: 2026-12-23 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261223_add_cookie_jar"
down_revision = "20261222_add_global_variables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("cookie_jar", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True))


def downgrade() -> None:
    op.drop_column("users", "cookie_jar")
