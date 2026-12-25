"""Saved runs, monitors, API checks, notifications, pinned collections, collection docs and forks

Revision ID: 20261231_runs_monitors_docs
Revises: 20261230_workspaces
Create Date: 2026-12-31 10:00:00.000000
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql


revision = "20261231_runs_monitors_docs"
down_revision = "20261230_workspaces"
branch_labels = None
depends_on = None


def _json():
    return sa.JSON().with_variant(postgresql.JSONB(), "postgresql")


def upgrade() -> None:
    op.create_table(
        "monitors",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=True),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("environment_id", sa.Uuid(), sa.ForeignKey("environments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("interval_minutes", sa.Integer(), nullable=False, server_default="60"),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("webhook_url", sa.String(500), nullable=True),
        sa.Column("notify", sa.String(10), nullable=False, server_default="change"),
        sa.Column("created_by", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("last_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("next_run_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_status", sa.String(10), nullable=True),
        sa.Column("last_error", sa.String(255), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_monitors_workspace_id", "monitors", ["workspace_id"])
    op.create_index("ix_monitors_collection_id", "monitors", ["collection_id"])
    op.create_index("ix_monitors_next_run_at", "monitors", ["next_run_at"])

    op.create_table(
        "collection_runs",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=True),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="SET NULL"), nullable=True),
        sa.Column("collection_name", sa.String(120), nullable=False),
        sa.Column("folder_name", sa.String(120), nullable=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("source", sa.String(10), nullable=False, server_default="manual"),
        sa.Column("monitor_id", sa.Uuid(), sa.ForeignKey("monitors.id", ondelete="SET NULL"), nullable=True),
        sa.Column("environment", sa.String(100), nullable=True),
        sa.Column("iterations", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("total_requests", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("failed_requests", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("tests_passed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("tests_failed", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("duration_ms", sa.Float(), nullable=False, server_default="0"),
        sa.Column("stopped_early", sa.String(255), nullable=True),
        sa.Column("results", _json(), nullable=True),
        sa.Column("ai_summary", _json(), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_collection_runs_workspace_id", "collection_runs", ["workspace_id"])
    op.create_index("ix_collection_runs_collection_id", "collection_runs", ["collection_id"])
    op.create_index("ix_collection_runs_monitor_id", "collection_runs", ["monitor_id"])
    op.create_index("ix_collection_runs_created_at", "collection_runs", ["created_at"])

    op.create_table(
        "api_checks",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("title", sa.String(160), nullable=False),
        sa.Column("source", sa.String(2000), nullable=True),
        sa.Column("status", sa.String(12), nullable=False, server_default="planned"),
        sa.Column("plan", _json(), nullable=True),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="SET NULL"), nullable=True),
        sa.Column("environment_id", sa.Uuid(), sa.ForeignKey("environments.id", ondelete="SET NULL"), nullable=True),
        sa.Column("run_id", sa.Uuid(), sa.ForeignKey("collection_runs.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_api_checks_workspace_id", "api_checks", ["workspace_id"])
    op.create_index("ix_api_checks_created_at", "api_checks", ["created_at"])

    op.create_table(
        "notifications",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("workspace_id", sa.Uuid(), sa.ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=True),
        sa.Column("kind", sa.String(20), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("body", sa.String(500), nullable=True),
        sa.Column("link", sa.String(200), nullable=True),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_notifications_user_id", "notifications", ["user_id"])
    op.create_index("ix_notifications_created_at", "notifications", ["created_at"])

    op.create_table(
        "collection_pins",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("user_id", sa.Uuid(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("collection_id", sa.Uuid(), sa.ForeignKey("collections.id", ondelete="CASCADE"), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("user_id", "collection_id", name="uq_collection_pins_user_collection"),
    )
    op.create_index("ix_collection_pins_user_id", "collection_pins", ["user_id"])
    op.create_index("ix_collection_pins_collection_id", "collection_pins", ["collection_id"])

    with op.batch_alter_table("collections") as batch:
        batch.add_column(sa.Column("overview", sa.Text(), nullable=True))
        batch.add_column(sa.Column("docs_public_id", sa.String(32), nullable=True))
        batch.add_column(sa.Column("forked_from_id", sa.Uuid(), nullable=True))
        batch.add_column(sa.Column("fork_base", _json(), nullable=True))
        batch.add_column(sa.Column("forked_at", sa.DateTime(timezone=True), nullable=True))
        batch.create_unique_constraint("uq_collections_docs_public_id", ["docs_public_id"])
        batch.create_foreign_key("fk_collections_forked_from_id", "collections", ["forked_from_id"], ["id"], ondelete="SET NULL")
        batch.create_index("ix_collections_forked_from_id", ["forked_from_id"])


def downgrade() -> None:
    with op.batch_alter_table("collections") as batch:
        batch.drop_index("ix_collections_forked_from_id")
        batch.drop_constraint("fk_collections_forked_from_id", type_="foreignkey")
        batch.drop_constraint("uq_collections_docs_public_id", type_="unique")
        for column in ("forked_at", "fork_base", "forked_from_id", "docs_public_id", "overview"):
            batch.drop_column(column)
    op.drop_table("collection_pins")
    op.drop_table("notifications")
    op.drop_table("api_checks")
    op.drop_table("collection_runs")
    op.drop_table("monitors")
