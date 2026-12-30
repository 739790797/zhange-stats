"""Distinguish successive edits of the same task ledger, even when content repeats."""

import sqlalchemy as sa
from alembic import op

revision = "20261229_0149"
down_revision = "20261229_0148"
branch_labels = None
depends_on = None

_TABLE = "tarkov_user_task_resets"


def _column():
    columns = sa.inspect(op.get_bind()).get_columns(_TABLE)
    return next((c for c in columns if c["name"] == "ledger_seq"), None)


def upgrade() -> None:
    column = _column()
    if column is None:
        op.add_column(_TABLE, sa.Column("ledger_seq", sa.BigInteger(), nullable=False, server_default=sa.text("0")))
    elif column["nullable"] or not isinstance(column["type"], sa.BigInteger):
        raise RuntimeError("Incompatible task ledger sequence column")


def downgrade() -> None:
    if _column() is None:
        return
    resets = sa.table(_TABLE, sa.column("ledger_seq", sa.BigInteger()))
    if op.get_bind().scalar(sa.select(sa.func.count()).select_from(resets).where(resets.c.ledger_seq != 0)):
        raise RuntimeError("Cannot discard active task ledger sequences")
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_column("ledger_seq")
