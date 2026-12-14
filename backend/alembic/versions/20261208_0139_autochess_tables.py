"""Create autochess_runs and autochess_snapshots tables.

Revision ID: 20261208_0139
Revises: 20261204_0138
Create Date: 2026-12-08
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261208_0139"
down_revision: Union[str, Sequence[str], None] = "20261204_0138"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _ensure_index(inspector: sa.Inspector, table: str, name: str, columns: list[str]) -> None:
    existing = {idx["name"] for idx in inspector.get_indexes(table)}
    if name not in existing:
        op.create_index(name, table, columns)


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "autochess_runs" not in tables:
        op.create_table(
            "autochess_runs",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("run_id", sa.String(length=64), nullable=False),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("status", sa.String(length=24), nullable=False),
            sa.Column("round_reached", sa.Integer(), nullable=False),
            sa.Column("hp_remaining", sa.Integer(), nullable=False),
            sa.Column("cleared", sa.Boolean(), nullable=False),
            sa.Column("is_endless", sa.Boolean(), nullable=False),
            sa.Column("score", sa.Integer(), nullable=False),
            sa.Column("final_board_json", sa.JSON(), nullable=True),
            sa.Column("final_items_json", sa.JSON(), nullable=True),
            sa.Column("active_state_json", sa.JSON(), nullable=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.Column("finished_at", sa.DateTime(), nullable=True),
            sa.UniqueConstraint("run_id", name="uq_autochess_runs_run_id"),
            sqlite_autoincrement=True,
        )

    inspector = sa.inspect(bind)
    _ensure_index(inspector, "autochess_runs", "ix_autochess_runs_user_status", ["user_id", "status"])
    _ensure_index(
        inspector,
        "autochess_runs",
        "ix_autochess_runs_leaderboard",
        ["status", "score", "finished_at"],
    )

    if "autochess_snapshots" not in tables:
        op.create_table(
            "autochess_snapshots",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("run_id", sa.String(length=64), nullable=False),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("round_num", sa.Integer(), nullable=False),
            sa.Column("power_rating", sa.Integer(), nullable=False),
            sa.Column("board_json", sa.JSON(), nullable=False),
            sa.Column("items_json", sa.JSON(), nullable=False),
            sa.Column("defender_wins", sa.Integer(), nullable=False),
            sa.Column("defender_losses", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sqlite_autoincrement=True,
        )

    inspector = sa.inspect(bind)
    _ensure_index(
        inspector,
        "autochess_snapshots",
        "ix_autochess_snapshots_round_power",
        ["round_num", "power_rating"],
    )
    _ensure_index(inspector, "autochess_snapshots", "ix_autochess_snapshots_user_id", ["user_id"])
    _ensure_index(inspector, "autochess_snapshots", "ix_autochess_snapshots_run_id", ["run_id"])


def downgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    if "autochess_snapshots" in tables:
        op.drop_table("autochess_snapshots")
    if "autochess_runs" in tables:
        op.drop_table("autochess_runs")
