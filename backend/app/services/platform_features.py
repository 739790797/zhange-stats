"""平台 / 游戏 / 任务功能开关（级联）。

存储于 config/jobs.json 的 features 段。
节点自身 enabled 与祖先共同决定 effective；关闭父级即整体不可用。
"""

from __future__ import annotations

import threading
import time
from typing import Any

from sqlalchemy.orm import Session

from app.core.file_config import read_json, write_json

PLATFORM_FEATURES_KEY = "platform_features"
_CACHE_TTL_SEC = 30.0

_flags_cache: dict[str, bool] | None = None
_flags_cache_at = 0.0
_cache_lock = threading.Lock()

# 树定义：为后续游戏 / 子任务预留层级。id 用点号表示祖先链。
# reserved=True：预留节点，UI 可展示但暂无独立门控，保存时忽略。
FEATURE_TREE: list[dict[str, Any]] = [
    {
        "id": "zhange",
        "name": "战鸽数据",
        "kind": "platform",
        "children": [
            {
                "id": "zhange.texteller_model",
                "name": "公式识别模型",
                "kind": "job",
                "job_id": "texteller_model_sync",
                "schedule": "cron",
            },
        ],
    },
    {
        "id": "steam",
        "name": "Steam",
        "kind": "platform",
        "children": [
            {
                "id": "steam.presence",
                "name": "在线状态轮询",
                "kind": "job",
                "job_id": "steam_presence",
                "schedule": "interval",
            },
        ],
    },
    {
        "id": "skland",
        "name": "森空岛",
        "kind": "platform",
        "children": [
            {
                "id": "skland.checkin",
                "name": "每日签到",
                "kind": "job",
                "job_id": "skland_checkin",
            },
            {
                "id": "skland.arknights",
                "name": "明日方舟",
                "kind": "game",
                "children": [
                    {
                        "id": "skland.arknights.stronghold",
                        "name": "卫戍协议",
                        "job_id": "arknights_stronghold_sync",
                        "schedule": "interval",
                        "kind": "feature",
                        "default_enabled": False,
                    },
                    {
                        "id": "skland.arknights.gacha_sync",
                        "name": "寻访记录同步",
                        "kind": "job",
                        "job_id": "arknights_gacha_sync",
                        "schedule": "interval",
                    },
                    {
                        "id": "skland.arknights.repo_sync",
                        "name": "游戏数据同步",
                        "kind": "job",
                        "job_id": "arknights_repo_sync",
                        "schedule": "interval",
                    },
                    {
                        "id": "skland.arknights.assets_repo_sync",
                        "name": "图片资源同步",
                        "kind": "job",
                        "job_id": "arknights_assets_repo_sync",
                        "schedule": "interval",
                    },
                    {
                        "id": "skland.arknights.box_sync",
                        "name": "干员练度更新",
                        "kind": "job",
                        "job_id": "arknights_box_sync",
                        "schedule": "cron",
                    },
                    {
                        "id": "skland.arknights.release_sync",
                        "name": "干员上线时间同步",
                        "kind": "job",
                        "job_id": "arknights_release_sync",
                        "schedule": "cron",
                    },
                    {
                        "id": "skland.arknights.schedule_sync",
                        "name": "活动日历更新",
                        "kind": "job",
                        "job_id": "game_schedule_arknights_sync",
                        "schedule": "cron",
                    },
                ],
            },
            {
                "id": "skland.endfield",
                "name": "明日方舟：终末地",
                "kind": "game",
                "children": [
                    {
                        "id": "skland.endfield.repo_sync",
                        "name": "外部仓库更新",
                        "kind": "job",
                        "job_id": "endfield_repo_sync",
                        "schedule": "cron",
                    },
                    {
                        "id": "skland.endfield.schedule_sync",
                        "name": "活动日历更新",
                        "kind": "job",
                        "job_id": "game_schedule_endfield_sync",
                        "schedule": "cron",
                    },
                ],
            },
        ],
    },
    {
        "id": "taygedo",
        "name": "塔吉多",
        "kind": "platform",
        "children": [
            {
                "id": "taygedo.checkin",
                "name": "每日签到",
                "kind": "job",
                "job_id": "taygedo_checkin",
            },
            {
                "id": "taygedo.exchange",
                "name": "兑换",
                "kind": "feature",
            },
            {
                "id": "taygedo.exastris",
                "name": "异环",
                "kind": "game",
            },
            {
                "id": "taygedo.tower",
                "name": "幻塔",
                "kind": "game",
                "reserved": True,
            },
        ],
    },
    {
        "id": "exilium",
        "name": "追放",
        "kind": "platform",
        "children": [
            {
                "id": "exilium.checkin",
                "name": "每日签到",
                "kind": "job",
                "job_id": "exilium_checkin",
            },
            {
                "id": "exilium.exchange",
                "name": "兑换",
                "kind": "feature",
            },
        ],
    },
    {
        "id": "kujiequ",
        "name": "库街区",
        "kind": "platform",
        "children": [
            {
                "id": "kujiequ.checkin",
                "name": "每日签到",
                "kind": "job",
                "job_id": "kujiequ_checkin",
            },
            {
                "id": "kujiequ.exchange",
                "name": "兑换",
                "kind": "feature",
            },
            {
                "id": "kujiequ.ww",
                "name": "鸣潮",
                "kind": "game",
            },
            {
                "id": "kujiequ.pgr",
                "name": "战双帕弥什",
                "kind": "game",
                "reserved": True,
            },
        ],
    },
    {
        "id": "mihoyo",
        "name": "米游社",
        "kind": "platform",
        "children": [
            {
                "id": "mihoyo.checkin",
                "name": "每日签到",
                "kind": "job",
                "job_id": "mihoyo_checkin",
            },
            {
                "id": "mihoyo.exchange",
                "name": "兑换",
                "kind": "feature",
            },
            {
                "id": "mihoyo.genshin",
                "name": "原神",
                "kind": "game",
            },
            {
                "id": "mihoyo.bh3",
                "name": "崩坏3",
                "kind": "game",
            },
            {
                "id": "mihoyo.starrail",
                "name": "星穹铁道",
                "kind": "game",
            },
            {
                "id": "mihoyo.zzz",
                "name": "绝区零",
                "kind": "game",
            },
            {
                "id": "mihoyo.bh2",
                "name": "崩坏2",
                "kind": "game",
                "reserved": True,
            },
        ],
    },
    {
        "id": "guides",
        "name": "游戏",
        "kind": "platform",
        "children": [
            {
                "id": "guides.tarkov",
                "name": "逃离塔科夫",
                "kind": "game",
                "children": [
                    {
                        "id": "guides.tarkov.overlay_repo_sync",
                        "name": "外部仓库更新",
                        "kind": "job",
                        "job_id": "tarkov_overlay_repo_sync",
                        "schedule": "cron",
                    },
                    {
                        "id": "guides.tarkov.svg_repo_sync",
                        "name": "外部仓库更新",
                        "kind": "job",
                        "job_id": "tarkov_svg_repo_sync",
                        "schedule": "cron",
                    },
                    {
                        "id": "guides.tarkov.full_sync",
                        "name": "攻略数据全量更新",
                        "kind": "job",
                        "job_id": "tarkov_full_sync",
                        "schedule": "cron",
                    },
                ],
            },
            {
                "id": "guides.autochess",
                "name": "战鸽自走棋",
                "kind": "game",
            },
            {
                "id": "guides.moyu",
                "name": "摸鱼合集",
                "kind": "game",
                "children": [
                    {
                        "id": "guides.moyu.repos_sync",
                        "name": "外部仓库更新",
                        "kind": "job",
                        "job_id": "moyu_repos_sync",
                        "schedule": "cron",
                    },
                ],
            },
        ],
    },
]

