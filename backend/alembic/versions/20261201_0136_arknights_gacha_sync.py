"""Archive official recruitment pulls and resumable per-role sync state."""

import sqlalchemy as sa
from alembic import op

revision = "20261201_0136"
down_revision = "20261201_0135"
branch_labels = None
depends_on = None

_PULLS = "arknights_gacha_official_pulls"
_STATES = "arknights_gacha_sync_states"
_INDEX = "ix_arknights_gacha_official_profile_ts"


def upgrade():
    tables = set(sa.inspect(op.get_bind()).get_table_names())
    if _PULLS not in tables:
        op.create_table(
            _PULLS,
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("profile_id", sa.Integer(), nullable=False),
            sa.Column("record_key", sa.String(length=160), nullable=False),
            sa.Column("gacha_ts_ms", sa.BigInteger(), nullable=False),
            sa.Column("position", sa.Integer(), nullable=False),
            sa.Column("pool_id", sa.String(length=64), nullable=False),
            sa.Column("pool_name", sa.String(length=128), nullable=False),
            sa.Column("operator_id", sa.String(length=64), nullable=False),
            sa.Column("operator_name", sa.String(length=128), nullable=False),
            sa.Column("rarity", sa.Integer(), nullable=False),
            sa.Column("is_new", sa.Boolean(), nullable=False),
            sa.ForeignKeyConstraint(["profile_id"], ["arknights_gacha_profiles.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("profile_id", "record_key", name="uq_arknights_gacha_official_key"),
        )
    if _INDEX not in {item["name"] for item in sa.inspect(op.get_bind()).get_indexes(_PULLS)}:
        op.create_index(_INDEX, _PULLS, ["profile_id", "gacha_ts_ms"])
    if _STATES not in tables:
        op.create_table(
            _STATES,
            sa.Column("profile_id", sa.Integer(), nullable=False),
            sa.Column("status", sa.String(length=16), nullable=False),
            sa.Column("next_attempt_at", sa.DateTime(), nullable=True),
            sa.Column("last_synced_at", sa.DateTime(), nullable=True),
            sa.Column("progress", sa.JSON(), nullable=False),
            sa.ForeignKeyConstraint(["profile_id"], ["arknights_gacha_profiles.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("profile_id"),
        )


def downgrade():
    tables = set(sa.inspect(op.get_bind()).get_table_names())
    for table in (_STATES, _PULLS):
        if table in tables:
            op.drop_table(table)
