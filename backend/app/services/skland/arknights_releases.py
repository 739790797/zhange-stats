"""PRTS 国服干员版本资料：同步任务拉取原文，页面只读已验证的快照。"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime
from functools import lru_cache
from html.parser import HTMLParser
from urllib.parse import quote

from sqlalchemy.orm import Session

from app.core import timeutil
from app.core.database import SessionLocal
from app.core.http_client import HttpRequestError, http_request
from app.services.guide_raw.codec import unpack_raw_text
from app.services.guide_raw.pipeline import GuideRawPipeline, RawSpec, load_row
from app.services.job_run_progress import active_job_run_id, write_job_run
from app.services.skland.arknights_assets import asset_url
from app.services.skland.arknights_catalog import list_operators
from app.services.skland.arknights_operator_resources import load_operator_references
from app.services.skland.client import PROFESSION_CN

RELEASE_JOB_KEY = "arknights_release_sync"
_GAME = "arknights"
_RESOURCE = "operator_releases"
_RELEASE_PAGE = "干员上线时间一览"
_CLIENT_VERSION_PAGE = "客户端版本"
_PRTS_API = "https://prts.wiki/api.php"
PRTS_PAGE_URL = f"https://prts.wiki/w/{quote(_RELEASE_PAGE)}"
PRTS_CLIENT_VERSION_URL = f"https://prts.wiki/w/{quote(_CLIENT_VERSION_PAGE)}"
_RELEASE_HEADERS = ("干员", "稀有度", "国服上线时间", "国服上线途径", "主要获得方式", "干员预告")
_CLIENT_VERSION_HEADERS = ("版本名", "对应活动", "上线时间", "公告")
_RELEASE_TIME = re.compile(r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日 ([0-9]{2}):([0-9]{2})")
_CLIENT_VERSION = re.compile(r"[0-9]+(?:\.[0-9]+){2}")
_VERSION_DATE = re.compile(r"([0-9]{4})年([0-9]{1,2})月([0-9]{1,2})日")
# 这两个形态在本地 char_patch_table 而非 character_table，单独记录它们的头像和职业。
_PATCH_FORMS = {
    "阿米娅(近卫)": ("char_1001_amiya2", "char_1001_amiya2.png", "WARRIOR"),
    "阿米娅(医疗)": ("char_1037_amiya3", "char_1037_amiya3_2.png", "MEDIC"),
}


class ArknightsReleaseError(Exception):
    pass


@dataclass(frozen=True)
class _TableCell:
    text: str
    header: bool
    rowspan: int = 1
    colspan: int = 1


@dataclass(frozen=True)
class Release:
    name: str
    released_at: datetime
    channel: str | None
    acquisition_method: str | None
    preview_theme: str | None
    rarity: int | None


@dataclass(frozen=True)
class ClientVersionUpdate:
    number: str
    updated_on: date
    activity: str | None


@dataclass(frozen=True)
class ReleaseSnapshot:
    revision: int
    version_revision: int | None
    releases: tuple[Release, ...]
    version_updates: tuple[ClientVersionUpdate, ...]


class _PrtsTableParser(HTMLParser):
    """Collect top-level MediaWiki tables, keeping cell spans for the version table."""

    def __init__(self) -> None:
        super().__init__()
        self.tables: list[list[list[_TableCell]]] = []
        self._depth = 0
        self._table: list[list[_TableCell]] | None = None
        self._row: list[_TableCell] | None = None
        self._cell: list[str] | None = None
        self._cell_header = False
        self._cell_rowspan = 1
        self._cell_colspan = 1
        self._ignored = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "table":
            self._depth += 1
            if self._depth == 1:
                self._table = []
        elif self._depth == 1:
            if tag == "tr":
                self._row = []
            elif tag in {"th", "td"} and self._row is not None:
                self._cell = []
                self._cell_header = tag == "th"
                self._cell_rowspan = _span_value(attrs, "rowspan")
                self._cell_colspan = _span_value(attrs, "colspan")
            elif tag in {"script", "style"}:
                self._ignored = True
            elif tag == "br" and self._cell is not None:
                self._cell.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if tag == "table" and self._depth:
            if self._depth == 1 and self._table is not None:
                if self._row:
                    self._table.append(self._row)
                self.tables.append(self._table)
                self._table = None
            self._depth -= 1
        elif self._depth == 1:
            if tag in {"th", "td"} and self._cell is not None and self._row is not None:
                self._row.append(
                    _TableCell(
                        " ".join("".join(self._cell).split()),
                        self._cell_header,
                        self._cell_rowspan,
                        self._cell_colspan,
                    )
                )
                self._cell = None
            elif tag == "tr" and self._table is not None and self._row is not None:
                self._table.append(self._row)
                self._row = None
            elif tag in {"script", "style"}:
                self._ignored = False

    def handle_data(self, data: str) -> None:
        if self._depth == 1 and self._cell is not None and not self._ignored:
            self._cell.append(data)


def _span_value(attrs: list[tuple[str, str | None]], key: str) -> int:
    raw = dict(attrs).get(key)
    if raw is None:
        return 1
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise ArknightsReleaseError("PRTS 表格合并单元格格式无效") from exc
    if value < 1:
        raise ArknightsReleaseError("PRTS 表格合并单元格格式无效")
    return value


def _matching_table(html: str, headers: tuple[str, ...], label: str) -> list[list[_TableCell]]:
    parser = _PrtsTableParser()
    parser.feed(html)
    parser.close()
    matches: list[tuple[list[list[_TableCell]], int]] = []
    for table in parser.tables:
        for index, row in enumerate(table):
            if len(row) == len(headers) and all(cell.header for cell in row):
                if tuple(cell.text for cell in row) == headers:
                    matches.append((table, index))
    if len(matches) != 1:
        raise ArknightsReleaseError(f"未找到唯一的 PRTS {label}表")
    table, header_index = matches[0]
    return [row for row in table[header_index + 1 :] if row]


def _expand_table_rows(rows: list[list[_TableCell]], *, width: int, label: str) -> list[tuple[_TableCell, ...]]:
    """Expand valid rowspans so version/activity/date cells stay aligned."""
    carried: dict[int, tuple[_TableCell, int]] = {}
    expanded: list[tuple[_TableCell, ...]] = []
    for row in rows:
        grid: dict[int, _TableCell] = {}
        next_carried: dict[int, tuple[_TableCell, int]] = {}
        for column, (cell, remaining) in carried.items():
            grid[column] = cell
            if remaining > 1:
                next_carried[column] = (cell, remaining - 1)

        column = 0
        for cell in row:
            while column in grid:
                column += 1
            if cell.colspan != 1:
                raise ArknightsReleaseError(f"PRTS {label}表格结构已变化")
            if column >= width:
                raise ArknightsReleaseError(f"PRTS {label}表格结构已变化")
            grid[column] = cell
            if cell.rowspan > 1:
                next_carried[column] = (cell, cell.rowspan - 1)
            column += 1

        if set(grid) != set(range(width)):
            raise ArknightsReleaseError(f"PRTS {label}表格结构已变化")
        expanded.append(tuple(grid[index] for index in range(width)))
        carried = next_carried

    if carried:
        raise ArknightsReleaseError(f"PRTS {label}表格合并行不完整")
    return expanded


def _parse_page_document(value: object, page_name: str) -> tuple[int, str]:
    if not isinstance(value, dict):
        raise ArknightsReleaseError(f"PRTS {page_name}资料格式无效")
    revision, html = value.get("revid"), value.get("text")
    if type(revision) is not int or revision <= 0 or not isinstance(html, str):
        raise ArknightsReleaseError(f"PRTS {page_name}资料缺少修订号或正文")
    return revision, html


def _parse_releases(document: object) -> tuple[int, tuple[Release, ...]]:
    revision, html = _parse_page_document(document, _RELEASE_PAGE)
    rows = _expand_table_rows(
        _matching_table(html, _RELEASE_HEADERS, "国服干员上线"),
        width=len(_RELEASE_HEADERS),
        label="国服干员上线",
    )
    if not rows:
        raise ArknightsReleaseError("PRTS 国服干员上线表为空")

    releases: list[Release] = []
    for row in rows:
        name, raw_rarity, raw_time, channel, acquisition, preview = (cell.text for cell in row)
        match = _RELEASE_TIME.fullmatch(raw_time)
        if not name or match is None:
            raise ArknightsReleaseError("PRTS 干员行缺少有效的名称或国服上线时间")
        try:
            released_at = datetime(*map(int, match.groups()), tzinfo=timeutil.BEIJING)
        except ValueError as exc:
            raise ArknightsReleaseError("PRTS 干员行的国服上线时间无效") from exc
        if acquisition == "无":  # 集成战略等临时干员没有常规获取途径。
            continue
        rarity = int(raw_rarity) if re.fullmatch(r"[1-6]", raw_rarity) else None
        releases.append(
            Release(
                name=name,
                released_at=released_at,
                channel=channel or None,
                acquisition_method=acquisition or None,
                preview_theme=preview or None,
                rarity=rarity,
            )
        )
    if not releases:
        raise ArknightsReleaseError("PRTS 干员表没有可展示的记录")
    return revision, tuple(releases)


def _parse_client_version_updates(document: object) -> tuple[int, tuple[ClientVersionUpdate, ...]]:
    revision, html = _parse_page_document(document, _CLIENT_VERSION_PAGE)
    rows = _expand_table_rows(
        _matching_table(html, _CLIENT_VERSION_HEADERS, "客户端版本"),
        width=len(_CLIENT_VERSION_HEADERS),
        label="客户端版本",
    )
    if not rows:
        raise ArknightsReleaseError("PRTS 客户端版本时间线为空")

    updates: list[ClientVersionUpdate] = []
    for row in rows:
        version, activity, raw_date, _notice = (cell.text for cell in row)
        match = _VERSION_DATE.fullmatch(raw_date)
        if not _CLIENT_VERSION.fullmatch(version) or match is None:
            raise ArknightsReleaseError("PRTS 客户端版本行缺少有效的版本号或上线日期")
        try:
            updated_on = date(*map(int, match.groups()))
        except ValueError as exc:
            raise ArknightsReleaseError("PRTS 客户端版本行的上线日期无效") from exc
        updates.append(ClientVersionUpdate(version, updated_on, activity or None))
    return revision, tuple(updates)


@lru_cache(maxsize=4)
def parse_snapshot(body: str) -> ReleaseSnapshot:
    try:
        document = json.loads(body)
    except ValueError as exc:
        raise ArknightsReleaseError("PRTS 返回的干员资料不是有效的 JSON") from exc
    if not isinstance(document, dict):
        raise ArknightsReleaseError("PRTS 干员资料格式无效")

    # 接受升级前的单页缓存：同步任务成功前仍能读出干员，但不伪造版本归属。
    release_document = document.get("releases", document)
    release_revision, releases = _parse_releases(release_document)
    version_document = document.get("client_versions")
    if version_document is None:
        return ReleaseSnapshot(release_revision, None, releases, ())
    version_revision, version_updates = _parse_client_version_updates(version_document)
    return ReleaseSnapshot(release_revision, version_revision, releases, version_updates)


def _fetch_page(page_name: str) -> dict[str, object]:
    try:
        response = http_request(
            "GET",
            _PRTS_API,
            params={
                "action": "parse",
                "page": page_name,
                "prop": "text|revid",
                "format": "json",
                "formatversion": 2,
                "maxlag": 5,
            },
            headers={"User-Agent": "ZhangeStats/1.0 (github.com/739790797/zhange-stats; daily operator releases)"},
            timeout=12,
            connect=5,
            deadline=18,
            follow_redirects=False,
            max_bytes=2 * 1024 * 1024,
        )
    except HttpRequestError as exc:
        raise ArknightsReleaseError(f"请求 PRTS {page_name}失败") from exc
    if response.status_code != 200:
        raise ArknightsReleaseError(f"PRTS {page_name}返回 HTTP {response.status_code}")
    try:
        payload = response.json()
    except ValueError as exc:
        raise ArknightsReleaseError(f"PRTS {page_name}接口返回非 JSON 响应") from exc
    page = payload.get("parse") if isinstance(payload, dict) else None
    if not isinstance(page, dict) or page.get("title") != page_name:
        raise ArknightsReleaseError(f"PRTS 接口未返回预期页面：{page_name}")
    return {"revid": page.get("revid"), "text": page.get("text")}


def fetch_snapshot() -> str:
    # Both sources are fetched and validated as one candidate before the single raw row is replaced.
    body = {
        "releases": _fetch_page(_RELEASE_PAGE),
        "client_versions": _fetch_page(_CLIENT_VERSION_PAGE),
    }
    return json.dumps(body, ensure_ascii=False)


def _validate_snapshot(body: str) -> None:
    parse_snapshot(body)


_PIPELINE = GuideRawPipeline(
    _GAME,
    (RawSpec(_RESOURCE, PRTS_PAGE_URL, fetch_snapshot, _validate_snapshot),),
)


def _load_snapshot(db: Session) -> tuple[ReleaseSnapshot, datetime] | None:
    row = load_row(db, _GAME, _RESOURCE, with_body=True)
    if row is None:
        return None
    try:
        body = unpack_raw_text(row.raw_body)
    except ValueError as exc:
        raise ArknightsReleaseError("干员版本资料缓存损坏") from exc
    return parse_snapshot(body), timeutil.ensure(row.synced_at)


def sync_operator_releases(db: Session) -> dict:
    body = fetch_snapshot()
    snapshot = parse_snapshot(body)
    try:
        previous = _load_snapshot(db)
    except ArknightsReleaseError:
        previous = None  # 有效的新响应可以修复无法解析的本地缓存。
    if previous and snapshot.revision < previous[0].revision:
        raise ArknightsReleaseError("PRTS 返回了较旧的干员修订，已保留上次数据")
    if (
        previous
        and previous[0].version_revision is not None
        and snapshot.version_revision is not None
        and snapshot.version_revision < previous[0].version_revision
    ):
        raise ArknightsReleaseError("PRTS 返回了较旧的客户端版本修订，已保留上次数据")
    # Prevent a structurally valid but truncated response from replacing a complete snapshot.
    if previous and len(snapshot.releases) * 10 < len(previous[0].releases) * 9:
        raise ArknightsReleaseError("PRTS 干员记录减少超过 10%，已保留上次数据")
    if previous and len(snapshot.version_updates) * 10 < len(previous[0].version_updates) * 9:
        raise ArknightsReleaseError("PRTS 客户端版本记录减少超过 10%，已保留上次数据")
    (result,) = _PIPELINE.sync(db, fetch=lambda _spec: body)
    if not result["ok"]:
        raise ArknightsReleaseError("保存 PRTS 干员版本资料失败")
    return {
        "changed": result["changed"],
        "revision": snapshot.revision,
        "version_revision": snapshot.version_revision,
        "operator_count": len(snapshot.releases),
        "version_count": len({update.number for update in snapshot.version_updates}),
    }


def _name_key(name: str) -> str:
    return "".join(unicodedata.normalize("NFKC", name).split()).casefold()


def _version_for_release(
    released_at: datetime,
    updates: tuple[ClientVersionUpdate, ...],
) -> tuple[str, date, list[str]] | None:
    eligible = [update for update in updates if update.updated_on <= released_at.date()]
    if not eligible:
        return None
    latest_date = max(update.updated_on for update in eligible)
    candidates = {update.number for update in eligible if update.updated_on == latest_date}
    if len(candidates) != 1:
        return None  # Same-day conflicting version labels are ambiguous; don't guess.
    number = candidates.pop()
    related_updates = [update for update in updates if update.number == number]
    start_date = min(update.updated_on for update in related_updates)
    activities = list(dict.fromkeys(update.activity for update in related_updates if update.activity))
    return number, start_date, activities


def _first_up_pool(channel: str | None) -> str | None:
    if not channel:
        return None
    compact = "".join(channel.split())
    if compact == "标准寻访":
        return "加入标准寻访"
    if compact == "中坚寻访":
        return "加入中坚寻访"
    return channel if "寻访" in channel else None


def list_operator_releases(db: Session) -> dict:
    cached = _load_snapshot(db)
    if cached is None:
        return {
            "source_url": PRTS_PAGE_URL,
            "client_version_source_url": PRTS_CLIENT_VERSION_URL,
            "source_revision": None,
            "client_version_revision": None,
            "synced_at": None,
            "groups": [],
        }
    snapshot, synced_at = cached
    references = load_operator_references()
    operators_by_name = defaultdict(list)
    for operator in list_operators(db):
        operators_by_name[_name_key(operator.name)].append(operator)

    now = timeutil.now()
    groups: dict[str, dict] = {}
    seen: set[str] = set()
    for release in sorted(snapshot.releases, key=lambda row: row.released_at):
        name_key = _name_key(release.name)
        if name_key in seen:
            continue
        seen.add(name_key)
        matches = operators_by_name.get(name_key, [])
        local = matches[0] if len(matches) == 1 else None
        patch = _PATCH_FORMS.get(name_key)
        char_id = local.char_id if local else None
        avatar_url = local.avatar_url if local else None
        profession = local.profession if local else None
        if not matches and patch:
            char_id, filename, profession = patch
            avatar_url = asset_url("avatar", filename)
        profession_label = PROFESSION_CN.get(profession) if profession else None

        client_version = _version_for_release(release.released_at, snapshot.version_updates)
        if client_version:
            version_number, version_date, version_activities = client_version
            group_key = f"client:{version_number}:{version_date.isoformat()}"
        else:
            version_number, version_date, version_activities = None, None, []
            group_key = f"unconfirmed:{release.released_at.date().isoformat()}"
        released_at = release.released_at
        group = groups.setdefault(
            group_key,
            {
                "key": group_key,
                "client_version": version_number,
                "client_version_released_on": version_date,
                "client_version_activities": version_activities,
                "first_release_at": released_at,
                "operators": [],
            },
        )
        group["last_release_at"] = released_at
        group["operators"].append(
            {
                "char_id": char_id,
                "name": release.name,
                "avatar_url": avatar_url,
                "profession": profession if profession_label else None,
                "profession_label": profession_label,
                "rarity": release.rarity,
                "released_at": released_at,
                "preview_theme": release.preview_theme,
                "first_up_pool": _first_up_pool(release.channel),
                "acquisition_method": release.acquisition_method,
                "upcoming": released_at > now,
                "reference": references.get(char_id) if char_id else None,
            }
        )
    for group in groups.values():
        group["operators"].sort(key=lambda operator: operator["rarity"] or 0, reverse=True)
    return {
        "source_url": PRTS_PAGE_URL,
        "client_version_source_url": PRTS_CLIENT_VERSION_URL,
        "source_revision": snapshot.revision,
        "client_version_revision": snapshot.version_revision,
        "synced_at": synced_at,
        "groups": sorted(groups.values(), key=lambda group: group["last_release_at"], reverse=True),
    }


def operator_release_sync_job() -> None:
    with SessionLocal() as db:
        result = sync_operator_releases(db)
    run_id = active_job_run_id(RELEASE_JOB_KEY)
    if run_id is not None:
        message = "干员版本与上线资料已更新" if result["changed"] else "PRTS 干员版本与上线资料无变化"
        write_job_run(
            run_id,
            RELEASE_JOB_KEY,
            status="ok",
            message=message,
            stats={
                **result,
                "phase": "done",
                "result": {
                    "summary": message,
                    "counts": {"operators": result["operator_count"], "versions": result["version_count"]},
                },
            },
            finished=True,
        )
