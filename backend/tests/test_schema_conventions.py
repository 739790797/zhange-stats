"""Schema design & naming conventions across all ORM models in Base.metadata."""

from __future__ import annotations

import ast
from pathlib import Path

import sqlalchemy as sa

import app.models  # noqa: F401
from app.core.database import Base
from app.core.migrate import _BACKEND_ROOT
from app.core.sqltypes import LongText, PortableJSON

# Legacy unnamed ForeignKeyConstraints created before explicit fk_ naming was enforced.
# Do NOT add new entries here; give every new ForeignKey / ForeignKeyConstraint an explicit `fk_...` name.
_LEGACY_UNNAMED_FOREIGN_KEYS: frozenset[tuple[str, tuple[str, ...]]] = frozenset(
    {
        ("arknights_box_snapshots", ("member_id",)),
        ("arknights_gacha_official_pulls", ("profile_id",)),
        ("arknights_gacha_profiles", ("user_id",)),
        ("arknights_gacha_pulls", ("profile_id",)),
        ("arknights_gacha_sync_states", ("profile_id",)),
        ("arknights_rogue_raws", ("member_id",)),
        ("arknights_stronghold_match_aliases", ("match_id",)),
        ("arknights_stronghold_participants", ("match_id",)),
        ("arknights_stronghold_record_aliases", ("record_id",)),
        ("arknights_stronghold_records", ("match_id",)),
        ("arknights_stronghold_records", ("role_id",)),
        ("arknights_stronghold_roles", ("member_id",)),
        ("arknights_stronghold_sync_targets", ("bind_id",)),
        ("arknights_stronghold_view_bonds", ("view_id",)),
        ("article_authors", ("user_id",)),
        ("article_category_links", ("article_id",)),
        ("article_category_links", ("category_id",)),
        ("article_comments", ("article_id",)),
        ("article_comments", ("parent_id",)),
        ("article_comments", ("user_id",)),
        ("article_tag_links", ("article_id",)),
        ("article_tag_links", ("tag_id",)),
        ("article_versions", ("article_id",)),
        ("article_versions", ("created_by_user_id",)),
        ("articles", ("author_user_id",)),
        ("autochess_rounds", ("run_id",)),
        ("autochess_runs", ("user_id",)),
        ("autochess_snapshots", ("user_id",)),
        ("checkin_role_prefs", ("member_id",)),
        ("endfield_attendance_raws", ("member_id",)),
        ("endfield_box_raws", ("member_id",)),
        ("exastris_box_raws", ("member_id",)),
        ("exilium_binds", ("member_id",)),
        ("exilium_checkin_logs", ("bind_id",)),
        ("exilium_checkin_logs", ("member_id",)),
        ("job_run_logs", ("run_id",)),
        ("kujiequ_attendance_raws", ("member_id",)),
        ("kujiequ_binds", ("member_id",)),
        ("kujiequ_checkin_logs", ("bind_id",)),
        ("kujiequ_checkin_logs", ("member_id",)),
        ("kujiequ_ww_box_raws", ("member_id",)),
        ("members", ("user_id",)),
        ("mihoyo_attendance_raws", ("member_id",)),
        ("mihoyo_binds", ("member_id",)),
        ("mihoyo_checkin_logs", ("bind_id",)),
        ("mihoyo_checkin_logs", ("member_id",)),
        ("play_sessions", ("member_id",)),
        ("presence_segments", ("member_id",)),
        ("skland_attendance_raws", ("member_id",)),
        ("skland_binds", ("member_id",)),
        ("skland_checkin_logs", ("bind_id",)),
        ("skland_checkin_logs", ("member_id",)),
        ("tarkov_raid_room_key_brings", ("room_id",)),
        ("tarkov_raid_room_key_brings", ("user_id",)),
        ("tarkov_raid_room_marks", ("author_user_id",)),
        ("tarkov_raid_room_marks", ("room_id",)),
        ("tarkov_raid_room_members", ("room_id",)),
        ("tarkov_raid_room_members", ("user_id",)),
        ("tarkov_raid_room_objective_dones", ("room_id",)),
        ("tarkov_raid_room_objective_dones", ("user_id",)),
        ("tarkov_raid_room_task_claims", ("room_id",)),
        ("tarkov_raid_room_task_claims", ("user_id",)),
        ("tarkov_raid_rooms", ("host_user_id",)),
        ("tarkov_user_collection_layouts", ("user_id",)),
        ("tarkov_user_collection_owns", ("user_id",)),
        ("tarkov_user_collection_placements", ("user_id",)),
        ("tarkov_user_hideout_levels", ("user_id",)),
        ("tarkov_user_key_owns", ("user_id",)),
        ("tarkov_user_map_filters", ("user_id",)),
        ("tarkov_user_profiles", ("user_id",)),
        ("tarkov_user_raid_logs", ("user_id",)),
        ("tarkov_user_raid_preps", ("user_id",)),
        ("tarkov_user_task_cleareds", ("user_id",)),
        ("tarkov_user_task_dones", ("user_id",)),
        ("tarkov_user_task_faileds", ("user_id",)),
        ("tarkov_user_task_objective_dones", ("user_id",)),
        ("tarkov_user_task_resets", ("user_id",)),
        ("tarkov_user_task_starteds", ("user_id",)),
        ("taygedo_attendance_raws", ("member_id",)),
        ("taygedo_binds", ("member_id",)),
        ("taygedo_checkin_logs", ("bind_id",)),
        ("taygedo_checkin_logs", ("member_id",)),
        ("user_files", ("owner_user_id",)),
    }
)

