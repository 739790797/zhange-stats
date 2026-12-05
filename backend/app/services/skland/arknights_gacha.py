"""Parsing and historical aggregation for user-provided Arknights gacha exports."""

from __future__ import annotations

import json
import re
from collections import Counter, defaultdict
from dataclasses import asdict, dataclass
from datetime import datetime
from time import monotonic
from typing import TypeVar
from urllib.parse import urljoin, urlsplit

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.core.http_client import HttpRequestError, HttpResponseTooLarge, http_request
from app.core.timeutil import BEIJING
from app.models.arknights import ArknightsOperator
from app.models.arknights_gacha import ArknightsGachaOfficialPull, ArknightsGachaProfile, ArknightsGachaPull

MAX_IMPORT_PULLS = 50_000
MAX_EXPORT_BYTES = 5 * 1024 * 1024
PREVIEW_TTL_SECONDS = 15 * 60
ALLOWED_EXPORT_HOSTS = frozenset({"xiaoheihe.cn", "www.xiaoheihe.cn", "api.xiaoheihe.cn", "share.xiaoheihe.cn"})
_UID_RE = re.compile(r"^[0-9A-Za-z_-]{1,32}$")
_INTEGER_RE = re.compile(r"^[0-9]{1,16}$")
_OPERATOR_ALIASES = {"麒麟X夜刀": "麒麟R夜刀"}


class ArknightsGachaImportError(ValueError):
    """A safe, user-facing import validation error."""


@dataclass(frozen=True)
class ParsedGachaPull:
    gacha_ts: int
    position: int
    pool_name: str
    operator_name: str
    rarity: int
    is_new: bool

    @property
    def identity(self) -> tuple[int, int]:
        return self.gacha_ts, self.position


def parse_heybox_export(payload: object) -> tuple[str, list[ParsedGachaPull]]:
    """Parse the public Heybox export shape: info.uid and data[ts].{p,c}."""
    if not isinstance(payload, dict):
        raise ArknightsGachaImportError("导出内容不是有效的 JSON 对象")
    info = payload.get("info")
    raw_uid = info.get("uid") if isinstance(info, dict) else None
    uid = str(raw_uid).strip() if isinstance(raw_uid, (str, int)) and not isinstance(raw_uid, bool) else ""
    if not _UID_RE.fullmatch(uid):
        raise ArknightsGachaImportError("导出文件缺少有效的角色 UID")

    data = payload.get("data")
    if not isinstance(data, dict) or not data:
        raise ArknightsGachaImportError("导出文件中没有抽卡记录")

    pulls: dict[tuple[int, int], ParsedGachaPull] = {}
    for raw_ts, group in data.items():
        text_ts = str(raw_ts)
        if not _INTEGER_RE.fullmatch(text_ts):
            raise ArknightsGachaImportError("抽卡时间格式无效")
        timestamp = int(text_ts)
        if timestamp >= 100_000_000_000:
            timestamp //= 1000
        if not 1_000_000_000 <= timestamp < 4_102_444_800:
            raise ArknightsGachaImportError("抽卡时间超出支持范围")
        if not isinstance(group, dict):
            raise ArknightsGachaImportError("卡池记录格式无效")
        pool_name = group.get("p")
        results = group.get("c")
        if not isinstance(pool_name, str) or not pool_name.strip() or len(pool_name) > 128:
            raise ArknightsGachaImportError("卡池名称无效")
        if not isinstance(results, list) or not results:
            raise ArknightsGachaImportError("卡池抽卡结果格式无效")

        for position, result in enumerate(results):
            if not isinstance(result, list) or len(result) < 2:
                raise ArknightsGachaImportError("单条抽卡结果格式无效")
            name, raw_rarity = result[0], result[1]
            raw_new = result[2] if len(result) > 2 else False
            if not isinstance(name, str) or not name.strip() or len(name) > 128:
                raise ArknightsGachaImportError("干员名称无效")
            if isinstance(raw_rarity, bool) or not isinstance(raw_rarity, int) or not 0 <= raw_rarity <= 5:
                raise ArknightsGachaImportError("干员星级无效")
            if not isinstance(raw_new, (bool, int)) or raw_new not in (0, 1):
                raise ArknightsGachaImportError("新获得标记无效")
            pull = ParsedGachaPull(
                gacha_ts=timestamp,
                position=position,
                pool_name=pool_name.strip(),
                operator_name=name.strip(),
                rarity=raw_rarity + 1,
                is_new=bool(raw_new),
            )
            previous = pulls.get(pull.identity)
            if previous is not None and previous != pull:
                raise ArknightsGachaImportError("导出文件包含冲突的重复记录")
            pulls[pull.identity] = pull
            if len(pulls) > MAX_IMPORT_PULLS:
                raise ArknightsGachaImportError("单次最多导入 50,000 条记录")

    return uid, sorted(pulls.values(), key=lambda item: item.identity)


