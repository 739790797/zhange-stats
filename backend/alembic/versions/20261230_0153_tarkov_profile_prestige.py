"""Add account_id and prestige fields to tarkov_user_profiles.

Revision ID: 20261230_0153
Revises: 20261230_0152
Create Date: 2026-12-30

MariaDB/SQLite safe: inspect-gated batch_alter_table for columns and composite index.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_0153"
down_revision: Union[str, Sequence[str], None] = "20261230_0152"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "tarkov_user_profiles"
_INDEX = "ix_tarkov_user_profiles_mode_account"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _TABLE not in set(inspector.get_table_names()):
        return
    cols = {col["name"] for col in inspector.get_columns(_TABLE)}
    indexes = {idx["name"] for idx in inspector.get_indexes(_TABLE)}
    missing_cols = [
        ("account_id", sa.Column("account_id", sa.String(length=32), nullable=False, server_default="")),
        ("prestige_level", sa.Column("prestige_level", sa.Integer(), nullable=False, server_default="0")),
        ("prestige_source", sa.Column("prestige_source", sa.String(length=16), nullable=False, server_default="")),
        ("prestige_observed_at", sa.Column("prestige_observed_at", sa.DateTime(timezone=True), nullable=True)),
    ]
    to_add = [col for name, col in missing_cols if name not in cols]
    add_index = _INDEX not in indexes
    if not to_add and not add_index:
        return
    with op.batch_alter_table(_TABLE) as batch_op:
        for col in to_add:
            batch_op.add_column(col)
        if add_index:
            batch_op.create_index(_INDEX, ["game_mode", "account_id"], unique=False)


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _TABLE not in set(inspector.get_table_names()):
        return
    cols = {col["name"] for col in inspector.get_columns(_TABLE)}
    indexes = {idx["name"] for idx in inspector.get_indexes(_TABLE)}
    drop_index = _INDEX in indexes
    to_drop = [
        name for name in ("prestige_observed_at", "prestige_source", "prestige_level", "account_id") if name in cols
    ]
    if not drop_index and not to_drop:
        return
    with op.batch_alter_table(_TABLE) as batch_op:
        if drop_index:
            batch_op.drop_index(_INDEX)
        for name in to_drop:
            batch_op.drop_column(name)
