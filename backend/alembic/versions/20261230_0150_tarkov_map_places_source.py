"""Add source provenance column to tarkov_map_places.

Revision ID: 20261230_0150
Revises: 20261229_0149
Create Date: 2026-12-30

DEC-020: Existing rows remain 'unknown' (no automatic rewrite).
MariaDB/SQLite safe: inspect-gated ADD COLUMN and batch_alter_table on downgrade.
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261230_0150"
down_revision: Union[str, Sequence[str], None] = "20261229_0149"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLE = "tarkov_map_places"
_COLUMN = "source"


def _source_column() -> dict | None:
    inspector = sa.inspect(op.get_bind())
    if _TABLE not in set(inspector.get_table_names()):
        return None
    columns = inspector.get_columns(_TABLE)
    return next((c for c in columns if c["name"] == _COLUMN), None)


def upgrade() -> None:
    bind = op.get_bind()
    if _TABLE not in set(sa.inspect(bind).get_table_names()):
        return
    column = _source_column()
    if column is None:
        op.add_column(
            _TABLE,
            sa.Column(
                _COLUMN,
                sa.String(length=16),
                nullable=False,
                server_default="unknown",
            ),
        )
        return
    length = getattr(column.get("type"), "length", None)
    if column.get("nullable") or (isinstance(length, int) and length < 16):
        raise RuntimeError("Incompatible tarkov_map_places.source column")


def downgrade() -> None:
    if _source_column() is None:
        return
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_column(_COLUMN)
