"""Freeze autochess opponents and preserve effective combat modifiers."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261214_0140"
down_revision = "20261208_0139"
branch_labels = None
depends_on = None

_COLUMNS = (("autochess_runs", "final_context_json"), ("autochess_snapshots", "combat_context_json"))


def upgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    for table, field in _COLUMNS:
        if field not in {c["name"] for c in inspector.get_columns(table)}:
            op.add_column(table, sa.Column(field, sa.JSON(), nullable=True))
    if not inspector.has_table("autochess_rounds"):
        op.create_table(
            "autochess_rounds",
            sa.Column(
                "run_id", sa.String(64), sa.ForeignKey("autochess_runs.run_id", ondelete="CASCADE"), primary_key=True
            ),
            sa.Column("round_num", sa.Integer(), primary_key=True),
            sa.Column("seed", sa.Integer(), nullable=False),
            sa.Column("opponent_json", sa.JSON(), nullable=True),
            sa.Column("published", sa.Boolean(), nullable=False),
            sa.Column("winner", sa.String(8), nullable=True),
        )


def downgrade() -> None:
    inspector = sa.inspect(op.get_bind())
    if inspector.has_table("autochess_rounds"):
        op.drop_table("autochess_rounds")
    for table, field in _COLUMNS:
        if field in {c["name"] for c in inspector.get_columns(table)}:
            op.drop_column(table, field)
