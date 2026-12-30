"""Give each saved collection layout a per-account, per-mode revision."""

import sqlalchemy as sa
from alembic import op

revision = "20261229_0148"
down_revision = "20261225_0147"
branch_labels = None
depends_on = None

_TABLE = "tarkov_user_collection_layouts"


def _version_column():
    columns = sa.inspect(op.get_bind()).get_columns(_TABLE)
    return next((column for column in columns if column["name"] == "revision"), None)


def upgrade() -> None:
    # MariaDB may have committed the DDL before Alembic could record this revision.
    column = _version_column()
    if column is None:
        op.add_column(_TABLE, sa.Column("revision", sa.Integer(), nullable=False, server_default=sa.text("0")))
    elif column["nullable"] or not isinstance(column["type"], sa.Integer):
        raise RuntimeError("Incompatible collection layout revision column")


def downgrade() -> None:
    if _version_column() is None:
        return
    layouts = sa.table(_TABLE, sa.column("revision", sa.Integer()))
    if op.get_bind().scalar(sa.select(sa.func.count()).select_from(layouts).where(layouts.c.revision != 0)):
        raise RuntimeError("Cannot discard active collection layout revisions")
    with op.batch_alter_table(_TABLE) as batch:
        batch.drop_column("revision")
