"""Compare-and-set revision for autochess saves, including PVE checkpoints."""

import sqlalchemy as sa
from alembic import op

revision = "20261214_0141"
down_revision = "20261214_0140"
branch_labels = None
depends_on = None


def _has_revision() -> bool:
    return any(c["name"] == "revision" for c in sa.inspect(op.get_bind()).get_columns("autochess_runs"))


def upgrade() -> None:
    if not _has_revision():
        op.add_column("autochess_runs", sa.Column("revision", sa.String(32), nullable=True))


def downgrade() -> None:
    if _has_revision():
        op.drop_column("autochess_runs", "revision")