JOB_FEATURE_IDS: dict[str, str] = {
    "steam_presence": "steam.presence",
    "skland_checkin": "skland.checkin",
    "arknights_box_sync": "skland.arknights.box_sync",
    "arknights_gacha_sync": "skland.arknights.gacha_sync",
    "arknights_repo_sync": "skland.arknights.repo_sync",
    "arknights_assets_repo_sync": "skland.arknights.assets_repo_sync",
    "arknights_release_sync": "skland.arknights.release_sync",
    "game_schedule_arknights_sync": "skland.arknights.schedule_sync",
    "endfield_repo_sync": "skland.endfield.repo_sync",
    "game_schedule_endfield_sync": "skland.endfield.schedule_sync",
    "taygedo_checkin": "taygedo.checkin",
    "exilium_checkin": "exilium.checkin",
    "kujiequ_checkin": "kujiequ.checkin",
    "mihoyo_checkin": "mihoyo.checkin",
    "tarkov_overlay_repo_sync": "guides.tarkov.overlay_repo_sync",
    "tarkov_svg_repo_sync": "guides.tarkov.svg_repo_sync",
    "tarkov_full_sync": "guides.tarkov.full_sync",
    "moyu_repos_sync": "guides.moyu.repos_sync",
    "texteller_model_sync": "zhange.texteller_model",
}

