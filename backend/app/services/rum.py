"""浏览器 RUM：URL 归并、入库、分位数汇总。不上平台日志。"""

from __future__ import annotations

import re
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any
from urllib.parse import urlparse

from sqlalchemy import delete, insert, select
from sqlalchemy.orm import Session

from app.core.timeutil import now_naive, to_naive
from app.models.rum import RumSample

KIND_API = "api"
KIND_IMG = "img"
KINDS = frozenset({KIND_API, KIND_IMG})
HTTP_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"})

MAX_EVENTS_PER_POST = 80
MAX_DURATION_MS = 120_000
URL_KEY_MAX = 256
HOST_MAX = 128
PAGE_MAX = 256
SUMMARY_ROW_LIMIT = 200
SUMMARY_ROW_LIMIT_PER_BIZ = 24
KEEP_DAYS = 14

# 与侧栏业务对齐：游戏 / 平台 / 社区 / 我的 / 管理
RUM_BIZ_LABELS: dict[str, str] = {
    "tarkov": "逃离塔科夫",
    "autochess": "战鸽自走棋",
    "steam": "Steam",
    "skland": "森空岛",
    "taygedo": "塔吉多",
    "kujiequ": "库街区",
    "mihoyo": "米游社",
    "exilium": "追放",
    "tavern": "战鸽酒馆",
    "daily": "我的日常",
    "account": "账号与资料",
    "site": "站点与运维",
    "other": "其他",
}

_API_BIZ_PREFIXES: tuple[tuple[str, str], ...] = (
    ("guides/tarkov", "tarkov"),
    ("autochess", "autochess"),
    ("profile/steam", "steam"),
    ("profile/daily-tasks", "daily"),
    ("profile/daily-task-logs", "daily"),
    ("steam", "steam"),
    ("skland", "skland"),
    ("taygedo", "taygedo"),
    ("kujiequ", "kujiequ"),
    ("mihoyo", "mihoyo"),
    ("exilium", "exilium"),
    ("articles", "tavern"),
    ("auth", "account"),
    ("profile", "account"),
    ("members", "account"),
    ("users", "site"),
    ("settings", "site"),
    ("setup", "site"),
    ("client-errors", "site"),
    ("client-rum", "site"),
)

_IMG_HOST_MARKERS: tuple[tuple[str, str], ...] = (
    ("tarkov.dev", "tarkov"),
    ("tarkov-market.com", "tarkov"),
    ("steamstatic.com", "steam"),
    ("steamcommunity.com", "steam"),
    ("steampowered.com", "steam"),
    ("steamcdn", "steam"),
    ("mihoyo.com", "mihoyo"),
    ("miyoushe.com", "mihoyo"),
    ("hoyoverse.com", "mihoyo"),
    ("kurogame.com", "kujiequ"),
    ("kurobbs.com", "kujiequ"),
    ("skland.com", "skland"),
    ("hypergryph.com", "skland"),
)

_UUID_RE = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_HEX24_RE = re.compile(r"[0-9a-fA-F]{24}")
_HEX40_RE = re.compile(r"[0-9a-fA-F]{40,}")
_NUMERIC_SEG_RE = re.compile(r"/\d+(?=/|$)")
_RAID_ROOM_RE = re.compile(r"(/raid-rooms/)[0-9a-fA-F]{8}(?=/|$)", re.IGNORECASE)
_MAP_TILE_RE = re.compile(
    r"^(/maps/)([^/]+)(/.*\d+/\d+.*)$",
    re.IGNORECASE,
)


def percentile_nearest(values: list[int], p: float) -> int | None:
    """p 为 0–1；空列表返回 None。"""
    if not values:
        return None
    xs = sorted(values)
    n = len(xs)
    if n == 1:
        return xs[0]
    idx = min(n - 1, max(0, int(round((n - 1) * p))))
    return xs[idx]


def _clip(text: str, limit: int) -> str:
    return text[:limit]


def _collapse_ids(path: str) -> str:
    path = _UUID_RE.sub("{id}", path)
    path = _HEX40_RE.sub("{id}", path)
    path = _HEX24_RE.sub("{id}", path)
    path = _RAID_ROOM_RE.sub(r"\1{id}", path)
    path = _NUMERIC_SEG_RE.sub("/{id}", path)
    return path


