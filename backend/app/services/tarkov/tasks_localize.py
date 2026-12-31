"""逃离塔科夫任务基础映射、地图匹配与词表本地化辅助。"""

from __future__ import annotations

import re
from typing import Any

# BSG 商人 id → slug / 英文名
TRADER_BY_ID: dict[str, tuple[str, str]] = {
    "54cb50c76803fa8b248b4571": ("prapor", "Prapor"),
    "54cb57776803fa99248b456e": ("therapist", "Therapist"),
    "579dc571d53a0658a154fbec": ("fence", "Fence"),
    "58330581ace78e27b8b10cee": ("skier", "Skier"),
    "5935c25fb3acc3127c3d8cd9": ("peacekeeper", "Peacekeeper"),
    "5a7c2eca46aef81a7ca2145d": ("mechanic", "Mechanic"),
    "5ac3b934156ae10c4430e83c": ("ragman", "Ragman"),
    "5c0647fdd443bc2504c2d371": ("jaeger", "Jaeger"),
    "638f541a29ffd1183d187f57": ("lightkeeper", "Lightkeeper"),
    "6617beeaa9cfa777ca915b7c": ("ref", "Ref"),
    "656f0f98d80a697f855d34b1": ("btr-driver", "BTR Driver"),
}

# 突袭图 id → slug / 中文名（与首页地图格对齐）。
# BSG location MongoID：Streets=TarkovStreets，Ground Zero=Sandbox / Sandbox 21+。
MAP_BY_ID: dict[str, tuple[str, str]] = {
    "55f2d3fd4bdc2d5f408b4567": ("factory", "工厂"),
    "59fc81d786f774390775787e": ("factory-night", "夜间工厂"),
    "56f40101d2720b2a4d8b45d6": ("customs", "海关"),
    "5704e3c2d2720bac5b8b4567": ("woods", "森林"),
    "5704e554d2720bac5b8b456e": ("shoreline", "海岸线"),
    "5714dbc024597771384a510d": ("interchange", "立交桥"),
    "5704e5fad2720bc05b8b4567": ("reserve", "储备站"),
    "5704e4dad2720bb55b8b4567": ("lighthouse", "灯塔"),
    "5b0fc42d86f7744a585f9105": ("the-lab", "实验室"),
    "5714dc692459777137212e12": ("streets", "塔科夫街区"),
    "653e6760052c01c1c805532f": ("ground-zero", "中心区"),
    "65b8d6f5cdde2479cb2a3125": ("ground-zero", "中心区"),
    "6733700029c367a3d40b02af": ("labyrinth", "迷宫"),
    "69af492a4819ea4ba10a69c5": ("icebreaker", "破冰船"),
    "65cc8f81a9aac3e77d0cfd3e": ("terminal", "码头"),
    "68236e8153654e8c1200798a": ("ground-zero", "中心区"),
    "6abfb97d7cf98258c40ebf11": ("end-of-the-line", "末路"),
    "6a294a5b5eb5f9a1700417b7": ("the-lab-dark", "暗室"),
}

# 首页短 id / json.tarkov.dev normalizedName / 任务 map_slug 互认
MAP_SLUG_EQUIV_GROUPS: tuple[tuple[str, ...], ...] = (
    ("streets", "streets-of-tarkov"),
    ("lab", "the-lab"),
    ("the-lab-dark", "laboratory-dark", "lab-dark"),
    ("labyrinth", "the-labyrinth"),
    ("night-factory", "factory-night"),
    ("ground-zero", "ground-zero-21", "ground-zero-tutorial"),
    ("customs", "bigmap"),
    ("end-of-the-line", "end-of-line", "eol"),
)


def _as_int(value: Any, default: int = 0) -> int:
    if value is None or value == "":
        return default
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _as_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def map_match_keys(map_slug: str) -> tuple[set[str], set[str]]:
    """选中地图 → 可匹配的 slug 集合 + 地图 id 集合。"""
    key = (map_slug or "").strip().lower()
    if not key:
        return set(), set()
    keys = {key}
    for group in MAP_SLUG_EQUIV_GROUPS:
        if key in group:
            keys.update(group)
            break
    ids = {mid for mid, (slug, _name) in MAP_BY_ID.items() if slug in keys}
    return keys, ids


