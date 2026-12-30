"""逃离塔科夫上游 raw 结构完整性校验（无领域解析器依赖）。

本模块仅做轻量形状检查，禁止反向导入 items / bosses / maps / tasks / traders / guides 等
领域解析模块，避免 upstream ↔ 领域层的循环依赖。
"""

from __future__ import annotations

from typing import Any


def unwrap_json_blob(payload: Any) -> Any:
    if isinstance(payload, dict) and "data" in payload:
        return payload["data"]
    return payload


def items_raw_complete(payload: dict[str, Any]) -> bool:
    """与 items.items_container 一致：支持 items / data.items / data / 顶层映射。"""
    blob = payload.get("items")
    if not isinstance(blob, dict):
        data = payload.get("data") if isinstance(payload.get("data"), dict) else None
        layer = data if isinstance(data, dict) else {}
    else:
        data = blob.get("data") if isinstance(blob.get("data"), dict) else blob
        layer = data if isinstance(data, dict) else {}
    items = layer.get("items") if isinstance(layer.get("items"), dict) else layer
    return isinstance(items, dict) and bool(items)


def maps_raw_complete(payload: dict[str, Any]) -> bool:
    """与 bosses._maps_blob / _mobs_blob 一致：maps 与 mobs 均需为非空 dict。"""
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        return False
    maps_blob = data.get("maps")
    if not (isinstance(maps_blob, dict) and maps_blob):
        return False
    mobs_blob = data.get("mobs")
    if not isinstance(mobs_blob, dict):
        mobs_blob = payload.get("mobs")
    return isinstance(mobs_blob, dict) and bool(mobs_blob)


def _tasks_container_non_empty(blob: Any) -> bool:
    if isinstance(blob, dict):
        return any(isinstance(value, dict) for value in blob.values())
    if isinstance(blob, list):
        return any(isinstance(row, dict) and bool(str(row.get("id") or "").strip()) for row in blob)
    return False


def tasks_raw_complete(payload: dict[str, Any]) -> bool:
    """与 tasks._tasks_map 一致：接受 tasks 或 data.tasks 中的非空 dict / list。"""
    if _tasks_container_non_empty(payload.get("tasks")):
        return True
    data = payload.get("data")
    if isinstance(data, dict):
        return _tasks_container_non_empty(data.get("tasks"))
    return False


def traders_raw_complete(payload: dict[str, Any]) -> bool:
    """与 traders._traders_map 一致：至少包含一个带 normalizedName 或 levels 的商人 dict。"""
    blob = payload.get("traders")
    if not isinstance(blob, dict):
        blob = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    if not isinstance(blob, dict):
        return False
    return any(
        isinstance(value, dict) and (bool(value.get("normalizedName")) or value.get("levels") is not None)
        for value in blob.values()
    )


def hideout_raw_complete(payload: dict[str, Any]) -> bool:
    """与 parse_hideout_stations({'hideout': unwrap_json_blob(payload)}) 一致。"""
    data = unwrap_json_blob(payload)
    if not isinstance(data, dict):
        return False
    return any(isinstance(value, dict) for value in data.values())


def locale_complete(payload: dict[str, Any]) -> bool:
    """新下载的语言文件需要 data 信封，且至少一条非空键值字符串译文。"""
    if not isinstance(payload, dict):
        return False
    data = payload.get("data")
    return isinstance(data, dict) and any(
        isinstance(key, str) and key.strip() and isinstance(value, str) and value.strip() for key, value in data.items()
    )


def raw_is_complete(resource: str, payload: dict[str, Any]) -> bool:
    """单文件落库前的结构完整性校验：宁可整份跳过，也不拿半截响应覆盖上一份好 raw。"""
    if not isinstance(payload, dict) or not payload:
        return False
    if resource == "items":
        return items_raw_complete(payload)
    if resource == "maps":
        return maps_raw_complete(payload)
    if resource == "tasks":
        return tasks_raw_complete(payload)
    if resource == "traders":
        return traders_raw_complete(payload)
    if resource == "hideout":
        return hideout_raw_complete(payload)
    data = unwrap_json_blob(payload)
    if resource in ("barters", "crafts"):
        # 空表是合法状态（{"data": []}），但 dict / 空数据不是。
        return isinstance(data, list)
    return bool(data)
