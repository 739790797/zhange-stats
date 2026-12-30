"""Add tarkov_online_player_samples time-series table.

Revision ID: 20261230_0151
Revises: 20261230_0150
Create Date: 2026-12-30

MariaDB/SQLite safe: inspect-gated CREATE TABLE / CREATE INDEX and DROP on downgrade.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_0151"
down_revision: Union[str, Sequence[str], None] = "20261230_0150"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "tarkov_online_player_samples"
_INDEX = "ix_tarkov_online_player_samples_sampled_at"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())
    if _TABLE not in tables:
        op.create_table(
            _TABLE,
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("sampled_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("player_count", sa.Integer(), nullable=False),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index(_INDEX, _TABLE, ["sampled_at"], unique=False)
        return
    indexes = {idx.get("name") for idx in inspector.get_indexes(_TABLE)}
    if _INDEX not in indexes:
        op.create_index(_INDEX, _TABLE, ["sampled_at"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _TABLE not in set(inspector.get_table_names()):
        return
    indexes = {idx.get("name") for idx in inspector.get_indexes(_TABLE)}
    if _INDEX in indexes:
        op.drop_index(_INDEX, table_name=_TABLE)
    op.drop_table(_TABLE)