def _validate_export_url(url: str) -> str:
    try:
        parts = urlsplit(url.strip())
        host = (parts.hostname or "").lower().rstrip(".")
        port = parts.port
    except ValueError as exc:
        raise ArknightsGachaImportError("分享链接格式无效") from exc
    if (
        parts.scheme.lower() != "https"
        or host not in ALLOWED_EXPORT_HOSTS
        or port not in (None, 443)
        or parts.username is not None
        or parts.password is not None
        or parts.fragment
    ):
        raise ArknightsGachaImportError("仅支持 HTTPS 小黑盒分享链接；也可以改用 JSON 文件导入")
    return url.strip()


def fetch_heybox_export(url: str) -> object:
    """Fetch allowlisted public HTTPS exports within one time budget for all hops."""
    current_url = _validate_export_url(url)
    expires_at = monotonic() + 15
    try:
        for hop in range(4):
            remaining = expires_at - monotonic()
            if remaining <= 0:
                raise ArknightsGachaImportError("读取分享链接超时，请改用 JSON 文件导入")
            response = http_request(
                "GET",
                current_url,
                headers={"Accept": "application/json"},
                follow_redirects=False,
                timeout=min(remaining, 5),
                connect=min(remaining, 3),
                deadline=remaining,
                max_bytes=MAX_EXPORT_BYTES,
            )
            if response.is_redirect:
                location = response.headers.get("location")
                if not location or hop == 3:
                    raise ArknightsGachaImportError("分享链接重定向无效")
                current_url = _validate_export_url(urljoin(current_url, location))
                continue
            if response.status_code != 200:
                raise ArknightsGachaImportError("无法读取分享链接，请检查链接是否仍然有效")
            try:
                return json.loads(response.content.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError, RecursionError) as exc:
                raise ArknightsGachaImportError("分享链接内容不是有效的 JSON 导出") from exc
    except HttpResponseTooLarge as exc:
        raise ArknightsGachaImportError("分享链接文件超过 5 MB") from exc
    except HttpRequestError as exc:
        raise ArknightsGachaImportError("读取分享链接失败，请改用 JSON 文件导入") from exc
    raise ArknightsGachaImportError("分享链接重定向无效")


def find_operator_ids(db: Session, pulls: list[ParsedGachaPull]) -> tuple[dict[str, str], list[str]]:
    names = {item.operator_name for item in pulls}
    lookup_names = {_OPERATOR_ALIASES.get(name, name) for name in names}
    operators = (
        db.query(ArknightsOperator.char_id, ArknightsOperator.name)
        .filter(ArknightsOperator.name.in_(lookup_names))
        .all()
    )
    ids_by_name = {name: char_id for char_id, name in operators}
    ids = {
        name: ids_by_name[_OPERATOR_ALIASES.get(name, name)]
        for name in names
        if _OPERATOR_ALIASES.get(name, name) in ids_by_name
    }
    return ids, sorted(names - set(ids))


def pull_to_storage(pull: ParsedGachaPull, operator_id: str | None) -> dict[str, object]:
    return asdict(pull) | {"operator_id": operator_id}


