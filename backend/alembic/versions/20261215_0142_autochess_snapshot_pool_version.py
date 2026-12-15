"""Isolate V5 autochess async PVP snapshots via pool_version."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261215_0142"
down_revision = "20261214_0141"
branch_labels = None
depends_on = None


def _has_pool_version(inspector: sa.Inspector) -> bool:
    return any(c["name"] == "pool_version" for c in inspector.get_columns("autochess_snapshots"))


def _has_pool_index(inspector: sa.Inspector) -> bool:
    return any(
        idx["name"] == "ix_autochess_snapshots_pool_round_power"
        for idx in inspector.get_indexes("autochess_snapshots")
    )


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not _has_pool_version(inspector):
        op.add_column(
            "autochess_snapshots",
            sa.Column("pool_version", sa.Integer(), server_default="1", nullable=False),
        )
    inspector = sa.inspect(bind)
    if not _has_pool_index(inspector):
        op.create_index(
            "ix_autochess_snapshots_pool_round_power",
            "autochess_snapshots",
            ["pool_version", "round_num", "power_rating"],
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _has_pool_index(inspector):
        op.drop_index("ix_autochess_snapshots_pool_round_power", table_name="autochess_snapshots")
    inspector = sa.inspect(bind)
    if _has_pool_version(inspector):
        op.drop_column("autochess_snapshots", "pool_version")
