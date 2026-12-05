"""Add missing foreign-key indexes and drop redundant secondary indexes.

Revision ID: 20261204_0138
Revises: 20261204_0137
Create Date: 2026-12-04
"""

from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "20261204_0138"
down_revision: Union[str, Sequence[str], None] = "20261204_0137"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# 8 FK columns lacking a leading index (accelerate ON DELETE CASCADE / SET NULL).
_ADD_FK_INDEXES: tuple[tuple[str, str, list[str]], ...] = (
    ("article_category_links", "ix_article_category_links_category_id", ["category_id"]),
    ("article_tag_links", "ix_article_tag_links_tag_id", ["tag_id"]),
    ("article_versions", "ix_article_versions_created_by_user_id", ["created_by_user_id"]),
    ("tarkov_raid_room_members", "ix_tarkov_raid_room_members_user_id", ["user_id"]),
    ("tarkov_raid_room_task_claims", "ix_tarkov_raid_room_task_claims_user_id", ["user_id"]),
    ("tarkov_raid_room_key_brings", "ix_tarkov_raid_room_key_brings_user_id", ["user_id"]),
    ("tarkov_raid_room_objective_dones", "ix_tarkov_raid_room_objective_dones_user_id", ["user_id"]),
    ("tarkov_raid_room_marks", "ix_tarkov_raid_room_marks_author_user_id", ["author_user_id"]),
)

# 13 secondary indexes strictly covered as a left-most prefix by an existing UniqueConstraint.
_REDUNDANT_INDEXES: tuple[tuple[str, str, list[str]], ...] = (
    ("arknights_gacha_pulls", "ix_arknights_gacha_pull_profile_ts", ["profile_id", "gacha_ts"]),
    ("arknights_gacha_profiles", "ix_arknights_gacha_profiles_user_id", ["user_id"]),
    ("arknights_box_snapshots", "ix_arknights_box_snapshots_member_id", ["member_id"]),
    ("arknights_rogue_raws", "ix_arknights_rogue_raws_member_id", ["member_id"]),
    ("article_versions", "ix_article_versions_article_id", ["article_id"]),
    ("endfield_attendance_raws", "ix_endfield_attendance_raws_member_id", ["member_id"]),
    ("endfield_box_raws", "ix_endfield_box_raws_member_id", ["member_id"]),
    ("exastris_box_raws", "ix_exastris_box_raws_member_id", ["member_id"]),
    ("kujiequ_attendance_raws", "ix_kujiequ_attendance_raws_member_id", ["member_id"]),
    ("kujiequ_ww_box_raws", "ix_kujiequ_ww_box_raws_member_id", ["member_id"]),
    ("mihoyo_attendance_raws", "ix_mihoyo_attendance_raws_member_id", ["member_id"]),
    ("skland_attendance_raws", "ix_skland_attendance_raws_member_id", ["member_id"]),
    ("taygedo_attendance_raws", "ix_taygedo_attendance_raws_member_id", ["member_id"]),
)


def _has_covering_index(inspector: sa.Inspector, table: str, index_name: str, cols: list[str]) -> bool:
    """Confirm another index/unique constraint covers `cols` as its left-most prefix."""
    n = len(cols)
    for uc in inspector.get_unique_constraints(table):
        uc_cols = list(uc.get("column_names") or [])
        if uc_cols[:n] == cols:
            return True
    for idx in inspector.get_indexes(table):
        if idx.get("name") == index_name:
            continue
        idx_cols = list(idx.get("column_names") or [])
        if idx_cols[:n] == cols:
            return True
    return False


def upgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())

    for table, index_name, cols in _ADD_FK_INDEXES:
        if table not in tables:
            continue
        inspector = sa.inspect(bind)
        existing = {idx["name"] for idx in inspector.get_indexes(table)}
        if index_name not in existing:
            op.create_index(index_name, table, cols)

    for table, index_name, cols in _REDUNDANT_INDEXES:
        if table not in tables:
            continue
        inspector = sa.inspect(bind)
        existing = {idx["name"] for idx in inspector.get_indexes(table)}
        if index_name in existing and _has_covering_index(inspector, table, index_name, cols):
            op.drop_index(index_name, table_name=table)


def downgrade() -> None:
    bind = op.get_bind()
    tables = set(sa.inspect(bind).get_table_names())
    is_mysql = bind.dialect.name in {"mysql", "mariadb"}

    for table, index_name, cols in _REDUNDANT_INDEXES:
        if table not in tables:
            continue
        inspector = sa.inspect(bind)
        existing = {idx["name"] for idx in inspector.get_indexes(table)}
        if index_name not in existing:
            op.create_index(index_name, table, cols)

    for table, index_name, cols in _ADD_FK_INDEXES:
        if table not in tables:
            continue
        inspector = sa.inspect(bind)
        existing = {idx["name"] for idx in inspector.get_indexes(table)}
        if index_name in existing and (not is_mysql or _has_covering_index(inspector, table, index_name, cols)):
            op.drop_index(index_name, table_name=table)