def _ensure_api_path(path: str) -> str:
    if not path.startswith("/"):
        path = "/" + path
    if path == "/api" or path.startswith("/api/"):
        return path
    return "/api" + path if path.startswith("/") else "/api/" + path


def normalize_api_url(raw: str) -> tuple[str, str]:
    """返回 (host, path_key)。query 丢掉；id 段归并。"""
    text = (raw or "").strip()
    if not text:
        return "", ""
    host = ""
    path = text.split("#", 1)[0].split("?", 1)[0]
    if "://" in text:
        try:
            parsed = urlparse(text)
        except ValueError:
            return "", ""
        host = _clip((parsed.netloc or "").lower(), HOST_MAX)
        path = parsed.path or "/"
    path = _ensure_api_path(path)
    path = _collapse_ids(path)
    return host, _clip(path, URL_KEY_MAX)


def _collapse_map_tiles(path: str) -> str:
    match = _MAP_TILE_RE.match(path)
    if not match:
        return path
    rest = match.group(3)
    ext = ""
    leaf = rest.rsplit("/", 1)[-1]
    if "." in leaf:
        ext = "." + leaf.rsplit(".", 1)[-1].split("?", 1)[0]
    return f"{match.group(1)}{{map}}/**{ext}"


def normalize_img_url(raw: str) -> tuple[str, str]:
    """返回 (host, url_key)。data/blob 丢弃。"""
    text = (raw or "").strip()
    if not text:
        return "", ""
    lower = text.lower()
    if lower.startswith("data:") or lower.startswith("blob:"):
        return "", ""
    try:
        parsed = urlparse(text)
    except ValueError:
        return "", ""
    host = _clip((parsed.netloc or "").lower(), HOST_MAX)
    path = parsed.path or "/"
    if not host:
        return "", ""
    path = _collapse_map_tiles(path)
    path = _UUID_RE.sub("{id}", path)
    path = _HEX40_RE.sub("{id}", path)
    path = _HEX24_RE.sub("{id}", path)
    path = _NUMERIC_SEG_RE.sub("/{id}", path)
    scheme = "http" if parsed.scheme == "http" else "https"
    key = f"{scheme}://{host}{path}"
    return host, _clip(key, URL_KEY_MAX)


def normalize_method(raw: str | None) -> str:
    method = (raw or "GET").strip().upper()
    if method not in HTTP_METHODS:
        return "GET"
    return method


def rum_biz_label(biz: str) -> str:
    key = (biz or "").strip() or "other"
    return RUM_BIZ_LABELS.get(key, RUM_BIZ_LABELS["other"])


def _path_has_prefix(path: str, prefix: str) -> bool:
    return path == prefix or path.startswith(prefix + "/")


def _api_path_rest(url_key: str) -> str:
    text = (url_key or "").strip()
    path = text.split(" ", 1)[-1] if text else ""
    path = path.split("#", 1)[0].split("?", 1)[0]
    if path.startswith("/api/"):
        return path[5:].lstrip("/")
    if path.startswith("/api"):
        return path[4:].lstrip("/")
    return path.lstrip("/")


def classify_rum_biz(kind: str, url_key: str, host: str = "") -> str:
    """把已归并的 url_key 映射到侧栏业务，供管理端分类。"""
    if kind == KIND_IMG:
        blob = f"{host} {url_key}".lower()
        for marker, biz in _IMG_HOST_MARKERS:
            if marker in blob:
                return biz
        return "other"
    rest = _api_path_rest(url_key).lower()
    for prefix, biz in _API_BIZ_PREFIXES:
        if _path_has_prefix(rest, prefix):
            return biz
    return "other"


def _as_duration_ms(value: Any) -> int | None:
    try:
        ms = int(round(float(value)))
    except (TypeError, ValueError, OverflowError):
        return None
    if ms < 0 or ms > MAX_DURATION_MS:
        return None
    return ms


def _as_optional_int(value: Any, *, lo: int, hi: int) -> int | None:
    if value is None:
        return None
    try:
        n = int(value)
    except (TypeError, ValueError):
        return None
    if n < lo or n > hi:
        return None
    return n


