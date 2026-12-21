"""Add options to request authorizations (OAuth 2.0, AWS Signature)

Revision ID: 20261224_add_auth_options
Revises: 20261223_add_cookie_jar
Create Date: 2026-12-24 10:00:00.000000

"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261224_add_auth_options"
down_revision = "20261223_add_cookie_jar"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("request_authorizations", sa.Column("options", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True))


def downgrade() -> None:
    op.drop_column("request_authorizations", "options")