# Legacy column-level `unique=True` constraints created without explicit `uq_...` names.
# Do NOT add new entries here; define UniqueConstraint(..., name="uq_...") in __table_args__.
_LEGACY_UNNAMED_UNIQUE_CONSTRAINTS: frozenset[tuple[str, tuple[str, ...]]] = frozenset(
    {
        ("arknights_stronghold_matches", ("source_key",)),
        ("article_categories", ("slug",)),
        ("article_tags", ("slug",)),
        ("articles", ("slug",)),
        ("exilium_binds", ("member_id",)),
        ("kujiequ_binds", ("member_id",)),
        ("members", ("user_id",)),
        ("mihoyo_binds", ("member_id",)),
        ("skland_binds", ("member_id",)),
        ("tarkov_raid_rooms", ("public_id",)),
        ("taygedo_binds", ("member_id",)),
    }
)

# Legacy non-raw `*_json` columns still stored as plain Text.
# New structured JSON columns must use `PortableJSON` (or `LongText` only for oversized/gz1 raw dumps).
_LEGACY_TEXT_JSON_COLUMNS: frozenset[str] = frozenset(
    {
        "exilium_checkin_logs.awards_json",
        "kujiequ_checkin_logs.awards_json",
        "mihoyo_checkin_logs.awards_json",
        "skland_checkin_logs.awards_json",
        "tarkov_guns.allowed_ammo_json",
        "tarkov_guns.fire_modes_json",
        "tarkov_raid_room_members.started_task_ids_json",
        "taygedo_checkin_logs.awards_json",
    }
)

