"""Add projectile_count to tarkov_ammo.

Revision ID: 20261230_0154
Revises: 20261230_0153
Create Date: 2026-12-30

MariaDB/SQLite safe: inspect-gated batch_alter_table for projectile_count column.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_0154"
down_revision: Union[str, Sequence[str], None] = "20261230_0153"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "tarkov_ammo"
_COLUMN = "projectile_count"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _TABLE not in set(inspector.get_table_names()):
        return
    cols = {col["name"] for col in inspector.get_columns(_TABLE)}
    if _COLUMN in cols:
        return
    with op.batch_alter_table(_TABLE) as batch_op:
        batch_op.add_column(sa.Column(_COLUMN, sa.Integer(), nullable=False, server_default="1"))


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if _TABLE not in set(inspector.get_table_names()):
        return
    cols = {col["name"] for col in inspector.get_columns(_TABLE)}
    if _COLUMN not in cols:
        return
    with op.batch_alter_table(_TABLE) as batch_op:
        batch_op.drop_column(_COLUMN)
