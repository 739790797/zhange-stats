"""Import official Stronghold perspectives and build the site-wide diary."""

from __future__ import annotations

import logging
from collections import defaultdict
from datetime import date, datetime, timedelta
from hashlib import sha256
from uuid import uuid4

from sqlalchemy import String, and_, case, cast, false, func, or_, select, update
from sqlalchemy.exc import IntegrityError, OperationalError
from sqlalchemy.orm import Session, defer

from app.core.timeutil import day_bounds, ensure, now_naive, to_naive, today
from app.models.arknights_stronghold import (
    StrongholdMatch,
    StrongholdMatchAlias,
    StrongholdRecord,
    StrongholdRecordAlias,
    StrongholdRecordBond,
    StrongholdRole,
    StrongholdVersion,
)
from app.models.member import Member
from app.models.skland import SklandBind
from app.models.user import User
from app.schemas.stronghold import (
    StrongholdBattleData,
    StrongholdBondOut,
    StrongholdCommunityOut,
    StrongholdCommunityResult,
    StrongholdDiaryEffectHistoryOut,
    StrongholdHistoryEntryOut,
    StrongholdHistoryOut,
    StrongholdMatchOut,
    StrongholdMemberOut,
    StrongholdOwnOut,
    StrongholdRecordDetailOut,
    StrongholdRecordOut,
    StrongholdResult,
    StrongholdRoleOut,
    StrongholdScopeOut,
    StrongholdSyncOut,
)
from app.services.skland import stronghold_source
from app.services.skland.arknights_assets import skill_icon_url
from app.services.skland.arknights_icon_ids import load_skill_icon_ids
from app.services.skland.arknights_identity import (
    game_role_name,
    is_joined_arknights_role,
    prefer_game_role_name,
    resolve_game_role_names,
)
from app.services.skland.client import SklandRole
from app.services.skland.stronghold_catalog_archive import CatalogSnapshot, catalog_periods, snapshot_for_battle
from app.services.skland.stronghold_diary import _collect_diary_operators, aggregate_diary
from app.services.skland.stronghold_diary_effects import merge_diary_effects
from app.services.skland.stronghold_resources import (
    catalog_entry_ids,
    display_entry,
    ensure_version,
    operator_effect,
    resource_time,
    revision_out,
    version_key,
    version_out,
)
from app.services.skland.stronghold_source import RoleBattle

logger = logging.getLogger(__name__)


class StrongholdError(Exception):
    def __init__(self, status_code: int, message: str):
        super().__init__(message)
        self.status_code = status_code


def _digest(value: str) -> str:
    return sha256(value.encode()).hexdigest()


def _snapshot_order(ended_at: datetime, view_key: str | None) -> tuple[datetime, str]:
    return to_naive(ended_at), view_key or ""


