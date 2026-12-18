"""战鸽自走棋核心服务：开局存档、异步 PVP 匹配、权威计分与排行榜。"""

from __future__ import annotations

import math
import re
import secrets
import uuid
from collections.abc import Callable
from functools import wraps
from typing import Any, Concatenate, ParamSpec

from sqlalchemy import desc, func, select, update
from sqlalchemy.exc import OperationalError
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.autochess import AutochessRound, AutochessRun, AutochessSnapshot
from app.models.member import Member
from app.models.user import User

CURRENT_GAME_VERSION = "v0.2"
SCORE_CLEARED_BONUS = 1000
SCORE_PER_ROUND = 100
SCORE_PER_HP = 5
MAX_ROUND_REACHED = 200
MAX_HP_REMAINING = 500
MAX_BOARD_UNITS = 25  # 5x5; bonuses may raise population above the ordinary cap.


class AutochessError(Exception):
    def __init__(self, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _conflict() -> AutochessError:
    return AutochessError("对局已推进，请重新加载", status_code=409)


_P = ParamSpec("_P")


def _retry_contention(
    operation: Callable[Concatenate[Session, _P], dict[str, Any]],
) -> Callable[Concatenate[Session, _P], dict[str, Any]]:
    """MariaDB 快照冲突/死锁会整笔回滚。只重读一次，仍须通过原请求的版本检查。"""

    @wraps(operation)
    def write(db: Session, *args: _P.args, **kwargs: _P.kwargs) -> dict[str, Any]:
        for _ in range(2):
            try:
                return operation(db, *args, **kwargs)
            except OperationalError as exc:
                if not exc.orig.args or exc.orig.args[0] not in (1020, 1213):
                    raise
                db.rollback()
        raise _conflict()

    return write


def _extract_act(
    *,
    act: int | None = None,
    state: dict[str, Any] | None = None,
    run: AutochessRun | None = None,
) -> int | None:
    if act is not None:
        return int(act)
    for source in (state, run.active_state_json if run is not None else None):
        if isinstance(source, dict):
            raw_act = source.get("act", source.get("stage"))
            if isinstance(raw_act, int) and not isinstance(raw_act, bool) and raw_act >= 1:
                return raw_act
    return None


def _can_clear_run(*, cleared: bool, round_reached: int, act: int | None = None) -> bool:
    return bool(cleared and (round_reached >= 20 or (act is not None and act >= 3 and round_reached >= 3)))


def compute_authoritative_score(
    *,
    cleared: bool,
    round_reached: int,
    hp_remaining: int,
    act: int | None = None,
) -> int:
    """后端权威核算综合积分：通关奖励 + 存活回合分 + 剩余血量分。"""
    safe_round = max(1, min(MAX_ROUND_REACHED, int(round_reached)))
    safe_hp = max(0, min(MAX_HP_REMAINING, int(hp_remaining)))
    # 必须至少打通第 20 回合或通关第 3 大关才允许计入通关奖励
    safe_cleared = _can_clear_run(cleared=cleared, round_reached=safe_round, act=act)
    return (SCORE_CLEARED_BONUS if safe_cleared else 0) + safe_round * SCORE_PER_ROUND + safe_hp * SCORE_PER_HP


def _sanitize_unit_buffs(raw: object) -> dict[str, Any] | None:
    if not isinstance(raw, dict):
        return None
    cleaned: dict[str, Any] = {}
    for key in ("critChance", "critDamage", "armorPenPct", "magicPenPct", "adPct", "apPct", "maxHpPct"):
        val = raw.get(key)
        if isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(val):
            if key in ("adPct", "apPct", "maxHpPct"):
                if val != 0:
                    cleaned[key] = max(-0.95, min(100.0, float(val)))
            elif val > 0:
                cleaned[key] = min(100.0, float(val))
    iron = raw.get("ironDiscipline")
    if isinstance(iron, int) and not isinstance(iron, bool) and iron > 0:
        cleaned["ironDiscipline"] = min(1000, iron)
    return cleaned or None


def _sanitize_board(board: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if len(board) > MAX_BOARD_UNITS:
        raise AutochessError(f"上场棋子数超过上限（最多 {MAX_BOARD_UNITS} 个）", status_code=422)
    cleaned: list[dict[str, Any]] = []
    for raw in board:
        unit_id = str(raw.get("unitId") or "").strip()[:64]
        if not unit_id:
            continue
        col = max(1, min(5, int(raw.get("col", 1))))
        row = max(1, min(5, int(raw.get("row", 1))))
        star = max(1, min(3, int(raw.get("star", 1))))
        uid = str(raw.get("uid") or uuid.uuid4().hex[:12])[:64]
        eq_raw = raw.get("equipmentIds") or []
        equipment_ids = [str(e).strip()[:64] for e in eq_raw if str(e).strip()][:12]
        entry: dict[str, Any] = {
            "uid": uid,
            "unitId": unit_id,
            "star": star,
            "col": col,
            "row": row,
            "equipmentIds": equipment_ids,
            "constellation": max(0, min(6, int(raw.get("constellation", 0)))),
            "growthStacks": max(0, int(raw.get("growthStacks", 0))),
        }
        buffs = _sanitize_unit_buffs(raw.get("buffs"))
        if buffs is not None:
            entry["buffs"] = buffs
        cleaned.append(entry)
    return cleaned


def _sanitize_items(items: list[str]) -> list[str]:
    return [str(x).strip()[:64] for x in items if str(x).strip()]


def _user_profile_map(db: Session, user_ids: set[int]) -> dict[int, tuple[str, str | None]]:
    if not user_ids:
        return {}
    users = db.scalars(select(User).where(User.id.in_(user_ids))).all()
    members = db.scalars(select(Member).where(Member.user_id.in_(user_ids))).all()
    member_by_uid = {m.user_id: m for m in members if m.user_id is not None}
    out: dict[int, tuple[str, str | None]] = {}
    for u in users:
        m = member_by_uid.get(u.id)
        name = (u.display_name or (m.nickname if m else "") or u.username or f"玩家#{u.id}").strip()
        avatar = m.avatar_url if m else None
        out[u.id] = (name, avatar)
    return out


def _serialize_run(run: AutochessRun, *, include_state: bool = False) -> dict[str, Any]:
    data: dict[str, Any] = {
        "run_id": run.run_id,
        "game_version": run.game_version,
        "status": run.status,
        "round_reached": run.round_reached,
        "hp_remaining": run.hp_remaining,
        "cleared": run.cleared,
        "is_endless": run.is_endless,
        "score": run.score,
        "created_at": run.created_at,
        "updated_at": run.updated_at,
        "finished_at": run.finished_at,
    }
    if include_state:
        data["active_state"] = run.active_state_json
        data["revision"] = run.revision
    return data


@_retry_contention
def start_run(
    db: Session,
    user: User,
    *,
    run_id: str | None = None,
    initial_state: dict[str, Any] | None = None,
    abandon_previous: bool = True,
    resume_if_active: bool = False,
) -> dict[str, Any]:
    """创建新对局；若传入已存在的同用户 run_id 则幂等返回。"""
    # 两个页面都查到空档时，自动开局也必须串行复查。此时还没有可锁的对局行。
    active_where = (AutochessRun.user_id == user.id, AutochessRun.status == "active")
    if db.get_bind().dialect.name == "sqlite":
        db.execute(
            update(AutochessRun)
            .where(*active_where)
            .values({AutochessRun.updated_at: AutochessRun.updated_at})
            .execution_options(synchronize_session=False)
        )
    else:
        db.scalars(select(User.id).where(User.id == user.id).with_for_update()).one()
    clean_run_id = (run_id or "").strip()[:64]
    if clean_run_id:
        existing = db.scalars(select(AutochessRun).where(AutochessRun.run_id == clean_run_id).with_for_update()).first()
        if existing is not None:
            if existing.user_id != user.id:
                raise AutochessError("run_id 冲突", status_code=409)
            return _serialize_run(existing, include_state=True)
    if resume_if_active:
        current = db.scalars(
            select(AutochessRun)
            .where(*active_where, AutochessRun.game_version == CURRENT_GAME_VERSION)
            .order_by(desc(AutochessRun.updated_at), desc(AutochessRun.id))
            .limit(1)
            .with_for_update()
        ).first()
        if current is not None:
            return _serialize_run(current, include_state=True)

    now = now_naive()
    if abandon_previous:
        db.execute(
            update(AutochessRun)
            .where(*active_where)
            .values(
                {
                    AutochessRun.status: "abandoned",
                    AutochessRun.active_state_json: None,
                    AutochessRun.updated_at: now,
                }
            )
            .execution_options(synchronize_session=False)
        )

    run = AutochessRun(
        run_id=clean_run_id or uuid.uuid4().hex,
        user_id=user.id,
        game_version=CURRENT_GAME_VERSION,
        status="active",
        round_reached=1,
        hp_remaining=100,
        cleared=False,
        is_endless=False,
        score=0,
        active_state_json=initial_state,
        created_at=now,
        updated_at=now,
    )
    db.add(run)
    db.commit()
    db.refresh(run)
    return _serialize_run(run, include_state=True)


def get_active_run(db: Session, user: User) -> dict[str, Any] | None:
    run = db.scalars(
        select(AutochessRun)
        .where(
            AutochessRun.user_id == user.id,
            AutochessRun.status == "active",
            AutochessRun.game_version == CURRENT_GAME_VERSION,
        )
        .order_by(desc(AutochessRun.updated_at), desc(AutochessRun.id))
        .limit(1)
    ).first()
    if run is None:
        return None
    return _serialize_run(run, include_state=True)


def _lock_run(db: Session, user: User, run_id: str) -> AutochessRun:
    # 锁同一局而不是整个镜像池。SQLite 没有 FOR UPDATE，先取得写锁再读，
    # 避免两个标签页同时创建锁定记录、发布镜像或重复统计。
    where_clause = (AutochessRun.run_id == run_id, AutochessRun.user_id == user.id)
    if db.get_bind().dialect.name == "sqlite":
        db.execute(
            update(AutochessRun)
            .where(*where_clause)
            .values({AutochessRun.updated_at: AutochessRun.updated_at})
            .execution_options(synchronize_session=False)
        )
    run = db.scalars(
        select(AutochessRun).where(*where_clause).with_for_update().execution_options(populate_existing=True)
    ).first()
    if run is None:
        raise AutochessError("未找到对应对局", status_code=404)
    return run


def _record_results(
    db: Session,
    run_id: str,
    results: list[dict[str, Any]] | None = None,
    *,
    last_snapshot_id: int | None = None,
    last_battle_winner: str | None = None,
) -> None:
    # 旧客户端只传上个镜像的 ID。新客户端也会在随后的 PVE 存档中重发未确认结果。
    pending = {r["round_num"]: r["winner"] for r in results or []}
    if last_snapshot_id and last_battle_winner:
        snap = db.get(AutochessSnapshot, last_snapshot_id)
        if snap and snap.run_id != run_id:
            record = db.get(AutochessRound, (run_id, snap.round_num))
            if record and (record.opponent_json or {}).get("snapshot_id") == last_snapshot_id:
                pending.setdefault(snap.round_num, last_battle_winner)
    for number, winner in sorted(pending.items()):
        match = db.get(AutochessRound, (run_id, number), with_for_update=True)
        if not match or not match.published or match.winner is not None:
            continue
        match.winner = winner
        snapshot_id = (match.opponent_json or {}).get("snapshot_id")
        if snapshot_id and winner in {"ally", "enemy"}:
            counter = AutochessSnapshot.defender_wins if winner == "enemy" else AutochessSnapshot.defender_losses
            db.execute(
                update(AutochessSnapshot)
                .where(AutochessSnapshot.id == snapshot_id)
                .values({counter: counter + 1})
                .execution_options(synchronize_session=False)
            )


def _is_boss_node(state: dict[str, Any]) -> bool:
    if state.get("isEndless"):
        return False
    cur_map = state.get("currentMap")
    if isinstance(cur_map, dict):
        cur_id = cur_map.get("currentNodeId")
        nodes = cur_map.get("nodes")
        if cur_id and isinstance(nodes, list):
            for node in nodes:
                if isinstance(node, dict) and node.get("id") == cur_id:
                    return node.get("kind") == "boss"
    return state.get("round") == 20


def _is_boss_retry(active: dict[str, Any], state: dict[str, Any]) -> bool:
    # Boss 节点战败或平局不增加回合数。用本次战果和计数区分重战与迟到的上一份备战档。
    result = state.get("lastBattle")
    lock = active.get("roundLock")
    if (
        not isinstance(result, dict)
        or not isinstance(lock, dict)
        or not isinstance(lock.get("seed"), int)
        or result.get("seed") != lock["seed"]
    ):
        return False
    winner = result.get("winner")
    if winner not in ("enemy", "draw"):
        return False
    counter = "totalLosses" if winner == "enemy" else "totalDraws"
    previous = active.get(counter, 0)
    return isinstance(previous, int) and state.get(counter) == previous + 1


def _apply_save(
    run: AutochessRun,
    *,
    round_reached: int,
    hp_remaining: int,
    cleared: bool,
    is_endless: bool,
    state: dict[str, Any],
    act: int | None = None,
    expected_revision: str | None = None,
    revision: str | None = None,
    starting: bool = False,
) -> None:
    # 调用方已锁定本局。旧档无版本，首次带版本写入后不再接受无版本的覆盖。
    active = run.active_state_json or {}
    same_round = round_reached == run.round_reached
    same_save = (
        same_round
        and active == state
        and run.hp_remaining == hp_remaining
        and run.cleared == cleared
        and run.is_endless == is_endless
    )
    if revision is not None and revision == run.revision:
        if same_save:
            return  # 提交成功但响应丢失，同一次写入允许原样重发。
        raise _conflict()
    if expected_revision != run.revision or (run.revision is not None and revision is None):
        raise _conflict()
    phase = state.get("phase")
    if revision is not None and (state.get("round") != round_reached or starting != (phase == "battle")):
        raise AutochessError("存档回合或阶段不一致", status_code=422)
    if round_reached < run.round_reached or (run.cleared and not cleared) or (run.is_endless and not is_endless):
        raise _conflict()
    if same_round and active.get("version") in (4, 5) and not same_save:
        previous = active.get("phase")
        boss_retry_ok = _is_boss_node(active) and hp_remaining > 0 and not cleared and _is_boss_retry(active, state)
        battle_targets = (
            ("reward", "map_choice", "endless_choice") if active.get("version") == 5 else ("reward", "endless_choice")
        )
        if previous == "battle" and phase not in battle_targets:
            if not boss_retry_ok:
                raise _conflict()
        reward_targets = (
            ("reward", "map_choice", "endless_choice") if active.get("version") == 5 else ("reward", "endless_choice")
        )
        if previous == "reward" and phase not in reward_targets:
            raise _conflict()
        if previous in ("shop_node", "campfire") and phase not in (previous, "map_choice"):
            raise _conflict()
        if previous == "map_choice" and phase != "map_choice":
            raise _conflict()
        if previous == "endless_choice" and phase != "endless_choice":
            raise _conflict()
    run.round_reached = max(1, int(round_reached))
    run.hp_remaining = max(0, int(hp_remaining))
    effective_act = _extract_act(act=act, state=state, run=run)
    run.cleared = _can_clear_run(cleared=cleared, round_reached=run.round_reached, act=effective_act)
    run.is_endless = bool(is_endless and run.cleared)
    run.active_state_json = state
    run.revision = revision
    run.updated_at = now_naive()


@_retry_contention
def save_run_state(
    db: Session,
    user: User,
    run_id: str,
    *,
    round_reached: int,
    hp_remaining: int,
    cleared: bool,
    is_endless: bool,
    state: dict[str, Any],
    act: int | None = None,
    round_results: list[dict[str, Any]] | None = None,
    expected_revision: str | None = None,
    revision: str | None = None,
) -> dict[str, Any]:
    run = _lock_run(db, user, run_id)
    if run.status != "active":
        raise AutochessError("该对局已结束，无法更新存档", status_code=409)
    _apply_save(
        run,
        round_reached=round_reached,
        hp_remaining=hp_remaining,
        cleared=cleared,
        is_endless=is_endless,
        state=state,
        act=act,
        expected_revision=expected_revision,
        revision=revision,
    )
    _record_results(db, run_id, round_results)
    db.commit()
    db.refresh(run)
    return _serialize_run(run, include_state=False)


def _is_pve(round_num: int) -> bool:
    return round_num == 1 or round_num % 5 == 0


def _is_pve_encounter(round_num: int, node_kind: str | None = None) -> bool:
    if node_kind is not None:
        return node_kind not in ("battle_pvp", "endless_pvp")
    return _is_pve(round_num)


def _weighted_pick(items: list[AutochessSnapshot], target_power: int) -> AutochessSnapshot:
    if len(items) == 1:
        return items[0]
    scale = max(100.0, target_power * 0.12)
    weights = [max(1, int(round(10_000 / (1.0 + (abs(s.power_rating - target_power) / scale) ** 2)))) for s in items]
    total = sum(weights)
    roll = secrets.randbelow(total)
    acc = 0
    for snap, w in zip(items, weights, strict=True):
        acc += w
        if roll < acc:
            return snap
    return items[-1]


def _pick_opponent(
    db: Session,
    run_id: str,
    number: int,
    power: int,
    *,
    user_id: int | None = None,
    node_kind: str | None = None,
    pool_version: int = 1,
) -> dict[str, Any] | None:
    """自适应相对战力带匹配：先取 ±12%（下限 ±80）紧带，次取 ±25% 宽带，兜底最近 3 份；
    带内优先非本人镜像，并按战力距离反比加权抽样，避免稀疏或偏态池引入极端强弱对手。"""
    if _is_pve_encounter(number, node_kind):
        return None
    nearest = list(
        db.scalars(
            select(AutochessSnapshot)
            .where(
                AutochessSnapshot.pool_version == pool_version,
                AutochessSnapshot.round_num == number,
                AutochessSnapshot.run_id != run_id,
            )
            .order_by(func.abs(AutochessSnapshot.power_rating - power), desc(AutochessSnapshot.id))
            .limit(24)
        ).all()
    )
    if not nearest:
        return None

    tight_tol = max(80, int(round(power * 0.12)))
    wide_tol = max(160, int(round(power * 0.25)))
    tight = [s for s in nearest if abs(s.power_rating - power) <= tight_tol][:8]
    if tight:
        pool = tight
    else:
        wide = [s for s in nearest if abs(s.power_rating - power) <= wide_tol][:6]
        pool = wide if wide else nearest[:3]

    if user_id is not None:
        other_users = [s for s in pool if s.user_id != user_id]
        if other_users:
            pool = other_users

    picked = _weighted_pick(pool, power)
    return {
        "snapshot_id": picked.id,
        "user_id": picked.user_id,
        "power_rating": picked.power_rating,
        "board": picked.board_json,
        "items": picked.items_json,
        "combat_context": picked.combat_context_json,
    }


def _describe_match(db: Session, match: AutochessRound) -> dict[str, Any]:
    opponent = match.opponent_json or {}
    user_id = opponent.get("user_id")
    name, avatar = _user_profile_map(db, {user_id}).get(user_id, (None, None)) if user_id else (None, None)
    return {
        "source": "pvp" if opponent else "pve",
        "seed": match.seed,
        "round_num": match.round_num,
        "snapshot_id": opponent.get("snapshot_id"),
        "opponent_name": name,
        "opponent_avatar_url": avatar,
        "power_rating": opponent.get("power_rating", 0),
        "board": opponent.get("board", []),
        "items": opponent.get("items", []),
        "combat_context": opponent.get("combat_context"),
    }


@_retry_contention
def match_opponent(
    db: Session,
    user: User,
    *,
    run_id: str,
    round_num: int,
    power_rating: int,
    board: list[dict[str, Any]],
    items: list[str],
    node_kind: str | None = None,
    pool_version: int = 1,
    action: str = "start",
    combat_context: dict[str, Any] | None = None,
    battle_save: dict[str, Any] | None = None,
    last_snapshot_id: int | None = None,
    last_battle_winner: str | None = None,
) -> dict[str, Any]:
    """入场锁定对手；开战才发布自己的镜像，和开战存档在同一事务提交。"""
    if node_kind in ("shop", "campfire"):
        raise AutochessError("当前节点无需对战匹配", status_code=422)
    run = _lock_run(db, user, run_id)
    if run.status != "active":
        raise AutochessError("该对局已结束", status_code=409)
    match = db.get(AutochessRound, (run_id, round_num), with_for_update=True)
    if match is None:
        match = AutochessRound(
            run_id=run_id,
            round_num=round_num,
            seed=secrets.randbelow(2_147_483_000) + 1,
            opponent_json=_pick_opponent(
                db,
                run_id,
                round_num,
                power_rating,
                user_id=user.id,
                node_kind=node_kind,
                pool_version=pool_version,
            ),
            published=False,
        )
        db.add(match)
    if action == "start":
        _record_results(db, run_id, last_snapshot_id=last_snapshot_id, last_battle_winner=last_battle_winner)
        # published 只标记镜像是否已入池，PVE 和 PVP 一律检查对局存档。
        if battle_save:
            save_state = battle_save.get("state") or {}
            expected_battle_round = (
                save_state["battlesFought"]
                if isinstance(save_state.get("battlesFought"), int)
                else battle_save["round_reached"]
            )
            if expected_battle_round != round_num:
                raise AutochessError("开战快照与当前回合不一致", status_code=422)
            if match.published and run.active_state_json != battle_save["state"]:
                raise _conflict()
            checkpoint = dict(battle_save)
            results = checkpoint.pop("round_results", [])
            _apply_save(run, **checkpoint, starting=True)
            _record_results(db, run_id, results)
        elif run.revision is not None:
            raise _conflict()
        if not match.published and board and not _is_pve_encounter(round_num, node_kind):
            clean_board = _sanitize_board(board)
            if clean_board:
                # 旧版侦察可能已写入一份快照，原位更新而不是复制。
                snap = db.scalars(
                    select(AutochessSnapshot)
                    .where(
                        AutochessSnapshot.run_id == run_id,
                        AutochessSnapshot.round_num == round_num,
                        AutochessSnapshot.pool_version == pool_version,
                    )
                    .limit(1)
                ).first()
                if snap is None:
                    snap = AutochessSnapshot(
                        run_id=run_id,
                        user_id=user.id,
                        round_num=round_num,
                        pool_version=pool_version,
                    )
                    db.add(snap)
                snap.power_rating = power_rating
                snap.board_json = clean_board
                snap.items_json = _sanitize_items(items)
                snap.combat_context_json = combat_context
                match.published = True
    response = _describe_match(db, match)
    db.commit()
    return response


@_retry_contention
def finish_run(
    db: Session,
    user: User,
    run_id: str,
    *,
    round_reached: int,
    hp_remaining: int,
    cleared: bool,
    is_endless: bool,
    final_board: list[dict[str, Any]],
    final_items: list[str],
    act: int | None = None,
    final_context: dict[str, Any] | None = None,
    expected_revision: str | None = None,
    round_results: list[dict[str, Any]] | None = None,
    last_snapshot_id: int | None = None,
    last_battle_winner: str | None = None,
) -> dict[str, Any]:
    """结算单局：服务端权威核算积分并落库；重复调用幂等返回已落库结果。"""
    run = _lock_run(db, user, run_id)
    if run.status == "finished":
        return _serialize_run(run, include_state=False)
    if run.status == "abandoned":
        raise AutochessError("该对局已被放弃，无法结算", status_code=409)

    if (
        run.revision != expected_revision
        or round_reached < run.round_reached
        or (run.cleared and not cleared)
        or (run.is_endless and not is_endless)
    ):
        raise _conflict()
    _record_results(db, run_id, round_results, last_snapshot_id=last_snapshot_id, last_battle_winner=last_battle_winner)
    safe_round = max(1, int(round_reached))
    safe_hp = max(0, int(hp_remaining))
    effective_act = _extract_act(act=act, run=run)
    safe_cleared = _can_clear_run(cleared=cleared, round_reached=safe_round, act=effective_act)
    safe_endless = bool(is_endless and safe_cleared)
    clean_board = _sanitize_board(final_board)
    clean_items = _sanitize_items(final_items)

    score = compute_authoritative_score(
        cleared=safe_cleared,
        round_reached=safe_round,
        hp_remaining=safe_hp,
        act=effective_act,
    )
    now = now_naive()
    run.status = "finished"
    run.round_reached = safe_round
    run.hp_remaining = safe_hp
    run.cleared = safe_cleared
    run.is_endless = safe_endless
    run.score = score
    run.final_context_json = final_context
    run.final_board_json = clean_board
    run.final_items_json = clean_items
    run.active_state_json = None
    run.finished_at = now
    run.updated_at = now
    db.commit()
    db.refresh(run)
    return _serialize_run(run, include_state=False)


def _version_sort_key(ver: str) -> tuple[tuple[int, ...], str]:
    parts = tuple(int(p) for p in re.findall(r"\d+", ver))
    return (parts, ver)


def get_leaderboard(
    db: Session,
    *,
    limit: int = 30,
    version: str = CURRENT_GAME_VERSION,
) -> dict[str, Any]:
    safe_limit = max(1, min(100, int(limit)))
    clean_version = (version or CURRENT_GAME_VERSION).strip()[:16] or CURRENT_GAME_VERSION
    db_versions = {
        str(v)
        for v in db.scalars(select(AutochessRun.game_version).where(AutochessRun.status == "finished").distinct()).all()
        if v
    }
    available_versions = sorted(db_versions | {CURRENT_GAME_VERSION}, key=_version_sort_key, reverse=True)

    filters = [AutochessRun.status == "finished"]
    if clean_version != "all":
        filters.append(AutochessRun.game_version == clean_version)

    rows = db.scalars(
        select(AutochessRun)
        .where(*filters)
        .order_by(
            desc(AutochessRun.score),
            desc(AutochessRun.round_reached),
            AutochessRun.finished_at.asc(),
            AutochessRun.id.asc(),
        )
        .limit(safe_limit)
    ).all()
    profiles = _user_profile_map(db, {r.user_id for r in rows})
    items: list[dict[str, Any]] = []
    for idx, r in enumerate(rows, start=1):
        name, avatar = profiles.get(r.user_id, (f"玩家#{r.user_id}", None))
        board = r.final_board_json or []
        items.append(
            {
                "rank": idx,
                "run_id": r.run_id,
                "game_version": r.game_version,
                "user_id": r.user_id,
                "display_name": name,
                "avatar_url": avatar,
                "score": r.score,
                "round_reached": r.round_reached,
                "hp_remaining": r.hp_remaining,
                "cleared": r.cleared,
                "is_endless": r.is_endless,
                "unit_count": len(board),
                "finished_at": r.finished_at,
            }
        )
    return {
        "version": clean_version,
        "available_versions": available_versions,
        "items": items,
    }


def get_run_detail(db: Session, run_id: str) -> dict[str, Any]:
    run = db.scalars(
        select(AutochessRun).where(AutochessRun.run_id == run_id, AutochessRun.status == "finished")
    ).first()
    if run is None:
        raise AutochessError("未找到已结算的对局记录", status_code=404)
    profiles = _user_profile_map(db, {run.user_id})
    name, avatar = profiles.get(run.user_id, (f"玩家#{run.user_id}", None))
    return {
        "run_id": run.run_id,
        "game_version": run.game_version,
        "user_id": run.user_id,
        "display_name": name,
        "avatar_url": avatar,
        "status": run.status,
        "score": run.score,
        "round_reached": run.round_reached,
        "hp_remaining": run.hp_remaining,
        "cleared": run.cleared,
        "is_endless": run.is_endless,
        "final_board": run.final_board_json or [],
        "final_context": run.final_context_json,
        "final_items": run.final_items_json or [],
        "created_at": run.created_at,
        "finished_at": run.finished_at,
    }