# Explicit account-anonymization handling for every FK referencing `users.id` outside PERSONAL_TARKOV_MODELS.
# Because anonymize_user_account() retains the anonymized `users` row (display_name="已注销用户", username="deleted_{id}"),
# ON DELETE CASCADE on `users.id` does NOT trigger automatically on anonymize. Every new FK to `users.id` must either
# be cleaned in app/services/account_anonymize.py (e.g., PERSONAL_TARKOV_MODELS) or added here after privacy review.
_REVIEWED_USER_FK_POLICIES: dict[tuple[str, str], str] = {
    ("arknights_gacha_profiles", "user_id"): "purge_in_account_anonymize",
    ("article_authors", "user_id"): "purge_in_account_anonymize",
    ("articles", "author_user_id"): "purge_drafts_retain_published_anonymized",
    ("article_comments", "user_id"): "retain_public_comment_anonymized",
    ("article_versions", "created_by_user_id"): "retain_revision_history_anonymized",
    ("autochess_runs", "user_id"): "abandon_active_retain_finished_leaderboard",
    ("autochess_snapshots", "user_id"): "retain_pvp_mirror_pool_anonymized",
    ("members", "user_id"): "cascade_delete_member_tree",
    ("moyu_game_saves", "user_id"): "purge_in_account_anonymize",
    ("tarkov_raid_rooms", "host_user_id"): "anonymize_host_display_name",
    ("tarkov_raid_room_members", "user_id"): "anonymize_seat_display_name_and_evict_ws",
    ("tarkov_raid_room_key_brings", "user_id"): "retain_room_history_anonymized",
    ("tarkov_raid_room_marks", "author_user_id"): "retain_room_history_anonymized",
    ("tarkov_raid_room_objective_dones", "user_id"): "retain_room_history_anonymized",
    ("tarkov_raid_room_task_claims", "user_id"): "retain_room_history_anonymized",
    ("user_files", "owner_user_id"): "delete_avatar_files_retain_published_article_assets",
}


def _table_index_prefixes(table: sa.Table) -> list[list[str]]:
    prefixes: list[list[str]] = []
    pk_cols = [c.name for c in table.primary_key.columns]
    if pk_cols:
        prefixes.append(pk_cols)
    for uc in table.constraints:
        if isinstance(uc, sa.UniqueConstraint):
            prefixes.append([c.name for c in uc.columns])
    for idx in table.indexes:
        prefixes.append([c.name for c in idx.columns])
    return prefixes


def _foreign_keys_without_leading_index(metadata: sa.MetaData) -> list[str]:
    missing: list[str] = []
    for table in metadata.sorted_tables:
        prefixes = _table_index_prefixes(table)
        for constraint in table.constraints:
            if not isinstance(constraint, sa.ForeignKeyConstraint):
                continue
            fk_cols = [el.parent.name for el in constraint.elements]
            if not any(cols[: len(fk_cols)] == fk_cols for cols in prefixes):
                missing.append(f"{table.name}({', '.join(fk_cols)})")
    return sorted(missing)


def _redundant_indexes(metadata: sa.MetaData) -> list[str]:
    redundant: list[str] = []
    for table in metadata.sorted_tables:
        pk_cols = [c.name for c in table.primary_key.columns]
        uqs = [c for c in table.constraints if isinstance(c, sa.UniqueConstraint)]
        for idx in sorted(table.indexes, key=lambda item: item.name or ""):
            idx_cols = [c.name for c in idx.columns]
            n = len(idx_cols)
            covered_by: str | None = None

            if not idx.unique:
                if pk_cols[:n] == idx_cols:
                    covered_by = f"PRIMARY({', '.join(pk_cols)})"
                if covered_by is None:
                    for uc in uqs:
                        uc_cols = [c.name for c in uc.columns]
                        if uc_cols[:n] == idx_cols:
                            covered_by = f"UQ:{uc.name or ','.join(uc_cols)}"
                            break
                if covered_by is None:
                    for other in table.indexes:
                        if other is idx:
                            continue
                        other_cols = [c.name for c in other.columns]
                        if other_cols[:n] == idx_cols and (
                            len(other_cols) > n or (idx.name or "") > (other.name or "")
                        ):
                            covered_by = f"IX:{other.name}"
                            break
            else:
                # A unique index is only made redundant by an equally strong or stronger unique key on a prefix.
                if pk_cols and len(pk_cols) <= n and idx_cols[: len(pk_cols)] == pk_cols:
                    covered_by = f"PRIMARY({', '.join(pk_cols)})"
                if covered_by is None:
                    for uc in uqs:
                        uc_cols = [c.name for c in uc.columns]
                        if uc_cols and len(uc_cols) <= n and idx_cols[: len(uc_cols)] == uc_cols:
                            covered_by = f"UQ:{uc.name or ','.join(uc_cols)}"
                            break
                if covered_by is None:
                    for other in table.indexes:
                        if other is idx or not other.unique:
                            continue
                        other_cols = [c.name for c in other.columns]
                        if other_cols == idx_cols and (idx.name or "") > (other.name or ""):
                            covered_by = f"IX:{other.name}"
                            break

            if covered_by is not None:
                redundant.append(f"{table.name}.{idx.name}({', '.join(idx_cols)}) <- {covered_by}")
    return sorted(redundant)


