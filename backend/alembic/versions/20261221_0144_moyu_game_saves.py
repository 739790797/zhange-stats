"""Create moyu_game_saves table for cloud game saves.

Revision ID: 20261221_0144
Revises: 20261218_0143
Create Date: 2026-12-21
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261221_0144"
down_revision: Union[str, Sequence[str], None] = "20261218_0143"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    tables = set(inspector.get_table_names())

    if "moyu_game_saves" not in tables:
        op.create_table(
            "moyu_game_saves",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column(
                "user_id",
                sa.Integer(),
                sa.ForeignKey("users.id", name="fk_moyu_game_saves_user_id", ondelete="CASCADE"),
                nullable=False,
            ),
            sa.Column("game_id", sa.String(length=64), nullable=False),
            sa.Column("storage_json", sa.JSON(), nullable=False),
            sa.Column("indexeddb_json", sa.JSON(), nullable=True),
            sa.Column("save_bytes", sa.Integer(), nullable=False),
            sa.Column("revision", sa.Integer(), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.UniqueConstraint("user_id", "game_id", name="uq_moyu_game_saves_user_game"),
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "moyu_game_saves" in set(inspector.get_table_names()):
        op.drop_table("moyu_game_saves")