def lock_gacha_profile(db: Session, user_id: int, uid: str, *, create: bool = False) -> ArknightsGachaProfile | None:
    query = (
        select(ArknightsGachaProfile)
        .where(ArknightsGachaProfile.user_id == user_id, ArknightsGachaProfile.uid == uid)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    profile = db.scalar(query)
    if profile is not None or not create:
        return profile
    try:
        with db.begin_nested():
            profile = ArknightsGachaProfile(user_id=user_id, uid=uid)
            db.add(profile)
            db.flush()
    except IntegrityError:
        profile = db.scalar(query)
        if profile is None:
            raise
    return profile


def _name_and_rarity(pull: ParsedGachaPull | ArknightsGachaPull | ArknightsGachaOfficialPull) -> tuple[str, int]:
    return _OPERATOR_ALIASES.get(pull.operator_name, pull.operator_name), pull.rarity


_HeyboxPull = TypeVar("_HeyboxPull", ParsedGachaPull, ArknightsGachaPull)


def _without_official_matches(
    heybox: list[_HeyboxPull],
    official: list[ArknightsGachaOfficialPull],
) -> list[_HeyboxPull]:
    """Match a whole unambiguous batch across the seconds/milliseconds formats."""
    if not heybox or not official:
        return heybox
    official_batches = defaultdict(list)
    for pull in official:
        official_batches[pull.gacha_ts_ms, pull.pool_id, pull.pool_name].append(_name_and_rarity(pull))
    signatures = Counter(
        (timestamp // 1000, pool, tuple(sorted(chars)))
        for (timestamp, _pool_id, pool), chars in official_batches.items()
    )
    heybox_batches = defaultdict(list)
    for pull in heybox:
        heybox_batches[pull.gacha_ts, pull.pool_name].append(pull)
    return [
        pull
        for (timestamp, pool), batch in heybox_batches.items()
        if signatures[timestamp, pool, tuple(sorted(map(_name_and_rarity, batch)))] != 1
        for pull in batch
    ]


def _official_pulls(profile_id: int):
    return select(ArknightsGachaOfficialPull).where(ArknightsGachaOfficialPull.profile_id == profile_id)


def new_heybox_pulls(
    db: Session,
    profile: ArknightsGachaProfile | None,
    pulls: list[ParsedGachaPull],
    *,
    current: bool = False,
) -> set[tuple[int, int]]:
    if profile is None or not pulls:
        return {pull.identity for pull in pulls}
    first, last = min(p.gacha_ts for p in pulls), max(p.gacha_ts for p in pulls)
    heybox_query = select(ArknightsGachaPull.gacha_ts, ArknightsGachaPull.position).where(
        ArknightsGachaPull.profile_id == profile.id,
        ArknightsGachaPull.gacha_ts.between(first, last),
    )
    official_query = _official_pulls(profile.id).where(
        ArknightsGachaOfficialPull.gacha_ts_ms.between(first * 1000, last * 1000 + 999),
    )
    if current:
        # Read the latest committed rows even if auth opened a repeatable-read snapshot.
        heybox_query = heybox_query.with_for_update()
        official_query = official_query.with_for_update()
    existing = set(db.execute(heybox_query).all())
    official = list(db.scalars(official_query))
    return {pull.identity for pull in _without_official_matches(pulls, official) if pull.identity not in existing}


def load_gacha_pulls(db: Session, profile_id: int, *, current: bool = False) -> list[ParsedGachaPull]:
    heybox_query = select(ArknightsGachaPull).where(ArknightsGachaPull.profile_id == profile_id)
    official_query = _official_pulls(profile_id)
    if current:
        heybox_query = heybox_query.with_for_update()
        official_query = official_query.with_for_update()
    heybox = list(db.scalars(heybox_query))
    official = list(db.scalars(official_query))
    observed = [(pull.gacha_ts * 1000, pull) for pull in _without_official_matches(heybox, official)]
    observed.extend((pull.gacha_ts_ms, pull) for pull in official)
    return [
        ParsedGachaPull(ts // 1000, pull.position, pull.pool_name, pull.operator_name, pull.rarity, pull.is_new)
        for ts, pull in sorted(observed, key=lambda row: (row[0], row[1].position, row[1].id))
    ]


def build_gacha_summary(db: Session, profile: ArknightsGachaProfile | None) -> dict[str, object]:
    if profile is None:
        return {
            "profile": None,
            "total_pulls": 0,
            "six_star_count": 0,
            "observed_six_star_rate": 0.0,
            "average_six_star_gap": None,
            "rarity_distribution": [{"rarity": rarity, "count": 0, "observed_rate": 0.0} for rarity in range(1, 7)],
            "pools": [],
            "timeline": [],
            "latest_six_stars": [],
        }

    pulls = load_gacha_pulls(db, profile.id)
    total = len(pulls)
    rarity_counts = Counter(pull.rarity for pull in pulls)
    months: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    pools: dict[str, dict[str, object]] = {}
    gaps: list[int] = []
    latest_six_stars: list[dict[str, object]] = []

    for pull in pulls:
        month = datetime.fromtimestamp(pull.gacha_ts, BEIJING).strftime("%Y-%m")
        months[month][0] += 1
        pool = pools.setdefault(
            pull.pool_name,
            {"total_pulls": 0, "six_star_count": 0, "last_six_pull": None, "gaps": []},
        )
        pool["total_pulls"] = int(pool["total_pulls"]) + 1
        if pull.rarity != 6:
            continue
        months[month][1] += 1
        pool["six_star_count"] = int(pool["six_star_count"]) + 1
        current_pool_pull = int(pool["total_pulls"])
        previous_six_pull = pool["last_six_pull"]
        gap = current_pool_pull - int(previous_six_pull) if previous_six_pull is not None else None
        if gap is not None:
            pool_gaps = pool["gaps"]
            if not isinstance(pool_gaps, list):
                pool_gaps = []
                pool["gaps"] = pool_gaps
            pool_gaps.append(gap)
            gaps.append(gap)
        pool["last_six_pull"] = current_pool_pull
        latest_six_stars.append(
            {
                "operator_name": pull.operator_name,
                "pool_name": pull.pool_name,
                "gacha_ts": pull.gacha_ts,
                "gap_pulls": gap,
            }
        )

    pool_rows = []
    for name, value in pools.items():
        count = int(value["total_pulls"])
        six_count = int(value["six_star_count"])
        pool_gaps = value["gaps"]
        if not isinstance(pool_gaps, list):
            pool_gaps = []
        pool_rows.append(
            {
                "pool_name": name,
                "total_pulls": count,
                "six_star_count": six_count,
                "observed_six_star_rate": round(six_count / count * 100, 2) if count else 0.0,
                "average_six_star_gap": round(sum(pool_gaps) / len(pool_gaps), 1) if pool_gaps else None,
            }
        )
    pool_rows.sort(key=lambda row: (-int(row["total_pulls"]), str(row["pool_name"])))
    six_count = rarity_counts[6]
    return {
        "profile": {
            "uid": profile.uid,
            "role_name": profile.role_name,
            "channel_name": profile.channel_name,
        },
        "total_pulls": total,
        "six_star_count": six_count,
        "observed_six_star_rate": round(six_count / total * 100, 2) if total else 0.0,
        "average_six_star_gap": round(sum(gaps) / len(gaps), 1) if gaps else None,
        "rarity_distribution": [
            {
                "rarity": rarity,
                "count": rarity_counts[rarity],
                "observed_rate": round(rarity_counts[rarity] / total * 100, 2) if total else 0.0,
            }
            for rarity in range(1, 7)
        ],
        "pools": pool_rows,
        "timeline": [
            {"month": month, "total_pulls": counts[0], "six_star_count": counts[1]}
            for month, counts in sorted(months.items())
        ],
        "latest_six_stars": list(reversed(latest_six_stars[-12:])),
    }