@dataclass
class RumEventIn:
    kind: str
    url: str
    duration_ms: Any
    status: int | None = None
    method: str | None = None
    transfer_size: int | None = None


def ingest_rum_events(
    db: Session,
    *,
    page: str,
    events: list[RumEventIn] | list[Any],
    recorded_at: datetime | None = None,
) -> int:
    """一条批量 INSERT 写入合法样本。调用方负责 commit。"""
    now = recorded_at or now_naive()
    page_path = _clip((page or "").strip(), PAGE_MAX)
    rows: list[dict[str, Any]] = []
    for raw in events[:MAX_EVENTS_PER_POST]:
        if isinstance(raw, RumEventIn):
            kind = raw.kind
            url = raw.url
            duration = _as_duration_ms(raw.duration_ms)
            status = raw.status
            method_raw = raw.method
            transfer = raw.transfer_size
        else:
            kind = str(getattr(raw, "kind", "") or "")
            url = str(getattr(raw, "url", "") or "")
            duration = _as_duration_ms(getattr(raw, "duration_ms", None))
            status = getattr(raw, "status", None)
            method_raw = getattr(raw, "method", None)
            transfer = getattr(raw, "transfer_size", None)
        if kind not in KINDS or duration is None:
            continue
        raw_url = _clip(url.strip(), 512)
        if kind == KIND_API:
            host, path_key = normalize_api_url(raw_url)
            if not path_key:
                continue
            method = normalize_method(str(method_raw) if method_raw else None)
            url_key = _clip(f"{method} {path_key}", URL_KEY_MAX)
            status_code = _as_optional_int(status, lo=0, hi=599)
            transfer_size = None
        else:
            host, url_key = normalize_img_url(raw_url)
            if not url_key:
                continue
            method = None
            status_code = None
            transfer_size = _as_optional_int(transfer, lo=0, hi=50_000_000)
        rows.append(
            {
                "recorded_at": now,
                "kind": kind,
                "url_key": url_key,
                "host": host,
                "page_path": page_path,
                "duration_ms": duration,
                "status_code": status_code,
                "transfer_size": transfer_size,
                "method": method,
            }
        )
    if rows:
        # render_nulls：否则 ORM 按「哪些列为 NULL」把一批拆成多条 INSERT
        db.execute(insert(RumSample).execution_options(render_nulls=True), rows)
    return len(rows)


def prune_rum_samples(db: Session, *, now: datetime | None = None) -> int:
    cutoff = (now or now_naive()) - timedelta(days=KEEP_DAYS)
    res = db.execute(
        delete(RumSample).where(RumSample.recorded_at < cutoff).execution_options(synchronize_session=False)
    )
    db.flush()
    return int(res.rowcount or 0)


SUMMARY_STREAM_BATCH = 2000
MAX_SUMMARY_SAMPLES = 10_000
MAX_SUMMARY_GROUPS = 2_000


def _append_bounded_sample(
    samples: list[int], total_seen: int, value: int, *, limit: int = MAX_SUMMARY_SAMPLES
) -> None:
    """超过上限后采用确定性蓄水池替换，控制汇总内存占用同时保留整体分布。"""
    if len(samples) < limit:
        samples.append(value)
        return
    slot = (total_seen * 2654435761) % total_seen
    if slot < limit:
        samples[slot] = value


@dataclass
class _Acc:
    durations: list[int] = field(default_factory=list)
    count: int = 0
    duration_sum: int = 0
    max_ms: int | None = None
    errors: int = 0
    transfer_sum: int = 0
    transfer_n: int = 0
    host: str = ""
    biz: str = ""

    def add(self, dur: int) -> None:
        self.count += 1
        self.duration_sum += dur
        if self.max_ms is None or dur > self.max_ms:
            self.max_ms = dur
        _append_bounded_sample(self.durations, self.count, dur)


@dataclass
class _BucketAcc:
    durations: list[int] = field(default_factory=list)
    count: int = 0

    def add(self, dur: int) -> None:
        self.count += 1
        _append_bounded_sample(self.durations, self.count, dur)