def _is_longtext(col_type: sa.types.TypeEngine) -> bool:
    if not isinstance(col_type, sa.Text):
        return False
    variants = getattr(col_type, "_variant_mapping", None) or {}
    return "mysql" in variants or "mariadb" in variants


def _member_fks_missing_cascade(metadata: sa.MetaData) -> list[str]:
    missing: list[str] = []
    for table in metadata.sorted_tables:
        for fk in table.foreign_keys:
            if fk.column.table.name != "members":
                continue
            if (fk.ondelete or "").upper() != "CASCADE":
                missing.append(f"{table.name}.{fk.parent.name} -> members.id (ondelete={fk.ondelete!r})")
    return sorted(missing)


def _declared_user_fk_targets(metadata: sa.MetaData) -> set[tuple[str, str]]:
    targets: set[tuple[str, str]] = set()
    for table in metadata.sorted_tables:
        for fk in table.foreign_keys:
            if fk.column.table.name == "users":
                targets.add((table.name, fk.parent.name))
    return targets


def _all_reviewed_user_fk_policies() -> dict[tuple[str, str], str]:
    from app.services.account_anonymize import PERSONAL_TARKOV_MODELS

    policies = dict(_REVIEWED_USER_FK_POLICIES)
    for model in PERSONAL_TARKOV_MODELS:
        policies[(model.__tablename__, "user_id")] = "purge_personal_tarkov"
    return policies


def test_all_model_modules_are_registered_in_models_init() -> None:
    models_dir = Path(_BACKEND_ROOT) / "app" / "models"
    model_files = {p.stem for p in models_dir.glob("*.py") if p.stem != "__init__"}
    init_source = (models_dir / "__init__.py").read_text(encoding="utf-8")
    imported = {
        node.module.removeprefix("app.models.")
        for node in ast.walk(ast.parse(init_source))
        if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("app.models.")
    }
    assert model_files - imported == set()


def test_every_foreign_key_has_a_leading_index() -> None:
    assert _foreign_keys_without_leading_index(Base.metadata) == []


def test_no_redundant_secondary_indexes() -> None:
    assert _redundant_indexes(Base.metadata) == []


def test_new_constraints_have_explicit_names_and_prefixes() -> None:
    unnamed_fks: set[tuple[str, tuple[str, ...]]] = set()
    unnamed_uqs: set[tuple[str, tuple[str, ...]]] = set()
    bad_names: list[str] = []

    for table in Base.metadata.sorted_tables:
        for constraint in table.constraints:
            if isinstance(constraint, sa.ForeignKeyConstraint):
                cols = tuple(el.parent.name for el in constraint.elements)
                if not constraint.name:
                    unnamed_fks.add((table.name, cols))
                elif not constraint.name.startswith("fk_"):
                    bad_names.append(f"{table.name}: FK {constraint.name!r} should start with 'fk_'")
            elif isinstance(constraint, sa.UniqueConstraint):
                cols = tuple(c.name for c in constraint.columns)
                if not constraint.name:
                    unnamed_uqs.add((table.name, cols))
                elif not constraint.name.startswith("uq_"):
                    bad_names.append(f"{table.name}: UQ {constraint.name!r} should start with 'uq_'")

        for idx in table.indexes:
            if not idx.name:
                bad_names.append(f"{table.name}: unnamed index on {[c.name for c in idx.columns]}")
            elif idx.unique and not idx.name.startswith(("ix_", "uq_")):
                bad_names.append(f"{table.name}: unique index {idx.name!r} should start with 'uq_' or 'ix_'")
            elif not idx.unique and not idx.name.startswith("ix_"):
                bad_names.append(f"{table.name}: index {idx.name!r} should start with 'ix_'")

    assert sorted(unnamed_fks - _LEGACY_UNNAMED_FOREIGN_KEYS) == []
    assert sorted(_LEGACY_UNNAMED_FOREIGN_KEYS - unnamed_fks) == []
    assert sorted(unnamed_uqs - _LEGACY_UNNAMED_UNIQUE_CONSTRAINTS) == []
    assert sorted(_LEGACY_UNNAMED_UNIQUE_CONSTRAINTS - unnamed_uqs) == []
    assert bad_names == []


