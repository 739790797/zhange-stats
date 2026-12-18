"""Add autochess game_version (backfill v0.1, default v0.2), clear snapshots, abandon v0.1 active runs."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261218_0143"
down_revision = "20261215_0142"
branch_labels = None
depends_on = None

_LEADERBOARD_INDEX = "ix_autochess_runs_leaderboard"
_NEW_LEADERBOARD_COLS = ["status", "game_version", "score", "finished_at"]
_OLD_LEADERBOARD_COLS = ["status", "score", "finished_at"]


def _get_col(inspector: sa.Inspector, table: str, name: str) -> dict | None:
    return next((c for c in inspector.get_columns(table) if c["name"] == name), None)


def _get_index(inspector: sa.Inspector, table: str, name: str) -> dict | None:
    return next((idx for idx in inspector.get_indexes(table) if idx["name"] == name), None)


def _default_is_v02(default: object) -> bool:
    text = str(default or "").strip()
    while text.startswith("(") and text.endswith(")"):
        text = text[1:-1].strip()
    return text.strip("'") == "v0.2"


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    col = _get_col(inspector, "autochess_runs", "game_version")
    if col is None:
        op.add_column("autochess_runs", sa.Column("game_version", sa.String(16), nullable=True))

    op.execute(sa.text("UPDATE autochess_runs SET game_version = 'v0.1' WHERE game_version IS NULL"))

    inspector = sa.inspect(bind)
    col = _get_col(inspector, "autochess_runs", "game_version")
    if col is not None and (bool(col.get("nullable")) or not _default_is_v02(col.get("default"))):
        with op.batch_alter_table("autochess_runs", table_kwargs={"sqlite_autoincrement": True}) as batch_op:
            batch_op.alter_column(
                "game_version",
                existing_type=sa.String(16),
                nullable=False,
                server_default="v0.2",
            )

    inspector = sa.inspect(bind)
    idx = _get_index(inspector, "autochess_runs", _LEADERBOARD_INDEX)
    if idx is not None and list(idx.get("column_names") or []) != _NEW_LEADERBOARD_COLS:
        op.drop_index(_LEADERBOARD_INDEX, table_name="autochess_runs")
        idx = None
    if idx is None:
        op.create_index(_LEADERBOARD_INDEX, "autochess_runs", _NEW_LEADERBOARD_COLS)

    # 不同版本数值与机制调整后旧镜像池不兼容，清空快照池并将遗留 v0.1 进行中对局置为放弃
    op.execute(sa.text("DELETE FROM autochess_snapshots"))
    op.execute(
        sa.text(
            "UPDATE autochess_runs SET status = 'abandoned', active_state_json = NULL "
            "WHERE status = 'active' AND game_version = 'v0.1'"
        )
    )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)

    idx = _get_index(inspector, "autochess_runs", _LEADERBOARD_INDEX)
    if idx is not None and list(idx.get("column_names") or []) != _OLD_LEADERBOARD_COLS:
        op.drop_index(_LEADERBOARD_INDEX, table_name="autochess_runs")
        idx = None

    inspector = sa.inspect(bind)
    if _get_col(inspector, "autochess_runs", "game_version") is not None:
        with op.batch_alter_table("autochess_runs", table_kwargs={"sqlite_autoincrement": True}) as batch_op:
            batch_op.drop_column("game_version")

    inspector = sa.inspect(bind)
    if _get_index(inspector, "autochess_runs", _LEADERBOARD_INDEX) is None:
        op.create_index(_LEADERBOARD_INDEX, "autochess_runs", _OLD_LEADERBOARD_COLS)
