"""WebSocket requests: a request kind, and its saved messages and connection settings

Revision ID: 20270102_websocket_requests
Revises: 20270101_history_workspace
Create Date: 2027-01-02 10:00:00.000000
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20270102_websocket_requests"
down_revision = "20270101_history_workspace"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("requests") as batch:
        batch.add_column(sa.Column("kind", sa.String(16), nullable=False, server_default="http"))
        batch.add_column(sa.Column("ws_config", sa.JSON().with_variant(postgresql.JSONB(), "postgresql"), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table("requests") as batch:
        batch.drop_column("ws_config")
        batch.drop_column("kind")