def _row_out(
    *,
    url_key: str,
    host: str,
    acc: _Acc,
    kind: str,
    biz: str = "",
) -> dict[str, Any]:
    durs = acc.durations
    count = acc.count
    avg = int(round(acc.duration_sum / count)) if count else 0
    biz_id = biz or classify_rum_biz(kind, url_key, host)
    out: dict[str, Any] = {
        "url_key": url_key,
        "host": host,
        "biz": biz_id,
        "biz_label": rum_biz_label(biz_id),
        "count": count,
        "avg_ms": avg,
        "p50_ms": percentile_nearest(durs, 0.50),
        "p95_ms": percentile_nearest(durs, 0.95),
        "max_ms": acc.max_ms,
        "error_count": acc.errors if kind == KIND_API else 0,
        "avg_transfer": (int(round(acc.transfer_sum / acc.transfer_n)) if acc.transfer_n else None),
    }
    return out


def _biz_out(*, biz: str, acc: _Acc, kind: str) -> dict[str, Any]:
    durs = acc.durations
    count = acc.count
    avg = int(round(acc.duration_sum / count)) if count else 0
    return {
        "biz": biz,
        "label": rum_biz_label(biz),
        "count": count,
        "avg_ms": avg,
        "p50_ms": percentile_nearest(durs, 0.50),
        "p95_ms": percentile_nearest(durs, 0.95),
        "max_ms": acc.max_ms,
        "error_count": acc.errors if kind == KIND_API else 0,
    }


def rum_series_step(hours: int) -> timedelta:
    if hours <= 1:
        return timedelta(minutes=5)
    if hours <= 6:
        return timedelta(minutes=15)
    if hours <= 24:
        return timedelta(hours=1)
    if hours <= 168:
        return timedelta(hours=6)
    return timedelta(days=1)