def _norm_map_label(text: str) -> str:
    return re.sub(r"[\s_]+", "-", (text or "").strip().lower())


def _map_labels(keys: set[str], ids: set[str]) -> set[str]:
    labels: set[str] = set()
    for mid, (slug, name) in MAP_BY_ID.items():
        if slug not in keys and mid not in ids:
            continue
        text = _norm_map_label(name)
        if text:
            labels.add(text)
    return labels


def _map_ref_hits(
    ref: dict[str, Any] | None,
    keys: set[str],
    ids: set[str],
    labels: set[str] | None = None,
) -> bool:
    if not isinstance(ref, dict):
        return False
    slug = _norm_map_label(str(ref.get("slug") or ref.get("map_slug") or ""))
    if slug and slug in keys:
        return True
    map_id = str(ref.get("map_id") or "").strip()
    if map_id:
        return map_id in ids
    ident = str(ref.get("id") or "").strip()
    if ident and ident in ids:
        return True
    name = _norm_map_label(str(ref.get("name") or ref.get("map_name") or ""))
    if not name:
        return False
    if name in keys:
        return True
    hit_labels = labels if labels is not None else _map_labels(keys, ids)
    return name in hit_labels


def task_hits_map(detail: dict[str, Any], map_slug: str) -> bool:
    keys, ids = map_match_keys(map_slug)
    if not keys and not ids:
        return False
    if str(detail.get("map_id") or "").strip() in ids:
        return True
    if _norm_map_label(str(detail.get("map_slug") or "")) in keys:
        return True
    labels = _map_labels(keys, ids)
    name = _norm_map_label(str(detail.get("map_name") or ""))
    if name and (name in keys or name in labels):
        return True
    for obj in detail.get("objectives") or []:
        if not isinstance(obj, dict):
            continue
        for row in obj.get("maps") or []:
            if _map_ref_hits(row, keys, ids, labels):
                return True
        for zone in obj.get("zones") or []:
            if _map_ref_hits(zone, keys, ids, labels):
                return True
        for loc in obj.get("possible_locations") or []:
            if _map_ref_hits(loc, keys, ids, labels):
                return True
    return False


def _as_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes"}
    return bool(value)


def _id_of(value: Any) -> str:
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    if value is None:
        return ""
    return str(value).strip()


_GARBLED_NAME_RE = re.compile(r"^[?？�\s]+$")


def _is_garbled_name(name: str) -> bool:
    """BSG / tarkov.dev 中文 locale 缺译时常写成 ????，不能当名称。"""
    n = (name or "").strip()
    return bool(n) and _GARBLED_NAME_RE.fullmatch(n) is not None


def _locale_lookup(locale: dict[str, Any], *keys: str) -> str:
    for key in keys:
        if not key:
            continue
        val = locale.get(key)
        if val is None:
            continue
        text = str(val).strip()
        if text and not _is_garbled_name(text):
            return text
    return ""


def _is_placeholder_name(task_id: str, name: str) -> bool:
    n = (name or "").strip()
    if not n:
        return True
    if _is_garbled_name(n):
        return True
    ident = (task_id or "").strip()
    if ident and n == ident:
        return True
    if ident and ident in n and n.lower().endswith(" name"):
        return True
    return False


def trader_info(trader_id: str, raw: Any = None) -> tuple[str, str]:
    tid = (trader_id or "").strip()
    if tid in TRADER_BY_ID:
        return TRADER_BY_ID[tid]
    if isinstance(raw, dict):
        slug = str(raw.get("normalizedName") or "").strip()
        name = str(raw.get("name") or "").strip()
        if slug or name:
            return slug or tid, name or slug or tid
    return tid, tid


def map_info(map_id: str, raw: Any = None) -> tuple[str, str]:
    mid = (map_id or "").strip()
    if mid in MAP_BY_ID:
        return MAP_BY_ID[mid]
    if isinstance(raw, dict):
        slug = str(raw.get("normalizedName") or "").strip()
        name = str(raw.get("name") or "").strip()
        if slug or name:
            return slug or mid, name or slug or mid
    return mid, mid


