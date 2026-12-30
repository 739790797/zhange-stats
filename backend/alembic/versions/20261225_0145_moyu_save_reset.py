"""Retain the revision of a reset Moyu save without retaining its contents."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261225_0145"
down_revision = "20261221_0144"
branch_labels = None
depends_on = None


def _has_marker() -> bool:
    return any(col["name"] == "is_deleted" for col in sa.inspect(op.get_bind()).get_columns("moyu_game_saves"))


def upgrade() -> None:
    if not _has_marker():
        op.add_column("moyu_game_saves", sa.Column("is_deleted", sa.Boolean(), nullable=False, server_default="0"))


def downgrade() -> None:
    if not _has_marker():
        return
    if op.get_bind().scalar(sa.text("SELECT 1 FROM moyu_game_saves WHERE is_deleted = 1 LIMIT 1")):
        raise RuntimeError("存在已重置的摸鱼存档，旧版不能识别其版本记录，拒绝降级")
    op.drop_column("moyu_game_saves", "is_deleted")
