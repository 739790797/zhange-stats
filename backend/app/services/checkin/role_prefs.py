"""按角色「加入本站」与自动签到偏好：种子、读写、调度查询。"""

from __future__ import annotations

from typing import Any, Iterable

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.checkin_role_pref import CheckinRolePref
from app.services.checkin.schedule import clamp_checkin_hour, clamp_checkin_minute

PLATFORM_SKLAND = "skland"
PLATFORM_TAYGEDO = "taygedo"
PLATFORM_EXILIUM = "exilium"
PLATFORM_KUJIEQU = "kujiequ"
PLATFORM_MIHOYO = "mihoyo"

RoleKey = tuple[str, str]  # (game_code, role_uid)

# 每个成员每个平台最多这么多条偏好；正常账号远到不了
MAX_PREFS_PER_MEMBER = 100

UNKNOWN_ROLE_MESSAGE = "该角色不在账号的角色列表中，请刷新后重试"


def role_key(game_code: str, role_uid: str) -> RoleKey:
    return (str(game_code or "").strip(), str(role_uid or "").strip())


def _parse_role_item(item: RoleKey | dict[str, Any] | Any) -> RoleKey | None:
    if isinstance(item, tuple) and len(item) == 2:
        gc, uid = role_key(item[0], item[1])
    elif isinstance(item, dict):
        gc, uid = role_key(
            str(item.get("game_code") or ""),
            str(item.get("role_uid") or item.get("uid") or ""),
        )
    else:
        gc, uid = role_key(
            str(getattr(item, "game_code", "") or ""),
            str(getattr(item, "role_uid", None) or getattr(item, "uid", None) or ""),
        )
    if not gc or not uid:
        return None
    return (gc, uid)


def load_pref_map(
    db: Session,
    *,
    platform: str,
    member_id: int,
) -> dict[RoleKey, CheckinRolePref]:
    rows = db.scalars(
        select(CheckinRolePref).where(
            CheckinRolePref.platform == platform,
            CheckinRolePref.member_id == int(member_id),
        )
    ).all()
    return {role_key(r.game_code, r.role_uid): r for r in rows}


def count_prefs(db: Session, *, platform: str, member_id: int) -> int:
    return int(
        db.scalar(
            select(func.count())
            .select_from(CheckinRolePref)
            .where(
                CheckinRolePref.platform == platform,
                CheckinRolePref.member_id == int(member_id),
            )
        )
        or 0
    )


def ensure_prefs_for_roles(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
    roles: Iterable[RoleKey | dict[str, Any] | Any],
    default_included: bool = False,
) -> dict[RoleKey, CheckinRolePref]:
    """为尚未有 pref 的角色插入行；已有行不覆盖。

    只有这里建行，roles 须来自上游角色列表（角色树 / 签到状态）；写偏好只认已有行。

    种子规则：
    - 新角色默认 included=False（须经绑定/同步树选加入），除非显式 default_included
    - bind.auto_checkin == True → enabled=True + 沿用 bind 时间（旧「全开」）
    - 否则 → enabled=False，时间可带上 bind 旧时间便于一键开启
    - 该成员该平台已有 MAX_PREFS_PER_MEMBER 条时不再建行
    """
    pref_map = load_pref_map(db, platform=platform, member_id=member_id)
    legacy_on = bool(getattr(bind, "auto_checkin", False))
    hour = clamp_checkin_hour(getattr(bind, "checkin_hour", 0), default=0)
    minute = clamp_checkin_minute(getattr(bind, "checkin_minute", 5), default=5)
    changed = False

    for item in roles:
        parsed = _parse_role_item(item)
        if parsed is None:
            continue
        gc, uid = parsed
        key = (gc, uid)
        if key in pref_map:
            continue
        if len(pref_map) >= MAX_PREFS_PER_MEMBER:
            break
        row = CheckinRolePref(
            platform=platform,
            member_id=int(member_id),
            game_code=gc,
            role_uid=uid,
            included=bool(default_included),
            enabled=legacy_on and bool(default_included),
            checkin_hour=hour,
            checkin_minute=minute,
        )
        db.add(row)
        pref_map[key] = row
        changed = True

    if changed:
        sync_bind_auto_checkin_from_prefs(db, platform=platform, member_id=member_id, bind=bind)
        db.flush()
    return pref_map