def _lock_bind(db: Session, member_id: int) -> SklandBind:
    if db.get_bind().dialect.name == "sqlite":
        table = SklandBind.__table__
        db.execute(table.update().where(table.c.member_id == member_id).values(updated_at=table.c.updated_at))
    bind = db.scalar(
        select(SklandBind)
        .where(SklandBind.member_id == member_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    if bind is None:
        raise StrongholdError(409, "森空岛绑定已变化，请重新同步")
    return bind


def _locked_match(db: Session, match_id: str) -> StrongholdMatch | None:
    return db.scalar(
        select(StrongholdMatch)
        .where(StrongholdMatch.id == match_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )


def _match_role_record(db: Session, match_id: str, role_id: int) -> StrongholdRecord | None:
    return db.scalar(
        select(StrongholdRecord)
        .where(StrongholdRecord.match_id == match_id, StrongholdRecord.role_id == role_id)
        .with_for_update()
    )


def _last_record_end(db: Session, match_id: str):
    return db.scalar(
        select(StrongholdRecord.ended_at)
        .where(StrongholdRecord.match_id == match_id)
        .order_by(StrongholdRecord.ended_at.desc())
        .limit(1)
        .with_for_update()
    )


def _scene_match(
    db: Session, source: RoleBattle | StrongholdRecord, key: str, unscoped_key: str, legacy: StrongholdMatch | None
):
    by_scene = (
        select(StrongholdMatch)
        .where(StrongholdMatch.season_id == source.season_id, StrongholdMatch.scene_key.in_((key, unscoped_key)))
        .order_by((StrongholdMatch.scene_key == key).desc())
        .limit(1)
    )
    existing = db.scalar(by_scene)
    if existing is not None and (locked := _locked_match(db, existing.id)) is not None:
        return locked, False
    try:
        with db.begin_nested():
            if legacy is not None:
                legacy.scene_key = key
                db.flush()
                return legacy, False
            match = StrongholdMatch(
                id=uuid4().hex,
                source_key=key,
                scene_key=key,
                version_id=source.version_id,
                season_id=source.season_id,
                season_label=source.season_label,
                difficulty_id=source.difficulty_id,
                difficulty_label=source.difficulty_label,
                ended_at=to_naive(source.ended_at),
                mode_type=source.mode_type,
                success=False,
            )
            db.add(match)
            db.flush()
        return match, True
    except IntegrityError:
        match = db.scalar(by_scene.with_for_update().execution_options(populate_existing=True))
        if match is None:
            raise
        return match, False


def _relink_record(db: Session, record: StrongholdRecord, previous: StrongholdMatch, match: StrongholdMatch):
    linked = _match_role_record(db, match.id, record.role_id)
    if linked is not None:
        keep, discard = linked, record
        if _snapshot_order(record.ended_at, record.source_view_key) > _snapshot_order(
            linked.ended_at, linked.source_view_key
        ):
            keep, discard = record, linked
        db.execute(
            update(StrongholdRecordAlias).where(StrongholdRecordAlias.record_id == discard.id).values(record_id=keep.id)
        )
        db.add(StrongholdRecordAlias(id=discard.id, record_id=keep.id))
        db.delete(discard)
        db.flush()
        record = keep
    record.match_id = match.id
    db.flush()
    # Other legacy perspectives keep their links until they supply the same scene key themselves.
    if remaining := _last_record_end(db, previous.id):
        previous.ended_at = remaining
    else:
        db.execute(
            update(StrongholdMatchAlias).where(StrongholdMatchAlias.match_id == previous.id).values(match_id=match.id)
        )
        db.add(StrongholdMatchAlias(id=previous.id, match_id=match.id))
        db.delete(previous)
    return record


def _merge_operator(existing: dict, current: dict) -> dict:
    result = {**existing, **current}
    for field in ("equipment", "traits"):
        if field in current:
            prior = {item["id"]: item for item in existing.get(field, [])}
            result[field] = [{**prior.get(item["id"], {}), **item} for item in current[field]]
    return result


def _update_record(db: Session, record: StrongholdRecord, battle: RoleBattle) -> None:
    record.ended_at = to_naive(battle.ended_at)
    version_changed = battle.version_id is not None and battle.version_id != record.version_id
    record.version_id = battle.version_id or record.version_id
    record.difficulty_id = battle.difficulty_id
    record.difficulty_label = battle.difficulty_label
    if battle.season_label != "卫戍协议":
        record.season_label = battle.season_label
    for column, value in (
        ("mode_type", battle.mode_type),
        ("complete_state", battle.completed),
        ("pass_round", battle.pass_round),
    ):
        if value is not None:
            setattr(record, column, value)
    details = dict(record.details or {})
    if version_changed or (battle.strategy_id is not None and battle.strategy_id != record.strategy_id):
        details.pop("strategy_icon_url", None)
        details.pop("strategy_description", None)
        record.strategy_name = None
    if battle.strategy_id is not None:
        record.strategy_id = battle.strategy_id
        record.strategy_name = battle.strategy_name or record.strategy_name
    extra = battle.battle.model_dump(mode="json", exclude_none=True)
    if "bosses" in extra:
        prior = {item["id"]: item for item in details.get("bosses", [])}
        extra["bosses"] = [{**prior.get(item["id"], {}), **item} for item in extra["bosses"]]
    details.update(extra)
    record.details = details or None
    if battle.roster is not None:
        existing = {entry["id"]: entry for entry in record.roster or []}
        record.roster = [
            _merge_operator(existing.get(op.id, {}), op.model_dump(exclude_none=True)) for op in battle.roster
        ]
    if battle.bonds is not None:
        record.bonds_known = True
        old = {
            bond.bond_id: bond
            for bond in db.scalars(select(StrongholdRecordBond).where(StrongholdRecordBond.view_id == record.id))
        }
        for bond in battle.bonds:
            stored = old.pop(bond.bond_id, None)
            if stored is None:
                stored = StrongholdRecordBond(view_id=record.id, bond_id=bond.bond_id)
                db.add(stored)
            stored.name = bond.name or (None if version_changed else stored.name)
            stored.icon_url = bond.icon_url or (None if version_changed else stored.icon_url)
            stored.active = bond.active
            stored.layer = bond.layer
            stored.layer_scope = bond.layer_scope
        for stored in old.values():
            db.delete(stored)
    elif version_changed:
        for stored in db.scalars(select(StrongholdRecordBond).where(StrongholdRecordBond.view_id == record.id)):
            stored.name = None
            stored.icon_url = None


def _store_battle(db: Session, role_id: int, battle: RoleBattle, scene_key: str) -> tuple[bool, bool]:
    view_key = _digest(battle.upstream_view_id)
    snapshot_key = _digest(battle.model_dump_json())
    unscoped_key = _digest(f"scene:{battle.scene_id}")
    compatible_keys = (scene_key, unscoped_key)
    record = db.scalar(
        select(StrongholdRecord)
        .where(
            StrongholdRecord.role_id == role_id,
            StrongholdRecord.season_id == battle.season_id,
            StrongholdRecord.source_view_key == view_key,
        )
        .with_for_update()
    )
    previous = _locked_match(db, record.match_id) if record is not None else None
    if previous is not None and previous.scene_key is not None and previous.scene_key not in compatible_keys:
        raise StrongholdError(502, "该角色的官方对局标识有冲突，本次未保存")
    legacy = previous if previous is not None and previous.season_id == battle.season_id else None
    if legacy is not None and legacy.scene_key in compatible_keys and record.snapshot_key == snapshot_key:
        return False, False
    # An old unscoped match can contain records from another activity. Move just the reported record.
    incoming_order = _snapshot_order(battle.ended_at, view_key)
    source = (
        record
        if record is not None and incoming_order < _snapshot_order(record.ended_at, record.source_view_key)
        else battle
    )
    match, new_match = _scene_match(db, source, scene_key, unscoped_key, legacy)
    relinked = previous is not None and previous.id != match.id
    if relinked:
        record = _relink_record(db, record, previous, match)
    if record is None:
        record = _match_role_record(db, match.id, role_id)
    new_record = record is None
    if record is None:
        record = StrongholdRecord(
            id=uuid4().hex,
            role_id=role_id,
            match_id=match.id,
            season_id=battle.season_id,
            season_label=battle.season_label,
            version_id=battle.version_id,
            difficulty_id=battle.difficulty_id,
            difficulty_label=battle.difficulty_label,
            ended_at=to_naive(battle.ended_at),
        )
        db.add(record)
    elif incoming_order < _snapshot_order(record.ended_at, record.source_view_key):
        if relinked:
            match.ended_at = _last_record_end(db, match.id) or match.ended_at
        return new_match, False
    record.source_view_key = view_key
    record.snapshot_key = snapshot_key
    _update_record(db, record, battle)
    if match.season_id == battle.season_id:
        match.version_id = match.version_id or battle.version_id
        if battle.version_id == match.version_id and battle.season_label != "卫戍协议":
            match.season_label = battle.season_label
    match.mode_type = match.mode_type or battle.mode_type
    if match.difficulty_id == "unknown" and battle.difficulty_id != "unknown":
        match.difficulty_id, match.difficulty_label = battle.difficulty_id, battle.difficulty_label
    db.flush()
    match.ended_at = _last_record_end(db, match.id) or match.ended_at
    return new_match, new_record


def _persist_sync(
    db: Session,
    member_id: int,
    bind_id: int,
    token_enc: str,
    source_role: SklandRole,
    prepared: dict[str, RoleBattle],
    skipped: int,
    resources_available: bool,
) -> StrongholdSyncOut:
    current = _lock_bind(db, member_id)
    if current.id != bind_id or current.token_enc != token_enc:
        raise StrongholdError(409, "森空岛绑定已变化，请重新同步")
    if not is_joined_arknights_role(db, member_id, source_role.uid):
        raise StrongholdError(404, "该明日方舟角色未加入本站")
    role = db.scalar(
        select(StrongholdRole).where(
            StrongholdRole.member_id == member_id,
            StrongholdRole.channel_id == source_role.channel_master_id,
            StrongholdRole.uid == source_role.uid,
        )
    )
    synced_at = now_naive()
    if role is None:
        role = StrongholdRole(member_id=member_id, channel_id=source_role.channel_master_id, uid=source_role.uid)
        db.add(role)
    role.role_name = prefer_game_role_name(source_role.role_name, role.role_name, source_role.uid) or "未知角色"
    role.synced_at = synced_at
    versions = {(row.season_id, row.version_id) for row in prepared.values() if row.version_id}
    for activity, version in sorted(versions):
        ensure_version(db, activity, version)
    db.flush()
    new_matches = new_records = 0
    for scene_key, battle in sorted(prepared.items()):
        created_match, created_record = _store_battle(db, role.id, battle, scene_key)
        new_matches += created_match
        new_records += created_record
    result = StrongholdSyncOut(
        role_id=role.id,
        new_matches=new_matches,
        new_records=new_records,
        records_seen=len(prepared) + skipped,
        skipped=skipped,
        resources_available=resources_available,
        synced_at=ensure(synced_at),
    )
    db.commit()
    return result


def persist_battles(
    db: Session,
    member_id: int,
    bind_id: int,
    token_enc: str,
    role: SklandRole,
    battles,
    *,
    resources_available: bool = False,
) -> StrongholdSyncOut:
    prepared: dict[str, RoleBattle] = {}
    source_views: dict[tuple[str, str], RoleBattle] = {}
    skipped = 0
    for value in battles:
        battle = RoleBattle.model_validate(value)
        bond_ids = [bond.bond_id for bond in battle.bonds or []]
        if not battle.upstream_view_id.startswith(f"{role.uid}-") or len(set(bond_ids)) != len(bond_ids):
            raise StrongholdError(502, "官方战报角色或盟约不一致，本次未保存")
        if not battle.scene_id:
            skipped += 1
            continue
        view = battle.upstream_view_id
        if source_views.setdefault((battle.season_id, view), battle) != battle:
            raise StrongholdError(502, "官方战绩存在互相矛盾的重复记录，本次未保存")
        scene_key = _digest(f"scene-activity:{battle.season_id}:{battle.scene_id}")
        previous = prepared.get(scene_key)
        if previous is None or _snapshot_order(battle.ended_at, _digest(view)) > _snapshot_order(
            previous.ended_at, _digest(previous.upstream_view_id)
        ):
            prepared[scene_key] = battle
    if skipped:
        logger.warning("Stronghold skipped records without sceneId count=%d", skipped)
    for attempt in range(3):
        try:
            return _persist_sync(db, member_id, bind_id, token_enc, role, prepared, skipped, resources_available)
        except (IntegrityError, OperationalError) as exc:
            db.rollback()
            if isinstance(exc, OperationalError):
                text = str(exc.orig).lower()
                if "database is locked" not in text and (
                    not exc.orig.args or exc.orig.args[0] not in (1020, 1205, 1213)
                ):
                    raise
            if attempt == 2:
                raise StrongholdError(409, "战绩正在同步，请重试") from exc
    raise AssertionError("unreachable")


def _scope_out(row) -> StrongholdScopeOut:
    return StrongholdScopeOut(
        season_id=row.season_id,
        season_label=row.season_label,
        difficulty_id=row.difficulty_id,
        difficulty_label=row.difficulty_label,
        mode_type=row.mode_type,
        version_key=version_key(row.season_id, getattr(row, "version_id", None)),
    )


def _filters(model, season, difficulty, mode, version):
    conditions = []
    if season:
        conditions.append(model.season_id == season)
    if difficulty:
        conditions.append(model.difficulty_id == difficulty)
    if mode:
        conditions.append(model.mode_type == mode)
    if version and ":" in version:
        activity, version_id = version.split(":", 1)
        conditions.extend((model.season_id == activity, model.version_id == version_id))
    return conditions


def _scopes(db, model, *conditions):
    columns = (
        model.season_id,
        model.season_label,
        model.difficulty_id,
        model.difficulty_label,
        model.mode_type,
        model.version_id,
    )
    rows = db.execute(
        select(*columns).where(*conditions).group_by(*columns).order_by(func.max(model.ended_at).desc(), *columns)
    )
    return [_scope_out(row) for row in rows]


def _version(db, activity: str, version_id: str | None):
    return db.get(StrongholdVersion, (activity, version_id)) if version_id else None


def _with_catalog(version: StrongholdVersion, snapshot: CatalogSnapshot) -> StrongholdVersion:
    return StrongholdVersion(
        season_id=version.season_id,
        version_id=version.version_id,
        label=version.label,
        catalog=snapshot.catalog,
        assets=version.assets,
    )


def _battle_version(db: Session, record: StrongholdRecord) -> tuple[StrongholdVersion | None, CatalogSnapshot]:
    version = _version(db, record.season_id, record.version_id)
    if version is None:
        return None, CatalogSnapshot({})
    started_at = resource_time((record.details or {}).get("started_at"))
    snapshot = snapshot_for_battle(version, started_at, record.ended_at)
    return _with_catalog(version, snapshot), snapshot


def _record_out(
    db, row, *, strategy: dict | None = None, snapshot: CatalogSnapshot | None = None
) -> StrongholdRecordOut:
    if strategy is None:
        version, snapshot = _battle_version(db, row)
        strategy = display_entry(version, "strategy", row.strategy_id)
    detail = row.details or {}
    return StrongholdRecordOut(
        **_scope_out(row).model_dump(),
        id=row.id,
        match_id=row.match_id,
        resource_revision=revision_out(snapshot.revision if snapshot else None),
        ended_at=ensure(row.ended_at),
        completed=row.complete_state,
        pass_round=row.pass_round,
        strategy_id=row.strategy_id,
        strategy_name=strategy.get("name") or row.strategy_name,
        strategy_icon_url=strategy.get("icon_url") or detail.get("strategy_icon_url"),
        strategy_description=strategy.get("description") or detail.get("strategy_description"),
    )


def _record_bonds(db, ids):
    result = defaultdict(list)
    for bond in db.scalars(
        select(StrongholdRecordBond)
        .where(StrongholdRecordBond.view_id.in_(ids))
        .order_by(StrongholdRecordBond.layer.desc(), StrongholdRecordBond.bond_id)
    ):
        result[bond.view_id].append(bond)
    return result


def _available_roster_bonds(
    version: StrongholdVersion | None,
    roster: list[dict] | None,
    recorded_ids: set[str],
    bonds_known: bool,
) -> list[StrongholdBondOut] | None:
    if version is None or roster is None or not (keys := catalog_entry_ids(version.catalog, "bond")):
        return None
    chess_ids = {unit.get("normal_chess_id") or unit["id"] for unit in roster}
    has_golden = any(unit.get("is_elite") is True for unit in roster)
    additional = []
    for key in keys:
        if key in recorded_ids:
            continue
        entry = display_entry(version, "bond", key)
        if entry.get("activation_rule") == "golden":
            eligible = has_golden
        else:
            eligible = any(unit["id"] in chess_ids for unit in (entry.get("operators") or []))
        if eligible:
            # Unlisted affiliations remain separate from the battle snapshot and carry no measured layer.
            additional.append(StrongholdBondOut(bond_id=key, active=False if bonds_known else None, **entry))
    return additional


def _record_detail(db, record, bonds, *, role_name=None, author=None, player_group_id=None, is_own=False):
    version, snapshot = _battle_version(db, record)
    strategy = display_entry(version, "strategy", record.strategy_id)
    result = []
    for bond in bonds.get(record.id, []) if record.bonds_known else []:
        entry = display_entry(version, "bond", bond.bond_id)
        result.append(
            StrongholdBondOut(
                bond_id=bond.bond_id,
                name=entry.get("name") or bond.name,
                description=entry.get("description"),
                icon_url=entry.get("icon_url") or bond.icon_url,
                active=bond.active,
                layer=bond.layer,
                layer_scope=bond.layer_scope,
                is_core=entry.get("is_core"),
                activation_count=entry.get("activation_count"),
                activation_rule=entry.get("activation_rule"),
                operators=entry.get("operators"),
                show_operators=entry.get("show_operators"),
            )
        )
    roster = None if record.roster is None else [dict(operator) for operator in record.roster]
    skill_icons = load_skill_icon_ids() if any(operator.get("skill_id") for operator in roster or []) else {}
    for operator in roster or []:
        unit = display_entry(version, "operator", operator["id"])
        operator.update(normal_chess_id=unit.get("normal_chess_id"), is_elite=unit.get("is_elite"))
        if (operator.get("char_id") or unit.get("char_id")) == unit.get(
            "primary_char_id"
        ) and "primary_char_id" in unit:
            for field in ("char_id", "name", "profession"):
                if operator.get(field) is None and field in unit:
                    operator[field] = unit[field]
        branch = display_entry(version, "operator_branch", operator.get("char_id"))
        if not operator.get("branch_id"):
            operator["branch_id"] = branch.get("branch_id")
        if operator["branch_id"] == branch.get("branch_id"):
            operator["branch_name"] = branch.get("branch_name")
        if operator.get("tier") is None:
            operator["tier"] = unit.get("tier")
        if operator.get("traits") is None and "traits" in unit:
            operator["traits"] = [{"id": key} for key in unit["traits"]]
        for group in ("skill", "module"):
            operator[group] = operator_effect(version, group, operator.get(f"{group}_id"), unit.get(f"{group}_level"))
        if icon_id := skill_icons.get(operator.get("skill_id") or ""):
            operator["skill_icon_url"] = skill_icon_url(icon_id)
        for field, group in (("equipment", "equipment"), ("traits", "trait")):
            if operator.get(field) is not None:
                operator[field] = [{**item, **display_entry(version, group, item["id"])} for item in operator[field]]
    summary = _record_out(db, record, strategy=strategy, snapshot=snapshot)
    facts = dict(record.details or {})
    if facts.get("bosses") is not None:
        facts["bosses"] = [{**display_entry(version, "boss_display", item["id"]), **item} for item in facts["bosses"]]
    return StrongholdRecordDetailOut(
        **summary.model_dump(),
        author=author,
        role_name=game_role_name(role_name),
        player_group_id=player_group_id,
        is_own=is_own,
        own_role_id=record.role_id if is_own else None,
        strategy_promoter=strategy.get("promoter"),
        strategy_initial_hp=strategy.get("initial_hp"),
        roster=roster,
        bonds=result if record.bonds_known else None,
        available_bonds=_available_roster_bonds(version, roster, {bond.bond_id for bond in result}, record.bonds_known),
        battle=StrongholdBattleData.model_validate(
            {
                **facts,
                "strategy_icon_url": summary.strategy_icon_url,
                "strategy_description": summary.strategy_description,
            }
        ),
        version=version_out(version, snapshot=snapshot) if version else None,
    )


def _matches_out(db, matches, member_id, *, detail=False, role_names=None, result_filter=None):
    if not matches:
        return []
    ids = [match.id for match in matches]
    columns = (
        (StrongholdRecord,)
        if detail
        else (
            StrongholdRecord.id,
            StrongholdRecord.match_id,
            StrongholdRecord.details["started_at"].as_string().label("started_at"),
        )
    )
    rows = db.execute(
        _visible_views(
            *columns,
            Member.id.label("member_id"),
            Member.nickname,
            Member.avatar_url,
            StrongholdRole.role_name,
            StrongholdRole.channel_id,
            StrongholdRole.uid,
        )
        .where(StrongholdRecord.match_id.in_(ids))
        .order_by(Member.id, StrongholdRecord.id)
    ).all()
    if role_names is None:
        role_names = resolve_game_role_names(
            db, {(row.member_id, row.channel_id, row.uid): row.role_name for row in rows}
        )
    bond_map = _record_bonds(db, [row[0].id for row in rows]) if detail else {}
    participants, views, own = defaultdict(dict), defaultdict(list), {}
    starts_by_match: dict[str, datetime] = {}
    player_groups = {}
    participant_names = defaultdict(set)
    for row in rows:
        record = row[0] if detail else row
        person_id, nickname, avatar_url, role_name, channel, uid = row[len(columns) :]
        name = role_names.get((person_id, channel, uid), game_role_name(role_name, uid))
        person = StrongholdMemberOut(
            id=person_id, nickname=nickname, avatar_url=avatar_url, role_names=[name] if name else []
        )
        participants[record.match_id][person_id] = person
        if name:
            participant_names[record.match_id, person_id].add(name)
        if person_id == member_id:
            own.setdefault(record.match_id, record.id)
        match_id = record.match_id
        start_value = (record.details or {}).get("started_at") if detail else record.started_at
        if started_at := resource_time(start_value):
            starts_by_match[match_id] = min(starts_by_match.get(match_id, started_at), started_at)
        if detail:
            group = player_groups.setdefault((match_id, channel, uid), record.id)
            views[match_id].append(
                _record_detail(
                    db,
                    record,
                    bond_map,
                    role_name=name,
                    author=person,
                    player_group_id=group,
                    is_own=person_id == member_id,
                )
            )
    outcomes = _page_outcomes(db, ids, result_filter)
    result = []
    for match in matches:
        version = _version(db, match.season_id, match.version_id)
        match_version = None
        if version is not None:
            snapshot = snapshot_for_battle(version, starts_by_match.get(match.id), match.ended_at)
            match_version = version_out(version, snapshot=snapshot)
        result.append(
            StrongholdMatchOut(
                **_scope_out(match).model_dump(),
                id=match.id,
                ended_at=ensure(match.ended_at),
                success=outcomes.get(match.id),
                version=match_version,
                participants=[
                    person.model_copy(update={"role_names": sorted(participant_names[match.id, person.id])})
                    for person in participants[match.id].values()
                ],
                views=views[match.id],
                my_record_id=own.get(match.id),
            )
        )
    return result


def _visible_views(*columns):
    return (
        select(*columns)
        .select_from(StrongholdRecord)
        .join(StrongholdRole, StrongholdRole.id == StrongholdRecord.role_id)
        .join(Member, Member.id == StrongholdRole.member_id)
        .join(User, User.id == Member.user_id)
        .where(User.anonymized_at.is_(None))
    )


def _has_record(member_id: int | None = None, role_id: int | None = None):
    query = _visible_views(StrongholdRecord.id).where(StrongholdRecord.match_id == StrongholdMatch.id)
    if member_id is not None:
        query = query.where(StrongholdRole.member_id == member_id)
    if role_id is not None:
        query = query.where(StrongholdRecord.role_id == role_id)
    return query.exists()


def _match_outcomes(candidates):
    # JSON_EXTRACT returns 0/1 on SQLite, false/true on MySQL/MariaDB. Missing and JSON null stay unknown.
    team = cast(func.json_extract(StrongholdRecord.details, "$.team_completed"), String)
    multi = candidates.c.mode_type == "multi"
    view_result = case(
        (multi, case((team.in_(("1", "true")), 1), (team.in_(("0", "false")), 0))),
        (StrongholdRecord.complete_state.is_(True), 1),
        (StrongholdRecord.complete_state.is_(False), 0),
    )
    # Rank only known results: use the latest known settlement for a joint match, all views otherwise.
    views = (
        _visible_views(
            StrongholdRecord.match_id,
            view_result.label("result"),
            func.rank()
            .over(partition_by=StrongholdRecord.match_id, order_by=case((multi, StrongholdRecord.ended_at)).desc())
            .label("settlement"),
        )
        .join(candidates, candidates.c.id == StrongholdRecord.match_id)
        .where(view_result.is_not(None))
        .subquery()
    )
    consensus = (
        select(
            views.c.match_id, func.min(views.c.result).label("min_result"), func.max(views.c.result).label("max_result")
        )
        .where(views.c.settlement == 1)
        .group_by(views.c.match_id)
        .subquery()
    )
    # Only the verified pre-scene records can supply a stored whole-match result when all views are missing one.
    legacy = and_(
        consensus.c.match_id.is_(None),
        candidates.c.mode_type.is_(None),
        candidates.c.identity_kind == "verified",
        or_(candidates.c.scene_key.is_(None), candidates.c.source_key != candidates.c.scene_key),
    )
    success = case(
        (consensus.c.min_result == consensus.c.max_result, consensus.c.min_result),
        (legacy, candidates.c.success),
    )
    return select(candidates.c.id, success.label("success")).outerjoin(
        consensus, consensus.c.match_id == candidates.c.id
    )


def _matching_matches(conditions, result: StrongholdResult | None):
    candidates = select(StrongholdMatch).where(*conditions)
    if result is None:
        return candidates
    outcomes = _match_outcomes(candidates.cte()).subquery()
    success = outcomes.c.success
    condition = success.is_(None) if result == "unknown" else success == int(result == "complete")
    return select(StrongholdMatch).join(outcomes, outcomes.c.id == StrongholdMatch.id).where(condition)


def _page_outcomes(db, match_ids, result: StrongholdResult | None = None):
    if result is not None:
        # A filtered page already used the outcome query to select every match.
        return dict.fromkeys(match_ids, None if result == "unknown" else result == "complete")
    candidates = select(StrongholdMatch).where(StrongholdMatch.id.in_(match_ids)).cte()
    return {match_id: success for match_id, success in db.execute(_match_outcomes(candidates))}


def _diary_metrics(db, scoped, contributor, version_labels, version_periods):
    records = (
        _visible_views(
            StrongholdRecord.id,
            StrongholdRecord.match_id,
            scoped.c.season_id,
            scoped.c.version_id,
            StrongholdRecord.ended_at,
            StrongholdRecord.source_view_key,
            StrongholdRecord.complete_state,
            StrongholdRecord.pass_round,
            StrongholdRecord.bonds_known,
            StrongholdRecord.strategy_id,
            StrongholdRecord.strategy_name,
            StrongholdRecord.roster,
            StrongholdRecord.details["strategy_icon_url"].as_string().label("strategy_icon_url"),
            StrongholdRecord.details["strategy_description"].as_string().label("strategy_description"),
            StrongholdRole.channel_id,
            StrongholdRole.uid,
            StrongholdRole.role_name,
            Member.id.label("member_id"),
            Member.nickname,
            Member.avatar_url,
        )
        .join(scoped, scoped.c.id == StrongholdRecord.match_id)
        .subquery()
    )
    bonds = db.execute(
        select(
            records.c.match_id,
            records.c.channel_id,
            records.c.uid,
            records.c.season_id,
            records.c.version_id,
            StrongholdRecordBond.bond_id,
            StrongholdRecordBond.name,
            StrongholdRecordBond.icon_url,
            StrongholdRecordBond.active,
            StrongholdRecordBond.layer,
            StrongholdRecordBond.layer_scope,
        ).join(records, records.c.id == StrongholdRecordBond.view_id)
    )

    views = db.execute(select(records)).all()
    names = resolve_game_role_names(db, {(row.member_id, row.channel_id, row.uid): row.role_name for row in views})
    role_rosters: dict[tuple, tuple[tuple, str | None, list[dict]]] = {}
    for row in views:
        if row.roster:
            identity = (row.match_id, row.channel_id, row.uid)
            order = (to_naive(row.ended_at), row.source_view_key or "")
            previous = role_rosters.get(identity)
            if previous is None or order > previous[0]:
                role_rosters[identity] = (order, row.version_id, row.roster)
    operator_counts, operator_chess, operator_fallbacks = _collect_diary_operators(role_rosters)
    effects = merge_diary_effects(
        version_periods,
        operator_ids=operator_counts.keys(),
        operator_chess=operator_chess,
    )
    season_by_version = {version_id: activity for activity, version_id in version_labels}
    unavailable = StrongholdDiaryEffectHistoryOut(versions=[], older_count=0, has_gap=True, reference=False)

    def entry_history(entry_id, group):
        return effects[group].get(entry_id, unavailable)

    def entry_display(entry_id, group):
        history = entry_history(entry_id, group)
        latest = history.versions[0] if history.versions else None
        entry = latest.model_dump(include={"name", "icon_url", "description"}, exclude_none=True) if latest else {}
        if latest and (activity := season_by_version.get(latest.version_id)):
            entry["version_key"] = version_key(activity, latest.version_id)
            entry["version_label"] = version_labels.get((activity, latest.version_id), latest.version_id)
        return entry

    def operator_display(char_id):
        history = entry_history(char_id, "operator")
        latest = history.versions[0] if history.versions else None
        entry = (
            latest.model_dump(
                include={"name", "icon_url", "profession", "branch_id", "branch_name", "tier"},
                exclude_none=True,
            )
            if latest
            else {}
        )
        if latest and (activity := season_by_version.get(latest.version_id)):
            entry["version_key"] = version_key(activity, latest.version_id)
            entry["version_label"] = version_labels.get((activity, latest.version_id), latest.version_id)
        return entry

    metrics = aggregate_diary(
        views,
        bonds,
        entry_display,
        entry_history=entry_history,
        catalog_bonds=set(effects["bond"]),
        catalog_strategies=set(effects["strategy"]),
        selected_member=contributor,
        names=names,
        operator_counts=operator_counts,
        operator_fallbacks=operator_fallbacks,
        operator_display=operator_display,
        operator_history=lambda char_id: entry_history(char_id, "operator"),
    )
    return metrics, names


def _version_rows(db, model, conditions):
    latest = func.max(model.ended_at).label("last_played")
    rows = db.execute(
        select(model.season_id, model.version_id, latest)
        .where(
            *conditions,
            model.version_id.is_not(None),
        )
        .group_by(model.season_id, model.version_id)
    ).all()
    played = {(activity, revision): ended_at for activity, revision, ended_at in rows}
    versions = db.scalars(
        select(StrongholdVersion).order_by(
            StrongholdVersion.starts_at.desc(), StrongholdVersion.version_id.desc(), StrongholdVersion.season_id.desc()
        )
    )
    return [(row, played.get((row.season_id, row.version_id))) for row in versions]


def _latest_version_key(versions):
    now = now_naive()
    for version, _ in versions:
        if version.starts_at is not None and to_naive(version.starts_at) <= now:
            return version_key(version.season_id, version.version_id)
    undated = [
        (to_naive(last_played), version_key(version.season_id, version.version_id))
        for version, last_played in versions
        if version.starts_at is None and last_played is not None
    ]
    return max(undated)[1] if undated else None


def _match_version_scope(visible, versions, version):
    selected_version = _latest_version_key(versions) if version == "latest" else version
    if version == "latest" and selected_version is None:
        return selected_version, (visible, false())
    return selected_version, (visible, *_filters(StrongholdMatch, None, None, None, selected_version))


def _match_end_date_filters(start_date: date, end_date: date):
    start, _ = day_bounds(start_date)
    _, end = day_bounds(end_date)
    return StrongholdMatch.ended_at >= to_naive(start), StrongholdMatch.ended_at < to_naive(end)


def community(
    db,
    member_id,
    *,
    date_range: tuple[date, date] | None,
    season,
    difficulty,
    mode,
    version=None,
    result: StrongholdCommunityResult | None = None,
    contributor=None,
    offset=0,
    limit=12,
):
    current = today()
    start_date, end_date = date_range or (current, current)
    visible = _has_record()
    versions = _version_rows(db, StrongholdMatch, (visible,))
    selected_version, version_scope = _match_version_scope(visible, versions, version)
    no_latest = version == "latest" and selected_version is None
    filters = (
        *version_scope,
        *_match_end_date_filters(start_date, end_date),
        *_filters(StrongholdMatch, season, difficulty, mode, None),
    )
    if contributor is not None:
        filters = (*filters, _has_record(contributor))
    matching = _matching_matches(filters, result)
    scoped = matching.with_only_columns(StrongholdMatch.id, StrongholdMatch.season_id, StrongholdMatch.version_id)
    start_boundary, _ = day_bounds(start_date)
    _, end_boundary = day_bounds(end_date)
    now = now_naive()
    tick = timedelta(microseconds=1)
    range_start, range_end = to_naive(start_boundary), min(to_naive(end_boundary), now + tick)
    as_of = range_end - tick
    snapshots = {}
    version_labels = {}
    version_periods = []
    for row, _ in versions:
        if no_latest or (selected_version and version_key(row.season_id, row.version_id) != selected_version):
            continue
        starts = to_naive(row.starts_at) if row.starts_at else None
        # Keep selected-version reference entries available even for a date before that version opened.
        reference = bool(selected_version and starts and as_of < starts <= now)
        cutoff = as_of
        if reference:
            cutoff = min(now, to_naive(row.ends_at) - tick) if row.ends_at else now
        identity = (row.season_id, row.version_id)
        snapshots[identity] = snapshot_for_battle(row, cutoff, cutoff)
        version_labels[identity] = row.label
        if season and row.season_id != season:
            continue
        periods = (
            catalog_periods(row, cutoff, cutoff + tick) if reference else catalog_periods(row, range_start, range_end)
        )
        version_periods.append((row, list(periods), reference))
    metrics, names = _diary_metrics(db, scoped.subquery(), contributor, version_labels, version_periods)
    matches = list(
        db.scalars(
            matching.order_by(StrongholdMatch.ended_at.desc(), StrongholdMatch.id.desc()).offset(offset).limit(limit)
        )
    )
    return StrongholdCommunityOut(
        matches=_matches_out(db, matches, member_id, role_names=names, result_filter=result),
        total=metrics["coverage"].matches,
        scopes=_scopes(db, StrongholdMatch, *version_scope),
        versions=[
            version_out(row, last_played, snapshot=snapshots.get((row.season_id, row.version_id)))
            for row, last_played in versions
        ],
        selected_version_key=selected_version,
        date=start_date,
        start_date=start_date,
        end_date=end_date,
        today=current,
        **metrics,
    )


def _history_previews(db, match_ids, member_id, role_id):
    # Fetch one perspective per match. Prefer the viewer's own report, or the exact role filter.
    ranked = _visible_views(
        StrongholdRecord.id,
        func.row_number()
        .over(
            partition_by=StrongholdRecord.match_id,
            order_by=(
                case((StrongholdRole.member_id == member_id, 0), else_=1),
                StrongholdRecord.ended_at.desc(),
                StrongholdRecord.id.desc(),
            ),
        )
        .label("position"),
    ).where(StrongholdRecord.match_id.in_(match_ids))
    if role_id is not None:
        ranked = ranked.where(StrongholdRole.member_id == member_id, StrongholdRecord.role_id == role_id)
    previews = ranked.subquery()
    records = db.scalars(
        select(StrongholdRecord)
        .options(defer(StrongholdRecord.roster))
        .join(previews, previews.c.id == StrongholdRecord.id)
        .where(previews.c.position == 1)
    )
    return {record.match_id: _record_out(db, record) for record in records}


def history(
    db,
    member_id,
    *,
    date_range: tuple[date, date] | None,
    season,
    difficulty,
    mode,
    version=None,
    result=None,
    related=False,
    role_id=None,
    offset=0,
    limit=12,
):
    visible = _has_record()
    versions = _version_rows(db, StrongholdMatch, (visible,))
    selected_version, scope = _match_version_scope(visible, versions, version)
    filters = (*scope, *_filters(StrongholdMatch, season, difficulty, mode, None))
    if related:
        filters = (*filters, _has_record(member_id, role_id) if member_id is not None else false())
    if date_range is not None:
        filters = (*filters, *_match_end_date_filters(*date_range))

    matching = _matching_matches(filters, result)
    total = db.scalar(select(func.count()).select_from(matching.with_only_columns(StrongholdMatch.id).subquery()))
    matches = db.scalars(
        matching.order_by(StrongholdMatch.ended_at.desc(), StrongholdMatch.id.desc()).offset(offset).limit(limit)
    ).all()
    matches_out = []
    if matches:
        match_ids = [match.id for match in matches]
        previews = _history_previews(db, match_ids, member_id, role_id if related else None)
        successes = _page_outcomes(db, match_ids, result)
        matches_out = [
            StrongholdHistoryEntryOut(
                **_scope_out(match).model_dump(),
                id=match.id,
                ended_at=ensure(match.ended_at),
                success=successes.get(match.id),
                preview=previews.get(match.id),
            )
            for match in matches
        ]
    return StrongholdHistoryOut(
        matches=matches_out,
        total=total,
        scopes=_scopes(db, StrongholdMatch, *scope),
        versions=[version_out(row, last_played) for row, last_played in versions],
        selected_version_key=selected_version,
        today=today(),
    )


def _owned_record(member_id):
    return (
        select(1).where(StrongholdRole.id == StrongholdRecord.role_id, StrongholdRole.member_id == member_id).exists()
    )


def own_matches(
    db,
    member_id,
    *,
    season,
    difficulty,
    mode,
    version=None,
    role_id=None,
    result=None,
    offset=0,
    limit=12,
    date_range: tuple[date, date] | None = None,
):
    from app.services.skland.stronghold_sync import member_sync_status

    own = _owned_record(member_id)
    role_scope = (own, StrongholdRecord.role_id == role_id) if role_id is not None else (own,)
    scoped = (*role_scope, *_filters(StrongholdRecord, season, difficulty, mode, version))
    if date_range is not None:
        matches_in_range = select(StrongholdMatch.id).where(*_match_end_date_filters(*date_range))
        scoped = (*scoped, StrongholdRecord.match_id.in_(matches_in_range))
    scoped_total, wins, known_results = db.execute(
        select(
            func.count(),
            func.count(case((StrongholdRecord.complete_state.is_(True), 1))),
            func.count(StrongholdRecord.complete_state),
        )
        .select_from(StrongholdRecord)
        .where(*scoped)
    ).one()
    result_filter = {
        "complete": StrongholdRecord.complete_state.is_(True),
        "interrupted": StrongholdRecord.complete_state.is_(False),
        "unknown": StrongholdRecord.complete_state.is_(None),
    }
    where = (*scoped, result_filter[result]) if result else scoped
    total = db.scalar(select(func.count()).select_from(StrongholdRecord).where(*where)) if result else scoped_total
    records = db.scalars(
        select(StrongholdRecord)
        .options(defer(StrongholdRecord.roster))
        .where(*where)
        .order_by(StrongholdRecord.ended_at.desc(), StrongholdRecord.id.desc())
        .offset(offset)
        .limit(limit)
    )
    roles = list(
        db.scalars(
            select(StrongholdRole)
            .where(StrongholdRole.member_id == member_id)
            .order_by(StrongholdRole.channel_id, StrongholdRole.uid)
        )
    )
    status = member_sync_status(db, member_id)
    candidates = {(member_id, row.channel_id, row.uid): row.role_name for row in status if row.channel_id and row.uid}
    for row in roles:
        key = (member_id, row.channel_id, row.uid)
        candidates[key] = prefer_game_role_name(candidates.get(key), row.role_name, row.uid)
    names = resolve_game_role_names(db, candidates)
    return StrongholdOwnOut(
        records=[_record_out(db, row) for row in records],
        total=total or 0,
        scopes=_scopes(db, StrongholdRecord, *role_scope, *_filters(StrongholdRecord, None, None, None, version)),
        versions=[version_out(row, last_played) for row, last_played in _version_rows(db, StrongholdRecord, (own,))],
        roles=[
            StrongholdRoleOut(
                id=row.id,
                uid=row.uid,
                channel_id=row.channel_id,
                role_name=names[(member_id, row.channel_id, row.uid)] or "未知角色",
                synced_at=ensure(row.synced_at),
            )
            for row in roles
        ],
        sync_available=stronghold_source.official_source is not None,
        sync_status=[
            row.model_copy(update={"role_name": names.get((member_id, row.channel_id, row.uid))})
            if row.channel_id and row.uid
            else row
            for row in status
        ],
        wins=wins,
        known_results=known_results,
        scoped_total=scoped_total,
    )


def get_own_record(db, view_id, member_id):
    alias = db.get(StrongholdRecordAlias, view_id)
    if alias is not None:
        view_id = alias.record_id
    row = db.execute(
        select(StrongholdRecord, StrongholdRole.role_name, StrongholdRole.channel_id, StrongholdRole.uid)
        .join(StrongholdRole, StrongholdRole.id == StrongholdRecord.role_id)
        .where(StrongholdRecord.id == view_id, StrongholdRole.member_id == member_id)
    ).one_or_none()
    if row is None:
        raise StrongholdError(404, "未找到此个人战报")
    record, role_name, channel, uid = row
    key = (member_id, channel, uid)
    name = resolve_game_role_names(db, {key: role_name})[key]
    return _record_detail(db, record, _record_bonds(db, [record.id]), role_name=name, is_own=True)


def get_report(db, match_id, member_id):
    alias = db.get(StrongholdMatchAlias, match_id)
    match_id = alias.match_id if alias else match_id
    match = db.scalar(select(StrongholdMatch).where(StrongholdMatch.id == match_id, _has_record()))
    if match is None:
        raise StrongholdError(404, "战报不存在")
    return _matches_out(db, [match], member_id, detail=True)[0]
