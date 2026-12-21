"""摸鱼合集游戏登记表与本地仓库读取。

所有游戏均由 upstream_repos.py 统一浅克隆/更新到 data/repos/moyu-*。
请求路径只读本地已检出文件，不执行 Git、不访问外部网络。
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from typing import Literal
from urllib.parse import urlencode

from app.services.upstream_repos import (
    MOYU_REPOS_JOB_ID,
    REPO_MOYU_ADARKROOM,
    REPO_MOYU_EVOLVE,
    REPO_MOYU_KITTENS,
    REPO_MOYU_PAPERCLIPS,
    RepoFileNotFound,
    RepoNotSyncedError,
    RepoPathError,
    get_repo,
    read_repo_head,
    repo_dir,
    repo_last_synced_at,
    repo_read_lock,
    resolve_repo_file,
)

LanguageStatus = Literal["官方中文", "社区汉化", "英文原版"]
LogoSurface = Literal["light", "dark"]

_DEFAULT_LOGO_CANDIDATES: tuple[str, ...] = (
    "favicon.svg",
    "favicon.png",
    "favicon.ico",
    "favicon.gif",
    "public/favicon.svg",
    "public/favicon.png",
    "public/favicon.ico",
    "public/favicon.gif",
)

GAME_CATEGORIES: tuple[str, ...] = (
    "文字冒险",
    "放置建造",
    "科幻增量",
)


@dataclass(frozen=True)
class MoyuGameSpec:
    id: str
    repo_id: str
    name: str
    english_name: str
    tagline: str
    description: str
    category: str
    tags: tuple[str, ...]
    language_status: LanguageStatus
    stealth_score: int
    save_hint: str
    license_label: str
    source_url: str
    homepage_url: str | None = None
    entry_path: str = "index.html"
    entry_query: tuple[tuple[str, str], ...] = ()
    default_storage: tuple[tuple[str, str], ...] = ()
    featured: bool = False
    badge_glyph: str = "G"
    accent_color: str = "#1677ff"
    logo_candidates: tuple[str, ...] = ()
    logo_pixelated: bool = False
    logo_surface: LogoSurface = "light"
    warning: str | None = None


MOYU_GAMES: tuple[MoyuGameSpec, ...] = (
    MoyuGameSpec(
        id="adarkroom",
        repo_id=REPO_MOYU_ADARKROOM,
        name="小黑屋",
        english_name="A Dark Room",
        tagline="极简白底黑字的生存建造与科幻剧情神作",
        description=(
            "开局只有一个「生火」按钮，随着推进会逐步展开村庄经营、地图探索、"
            "遗迹战斗与出人意料的宏大科幻剧情。内置简体中文，全程纯文字界面。"
        ),
        category="文字冒险",
        tags=("白底黑字", "生存", "剧情", "内置中文", "摸鱼神器"),
        language_status="官方中文",
        stealth_score=10,
        save_hint="已接入本站数据库云存档，跨设备自动同步（亦支持游戏内导出）",
        license_label="MPL-2.0",
        source_url="https://github.com/doublespeakgames/adarkroom",
        homepage_url="https://adarkroom.doublespeakgames.com/?lang=zh_cn",
        entry_path="index.html",
        entry_query=(("lang", "zh_cn"),),
        featured=True,
        badge_glyph="火",
        accent_color="#262626",
        logo_candidates=("favicon.ico", "img/adr.png"),
        logo_pixelated=True,
        logo_surface="dark",
    ),
    MoyuGameSpec(
        id="kittens",
        repo_id=REPO_MOYU_KITTENS,
        name="猫国建设者",
        english_name="Kittens Game",
        tagline="被称为「文字版文明」的硬核猫咪放置建造",
        description=(
            "管理猫咪村庄收集资源、建造设施、研发科技、信仰祭祀并一路殖民太空。"
            "数值体系极其深厚，内容量足够在后台挂机玩上好几个月。使用锅巴汉化仓自动同步（含 chs 补漏）。"
        ),
        category="放置建造",
        tags=("硬核数值", "文明", "挂机", "汉化", "长线"),
        language_status="社区汉化",
        stealth_score=9,
        save_hint="已接入本站数据库云存档，跨设备自动同步（建议定期备份）",
        license_label="Wet Paws（非商用）",
        source_url="https://github.com/g8hh/cat-zh",
        homepage_url="https://kittensgame.com/web/",
        entry_path="index.html",
        default_storage=(("com.nuclearunicorn.kittengame.language", "zh"),),
        featured=True,
        badge_glyph="猫",
        accent_color="#d46b08",
        logo_candidates=("res/favicon.gif",),
        logo_pixelated=True,
        logo_surface="light",
    ),
    MoyuGameSpec(
        id="evolve",
        repo_id=REPO_MOYU_EVOLVE,
        name="进化",
        english_name="Evolve Idle",
        tagline="从单细胞生物一路进化至星际文明",
        description=(
            "融合种族演化、基因突变、资源管理与多周目威望系统的深度放置游戏。"
            "界面清爽，策略维度丰富，非常适合开在副屏长线推进。使用锅巴汉化仓自动同步。"
        ),
        category="放置建造",
        tags=("进化", "文明", "多周目", "汉化", "副屏神作"),
        language_status="社区汉化",
        stealth_score=9,
        save_hint="已接入本站数据库云存档，跨设备自动同步（亦支持导入/导出）",
        license_label="MPL-2.0",
        source_url="https://github.com/g8hh/evolve",
        homepage_url="https://pmotschmann.github.io/Evolve/",
        entry_path="index.html",
        featured=True,
        badge_glyph="演",
        accent_color="#389e0d",
        logo_candidates=("evolved.ico",),
        logo_surface="light",
    ),
    MoyuGameSpec(
        id="paperclips",
        repo_id=REPO_MOYU_PAPERCLIPS,
        name="通用回形针",
        english_name="Universal Paperclips",
        tagline="从手搓回形针到把全宇宙转化为回形针的 AI 寓言",
        description=(
            "你扮演一个目标只有「制造更多回形针」的 AI，经历工厂量产、商业定价、"
            "金融市场操控、蜂群博弈与太空探测器扩张。几小时即可通关，节奏魔性。"
        ),
        category="科幻增量",
        tags=("AI", "短平快", "魔性", "汉化", "纯文字"),
        language_status="社区汉化",
        stealth_score=10,
        save_hint="已接入本站数据库云存档，跨设备自动同步（附 JSON 备份导出）",
        license_label="社区汉化镜像（仅内部娱乐）",
        source_url="https://github.com/zhang-astronaut/paperclips-zh",
        homepage_url="https://www.decisionproblem.com/paperclips/",
        entry_path="public/index.html",
        featured=False,
        badge_glyph="针",
        accent_color="#595959",
    ),
)

_BY_ID: dict[str, MoyuGameSpec] = {game.id: game for game in MOYU_GAMES}


class MoyuGameNotFoundError(LookupError):
    """未登记的摸鱼游戏 ID。"""


def get_game_spec(game_id: str) -> MoyuGameSpec:
    spec = _BY_ID.get((game_id or "").strip().lower())
    if spec is None:
        raise MoyuGameNotFoundError(f"未找到游戏：{game_id}")
    return spec


def build_play_url(spec: MoyuGameSpec) -> str:
    base = f"/api/moyu/play/{spec.id}/{spec.entry_path.lstrip('/')}"
    if spec.entry_query:
        return f"{base}?{urlencode(spec.entry_query)}"
    return base


def build_logo_url(spec: MoyuGameSpec, logo_path: str, commit: str | None = None) -> str:
    base = f"/api/moyu/play/{spec.id}/{logo_path.lstrip('/')}"
    if commit:
        return f"{base}?{urlencode({'v': commit[:12]})}"
    return base


def _resolve_logo_rel_path(spec: MoyuGameSpec) -> str | None:
    """按候选顺序解析已同步仓库内的 logo 相对路径（需在 repo_read_lock 内调用）。"""
    seen: set[str] = set()
    for candidate in (*spec.logo_candidates, *_DEFAULT_LOGO_CANDIDATES):
        if candidate in seen:
            continue
        seen.add(candidate)
        try:
            normalized = _normalize_asset_path(spec, candidate)
            resolve_repo_file(spec.repo_id, normalized)
        except (RepoPathError, RepoFileNotFound):
            continue
        return normalized
    return None


def _format_updated_at(ts: float | None) -> str | None:
    if ts is None:
        return None
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def build_game_item(
    spec: MoyuGameSpec,
    *,
    save_summary: dict[str, object] | None = None,
) -> dict[str, object]:
    repo_spec = get_repo(spec.repo_id)
    synced = False
    commit: str | None = None
    updated_at: str | None = None
    logo_url: str | None = None

    with repo_read_lock(spec.repo_id):
        dest = repo_dir(spec.repo_id)
        entry_file = dest / spec.entry_path
        if (dest / ".git").is_dir() and entry_file.is_file():
            synced = True
            commit = read_repo_head(spec.repo_id)
            updated_at = _format_updated_at(repo_last_synced_at(spec.repo_id))
            logo_rel_path = _resolve_logo_rel_path(spec)
            if logo_rel_path:
                logo_url = build_logo_url(spec, logo_rel_path, commit)

    summary = save_summary or {}
    return {
        "id": spec.id,
        "repo_id": spec.repo_id,
        "repo_branch": repo_spec.branch,
        "name": spec.name,
        "english_name": spec.english_name,
        "tagline": spec.tagline,
        "description": spec.description,
        "category": spec.category,
        "tags": list(spec.tags),
        "language_status": spec.language_status,
        "stealth_score": spec.stealth_score,
        "save_hint": spec.save_hint,
        "license_label": spec.license_label,
        "source_url": spec.source_url,
        "homepage_url": spec.homepage_url,
        "play_url": build_play_url(spec),
        "entry_path": spec.entry_path,
        "featured": spec.featured,
        "badge_glyph": spec.badge_glyph,
        "accent_color": spec.accent_color,
        "logo_url": logo_url,
        "logo_pixelated": spec.logo_pixelated if logo_url else False,
        "logo_surface": spec.logo_surface,
        "warning": spec.warning,
        "synced": synced,
        "commit": commit[:12] if commit else None,
        "updated_at": updated_at,
        "has_save": bool(summary.get("has_save", False)),
        "save_bytes": int(summary.get("save_bytes", 0) or 0),
        "save_revision": summary.get("save_revision"),
        "save_updated_at": summary.get("save_updated_at"),
    }


def list_games_payload(
    *,
    save_summaries: dict[str, dict[str, object]] | None = None,
) -> dict[str, object]:
    summaries = save_summaries or {}
    items = [build_game_item(spec, save_summary=summaries.get(spec.id)) for spec in MOYU_GAMES]
    synced_count = sum(1 for item in items if item["synced"])
    tag_counts: dict[str, int] = {}
    for spec in MOYU_GAMES:
        for tag in spec.tags:
            tag_counts[tag] = tag_counts.get(tag, 0) + 1
    tags = [tag for tag, _ in sorted(tag_counts.items(), key=lambda pair: (-pair[1], pair[0]))]
    return {
        "games": items,
        "categories": list(GAME_CATEGORIES),
        "tags": tags,
        "total_count": len(items),
        "synced_count": synced_count,
        "sync_job_id": MOYU_REPOS_JOB_ID,
    }


def _normalize_asset_path(spec: MoyuGameSpec, requested_path: str) -> str:
    raw = (requested_path or "").replace("\\", "/").strip()
    if not raw or raw.endswith("/"):
        return spec.entry_path
    if raw.startswith("/") or raw.startswith("~"):
        raise RepoPathError("路径越界或不允许绝对路径")
    posix = PurePosixPath(raw)
    if posix.is_absolute() or any(part in ("", "..") or part.startswith(".") for part in posix.parts):
        raise RepoPathError("路径越界或不允许访问隐藏文件")
    return "/".join(posix.parts)


def resolve_game_asset(game_id: str, requested_path: str) -> tuple[MoyuGameSpec, Path, bool]:
    """解析本地游戏仓库内的静态文件，返回 (spec, absolute_path, is_entry_html)。"""
    spec = get_game_spec(game_id)
    dest = repo_dir(spec.repo_id)
    if not (dest / ".git").is_dir():
        raise RepoNotSyncedError(spec.repo_id)
    normalized = _normalize_asset_path(spec, requested_path)
    target = resolve_repo_file(spec.repo_id, normalized)
    is_html = target.suffix.lower() in (".html", ".htm")
    return spec, target, is_html


__all__ = [
    "GAME_CATEGORIES",
    "MOYU_GAMES",
    "MoyuGameNotFoundError",
    "MoyuGameSpec",
    "RepoFileNotFound",
    "RepoNotSyncedError",
    "RepoPathError",
    "build_game_item",
    "build_logo_url",
    "build_play_url",
    "get_game_spec",
    "list_games_payload",
    "resolve_game_asset",
]
