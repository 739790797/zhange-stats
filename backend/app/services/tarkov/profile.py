"""塔科夫个人资料：阵营 / 版本 / 角色等级 / 商人好感，按 PVP/PVE 分开。"""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.models.tarkov import TarkovUserProfile
from app.models.user import User
from app.services.tarkov.game_mode import current_game_mode, parse_game_mode
from app.services.tarkov.hideout_progress import (
    EDITION_EOD,
    EDITION_STANDARD,
    parse_game_edition,
    stash_floor_for_edition,
)
from app.services.tarkov.traders import TRADER_SLUG_ORDER

FACTIONS = frozenset({"bear", "usec"})
PLAYER_LEVEL_MIN = 1
PLAYER_LEVEL_MAX = 79
TRADER_LEVEL_MIN = 1
TRADER_LEVEL_MAX = 4
PRESTIGE_LEVEL_MIN = 0
PRESTIGE_LEVEL_MAX = 6
ACCOUNT_ID_RE = re.compile(r"^\d{1,32}$")
PEER_OBS_FUTURE_SKEW_MINUTES = 10
_OBS_MIN_TIME = datetime(2020, 1, 1)
_BEIJING_TZ = timezone(timedelta(hours=8))
PRESTIGE_SOURCE_MANUAL = "manual"
PRESTIGE_SOURCE_PEER_LOG = "peer_log"
PRESTIGE_SOURCES = frozenset({"", PRESTIGE_SOURCE_MANUAL, PRESTIGE_SOURCE_PEER_LOG})
SKIP_TRADER_SLUGS = frozenset({"btr-driver"})
PROFILE_TRADER_SLUGS = tuple(slug for slug in TRADER_SLUG_ORDER if slug not in SKIP_TRADER_SLUGS)


class TarkovProfileError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def _mode(game_mode: str | None = None) -> str:
    return parse_game_mode(game_mode) if game_mode is not None else current_game_mode()


def parse_edition_input(raw: Any) -> str:
    text = str(raw or "").strip().lower()
    if text in ("", EDITION_STANDARD, "white", "std"):
        return EDITION_STANDARD
    if text in (EDITION_EOD, "edge", "blue"):
        return EDITION_EOD
    raise TarkovProfileError("游戏版本无效")


def parse_faction(raw: Any) -> str:
    text = str(raw or "").strip().lower()
    if not text:
        return ""
    if text not in FACTIONS:
        raise TarkovProfileError("阵营无效")
    return text


def parse_player_level(raw: Any) -> int:
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise TarkovProfileError("角色等级无效") from exc
    if value < PLAYER_LEVEL_MIN or value > PLAYER_LEVEL_MAX:
        raise TarkovProfileError("角色等级无效")
    return value


def parse_trader_level(raw: Any) -> int:
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise TarkovProfileError("商人好感无效") from exc
    if value < TRADER_LEVEL_MIN or value > TRADER_LEVEL_MAX:
        raise TarkovProfileError("商人好感无效")
    return value


def parse_account_id(raw: Any) -> str:
    text = str(raw if raw is not None else "").strip()
    if not text:
        return ""
    if not ACCOUNT_ID_RE.match(text):
        raise TarkovProfileError("账号 ID 无效")
    return text


def parse_prestige_level(raw: Any) -> int:
    if isinstance(raw, bool):
        raise TarkovProfileError("转生次数无效")
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise TarkovProfileError("转生次数无效") from exc
    if value < PRESTIGE_LEVEL_MIN or value > PRESTIGE_LEVEL_MAX:
        raise TarkovProfileError("转生次数无效")
    return value


