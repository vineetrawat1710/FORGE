"""Workspaces: personal and team workspaces, members, invites, activity

Revision ID: 20261230_workspaces
Revises: 20261229_col_scripts_positions
Create Date: 2026-12-30 10:00:00.000000

Every existing user gets a personal workspace holding everything they own today, and their active environment
moves onto their membership. Collection and environment names become unique per workspace instead of per user.
"""
import uuid
from datetime import datetime, timezone

from alembic import op
import sqlalchemy as sa


revision = "20261230_workspaces"
down_revision = "20261229_col_scripts_positions"
branch_labels = None
depends_on = None

CONTENT = ("collections", "environments", "folders", "mock_servers", "requests", "request_examples")


def upgrade() -> None:
    op.create_table(
        "workspaces",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.String(255), nullable=True),
        sa.Column("is_personal", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_workspaces_id", "workspaces", ["id"])
    op.create_index("ix_workspaces_created_by", "workspaces", ["created_by"])
    op.create_table(
        "workspace_members",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("role", sa.String(10), nullable=False),
        sa.Column("active_environment_id", sa.Uuid(), sa.ForeignKey("environments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("joined_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("workspace_id", "user_id", name="uq_ws_members_ws_user"),
    )
    op.create_index("ix_workspace_members_workspace_id", "workspace_members", ["workspace_id"])
    op.create_index("ix_workspace_members_user_id", "workspace_members", ["user_id"])
    op.create_table(
        "workspace_invites",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("email", sa.String(255), nullable=False),
        sa.Column("role", sa.String(10), nullable=False),
        sa.Column("token_hash", sa.String(64), nullable=False, unique=True),
        sa.Column("invited_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("declined_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_workspace_invites_workspace_id", "workspace_invites", ["workspace_id"])
    op.create_index("ix_workspace_invites_email", "workspace_invites", ["email"])
    op.create_table(
        "workspace_activity",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("action", sa.String(20), nullable=False),
        sa.Column("target_type", sa.String(20), nullable=False),
        sa.Column("target_id", sa.String(36), nullable=True),
        sa.Column("target_name", sa.String(160), nullable=False),
        sa.Column("detail", sa.String(255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_workspace_activity_workspace_id", "workspace_activity", ["workspace_id"])
    op.create_index("ix_workspace_activity_created_at", "workspace_activity", ["created_at"])

    for table in CONTENT:
        op.add_column(table, sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=True))
        op.create_index(f"ix_{table}_workspace_id", table, ["workspace_id"])
    for table in ("collections", "requests"):
        op.add_column(table, sa.Column("updated_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True))

    # everyone's current data goes into their own personal workspace
    bind = op.get_bind()
    now = datetime.now(timezone.utc)
    users = bind.execute(sa.text("SELECT id FROM users")).fetchall()
    for (user_id,) in users:
        ws_id = uuid.uuid4()
        bind.execute(sa.text("INSERT INTO workspaces (id, name, description, is_personal, created_by, created_at, updated_at) "
                             "VALUES (:id, 'Personal workspace', NULL, :t, :u, :now, :now)"),
                     {"id": ws_id, "t": True, "u": user_id, "now": now})
        active = bind.execute(sa.text("SELECT id FROM environments WHERE user_id = :u AND is_active = :t LIMIT 1"), {"u": user_id, "t": True}).scalar()
        bind.execute(sa.text("INSERT INTO workspace_members (id, workspace_id, user_id, role, active_environment_id, joined_at) "
                             "VALUES (:id, :ws, :u, 'admin', :env, :now)"),
                     {"id": uuid.uuid4(), "ws": ws_id, "u": user_id, "env": active, "now": now})
        for table in CONTENT:
            bind.execute(sa.text(f"UPDATE {table} SET workspace_id = :ws WHERE user_id = :u"), {"ws": ws_id, "u": user_id})

    with op.batch_alter_table("collections") as batch:
        batch.drop_constraint("uq_collections_user_id_name", type_="unique")
        batch.create_unique_constraint("uq_collections_ws_name", ["workspace_id", "name"])
    with op.batch_alter_table("environments") as batch:
        batch.drop_constraint("uq_environments_user_id_name", type_="unique")
        batch.create_unique_constraint("uq_environments_ws_name", ["workspace_id", "name"])


def downgrade() -> None:
    with op.batch_alter_table("environments") as batch:
        batch.drop_constraint("uq_environments_ws_name", type_="unique")
        batch.create_unique_constraint("uq_environments_user_id_name", ["user_id", "name"])
    with op.batch_alter_table("collections") as batch:
        batch.drop_constraint("uq_collections_ws_name", type_="unique")
        batch.create_unique_constraint("uq_collections_user_id_name", ["user_id", "name"])
    for table in ("collections", "requests"):
        op.drop_column(table, "updated_by")
    for table in CONTENT:
        op.drop_index(f"ix_{table}_workspace_id", table_name=table)
        op.drop_column(table, "workspace_id")
    op.drop_table("workspace_activity")
    op.drop_table("workspace_invites")
    op.drop_table("workspace_members")
    op.drop_table("workspaces")
