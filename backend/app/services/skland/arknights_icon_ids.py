"""物品和技能的图片 ID 只取自国服游戏表。"""

from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path

from app.services.skland.arknights_catalog import EXCEL_DIR
from app.services.upstream_repos import REPO_ARKNIGHTS, RepoError, ensure_repo, repo_read_lock, resolve_repo_file

ITEM_TABLE_REL = f"{EXCEL_DIR}/item_table.json"
SKILL_TABLE_REL = f"{EXCEL_DIR}/skill_table.json"


@lru_cache(maxsize=2)
def _read_icon_ids(source: tuple[Path, int, int], *, nested: bool) -> dict[str, str]:
    data = json.loads(source[0].read_text(encoding="utf-8"))
    entries = data.get("items") if nested and isinstance(data, dict) else data
    if not isinstance(entries, dict):
        return {}
    return {
        entry_id: icon_id.strip()
        for entry_id, entry in entries.items()
        if isinstance(entry, dict) and isinstance(icon_id := entry.get("iconId"), str) and icon_id.strip()
    }


def _load_icon_ids(relative: str, *, nested: bool = False) -> dict[str, str]:
    try:
        with repo_read_lock(REPO_ARKNIGHTS):
            ensure_repo(REPO_ARKNIGHTS)
            path = resolve_repo_file(REPO_ARKNIGHTS, relative)
            stat = path.stat()
            return _read_icon_ids((path, stat.st_mtime_ns, stat.st_size), nested=nested)
    except (RepoError, OSError, ValueError):
        return {}


def load_item_icon_ids() -> dict[str, str]:
    return _load_icon_ids(ITEM_TABLE_REL, nested=True)


def load_skill_icon_ids() -> dict[str, str]:
    return _load_icon_ids(SKILL_TABLE_REL)