CHECKIN_PLATFORM_FEATURES: dict[str, str] = {
    "skland": "skland.checkin",
    "taygedo": "taygedo.checkin",
    "exilium": "exilium.checkin",
    "kujiequ": "kujiequ.checkin",
    "mihoyo": "mihoyo.checkin",
}

PLATFORM_SHORT_NAMES: dict[str, str] = {
    "steam": "Steam",
    "skland": "森空岛",
    "taygedo": "塔吉多",
    "exilium": "追放",
    "kujiequ": "库街区",
    "mihoyo": "米游社",
    "arknights_box": "干员练度更新",
    "arknights_release": "干员上线时间同步",
    "arknights_schedule": "明日方舟活动日历",
    "endfield_schedule": "终末地活动日历",
    "zhange": "战鸽数据",
    "tavern": "战鸽酒馆",
    "guides": "游戏",
    "autochess": "战鸽自走棋",
    "moyu": "摸鱼合集",
    "moyu_repos": "摸鱼合集外部仓库",
    "endfield_repo": "终末地外部仓库",
    "arknights_repo": "明日方舟外部仓库",
    "tarkov_overlay_repo": "塔科夫 overlay 仓库",
    "tarkov_svg_repo": "塔科夫 SVG 仓库",
    "tarkov_full": "攻略数据全量更新",
}

# 旧平台 id → 现行节点。战鸽酒馆仍用 require_feature("tavern")，与「战鸽数据」同开同关。
FEATURE_ALIASES: dict[str, str] = {
    "tavern": "zhange",
}


def _iter_nodes(
    nodes: list[dict[str, Any]] | None = None,
    *,
    ancestors: tuple[str, ...] = (),
):
    for node in nodes if nodes is not None else FEATURE_TREE:
        node_id = str(node["id"])
        yield node, ancestors
        children = node.get("children") or []
        if children:
            yield from _iter_nodes(children, ancestors=ancestors + (node_id,))


_ALL_FEATURE_IDS: list[str] = [str(n["id"]) for n, _ in _iter_nodes()]
_ALL_FEATURE_ID_SET: set[str] = set(_ALL_FEATURE_IDS)
_RESERVED_FEATURE_IDS: set[str] = {str(n["id"]) for n, _ in _iter_nodes() if n.get("reserved")}
_RETIRED_FEATURE_FLAGS = frozenset(
    {
        "skland.arknights.catalog_sync",
        "guides.ror2",
        "guides.ror2.wiki_sync",
        "guides.ror2.weblate_sync",
        "guides.ror2.lang_sync",
        "guides.minecraft",
        "guides.minecraft.presence",
    }
)


def default_features() -> dict[str, bool]:
    return {str(node["id"]): bool(node.get("default_enabled", True)) for node, _ in _iter_nodes()}


def _canonical_feature_id(feature_id: str) -> str:
    return FEATURE_ALIASES.get(feature_id, feature_id)


def _apply_legacy_feature_flags(base: dict[str, bool], flags: dict[str, Any]) -> None:
    """旧树 tavern 并入战鸽数据。新 key 已写入则不再覆盖。"""
    if "zhange" not in flags and "tavern" in flags:
        base["zhange"] = bool(flags["tavern"])
    if "zhange.texteller_model" not in flags:
        if "tavern.texteller_sync" in flags:
            base["zhange.texteller_model"] = bool(flags["tavern.texteller_sync"])
    if "zhange" in flags or "zhange.upstream_repos" in flags:
        legacy_on = bool(flags.get("zhange", True)) and bool(flags.get("zhange.upstream_repos", True))
        for feature_id in (
            "skland.arknights.repo_sync",
            "skland.arknights.assets_repo_sync",
            "skland.endfield.repo_sync",
            "guides.tarkov.overlay_repo_sync",
            "guides.tarkov.svg_repo_sync",
        ):
            if feature_id not in flags:
                base[feature_id] = legacy_on


def invalidate_feature_cache() -> None:
    global _flags_cache, _flags_cache_at
    with _cache_lock:
        _flags_cache = None
        _flags_cache_at = 0.0


