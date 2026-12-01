"""Add private normalized Arknights gacha history."""

import sqlalchemy as sa
from alembic import op

revision = "20261201_0135"
down_revision = "20261130_0134"
branch_labels = None
depends_on = None


_PROFILES = "arknights_gacha_profiles"
_PULLS = "arknights_gacha_pulls"


def upgrade():
    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if _PROFILES not in tables:
        op.create_table(
            _PROFILES,
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("user_id", sa.Integer(), nullable=False),
            sa.Column("uid", sa.String(length=32), nullable=False),
            sa.Column("role_name", sa.String(length=128), nullable=False),
            sa.Column("channel_name", sa.String(length=64), nullable=False),
            sa.Column("created_at", sa.DateTime(), nullable=False),
            sa.Column("updated_at", sa.DateTime(), nullable=False),
            sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("user_id", "uid", name="uq_arknights_gacha_profile_user_uid"),
        )
    inspector = sa.inspect(op.get_bind())
    if not any(index["name"] == "ix_arknights_gacha_profiles_user_id" for index in inspector.get_indexes(_PROFILES)):
        op.create_index("ix_arknights_gacha_profiles_user_id", _PROFILES, ["user_id"])

    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if _PULLS not in tables:
        op.create_table(
            _PULLS,
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("profile_id", sa.Integer(), nullable=False),
            sa.Column("gacha_ts", sa.BigInteger(), nullable=False),
            sa.Column("position", sa.Integer(), nullable=False),
            sa.Column("pool_name", sa.String(length=128), nullable=False),
            sa.Column("operator_id", sa.String(length=64), nullable=True),
            sa.Column("operator_name", sa.String(length=128), nullable=False),
            sa.Column("rarity", sa.Integer(), nullable=False),
            sa.Column("is_new", sa.Boolean(), nullable=False),
            sa.ForeignKeyConstraint(["profile_id"], [f"{_PROFILES}.id"], ondelete="CASCADE"),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("profile_id", "gacha_ts", "position", name="uq_arknights_gacha_pull_identity"),
        )
    inspector = sa.inspect(op.get_bind())
    if not any(index["name"] == "ix_arknights_gacha_pull_profile_ts" for index in inspector.get_indexes(_PULLS)):
        op.create_index("ix_arknights_gacha_pull_profile_ts", _PULLS, ["profile_id", "gacha_ts"])


def downgrade():
    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if _PULLS in tables:
        op.drop_table(_PULLS)
    inspector = sa.inspect(op.get_bind())
    tables = set(inspector.get_table_names())
    if _PROFILES in tables:
        op.drop_table(_PROFILES)