def sync_bind_auto_checkin_from_prefs(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
) -> None:
    """bind.auto_checkin = 任一「已加入且 enabled」角色（管理端任务列表兼容）。"""
    # SessionLocal 不 autoflush：调用方刚改的 pref 不先刷进去，下面的查询看到的是改之前
    db.flush()
    any_on = (
        db.scalars(
            select(CheckinRolePref.id)
            .where(
                CheckinRolePref.platform == platform,
                CheckinRolePref.member_id == int(member_id),
                CheckinRolePref.included.is_(True),
                CheckinRolePref.enabled.is_(True),
            )
            .limit(1)
        ).first()
        is not None
    )
    if bool(getattr(bind, "auto_checkin", False)) != any_on:
        bind.auto_checkin = any_on
        if hasattr(bind, "updated_at"):
            bind.updated_at = now_naive()


def _apply_pref_change(
    row: CheckinRolePref,
    *,
    enabled: bool | None = None,
    included: bool | None = None,
    checkin_hour: int | None = None,
    checkin_minute: int | None = None,
) -> None:
    if included is not None:
        row.included = bool(included)
        if not row.included:
            row.enabled = False

    if enabled is not None:
        if bool(enabled) and not bool(row.included):
            # 开启自动签到隐含加入本站
            row.included = True
        row.enabled = bool(enabled)

    if checkin_hour is not None:
        row.checkin_hour = clamp_checkin_hour(checkin_hour)
    if checkin_minute is not None:
        row.checkin_minute = clamp_checkin_minute(checkin_minute)

    if row.enabled:
        if row.checkin_hour is None or row.checkin_minute is None:
            raise ValueError("开启自动签到时必须设置签到时间")
        row.checkin_hour = clamp_checkin_hour(row.checkin_hour)
        row.checkin_minute = clamp_checkin_minute(row.checkin_minute)

    row.updated_at = now_naive()


def upsert_role_pref(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
    game_code: str,
    role_uid: str,
    enabled: bool | None = None,
    included: bool | None = None,
    checkin_hour: int | None = None,
    checkin_minute: int | None = None,
) -> CheckinRolePref:
    """改一条已种过的偏好；不认识的角色抛 ValueError（不建行，免得调度天天去签编出来的 UID）。"""
    gc, uid = role_key(game_code, role_uid)
    if not gc or not uid:
        raise ValueError("game_code / role_uid 不能为空")

    row = load_pref_map(db, platform=platform, member_id=member_id).get((gc, uid))
    if row is None:
        raise ValueError(UNKNOWN_ROLE_MESSAGE)
    _apply_pref_change(
        row,
        enabled=enabled,
        included=included,
        checkin_hour=checkin_hour,
        checkin_minute=checkin_minute,
    )
    sync_bind_auto_checkin_from_prefs(db, platform=platform, member_id=member_id, bind=bind)
    db.commit()
    db.refresh(row)
    return row


def apply_role_memberships(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
    roles: Iterable[dict[str, Any]],
) -> list[CheckinRolePref]:
    """批量写入加入本站；未列入的已有 pref 保持不变。

    每项需含 game_code / role_uid / included。关闭 included 时强制 enabled=False。
    有一项不在已种的偏好里就整批不写，抛 ValueError。
    """
    pref_map = load_pref_map(db, platform=platform, member_id=member_id)
    changes: list[tuple[CheckinRolePref, bool]] = []
    for item in roles:
        key = _parse_role_item(item)
        if key is None:
            continue
        row = pref_map.get(key)
        if row is None:
            raise ValueError(UNKNOWN_ROLE_MESSAGE)
        changes.append((row, bool(item.get("included", False))))
    for row, included in changes:
        _apply_pref_change(row, included=included, enabled=False if not included else None)
    sync_bind_auto_checkin_from_prefs(db, platform=platform, member_id=member_id, bind=bind)
    db.commit()
    return [row for row, _ in changes]


def retire_vanished_prefs(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
    roles: Iterable[RoleKey | dict[str, Any] | Any],
) -> int:
    """删掉账号下已不存在的角色的偏好（否则调度每天去签一个找不到的角色，行也只增不减）；返回删除条数。

    只看本次列出过角色的游戏：整个游戏没列出来更可能是那一路接口失败，不能据此动偏好。
    """
    listed = {key for key in map(_parse_role_item, roles) if key is not None}
    listed_games = {gc for gc, _ in listed}
    vanished = [
        row
        for key, row in load_pref_map(db, platform=platform, member_id=member_id).items()
        if key not in listed and key[0] in listed_games
    ]
    for row in vanished:
        db.delete(row)
    if vanished:
        sync_bind_auto_checkin_from_prefs(db, platform=platform, member_id=member_id, bind=bind)
        db.commit()
    return len(vanished)