def load_feature_flags(_db: Session | None = None) -> dict[str, bool]:
    global _flags_cache, _flags_cache_at
    now = time.monotonic()
    with _cache_lock:
        if _flags_cache is not None and now - _flags_cache_at < _CACHE_TTL_SEC:
            return dict(_flags_cache)

    base = default_features()
    blob = read_json("jobs") or {}
    flags = blob.get("features")
    if isinstance(flags, dict):
        retired_flags = _RETIRED_FEATURE_FLAGS.intersection(flags)
        if retired_flags:
            flags = {key: value for key, value in flags.items() if key not in retired_flags}
            blob = {**blob, "features": flags}
            write_json("jobs", blob)
        for fid in base:
            if fid in flags and flags[fid] is not None:
                base[fid] = bool(flags[fid])
        _apply_legacy_feature_flags(base, flags)
        if "skland.game_schedule_sync" in flags:
            legacy_on = bool(flags["skland.game_schedule_sync"])
            if "skland.arknights.schedule_sync" not in flags:
                base["skland.arknights.schedule_sync"] = legacy_on
            if "skland.endfield.schedule_sync" not in flags:
                base["skland.endfield.schedule_sync"] = legacy_on
    for fid in _RESERVED_FEATURE_IDS:
        base[fid] = True

    with _cache_lock:
        _flags_cache = dict(base)
        _flags_cache_at = time.monotonic()
    return base


def save_feature_flags(
    _db: Session | None,
    features: dict[str, Any],
    *,
    commit: bool = True,
) -> dict[str, bool]:
    current = load_feature_flags(_db)
    for key, value in features.items():
        fid = _canonical_feature_id(str(key))
        if fid in _RESERVED_FEATURE_IDS:
            continue
        if fid in _ALL_FEATURE_ID_SET and value is not None:
            current[fid] = bool(value)
    for fid in _RESERVED_FEATURE_IDS:
        current[fid] = True
    blob = read_json("jobs") or {}
    blob["features"] = current
    write_json("jobs", blob)
    invalidate_feature_cache()
    global _flags_cache, _flags_cache_at
    with _cache_lock:
        _flags_cache = dict(current)
        _flags_cache_at = time.monotonic()
    return current


def is_feature_enabled_from_flags(flags: dict[str, bool], feature_id: str) -> bool:
    """自身及全部祖先均为开启时才有效（基于已加载 flags）。"""
    feature_id = _canonical_feature_id(feature_id)
    parts = feature_id.split(".")
    for i in range(len(parts)):
        node_id = ".".join(parts[: i + 1])
        if node_id not in _ALL_FEATURE_ID_SET:
            return False
        if not flags.get(node_id, False):
            return False
    return True


def is_feature_enabled(db: Session, feature_id: str) -> bool:
    """自身及全部祖先均为开启时才有效。"""
    return is_feature_enabled_from_flags(load_feature_flags(db), feature_id)


def effective_features(db: Session) -> dict[str, bool]:
    flags = load_feature_flags(db)
    out: dict[str, bool] = {}
    for node, ancestors in _iter_nodes():
        fid = str(node["id"])
        enabled = bool(flags.get(fid, True))
        for anc in ancestors:
            if not flags.get(anc, True):
                enabled = False
                break
        out[fid] = enabled
    for alias, target in FEATURE_ALIASES.items():
        out[alias] = bool(out.get(target, False))
    return out


def build_feature_tree(db: Session) -> list[dict[str, Any]]:
    """管理端树：含 enabled / effective / 调度配置。"""
    from app.services.scheduler_config import (
        UPSTREAM_REPO_JOB_IDS,
        load_scheduler_config,
    )

    flags = load_feature_flags(db)
    sched = load_scheduler_config(db)

    def _walk(
        nodes: list[dict[str, Any]],
        ancestors: tuple[str, ...] = (),
    ) -> list[dict[str, Any]]:
        result: list[dict[str, Any]] = []
        for node in nodes:
            fid = str(node["id"])
            parent_effective = all(flags.get(a, True) for a in ancestors)
            self_enabled = bool(flags.get(fid, True))
            item: dict[str, Any] = {
                "id": fid,
                "name": node["name"],
                "kind": node.get("kind") or "feature",
                "enabled": self_enabled,
                "effective": bool(parent_effective and self_enabled),
                "parent_effective": parent_effective,
                "reserved": bool(node.get("reserved")),
                "job_id": node.get("job_id"),
                "schedule": node.get("schedule"),
            }
            job_id = node.get("job_id")
            if job_id:
                job_cfg = sched.get(str(job_id)) or {}
                item["interval_minutes"] = job_cfg.get("interval_minutes")
                item["active_interval_minutes"] = job_cfg.get("active_interval_minutes")
                item["hour"] = job_cfg.get("hour")
                item["minute"] = job_cfg.get("minute")
                if str(job_id) in UPSTREAM_REPO_JOB_IDS:
                    item["timeout_minutes"] = job_cfg.get("timeout_minutes")
            children = node.get("children") or []
            if children:
                item["children"] = _walk(children, ancestors + (fid,))
            result.append(item)
        return result

    return _walk(FEATURE_TREE)
