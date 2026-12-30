"""Keep Mihoyo same-day checkin history separated by account identity."""

from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision = "20261225_0146"
down_revision = "20261225_0145"
branch_labels = None
depends_on = None

_OLD_UQ = "uq_mihoyo_checkin_day_role"
_NEW_UQ = "uq_mihoyo_checkin_day_role_account"


def _inspection() -> sa.Inspector:
    return sa.inspect(op.get_bind())


def _has_column() -> bool:
    return any(col["name"] == "account_key" for col in _inspection().get_columns("mihoyo_checkin_logs"))


def _unique_names() -> set[str]:
    return {
        str(item["name"]) for item in _inspection().get_unique_constraints("mihoyo_checkin_logs") if item.get("name")
    }


def upgrade() -> None:
    if not _has_column():
        op.add_column("mihoyo_checkin_logs", sa.Column("account_key", sa.String(length=64), nullable=True))
    names = _unique_names()
    if _OLD_UQ in names or _NEW_UQ not in names:
        with op.batch_alter_table("mihoyo_checkin_logs") as batch:
            # MariaDB 的 member_id 外键可能借用旧唯一索引，先建替代索引再删旧索引。
            if _NEW_UQ not in names:
                batch.create_unique_constraint(
                    _NEW_UQ,
                    ["member_id", "checkin_date", "game_code", "role_uid", "account_key"],
                )
            if _OLD_UQ in names:
                batch.drop_constraint(_OLD_UQ, type_="unique")


def downgrade() -> None:
    names = _unique_names()
    if _NEW_UQ in names:
        duplicate = op.get_bind().scalar(
            sa.text(
                "SELECT 1 FROM mihoyo_checkin_logs "
                "GROUP BY member_id, checkin_date, game_code, role_uid "
                "HAVING COUNT(*) > 1 LIMIT 1"
            )
        )
        if duplicate:
            raise RuntimeError("存在多个米游社账号的同日角色日志，拒绝降级合并身份")
        with op.batch_alter_table("mihoyo_checkin_logs") as batch:
            if _OLD_UQ not in names:
                batch.create_unique_constraint(_OLD_UQ, ["member_id", "checkin_date", "game_code", "role_uid"])
            batch.drop_constraint(_NEW_UQ, type_="unique")
    if _has_column():
        with op.batch_alter_table("mihoyo_checkin_logs") as batch:
            batch.drop_column("account_key")