def _naive_beijing(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is not None:
        return dt.astimezone(_BEIJING_TZ).replace(tzinfo=None)
    return dt


def parse_observed_at(raw: Any, *, now: datetime) -> datetime | None:
    """解析观测时间为北京墙钟 naive datetime；拒收早于 2020 或晚于 now+10 分钟的异常值。"""
    text = str(raw if raw is not None else "").strip()
    if not text or len(text) > 64:
        return None
    candidate = text[:-1] + "+00:00" if text.endswith(("Z", "z")) else text
    if " " in candidate and "T" not in candidate:
        candidate = candidate.replace(" ", "T", 1)
    try:
        parsed = datetime.fromisoformat(candidate)
    except ValueError:
        return None
    naive = _naive_beijing(parsed)
    if naive is None:
        return None
    ref = _naive_beijing(now) or now_naive()
    if naive < _OBS_MIN_TIME or naive > ref + timedelta(minutes=PEER_OBS_FUTURE_SKEW_MINUTES):
        return None
    return naive


def _parse_prestige_source(raw: Any) -> str:
    text = str(raw or "").strip().lower()
    return text if text in PRESTIGE_SOURCES else ""


def _known_trader(slug: str) -> bool:
    return slug in PROFILE_TRADER_SLUGS


def normalize_trader_levels(raw: Any, existing: dict[str, int] | None = None) -> dict[str, int]:
    out = dict(existing or {})
    if raw is None:
        return out
    if not isinstance(raw, dict):
        raise TarkovProfileError("商人好感格式无效")
    for key, value in raw.items():
        slug = str(key or "").strip().lower()
        if not slug or not _known_trader(slug):
            continue
        out[slug] = parse_trader_level(value)
    return out


def empty_profile(game_mode: str) -> dict[str, Any]:
    return {
        "pmc_faction": "",
        "game_edition": EDITION_STANDARD,
        "player_level": PLAYER_LEVEL_MIN,
        "trader_levels": {},
        "account_id": "",
        "prestige_level": PRESTIGE_LEVEL_MIN,
        "prestige_source": "",
        "prestige_observed_at": None,
        "game_mode": game_mode,
    }


def serialize_row(row: TarkovUserProfile) -> dict[str, Any]:
    traders = normalize_trader_levels(row.trader_levels, {})
    observed = _naive_beijing(row.prestige_observed_at)
    raw_prestige = row.prestige_level if row.prestige_level is not None else PRESTIGE_LEVEL_MIN
    prestige = (
        int(raw_prestige)
        if not isinstance(raw_prestige, bool) and PRESTIGE_LEVEL_MIN <= int(raw_prestige) <= PRESTIGE_LEVEL_MAX
        else PRESTIGE_LEVEL_MIN
    )
    return {
        "pmc_faction": parse_faction(row.pmc_faction) if row.pmc_faction else "",
        "game_edition": parse_game_edition(row.game_edition),
        "player_level": parse_player_level(row.player_level or PLAYER_LEVEL_MIN),
        "trader_levels": traders,
        "account_id": str(row.account_id or "").strip(),
        "prestige_level": prestige,
        "prestige_source": _parse_prestige_source(row.prestige_source),
        "prestige_observed_at": observed.isoformat(sep=" ", timespec="seconds") if observed else None,
        "game_mode": str(row.game_mode or "pvp"),
    }


def _row(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> TarkovUserProfile | None:
    mode = _mode(game_mode)
    return db.scalars(
        select(TarkovUserProfile).where(
            TarkovUserProfile.user_id == user_id,
            TarkovUserProfile.game_mode == mode,
        )
    ).one_or_none()


def get_edition(db: Session, user_id: int, *, game_mode: str | None = None) -> str:
    row = _row(db, user_id, game_mode=game_mode)
    if row is None:
        return EDITION_STANDARD
    return parse_game_edition(row.game_edition)


def get_stash_floor(db: Session, user_id: int, *, game_mode: str | None = None) -> int:
    return stash_floor_for_edition(get_edition(db, user_id, game_mode=game_mode))


def get_profile(
    db: Session,
    user_id: int,
    *,
    game_mode: str | None = None,
) -> dict[str, Any]:
    mode = _mode(game_mode)
    row = _row(db, user_id, game_mode=mode)
    if row is None:
        return empty_profile(mode)
    return serialize_row(row)


def _ensure_row(
    db: Session,
    user: User,
    *,
    game_mode: str | None = None,
    now: datetime | None = None,
) -> TarkovUserProfile:
    mode = _mode(game_mode)
    row = _row(db, user.id, game_mode=mode)
    if row is not None:
        return row
    stamp = now or now_naive()
    row = TarkovUserProfile(
        user_id=user.id,
        game_mode=mode,
        pmc_faction="",
        game_edition=EDITION_STANDARD,
        player_level=PLAYER_LEVEL_MIN,
        trader_levels={},
        account_id="",
        prestige_level=PRESTIGE_LEVEL_MIN,
        prestige_source="",
        prestige_observed_at=None,
        updated_at=stamp,
    )
    db.add(row)
    db.flush()
    return row


def update_profile(
    db: Session,
    user: User,
    patch: dict[str, Any],
    stations: list[dict[str, Any]] | None,
    *,
    game_mode: str | None = None,
) -> dict[str, Any]:
    from app.services.tarkov import hideout_levels as hideout_levels_svc

    mode = _mode(game_mode)
    stamp = now_naive()
    row = _ensure_row(db, user, game_mode=mode, now=stamp)
    if "pmc_faction" in patch and patch["pmc_faction"] is not None:
        row.pmc_faction = parse_faction(patch["pmc_faction"])
    if "game_edition" in patch and patch["game_edition"] is not None:
        row.game_edition = parse_edition_input(patch["game_edition"])
    if "player_level" in patch and patch["player_level"] is not None:
        row.player_level = parse_player_level(patch["player_level"])
    if "trader_levels" in patch and patch["trader_levels"] is not None:
        row.trader_levels = normalize_trader_levels(
            patch["trader_levels"],
            normalize_trader_levels(row.trader_levels, {}),
        )
    if "account_id" in patch and patch["account_id"] is not None:
        row.account_id = parse_account_id(patch["account_id"])
    if "prestige_level" in patch and patch["prestige_level"] is not None:
        row.prestige_level = parse_prestige_level(patch["prestige_level"])
        row.prestige_source = PRESTIGE_SOURCE_MANUAL
        row.prestige_observed_at = stamp
    row.updated_at = stamp
    if parse_game_edition(row.game_edition) != EDITION_STANDARD:
        hideout_levels_svc.ensure_stash_floor(db, user, stations, game_mode=mode)
    return serialize_row(row)


def apply_peer_prestige_observations(
    db: Session,
    reporter: User,
    observations: Sequence[dict[str, Any]],
    *,
    game_mode: str | None = None,
    now: datetime | None = None,
) -> dict[str, int]:
    """按队友 push-notifications 日志观测互认更新转生次数。

    规则：
    - 忽略本人（不通过互认接口改自己）、非法 aid、越界转数与异常/未来时间戳；
    - 仅当观测转数严格高于库内值且观测时间晚于库内记录时写入，防止老日志倒灌覆盖。
    - 仅返回脱敏聚合计数，不回传对方身份信息。
    """
    mode = _mode(game_mode)
    stamp = _naive_beijing(now) or now_naive()
    received = len(observations)
    ignored = 0
    latest_by_aid: dict[str, tuple[datetime, int]] = {}
    for item in observations:
        if not isinstance(item, dict):
            ignored += 1
            continue
        raw_aid = str(item.get("aid") if item.get("aid") is not None else "").strip()
        if not raw_aid or not ACCOUNT_ID_RE.match(raw_aid):
            ignored += 1
            continue
        raw_level = item.get("prestige_level")
        if isinstance(raw_level, bool):
            ignored += 1
            continue
        try:
            level = int(raw_level)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            ignored += 1
            continue
        if level < PRESTIGE_LEVEL_MIN or level > PRESTIGE_LEVEL_MAX:
            ignored += 1
            continue
        obs_at = parse_observed_at(item.get("observed_at"), now=stamp)
        if obs_at is None:
            ignored += 1
            continue
        prev = latest_by_aid.get(raw_aid)
        if prev is None or obs_at > prev[0] or (obs_at == prev[0] and level > prev[1]):
            latest_by_aid[raw_aid] = (obs_at, level)

    if not latest_by_aid:
        return {"received": received, "matched": 0, "updated": 0, "skipped": 0, "ignored": ignored}

    rows = list(
        db.scalars(
            select(TarkovUserProfile).where(
                TarkovUserProfile.game_mode == mode,
                TarkovUserProfile.account_id.in_(sorted(latest_by_aid.keys())),
            )
        ).all()
    )
    matched = 0
    updated = 0
    skipped = 0
    for row in rows:
        if row.user_id == reporter.id:
            skipped += 1
            continue
        aid = str(row.account_id or "").strip()
        cand = latest_by_aid.get(aid)
        if cand is None:
            continue
        matched += 1
        obs_at, obs_level = cand
        existing_level = int(row.prestige_level or 0)
        existing_at = _naive_beijing(row.prestige_observed_at)
        if obs_level > existing_level and (existing_at is None or obs_at > existing_at):
            row.prestige_level = obs_level
            row.prestige_source = PRESTIGE_SOURCE_PEER_LOG
            row.prestige_observed_at = obs_at
            row.updated_at = stamp
            updated += 1
        else:
            skipped += 1
    return {
        "received": received,
        "matched": matched,
        "updated": updated,
        "skipped": skipped,
        "ignored": ignored,
    }