def test_all_datetime_columns_use_timezone_true() -> None:
    plain_datetimes = sorted(
        f"{table.name}.{col.name}"
        for table in Base.metadata.sorted_tables
        for col in table.columns
        if isinstance(col.type, sa.DateTime) and not col.type.timezone
    )
    assert plain_datetimes == []


def test_structured_json_columns_use_portable_json() -> None:
    legacy_candidates: set[str] = set()
    for table in Base.metadata.sorted_tables:
        for col in table.columns:
            if "json" not in col.name.lower():
                continue
            if isinstance(col.type, sa.JSON) or _is_longtext(col.type):
                continue
            legacy_candidates.add(f"{table.name}.{col.name}")

    assert sorted(legacy_candidates - _LEGACY_TEXT_JSON_COLUMNS) == []
    assert sorted(_LEGACY_TEXT_JSON_COLUMNS - legacy_candidates) == []


def test_member_fk_tables_use_on_delete_cascade() -> None:
    assert _member_fks_missing_cascade(Base.metadata) == []


def test_user_fk_tables_have_explicit_anonymize_policy() -> None:
    actual_user_fks = _declared_user_fk_targets(Base.metadata)
    reviewed = set(_all_reviewed_user_fk_policies())
    assert sorted(actual_user_fks - reviewed) == []
    assert sorted(reviewed - actual_user_fks) == []


def test_schema_convention_guards_detect_synthetic_violations() -> None:
    metadata = sa.MetaData()
    sa.Table("users", metadata, sa.Column("id", sa.Integer, primary_key=True))
    sa.Table("members", metadata, sa.Column("id", sa.Integer, primary_key=True))
    sa.Table("parents", metadata, sa.Column("id", sa.Integer, primary_key=True))
    sa.Table(
        "children",
        metadata,
        sa.Column("id", sa.Integer, primary_key=True),
        sa.Column("parent_id", sa.Integer, sa.ForeignKey("parents.id", name="fk_children_parent_id"), nullable=False),
        sa.Column("member_id", sa.Integer, sa.ForeignKey("members.id", name="fk_children_member_id"), nullable=False),
        sa.Column("user_id", sa.Integer, sa.ForeignKey("users.id", name="fk_children_user_id"), nullable=False),
        sa.Column("code", sa.String(32), nullable=False),
        sa.Column("tag", sa.String(32), nullable=False),
        sa.Column("payload_json", PortableJSON, nullable=True),
        sa.Column("raw_blob", LongText, nullable=True),
        sa.UniqueConstraint("code", "tag", name="uq_children_code_tag"),
        sa.Index("ix_children_code", "code"),
        sa.Index("uq_children_tag", "tag", unique=True),
        sa.Index("ix_children_tag_code", "tag", "code"),
    )

    assert _foreign_keys_without_leading_index(metadata) == [
        "children(member_id)",
        "children(parent_id)",
        "children(user_id)",
    ]
    assert _member_fks_missing_cascade(metadata) == ["children.member_id -> members.id (ondelete=None)"]
    assert _declared_user_fk_targets(metadata) == {("children", "user_id")}
    assert _redundant_indexes(metadata) == ["children.ix_children_code(code) <- UQ:uq_children_code_tag"]
    assert _is_longtext(metadata.tables["children"].c.raw_blob.type) is True
    assert _is_longtext(sa.Text()) is False