def enrich_result_dicts(
    results: list[dict[str, Any]],
    pref_map: dict[RoleKey, CheckinRolePref],
) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for r in results:
        item = dict(r)
        key = role_key(str(item.get("game_code") or ""), str(item.get("role_uid") or ""))
        pref = pref_map.get(key)
        if pref is None:
            item["included"] = False
            item["auto_checkin"] = False
            item["checkin_hour"] = None
            item["checkin_minute"] = None
        else:
            item["included"] = bool(pref.included)
            item["auto_checkin"] = bool(pref.enabled) and bool(pref.included)
            item["checkin_hour"] = pref.checkin_hour
            item["checkin_minute"] = pref.checkin_minute
        out.append(item)
    return out


def filter_included_results(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """签到展示：仅返回已加入本站的角色。"""
    return [r for r in results if bool(r.get("included"))]


def attach_prefs_to_status_results(
    db: Session,
    *,
    platform: str,
    member_id: int,
    bind: Any,
    results: list[dict[str, Any]],
    only_included: bool = True,
) -> list[dict[str, Any]]:
    if not results:
        return results
    roles = [role_key(str(r.get("game_code") or ""), str(r.get("role_uid") or "")) for r in results]
    pref_map = ensure_prefs_for_roles(
        db,
        platform=platform,
        member_id=member_id,
        bind=bind,
        roles=roles,
        default_included=False,
    )
    db.commit()
    enriched = enrich_result_dicts(results, pref_map)
    if only_included:
        return filter_included_results(enriched)
    return enriched


def list_due_role_keys(
    db: Session,
    *,
    platform: str,
    hour: int,
    minute: int,
    member_id: int | None = None,
) -> dict[int, set[RoleKey]]:
    """返回 member_id → 到点且已加入且 enabled 的角色键集合。"""
    stmt = select(CheckinRolePref).where(
        CheckinRolePref.platform == platform,
        CheckinRolePref.included.is_(True),
        CheckinRolePref.enabled.is_(True),
        CheckinRolePref.checkin_hour == int(hour),
        CheckinRolePref.checkin_minute == int(minute),
    )
    if member_id is not None:
        stmt = stmt.where(CheckinRolePref.member_id == int(member_id))
    grouped: dict[int, set[RoleKey]] = {}
    for row in db.scalars(stmt).all():
        grouped.setdefault(int(row.member_id), set()).add(role_key(row.game_code, row.role_uid))
    return grouped


def enabled_role_keys_by_member(
    db: Session,
    *,
    platform: str,
    member_ids: Iterable[int],
) -> dict[int, set[RoleKey] | None]:
    """成员 → 已加入且 enabled 的角色；完全没有 pref 的成员给 None（走旧 bind 全量）。"""
    ids = sorted({int(mid) for mid in member_ids})
    if not ids:
        return {}
    rows = db.execute(
        select(
            CheckinRolePref.member_id,
            CheckinRolePref.game_code,
            CheckinRolePref.role_uid,
            CheckinRolePref.included,
            CheckinRolePref.enabled,
        ).where(
            CheckinRolePref.platform == platform,
            CheckinRolePref.member_id.in_(ids),
        )
    ).all()
    out: dict[int, set[RoleKey] | None] = {mid: None for mid in ids}
    for mid, gc, uid, included, enabled in rows:
        keys = out.get(int(mid))
        if keys is None:
            keys = set()
            out[int(mid)] = keys
        if included and enabled:
            keys.add(role_key(gc, uid))
    return out


def list_enabled_role_keys_for_member(
    db: Session,
    *,
    platform: str,
    member_id: int,
) -> set[RoleKey] | None:
    """该成员全部已加入且 enabled 角色；若尚无任何 pref 返回 None（走旧 bind 全量）。"""
    return enabled_role_keys_by_member(db, platform=platform, member_ids=[member_id]).get(int(member_id))


def matches_role_filter(
    game_code: str,
    role_uid: str,
    role_keys: set[RoleKey] | None,
) -> bool:
    if role_keys is None:
        return True
    return role_key(game_code, role_uid) in role_keys


def _action_outcomes_by_member(
    db: Session,
    log_model: Any,
    *,
    platform: str,
    member_ids: list[int],
    checkin_date: Any,
) -> tuple[dict[int, set[RoleKey]], set[int]]:
    """今日 action：成功角色键，以及仍有失败 action 的成员。"""
    from app.services.checkin.common import LOG_SOURCE_ACTION, is_success_status
    from app.services.checkin.registry import current_log_scope

    if not member_ids:
        return {}, set()
    rows = db.scalars(
        select(log_model).where(
            current_log_scope(db, platform, log_model, member_ids),
            log_model.checkin_date == checkin_date,
            log_model.source == LOG_SOURCE_ACTION,
        )
    ).all()
    success: dict[int, set[RoleKey]] = {}
    failed_members: set[int] = set()
    for row in rows:
        mid = int(row.member_id)
        if is_success_status(getattr(row, "status", None)):
            success.setdefault(mid, set()).add(role_key(row.game_code, row.role_uid))
        else:
            failed_members.add(mid)
    return success, failed_members


def collect_checkin_job_targets(
    db: Session,
    *,
    platform: str,
    bind_model: Any,
    due_only: bool = False,
    member_id: int | None = None,
    log_model: Any = None,
    now: Any = None,
) -> dict[int, set[RoleKey] | None]:
    """组装调度目标：member_id → role_keys（None=旧绑定全量）。

    due_only 时到点成员进入 30 分钟队列，本分钟只取出一批；退避中 / 当日已终止的角色不排队。
    """
    from app.core.timeutil import now as now_beijing
    from app.services.checkin.attempts import filter_retry_ready
    from app.services.checkin.queue import (
        CheckinQueueItem,
        plan_checkin_queue,
        scheduled_date_for,
        window_minutes_of_day,
    )

    targets: dict[int, set[RoleKey] | None] = {}

    if member_id is not None and not due_only:
        bind = db.scalars(select(bind_model).where(bind_model.member_id == int(member_id))).one_or_none()
        if bind is not None and bind.auto_checkin:
            targets[bind.member_id] = list_enabled_role_keys_for_member(db, platform=platform, member_id=bind.member_id)
        return targets

    if due_only:
        t = now if now is not None else now_beijing()
        window = window_minutes_of_day(t.hour, t.minute)
        pref_stmt = select(
            CheckinRolePref.member_id,
            CheckinRolePref.game_code,
            CheckinRolePref.role_uid,
            CheckinRolePref.checkin_hour,
            CheckinRolePref.checkin_minute,
        ).where(
            CheckinRolePref.platform == platform,
            CheckinRolePref.included.is_(True),
            CheckinRolePref.enabled.is_(True),
            CheckinRolePref.checkin_hour.isnot(None),
            CheckinRolePref.checkin_minute.isnot(None),
            (CheckinRolePref.checkin_hour * 60 + CheckinRolePref.checkin_minute).in_(window),
        )
        if member_id is not None:
            pref_stmt = pref_stmt.where(CheckinRolePref.member_id == int(member_id))
        items: list[CheckinQueueItem] = [
            CheckinQueueItem(
                member_id=int(mid),
                role_key=role_key(gc, uid),
                hour=int(hour),
                minute=int(minute),
                scheduled_date=scheduled_date_for(int(hour), int(minute), t),
            )
            for mid, gc, uid, hour, minute in db.execute(pref_stmt).all()
        ]
        legacy_stmt = select(bind_model.member_id, bind_model.checkin_hour, bind_model.checkin_minute).where(
            bind_model.auto_checkin.is_(True),
            (bind_model.checkin_hour * 60 + bind_model.checkin_minute).in_(window),
        )
        if member_id is not None:
            legacy_stmt = legacy_stmt.where(bind_model.member_id == int(member_id))
        legacy_rows = db.execute(legacy_stmt).all()
        if legacy_rows:
            with_prefs = {
                int(mid)
                for mid in db.scalars(
                    select(CheckinRolePref.member_id)
                    .where(
                        CheckinRolePref.platform == platform,
                        CheckinRolePref.member_id.in_([int(row[0]) for row in legacy_rows]),
                    )
                    .distinct()
                ).all()
            }
            for mid, hour, minute in legacy_rows:
                if int(mid) in with_prefs:
                    continue
                items.append(
                    CheckinQueueItem(
                        member_id=int(mid),
                        role_key=None,
                        hour=int(hour),
                        minute=int(minute),
                        scheduled_date=scheduled_date_for(int(hour), int(minute), t),
                    )
                )
        if log_model is not None and items:
            outcomes_by_date: dict[Any, tuple[dict[int, set[RoleKey]], set[int]]] = {}
            for day in sorted({item.scheduled_date or t.date() for item in items}):
                day_member_ids = sorted({item.member_id for item in items if (item.scheduled_date or t.date()) == day})
                outcomes_by_date[day] = _action_outcomes_by_member(
                    db,
                    log_model,
                    platform=platform,
                    member_ids=day_member_ids,
                    checkin_date=day,
                )
            kept: list[CheckinQueueItem] = []
            for item in items:
                day = item.scheduled_date or t.date()
                success, failed_members = outcomes_by_date[day]
                if item.role_key is None:
                    if item.member_id in success and item.member_id not in failed_members:
                        continue
                elif item.role_key in success.get(item.member_id, set()):
                    continue
                kept.append(item)
            items = kept
        if items:
            items = filter_retry_ready(platform, items, now=t)
        return plan_checkin_queue(items, now=t)

    auto_ids = [
        int(mid) for mid in db.scalars(select(bind_model.member_id).where(bind_model.auto_checkin.is_(True))).all()
    ]
    return enabled_role_keys_by_member(db, platform=platform, member_ids=auto_ids)


def split_due_targets_by_schedule_date(
    db: Session,
    *,
    platform: str,
    bind_model: Any,
    targets: dict[int, set[RoleKey] | None],
    now: Any,
) -> list[tuple[int, set[RoleKey] | None, Any]]:
    """按逻辑排班日切分 due_only 目标，防止 23:31-23:59 跨午夜尾巴污染次日日志与重试账。"""
    from app.services.checkin.queue import CHECKIN_QUEUE_WINDOW_MINUTES, scheduled_date_for

    default_day = now.date()
    if not targets or not (now.hour == 0 and now.minute < CHECKIN_QUEUE_WINDOW_MINUTES):
        return [(mid, keys, default_day) for mid, keys in targets.items()]

    member_ids = sorted(targets.keys())
    pref_dates: dict[tuple[int, RoleKey], Any] = {}
    for mid, gc, uid, hour, minute in db.execute(
        select(
            CheckinRolePref.member_id,
            CheckinRolePref.game_code,
            CheckinRolePref.role_uid,
            CheckinRolePref.checkin_hour,
            CheckinRolePref.checkin_minute,
        ).where(
            CheckinRolePref.platform == platform,
            CheckinRolePref.member_id.in_(member_ids),
            CheckinRolePref.checkin_hour.isnot(None),
            CheckinRolePref.checkin_minute.isnot(None),
        )
    ).all():
        pref_dates[(int(mid), role_key(gc, uid))] = scheduled_date_for(int(hour), int(minute), now)

    legacy_ids = [mid for mid, keys in targets.items() if keys is None]
    legacy_dates: dict[int, Any] = {}
    if legacy_ids:
        for mid, hour, minute in db.execute(
            select(bind_model.member_id, bind_model.checkin_hour, bind_model.checkin_minute).where(
                bind_model.member_id.in_(legacy_ids)
            )
        ).all():
            if hour is not None and minute is not None:
                legacy_dates[int(mid)] = scheduled_date_for(int(hour), int(minute), now)

    batches: list[tuple[int, set[RoleKey] | None, Any]] = []
    for mid, keys in targets.items():
        if keys is None:
            batches.append((mid, None, legacy_dates.get(mid, default_day)))
            continue
        if len(keys) == 0:
            batches.append((mid, set(), default_day))
            continue
        grouped: dict[Any, set[RoleKey]] = {}
        for key in keys:
            day = pref_dates.get((mid, key), default_day)
            grouped.setdefault(day, set()).add(key)
        for day in sorted(grouped):
            batches.append((mid, grouped[day], day))
    return batches


def build_membership_tree_from_roles(
    *,
    platform: str,
    roles: Iterable[Any],
    pref_map: dict[RoleKey, CheckinRolePref] | None = None,
) -> list[dict[str, Any]]:
    """将 preview_roles 结果规整为 membership 树叶子（扁平，前端按 game 分组）。"""
    prefs = pref_map or {}
    out: list[dict[str, Any]] = []
    seen: set[RoleKey] = set()
    for item in roles:
        if isinstance(item, dict):
            gc = str(item.get("game_code") or "").strip()
            uid = str(item.get("role_uid") or item.get("uid") or "").strip()
            game_name = str(item.get("game_name") or gc)
            role_name = str(item.get("role_name") or uid)
            channel_name = str(item.get("channel_name") or "")
        else:
            gc = str(getattr(item, "game_code", "") or "").strip()
            uid = str(getattr(item, "role_uid", None) or getattr(item, "uid", None) or "").strip()
            game_name = str(getattr(item, "game_name", None) or gc)
            role_name = str(getattr(item, "role_name", None) or uid)
            channel_name = str(getattr(item, "channel_name", None) or "")
        if not gc or not uid:
            continue
        key = (gc, uid)
        if key in seen:
            continue
        seen.add(key)
        pref = prefs.get(key)
        out.append(
            {
                "game_code": gc,
                "game_name": game_name,
                "role_uid": uid,
                "role_name": role_name,
                "channel_name": channel_name,
                "included": bool(pref.included) if pref is not None else False,
            }
        )
    return out