def truncate_to_step(dt: datetime, step: timedelta) -> datetime:
    n = to_naive(dt)
    if step >= timedelta(days=1):
        return n.replace(hour=0, minute=0, second=0, microsecond=0)
    seconds = int(step.total_seconds())
    if seconds >= 3600 and seconds % 3600 == 0:
        hour_step = seconds // 3600
        hour = (n.hour // hour_step) * hour_step
        return n.replace(hour=hour, minute=0, second=0, microsecond=0)
    minute_step = max(1, seconds // 60)
    total_min = n.hour * 60 + n.minute
    aligned = (total_min // minute_step) * minute_step
    return n.replace(hour=aligned // 60, minute=aligned % 60, second=0, microsecond=0)


def _as_naive_dt(value: Any) -> datetime | None:
    if isinstance(value, datetime):
        return to_naive(value)
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    return to_naive(parsed)


def _series_points(
    *,
    since: datetime,
    moment: datetime,
    step: timedelta,
    buckets: dict[tuple[datetime, str], _BucketAcc],
) -> list[dict[str, Any]]:
    points: list[dict[str, Any]] = []
    cur = truncate_to_step(since, step)
    last = truncate_to_step(moment, step)
    while cur <= last:
        if len(points) >= 400:
            break
        api_b = buckets.get((cur, KIND_API))
        img_b = buckets.get((cur, KIND_IMG))
        api_d = api_b.durations if api_b is not None else []
        img_d = img_b.durations if img_b is not None else []
        points.append(
            {
                "at": cur.replace(microsecond=0).isoformat(sep=" "),
                "api_count": api_b.count if api_b is not None else 0,
                "img_count": img_b.count if img_b is not None else 0,
                "api_p50_ms": percentile_nearest(api_d, 0.50),
                "api_p95_ms": percentile_nearest(api_d, 0.95),
                "img_p50_ms": percentile_nearest(img_d, 0.50),
                "img_p95_ms": percentile_nearest(img_d, 0.95),
            }
        )
        cur += step
    return points


def summarize_rum(
    db: Session,
    *,
    hours: int,
    limit: int = SUMMARY_ROW_LIMIT,
    now: datetime | None = None,
) -> dict[str, Any]:
    hours = max(1, min(24 * KEEP_DAYS, int(hours)))
    limit = max(1, min(500, int(limit)))
    moment = now or now_naive()
    since = moment - timedelta(hours=hours)
    step = rum_series_step(hours)
    rows = db.execute(
        select(
            RumSample.kind,
            RumSample.url_key,
            RumSample.host,
            RumSample.duration_ms,
            RumSample.status_code,
            RumSample.transfer_size,
            RumSample.recorded_at,
        )
        .where(RumSample.recorded_at >= since)
        .execution_options(yield_per=SUMMARY_STREAM_BATCH)
    )
    groups: dict[tuple[str, str, str], _Acc] = {}
    biz_groups: dict[tuple[str, str], _Acc] = defaultdict(_Acc)
    buckets: dict[tuple[datetime, str], _BucketAcc] = defaultdict(_BucketAcc)
    api_total = _Acc()
    img_total = _Acc()
    for kind, url_key, host, duration_ms, status_code, transfer_size, recorded_at in rows:
        dur = int(duration_ms)
        kind_s = str(kind)
        url_s = str(url_key)
        host_s = str(host or "")
        key = (kind_s, url_s, host_s)
        acc = groups.get(key)
        if acc is None and len(groups) < MAX_SUMMARY_GROUPS:
            acc = _Acc(host=host_s, biz=classify_rum_biz(kind_s, url_s, host_s))
            groups[key] = acc
        biz_name = acc.biz if acc is not None else classify_rum_biz(kind_s, url_s, host_s)
        if acc is not None:
            acc.add(dur)
        bacc = biz_groups[(kind_s, biz_name)]
        bacc.add(dur)
        at = _as_naive_dt(recorded_at)
        if at is not None:
            buckets[(truncate_to_step(at, step), kind_s)].add(dur)
        if kind_s == KIND_API:
            api_total.add(dur)
            code = int(status_code) if status_code is not None else 0
            if code == 0 or code >= 400:
                if acc is not None:
                    acc.errors += 1
                bacc.errors += 1
        else:
            img_total.add(dur)
            if transfer_size:
                n = int(transfer_size)
                if acc is not None:
                    acc.transfer_sum += n
                    acc.transfer_n += 1
                bacc.transfer_sum += n
                bacc.transfer_n += 1

    per_biz = min(limit, SUMMARY_ROW_LIMIT_PER_BIZ)

    def _kind_rows(kind: str) -> list[dict[str, Any]]:
        by_biz: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for (k, url_key, host), acc in groups.items():
            if k != kind:
                continue
            by_biz[acc.biz].append(
                _row_out(
                    url_key=url_key,
                    host=host,
                    acc=acc,
                    kind=kind,
                    biz=acc.biz,
                )
            )
        items: list[dict[str, Any]] = []
        for biz_rows in by_biz.values():
            biz_rows.sort(
                key=lambda r: (int(r["p95_ms"] or 0), int(r["count"])),
                reverse=True,
            )
            items.extend(biz_rows[:per_biz])
        items.sort(key=lambda r: (int(r["p95_ms"] or 0), int(r["count"])), reverse=True)
        return items

    def _kind_biz(kind: str) -> list[dict[str, Any]]:
        items: list[dict[str, Any]] = []
        for (k, biz), acc in biz_groups.items():
            if k != kind:
                continue
            items.append(_biz_out(biz=biz, acc=acc, kind=kind))
        items.sort(key=lambda r: (int(r["p95_ms"] or 0), int(r["count"])), reverse=True)
        return items

    return {
        "hours": hours,
        "since": since.replace(microsecond=0).isoformat(sep=" "),
        "api_count": api_total.count,
        "img_count": img_total.count,
        "api_p50_ms": percentile_nearest(api_total.durations, 0.50),
        "api_p95_ms": percentile_nearest(api_total.durations, 0.95),
        "api_max_ms": api_total.max_ms,
        "img_p50_ms": percentile_nearest(img_total.durations, 0.50),
        "img_p95_ms": percentile_nearest(img_total.durations, 0.95),
        "img_max_ms": img_total.max_ms,
        "api": _kind_rows(KIND_API),
        "img": _kind_rows(KIND_IMG),
        "api_biz": _kind_biz(KIND_API),
        "img_biz": _kind_biz(KIND_IMG),
        "series": _series_points(since=since, moment=moment, step=step, buckets=buckets),
    }
