"""Drop retired Minecraft module tables.

Revision ID: 20261204_0137
Revises: 20261201_0136
Create Date: 2026-12-04
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

from app.core.sqltypes import PortableJSON

revision: str = "20261204_0137"
down_revision: Union[str, Sequence[str], None] = "20261201_0136"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

_TABLES = (
    "minecraft_presence_segments",
    "minecraft_perf_rollups",
    "minecraft_perf_samples",
    "minecraft_server_profiles",
)


def upgrade() -> None:
    tables = set(sa.inspect(op.get_bind()).get_table_names())
    for table in _TABLES:
        if table in tables:
            op.drop_table(table)


def downgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())

    if "minecraft_server_profiles" not in tables:
        op.create_table(
            "minecraft_server_profiles",
            sa.Column("id", sa.Integer(), nullable=False),
            sa.Column("mc_version", sa.String(length=32), nullable=False, server_default="1.21.1"),
            sa.Column("loader", sa.String(length=32), nullable=False, server_default="fabric"),
            sa.Column("loader_version", sa.String(length=64), nullable=False, server_default=""),
            sa.Column("egg_id", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("startup", sa.Text(), nullable=False),
            sa.Column("mods_json", PortableJSON(), nullable=False),
            sa.Column("overrides_json", PortableJSON(), nullable=False),
            sa.Column("applied_json", PortableJSON(), nullable=True),
            sa.Column("mod_presets_json", PortableJSON(), nullable=False),
            sa.Column("mod_inventory_json", PortableJSON(), nullable=False),
            sa.Column("last_applied_at", sa.DateTime(timezone=True), nullable=True),
            sa.Column("last_apply_message", sa.Text(), nullable=True),
            sa.Column(
                "updated_at",
                sa.DateTime(timezone=True),
                nullable=False,
                server_default=sa.text("CURRENT_TIMESTAMP"),
            ),
            sa.PrimaryKeyConstraint("id"),
        )

    if "minecraft_perf_samples" not in tables:
        op.create_table(
            "minecraft_perf_samples",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("sampled_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("tps", sa.Float(), nullable=True),
            sa.Column("mspt", sa.Float(), nullable=True),
            sa.Column("entities", sa.Float(), nullable=True),
            sa.Column("chunks", sa.Float(), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_minecraft_perf_samples_sampled_at", "minecraft_perf_samples", ["sampled_at"])

    if "minecraft_perf_rollups" not in tables:
        op.create_table(
            "minecraft_perf_rollups",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("grain", sa.String(length=8), nullable=False),
            sa.Column("bucket_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("sample_count", sa.Integer(), nullable=False, server_default="0"),
            sa.Column("tps_avg", sa.Float(), nullable=True),
            sa.Column("tps_min", sa.Float(), nullable=True),
            sa.Column("tps_max", sa.Float(), nullable=True),
            sa.Column("mspt_avg", sa.Float(), nullable=True),
            sa.Column("mspt_min", sa.Float(), nullable=True),
            sa.Column("mspt_max", sa.Float(), nullable=True),
            sa.Column("entities_avg", sa.Float(), nullable=True),
            sa.Column("entities_max", sa.Float(), nullable=True),
            sa.Column("chunks_avg", sa.Float(), nullable=True),
            sa.Column("chunks_max", sa.Float(), nullable=True),
            sa.PrimaryKeyConstraint("id"),
            sa.UniqueConstraint("grain", "bucket_at", name="uq_mc_perf_rollup_grain_bucket"),
        )
        op.create_index("ix_minecraft_perf_rollups_bucket_at", "minecraft_perf_rollups", ["bucket_at"])

    if "minecraft_presence_segments" not in tables:
        op.create_table(
            "minecraft_presence_segments",
            sa.Column("id", sa.Integer(), autoincrement=True, nullable=False),
            sa.Column("player_key", sa.String(length=80), nullable=False),
            sa.Column("player_name", sa.String(length=64), nullable=False, server_default=""),
            sa.Column("player_uuid", sa.String(length=32), nullable=False, server_default=""),
            sa.Column("status", sa.String(length=16), nullable=False),
            sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("last_seen_at", sa.DateTime(timezone=True), nullable=False),
            sa.Column("ended_at", sa.DateTime(timezone=True), nullable=True),
            sa.PrimaryKeyConstraint("id"),
        )
        op.create_index("ix_minecraft_presence_segments_started_at", "minecraft_presence_segments", ["started_at"])
        op.create_index("ix_minecraft_presence_segments_ended_at", "minecraft_presence_segments", ["ended_at"])
        op.create_index("ix_mc_presence_player_started", "minecraft_presence_segments", ["player_key", "started_at"])
        op.create_index("ix_mc_presence_player_ended", "minecraft_presence_segments", ["player_key", "ended_at"])