_EXP_BONUS_RE = re.compile(r"(?i)^ExpBonus(.+)$")
_EXIT_SPLIT_RE = re.compile(r"[&,|/]+")
_EXIT_STATUS_CANON = {
    "survived": "Survived",
    "runner": "Runner",
    "runthrough": "Runner",
    "missinginaction": "MissingInAction",
    "mia": "MissingInAction",
    "killed": "Killed",
    "kia": "Killed",
    "left": "Left",
    "transit": "Transit",
}


def canonicalize_exit_status(token: str) -> str | None:
    raw = (token or "").strip()
    if not raw:
        return None
    match = _EXP_BONUS_RE.match(raw)
    if match:
        raw = match.group(1)
    key = raw.replace(" ", "").replace("_", "").replace("-", "").lower()
    return _EXIT_STATUS_CANON.get(key)


def _strip_exp_bonus(token: str) -> str:
    cur = (token or "").strip()
    while True:
        match = _EXP_BONUS_RE.match(cur)
        if not match:
            return cur
        cur = match.group(1).strip()


def _locale_phrase(locale: dict[str, Any], *keys: str) -> str:
    """词表译文。去掉句尾冒号；译文和键本身一样时当没有译文。"""
    text = _locale_lookup(locale, *keys)
    if not text:
        return ""
    stripped = text.strip().rstrip("：:").strip()
    if not stripped:
        return ""
    raw_keys = {str(key).strip() for key in keys if str(key).strip()}
    if stripped in raw_keys:
        return ""
    return stripped


def _unique_texts(values: list[str]) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in values:
        text = str(item or "").strip()
        if not text or text in seen:
            continue
        seen.add(text)
        out.append(text)
    return out


# 任务词表没有独立条目的击杀目标。官方中文包里 Boss 专名保持原文，这里不另译。
_TARGET_FALLBACK = {
    "any pmc operatives": "任意 PMC",
    "rogue": "游荡者",
    "any boss": "任意 Boss",
    "cultist priest": "邪教祭司",
    "cultist warrior": "邪教徒",
}

_BODY_PART_FALLBACK = {
    "head": "头部",
    "chest": "胸腔",
    "thorax": "胸腔",
    "stomach": "胃部",
    "leftarm": "左臂",
    "rightarm": "右臂",
    "leftleg": "左腿",
    "rightleg": "右腿",
}

_CUSTOMIZATION_TYPE_LABELS = {
    "floor": "地板",
    "wall": "墙",
    "ceiling": "天花板",
    "shootingrangemark": "靶场标记",
}


def _localize_exit_status(token: str, locale: dict[str, Any]) -> str:
    raw = (token or "").strip()
    if not raw:
        return ""
    bare = _strip_exp_bonus(raw)
    canon = canonicalize_exit_status(bare) or canonicalize_exit_status(raw)
    if canon:
        return canon
    phrase = _locale_phrase(locale, raw, bare, f"{bare} Name", f"{bare} name")
    return phrase or bare or raw


def _localize_target(token: str, locale: dict[str, Any]) -> str:
    raw = (token or "").strip()
    if not raw:
        return ""
    phrase = _locale_phrase(locale, raw, f"{raw} Name", f"{raw} name")
    if phrase:
        return phrase
    return _TARGET_FALLBACK.get(raw.lower(), raw)


def _localize_body_part(token: str, locale: dict[str, Any]) -> str:
    raw = (token or "").strip()
    if not raw:
        return ""
    phrase = _locale_phrase(locale, raw, f"{raw} Name", f"{raw} name")
    if phrase:
        return phrase
    tail = raw.rsplit("/", 1)[-1]
    if tail != raw:
        phrase = _locale_phrase(locale, tail, f"{tail} Name", f"{tail} name")
        if phrase:
            return phrase
    return _BODY_PART_FALLBACK.get(tail.lower(), raw)


_EFFECT_FALLBACK = {
    "dehydration": "脱水",
    "tremor": "震颤",
    "intoxication": "中毒",
    "chronicstaminafatigue": "疲劳",
    "pain": "疼痛",
    "fracture": "骨折",
    "contusion": "震荡",
    "lightbleeding": "轻微出血",
    "heavybleeding": "严重出血",
}


def _localize_effect(token: str, locale: dict[str, Any], extra_locale: dict[str, Any] | None = None) -> str:
    raw = (token or "").strip()
    if not raw:
        return ""
    found = _locale_phrase(locale, raw, f"{raw} Name", f"{raw} name")
    if found:
        return found
    if extra_locale:
        found = _locale_phrase(extra_locale, raw, f"{raw} Name", f"{raw} name")
        if found:
            return found
    return _EFFECT_FALLBACK.get(raw.lower(), raw)


