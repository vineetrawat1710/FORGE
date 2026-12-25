"""Request history belongs to a workspace (it showed every workspace's sends in each one)

Revision ID: 20270101_history_workspace
Revises: 20261231_runs_monitors_docs
Create Date: 2027-01-01 10:00:00.000000
"""
from alembic import op
import sqlalchemy as sa


revision = "20270101_history_workspace"
down_revision = "20261231_runs_monitors_docs"
branch_labels = None
depends_on = None


def upgrade() -> None:
    with op.batch_alter_table("request_execution_history") as batch:
        batch.add_column(sa.Column("workspace_id", sa.Uuid(), nullable=True))
        batch.create_foreign_key("fk_history_workspace", "workspaces", ["workspace_id"], ["id"], ondelete="CASCADE")
        batch.create_index("ix_request_execution_history_workspace_id", ["workspace_id"])
    bind = op.get_bind()
    # sends of a saved request: that request's workspace
    bind.execute(sa.text(
        "UPDATE request_execution_history SET workspace_id = "
        "(SELECT r.workspace_id FROM requests r WHERE r.id = request_execution_history.request_id) "
        "WHERE request_id IS NOT NULL"))
    # the rest (deleted or never-saved requests): the sender's personal workspace
    bind.execute(sa.text(
        "UPDATE request_execution_history SET workspace_id = "
        "(SELECT w.id FROM workspaces w WHERE w.is_personal = :t AND w.created_by = request_execution_history.user_id LIMIT 1) "
        "WHERE workspace_id IS NULL"), {"t": True})


def downgrade() -> None:
    with op.batch_alter_table("request_execution_history") as batch:
        batch.drop_index("ix_request_execution_history_workspace_id")
        batch.drop_constraint("fk_history_workspace", type_="foreignkey")
        batch.drop_column("workspace_id")