def _localize_skill(name: str, locale: dict[str, Any]) -> str:
    raw = (name or "").strip()
    if not raw:
        return ""
    return _locale_phrase(locale, raw, f"{raw} Name", f"{raw} name") or raw


# 任务 dump 用的旧撤离点 id。地图词表里对应的是现行 name。
_EXIT_NAME_ALIASES = {
    "customs_sniper_exit": "ex_customs_pmc_flare",
}


def _locale_key_folded(locale: dict[str, Any] | None, raw: str) -> str:
    """键只差首尾空白时也能对上，例如 ' V-Ex_light'。"""
    if not locale or not raw:
        return ""
    folded = raw.strip().lower()
    for key, val in locale.items():
        if str(key).strip().lower() != folded:
            continue
        text = str(val).strip().rstrip("：:").strip()
        if text and text.strip().lower() != folded:
            return text
    return ""


def _exit_place_and_desc(token: str, locales: tuple[dict[str, Any] | None, ...]) -> tuple[str, str]:
    place = ""
    desc = ""
    for locale in locales:
        if not locale:
            continue
        if not place:
            place = _locale_phrase(locale, token, f"{token} Name", f"{token} name")
            if not place:
                place = _locale_key_folded(locale, token)
        if not desc:
            desc = _locale_phrase(locale, f"{token}_DESC")
    return place, desc


def _localize_exit_name(name: str, *locales: dict[str, Any] | None) -> str:
    """点名在任务词表；转移点去向在地图词表的 `{id}_DESC`。两边都有且不同则一起显示。"""
    raw = (name or "").strip()
    if not raw:
        return ""
    tokens = [raw]
    alias = _EXIT_NAME_ALIASES.get(raw)
    if alias and alias not in tokens:
        tokens.append(alias)
    place = ""
    desc = ""
    for token in tokens:
        got_place, got_desc = _exit_place_and_desc(token, locales)
        if got_place and not place:
            place = got_place
        if got_desc and not desc:
            desc = got_desc
    if place and desc and place != desc:
        return f"{place}（{desc}）"
    return place or desc or raw


def _localize_customization_type(value: str) -> str:
    raw = (value or "").strip()
    if not raw:
        return ""
    return _CUSTOMIZATION_TYPE_LABELS.get(raw.lower(), raw)


def _localize_health_effect(
    effect: dict[str, Any] | None,
    locale: dict[str, Any],
) -> dict[str, Any] | None:
    if not effect:
        return effect
    out = dict(effect)
    out["body_parts"] = _unique_texts([_localize_body_part(part, locale) for part in (effect.get("body_parts") or [])])
    out["effects"] = _unique_texts([_localize_effect(item, locale) for item in (effect.get("effects") or [])])
    return out


def _localize_categories(
    rows: list[dict[str, Any]],
    items_locale: dict[str, Any] | None,
) -> None:
    if not items_locale:
        return
    for ref in rows:
        ident = str(ref.get("id") or "").strip()
        if not ident:
            continue
        phrase = _locale_phrase(items_locale, f"{ident} Name", f"{ident} name", ident)
        if phrase:
            ref["name"] = phrase


def normalize_objective_exit(obj: dict[str, Any]) -> tuple[list[str], str]:
    """对齐 tarkov.dev：exitStatus 译成撤离状态；ExpBonus* 不是撤离点名。"""
    seen: list[str] = []

    def add(status: str | None) -> None:
        if status and status not in seen:
            seen.append(status)

    for raw in obj.get("exitStatus") or []:
        token = str(raw).strip()
        if not token:
            continue
        add(canonicalize_exit_status(token) or token)

    leftover: list[str] = []
    for part in _EXIT_SPLIT_RE.split(str(obj.get("exitName") or "")):
        token = part.strip()
        if not token:
            continue
        canon = canonicalize_exit_status(token)
        if canon:
            add(canon)
        else:
            leftover.append(token)
    exit_name = leftover[0] if leftover else ""
    if "ExpBonus" in exit_name:
        exit_name = ""
    return seen, exit_name
