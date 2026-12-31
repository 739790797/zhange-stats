"""逃离塔科夫 BOSS：json.tarkov.dev maps + mobs，读时用物品 raw 填配装名称/图标。"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass
from typing import Any

from sqlalchemy.orm import Session

from app.core.timeutil import now_naive
from app.core.url_safety import safe_http_url
from app.models.tarkov import TarkovMapsRaw
from app.services.tarkov import sync_lock
from app.services.tarkov.ammo import SOURCE_JSON_API
from app.services.tarkov.game_mode import (
    cache_key,
    json_api_prefix,
    parse_game_mode,
    run_for_modes,
)
from app.services.tarkov.parse_cache import ModeCache

logger = logging.getLogger(__name__)

DOWNLOAD_TIMEOUT = 180
# 目录投影变了就改这里，避免浏览器凭旧 ETag 一直 304。
CATALOG_PROJECTION_REV = "20261231-lossless-fold-v4"

CHANCE_STATUS_KNOWN = "known"
CHANCE_STATUS_MISSING = "missing"
CHANCE_STATUS_INVALID = "invalid"
CHANCE_STATUS_PARTIAL = "partial"


SLUG_ALIASES = {
    "goons": "knight",
    "the-goons": "knight",
    "cultists": "cultist-priest",
    "cultist": "cultist-priest",
    # 同一单位的分身 slug，详情页收成一条。
    "boss-bully-black-div": "black-division",
    "follower-bully-black-div": "black-division",
    "pmc-bot-black-div": "black-division",
    # 合并前单条记录用过的 normalizedName。
    "black-div": "black-division",
    "ex-usec": "ex-usec-free",
    "exusecfree": "ex-usec-free",
}

# 社区俗称只用于站内搜索，不进公开 schema / 页面。
NICKNAMES: dict[str, str] = {
    "reshala": "沙拉",
    "tagilla": "锤哥",
    "glukhar": "火车头",
    "knight": "骑士",
    "big-pipe": "大管",
    "birdeye": "鸟眼",
}

# json dump 里 vsRF / vsRFSniper / Sentry 共用 normalizedName=af，中文还可能撞名「俄军」。
# 不可再标成 BEAR/USEC：PvE 另有 pmcBEAR / pmcUSEC。
MOB_DISPLAY_NAMES: dict[str, str] = {
    "vsRF": "俄军",
    "vsRFSniper": "俄军狙击",
    # 1.1.5 灯塔游荡者改驻山地别墅，dump id 从 ExUsec 拆出 exUsecFree。
    "exUsecFree": "游荡者",
}

# json.tarkov.dev maps.bosses = 游戏 BossLocationSpawn，含具名 BOSS、精英小队、普通阵营兵。
BOSS_KIND_BOSS = "boss"
BOSS_KIND_ELITE = "elite"
BOSS_KIND_SOLDIER = "soldier"
BOSS_KIND_ORDER = {
    BOSS_KIND_BOSS: 0,
    BOSS_KIND_ELITE: 1,
    BOSS_KIND_SOLDIER: 2,
}
# 占位 normalizedName，不能当 slug。
GENERIC_MOB_NORMS = frozenset({"af"})
# BEAR / USEC / 守军 / 普通 Scav：不是具名 BOSS。
SOLDIER_MOB_IDS = frozenset(
    {
        "vsrf",
        "vsrfsniper",
        "sentry",
        "assault",
        "marksman",
        "cursedassault",
        "pmcbear",
        "pmcusec",
    }
)
SOLDIER_SLUGS = frozenset({"vs-rf", "vs-rf-sniper", "sentry", "bear", "usec"})
# 掠夺者 / 游荡者 / 邪教徒 / 猎血犬：精英小队，不是单体 BOSS。
ELITE_MOB_IDS = frozenset(
    {
        "pmcbot",
        "exusec",
        "sectantpriest",
        "sectantwarrior",
        "arenafighter",
        "arenafighterevent",
        "crazyassaultevent",
    }
)
ELITE_SLUGS = frozenset(
    {
        "raider",
        "rogue",
        "cultist-priest",
        "cultist-warrior",
        "cultist",
        "bloodhound",
    }
)

BEHAVIOR_ZH: dict[str, str] = {
    "Patrol": "巡逻",
    "Rush": "突击",
    "Stalker": "潜行",
    "Tank": "坦克",
    "Hostile and accurate": "敌对且精准",
    "Patrol and highly armored": "巡逻，重装甲",
    "Group patrol": "小队巡逻",
    "Frequent healing and stim injections": "频繁治疗与注射",
    "Sniper": "狙击",
    "Batshit insane": "完全疯了",
}

BODY_PART_ORDER = (
    "Chest",
    "Head",
    "LeftArm",
    "RightArm",
    "LeftLeg",
    "RightLeg",
    "Stomach",
)

BODY_PART_ZH: dict[str, str] = {
    "Chest": "胸腔",
    "Head": "头部",
    "LeftArm": "左臂",
    "RightArm": "右臂",
    "LeftLeg": "左腿",
    "RightLeg": "右腿",
    "Stomach": "胃部",
}

MAP_ZH: dict[str, str] = {
    "factory": "工厂",
    "night-factory": "夜间工厂",
    "customs": "海关",
    "woods": "森林",
    "shoreline": "海岸线",
    "interchange": "立交桥",
    "reserve": "储备站",
    "lighthouse": "灯塔",
    "the-lab": "实验室",
    "the-lab-dark": "暗室",
    "streets-of-tarkov": "塔科夫街区",
    "ground-zero": "中心区",
    "ground-zero-21": "中心区 21+",
    "the-labyrinth": "迷宫",
    "icebreaker": "破冰船",
    "terminal": "码头",
    "end-of-the-line": "末路",
}

# 手册分类 id 与 frontend TARKOV_HANDBOOK_ROOTS / 子类对齐；dump 无游戏槽位，按手册+types 归栏。
HB_HEADWEAR = "5b47574386f77428ca22b330"
HB_FACE = "5b47574386f77428ca22b32f"
HB_EYEWEAR = "5b47574386f77428ca22b331"
HB_HEADSET = "5b5f6f3c86f774094242ef87"
HB_ARMOR = "5b5f701386f774093f2ecf0f"
HB_RIG = "5b5f6f8786f77447ed563642"
HB_BACKPACK = "5b5f6f6c86f774093f2ecf0b"
HB_CONTAINER = "5b5f6fa186f77409407a7eb7"
HB_SECURE = "5b5f6fd286f774093f2ecf0d"
HB_ASSAULT = "5b5f78fc86f77409407a7f90"
HB_SMG = "5b5f796a86f774093f2ed3c0"
HB_SHOTGUN = "5b5f794b86f77409407a7f92"
HB_MG = "5b5f79a486f77409407a7f94"
HB_CARBINE = "5b5f78e986f77447ed5636b1"
HB_GL = "5b5f79d186f774093f2ed3c2"
HB_DMR = "5b5f791486f774093f2ed3be"
HB_BOLT = "5b5f798886f77447ed5636b5"
HB_SPECIAL_GUN = "5b5f79eb86f77447ed5636b7"
HB_PISTOL = "5b5f792486f77447ed5636b3"
HB_MELEE = "5b5f7a0886f77409407a7f96"
HB_GRENADE = "5b5f7a2386f774093f2ed3c4"
HB_AMMO = "5b47574386f77428ca22b346"
HB_AMMO_BOX = "5b47574386f77428ca22b33c"
HB_AMMO_ROUND = "5b47574386f77428ca22b33b"
HB_MEDS = "5b47574386f77428ca22b344"
HB_PROVISIONS = "5b47574386f77428ca22b340"
HB_KEYS = "5b47574386f77428ca22b342"
HB_SPECIAL = "5b47574386f77428ca22b345"

EQUIPMENT_SLOT_OTHER = "other"
EQUIPMENT_SLOT_OTHER_LABEL = "其他"


@dataclass(frozen=True)
class EquipmentSlotDef:
    key: str
    label: str
    handbook_ids: frozenset[str]
    types: frozenset[str]


EQUIPMENT_SLOTS: tuple[EquipmentSlotDef, ...] = (
    EquipmentSlotDef("headwear", "头部装备", frozenset({HB_HEADWEAR}), frozenset({"helmet"})),
    EquipmentSlotDef("face", "面部装备", frozenset({HB_FACE}), frozenset()),
    EquipmentSlotDef("eyewear", "眼部装备", frozenset({HB_EYEWEAR}), frozenset({"glasses"})),
    EquipmentSlotDef("earpiece", "耳机", frozenset({HB_HEADSET}), frozenset({"headphones"})),
    EquipmentSlotDef("armor", "身体护甲", frozenset({HB_ARMOR}), frozenset({"armor", "armorplate"})),
    EquipmentSlotDef("rig", "战术胸挂", frozenset({HB_RIG}), frozenset({"rig"})),
    EquipmentSlotDef("backpack", "背包", frozenset({HB_BACKPACK}), frozenset({"backpack"})),
    EquipmentSlotDef(
        "gun",
        "武器",
        frozenset(
            {
                HB_ASSAULT,
                HB_SMG,
                HB_SHOTGUN,
                HB_MG,
                HB_CARBINE,
                HB_GL,
                HB_DMR,
                HB_BOLT,
                HB_SPECIAL_GUN,
            }
        ),
        frozenset({"gun", "preset"}),
    ),
    EquipmentSlotDef("pistol", "手枪", frozenset({HB_PISTOL}), frozenset()),
    EquipmentSlotDef("melee", "近战武器", frozenset({HB_MELEE}), frozenset({"melee"})),
    EquipmentSlotDef("grenade", "投掷物", frozenset({HB_GRENADE}), frozenset({"grenade"})),
    EquipmentSlotDef(
        "ammo",
        "弹药",
        frozenset({HB_AMMO, HB_AMMO_BOX, HB_AMMO_ROUND}),
        frozenset({"ammo", "ammobox"}),
    ),
    EquipmentSlotDef("meds", "医疗物品", frozenset({HB_MEDS}), frozenset({"meds", "injectors"})),
    EquipmentSlotDef("provisions", "饮食", frozenset({HB_PROVISIONS}), frozenset({"provisions"})),
    EquipmentSlotDef("keys", "钥匙", frozenset({HB_KEYS}), frozenset({"keys", "key"})),
    EquipmentSlotDef("special", "特殊装备", frozenset({HB_SPECIAL}), frozenset({"specialslot"})),
    EquipmentSlotDef(
        "container",
        "容器",
        frozenset({HB_CONTAINER, HB_SECURE}),
        frozenset({"container"}),
    ),
)

EQUIPMENT_SLOT_INDEX: dict[str, int] = {slot.key: index for index, slot in enumerate(EQUIPMENT_SLOTS)}
EQUIPMENT_SLOT_INDEX[EQUIPMENT_SLOT_OTHER] = len(EQUIPMENT_SLOTS)

BOSS_STATIC: dict[str, dict[str, str]] = {
    "rogue": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Rogues",
        "behavior": "Patrol",
    },
    "raider": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/raiders",
        "behavior": "Rush",
    },
    "kaban": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/kaban",
        "behavior": "Tank",
    },
    "cultist-priest": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/cultists",
        "behavior": "Stalker",
    },
    "knight": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/knight",
        "behavior": "Rush",
    },
    "glukhar": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/glukhar",
        "behavior": "Hostile and accurate",
    },
    "killa": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/killa",
        "behavior": "Patrol and highly armored",
    },
    "reshala": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/reshala",
        "behavior": "Group patrol",
    },
    "sanitar": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/sanitar",
        "behavior": "Frequent healing and stim injections",
    },
    "shturman": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/shturman",
        "behavior": "Sniper",
    },
    "tagilla": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/tagilla",
        "behavior": "Batshit insane",
    },
    "zryachiy": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Zryachiy",
        "behavior": "Sniper",
    },
    "kollontay": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Kollontay",
        "behavior": "",
    },
    "partisan": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Partisan",
        "behavior": "",
    },
    "black-div": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Black_Division",
        "behavior": "",
    },
    "shadow-of-tagilla": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Shadow_of_Tagilla",
        "behavior": "Batshit insane",
    },
    "the-wedge": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/The_Wedge",
        "behavior": "",
    },
    "the-wedge-labs": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/The_Wedge",
        "behavior": "",
    },
    "Sentry": {
        "wiki": "https://escapefromtarkov.fandom.com/wiki/Scavs",
        "behavior": "Patrol",
    },
    "vsRF": {
        "wiki": "",
        "behavior": "",
    },
    "vsRFSniper": {
        "wiki": "",
        "behavior": "Sniper",
    },
}

# tarkov.dev zh/bosses.json（行为长文 / 简介）
BOSS_I18N: dict[str, dict[str, str]] = {
    "cultist-priest": {
        "description": "潜行的家伙。邪教徒以 3-5 人一组潜伏在阴影中，等待玩家靠近。他们会悄无声息地接近敌人，用普通刀具或祭司专用的淬毒邪教匕首进行刺杀。若遭到射击，邪教徒会使用枪支和手榴弹还击。用刀攻击玩家后，他们可能会再次跑进树林，重新隐入阴影。",
    },
    "knight": {
        "description": "“The Goons”的首领。可在多张地图中刷新。",
    },
    "glukhar": {
        "bio": "关于他过往活动的可靠信息无从考证，因为所有文件要么遗失要么被列为机密，但据未经证实的消息，他曾拥有士官军衔。他参与过战斗行动，精通战术基础，并在争夺或保卫各类领土时积极运用这些知识。他的所有队员似乎也都曾是军人。尽管如今他的帮派实质上只是一个为塔科夫资源与影响力而战的土匪团体。他与有能力从诺文斯克地区运出货品的商人有联系，这些商人会定期为他派出最后仍在运营的货运列车。",
        "description": "Glukhar 及其众多守卫极具敌意。在开阔地带与他们交战极难成功。狭窄走廊和封闭房间是更理想的选择。Glukhar 及其守卫枪法极准。他们会始终聚集行动，守卫们会跟随 Glukhar 前往任何地点。",
    },
    "kaban": {
        "bio": "他曾在塔科夫经营合法小生意，但也不惮使用犯罪手段敛财。全面撤离后他留在城内，其帮派规模日益壮大。",
        "description": "魁梧体型使他能无需架枪就持续射击各种重机枪，但同时，Kaban 无法灵活移动，因此在战斗中，他要么固守阵地，要么在点位间缓慢移动。其人拥有大量武装护卫，其中不乏前军人，为他组织起了严密防御。该 Boss 驻扎在“塔科夫街区”的汽车修理厂区域。该区域防御森严，入口处配备固定机枪和 AGS 榴弹发射器，通道布有地雷，汽车服务中心屋顶部署有狙击手。Kaban 使用定制装具携带机枪弹药箱，外衣下穿着防弹装甲，在护卫中拥有绝对权威。附近的 Scav 会协助首领防御并为 Kaban 而战。",
    },
    "killa": {
        "description": "塔科夫的终极猛男。Killa 使用轻机枪或其他自动武器压制敌人，同时在掩体间潜行接近目标发动最终突击。进攻时他以之字形移动，运用烟雾弹和破片手榴弹，用自动火力无情压制敌人。他会超出巡逻范围长距离追击目标，若被他锁定只有远遁才能摆脱。",
    },
    "kollontay": {
        "bio": "他曾是内务部军官，在执法部门服役时就以品行恶劣著称，同事有时都畏惧其行径。任职期间他常使用最爱的审讯方式——橡胶警棍，以及其他非常规手段打压不合其意者。凭借强健体魄和大胆性情，在 TerraGroup 丑闻爆发后组建帮派，开始从事自己昔日本该打击的勾当——抢劫与匪帮活动。其实在冲突前他就常为当地“商人”提供保护，例如与 Kaban 的良好关系便广为人知。",
        "description": "Kollontay 护卫数量较少，偏好固守某处，偶尔巡逻领地。若自觉占据上风，可能会切换使用警棍。他活跃在 Klimov 购物中心，以及内务部塔科夫学院周边区域。",
    },
    "partisan": {
        "bio": "其过往可靠细节寥寥，但可知曾在阿富汗服役，其激进的作战方式于此扎根。人称“游击队员”，以布设陷阱与地雷的专长恶名昭彰。他歼灭敌人的声誉常源于利用对方大意攻其不备。游击战术知识使他成为危险对手，能将任何地点——无论森林或建筑——化为致命陷阱。幸存足够久并洞悉其手法者或能赢得他的青睐，但前提是能在为时已晚前识破陷阱。",
    },
    "raider": {
        "description": "Scav 掠夺者（简称“掠夺者”）是进阶版 Scav，比普通 Scav 更具战术性与战斗力。他们配备更危险的武器与高级弹药，同时拥有更精准的枪法，常仅用数发子弹就击倒重装玩家（或直接爆头秒杀）。Scav 掠夺者以小组形式巡逻，通常可通过独特装备、语音与攻击性进行辨识。初始对所有其他 Scav（包括玩家 Scav）友善，但若无视口头警告靠近则会转为敌对。若有 Scav 激怒他们，会对全体 Scav 敌对。",
    },
    "reshala": {
        "description": "他通常试图待在战斗后方避开玩家视线，且从不穿戴护甲。玩家 Scav 需注意：若 Scav 声望等级较低，Reshala 或其守卫会无端攻击你，或因你过于接近 Reshala 而开火。其守卫有时会对低声望玩家 Scav 发出警告后再转为敌对。",
    },
    "rogue": {
        "description": "游荡者守卫着灯塔地图的污水处理厂及周边区域。主要行为是巡逻，但常会在屋顶占据防御位置并使用固定武器。他们会攻击所有进入区域的玩家，但对 Scav 和 USEC 阵营的 PMC 稍显宽容。游荡者因高生命值、激光般精准的枪法及超远射程而极度危险。受伤时，他们会跑向掩体并使用医疗物品。",
    },
    "ex-usec-free": {
        "description": "1.1.5 灯塔重做后，游荡者离开污水处理厂，改在山地别墅与岩石区活动。仍是精英小队，不是具名 Boss。",
    },
    "sanitar": {
        "bio": "前医生与科学家，曾为 TerraGroup 工作。他在实验室领导多个项目，包括开发新型精神活性物质。研究领域涵盖各种条件对人体影响至神经刺激素研发。除 TerraGroup 实验室外，他在蔚蓝海岸疗养院设有私人办公室，亦在此进行研究——尤其是在全面撤离前的最后数周。他常随医疗队前往热点地区出差，为企业工作后定期巡视非洲及其他办事处督导研发。在同事中享有毋庸置疑的权威与尊敬。",
        "description": "交战时他会与 Scav 同伴及护卫协同作战，但又常常会脱离战线治疗或注射药物。携带大量医疗物资，可能会导向持久战。",
    },
    "shturman": {
        "description": "Shturman 及其追随者会在伐木场远距离与玩家交战，偏好保持距离而不擅近距离战斗。",
    },
    "tagilla": {
        "description": "完全是个疯子，会试图用锤子砸碎你。但若你处于他无法路径找到的位置（如横梁），他会使用副武器（通常为霰弹枪）远程攻击。他在战局开始时便被会激活。此 Boss 会设置伏击、展开压制火力并在需要时实施突破。",
    },
    "zryachiy": {
        "bio": "塔科夫最神秘人物之一。其过往几乎无人知晓，仅知受过狙击训练，遥传曾多次出入中东与非洲热点地区。早在冲突爆发前，他就成为 Lightkeeper 的忠犬，积极参与建立 Lightkeeper 与所有合作者之间的联系。已知与游荡者团体及在各地绘制神秘符号的兜帽人交好。Zryachiy 沉默寡言，但共事者常能心领神会。关于其眼睛的传闻众多，有人说是先天特征，有人指认是某种增强暗视能力的眼药水导致眼球泛白的副作用。尽管外观如此，他似乎正是因卓越视力得名——这对前军用狙击手而言并不意外。",
        "description": "Lightkeeper 的邪教护卫。",
    },
}

_parsed_cache: ModeCache[list[dict[str, Any]]] = ModeCache()


class TarkovBossesError(Exception):
    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


@dataclass(frozen=True)
class BossesUpstreamBundle:
    source: str
    payload: dict[str, Any]
    note: str


def _parse_optional_float(value: Any) -> tuple[float | None, str]:
    """解析数值并区分 known / missing / invalid；拒绝 bool / NaN / Inf。"""
    if value is None:
        return None, CHANCE_STATUS_MISSING
    if isinstance(value, bool):
        return None, CHANCE_STATUS_INVALID
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None, CHANCE_STATUS_MISSING
        value = text
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None, CHANCE_STATUS_INVALID
    if not math.isfinite(parsed):
        return None, CHANCE_STATUS_INVALID
    return parsed, CHANCE_STATUS_KNOWN


def _parse_optional_int(value: Any) -> tuple[int | None, str]:
    """解析整数并区分 known / missing / invalid；拒绝 bool / NaN / Inf / 小数。"""
    if value is None:
        return None, CHANCE_STATUS_MISSING
    if isinstance(value, bool):
        return None, CHANCE_STATUS_INVALID
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None, CHANCE_STATUS_MISSING
        value = text
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None, CHANCE_STATUS_INVALID
        return int(value), CHANCE_STATUS_KNOWN
    try:
        return int(value), CHANCE_STATUS_KNOWN
    except (TypeError, ValueError):
        return None, CHANCE_STATUS_INVALID


def _parse_chance(value: Any) -> tuple[float | None, str]:
    """解析概率 [0, 1]，显式 0 保持 known，缺失或越界/非法区分开。"""
    parsed, status = _parse_optional_float(value)
    if status != CHANCE_STATUS_KNOWN or parsed is None:
        return None, status
    if parsed < 0 or parsed > 1:
        return None, CHANCE_STATUS_INVALID
    return parsed, CHANCE_STATUS_KNOWN


def _parse_count(value: Any) -> tuple[int | None, str]:
    """解析非负人数，显式 0 保持 known，缺失或负数/非法区分开。"""
    parsed, status = _parse_optional_int(value)
    if status != CHANCE_STATUS_KNOWN or parsed is None:
        return None, status
    if parsed < 0:
        return None, CHANCE_STATUS_INVALID
    return parsed, CHANCE_STATUS_KNOWN


def _chance_bucket_key(chance: float | None, status: str) -> tuple[str, int | None]:
    if status == CHANCE_STATUS_KNOWN and chance is not None:
        return (CHANCE_STATUS_KNOWN, round(float(chance) * 10000))
    return (status or CHANCE_STATUS_MISSING, None)


def _summarize_chance_entries(
    entries: list[tuple[float | None, str]],
) -> tuple[str, bool, str]:
    """汇总波次概率列表，返回 (文案, 全部已知, 状态)。"""
    if not entries:
        return "", False, CHANCE_STATUS_MISSING
    known = [float(c) for c, st in entries if st == CHANCE_STATUS_KNOWN and c is not None]
    statuses = [st or CHANCE_STATUS_MISSING for _, st in entries]
    if not known:
        if any(st == CHANCE_STATUS_INVALID for st in statuses):
            return "", False, CHANCE_STATUS_INVALID
        return "", False, CHANCE_STATUS_MISSING
    text = _spawn_percent(known)
    if len(known) == len(entries):
        return text, True, CHANCE_STATUS_KNOWN
    return text, False, CHANCE_STATUS_PARTIAL


def _as_int(value: Any, default: int | None = 0) -> int | None:
    parsed, status = _parse_optional_int(value)
    return parsed if status == CHANCE_STATUS_KNOWN else default


def _as_float(value: Any, default: float | None = None) -> float | None:
    parsed, status = _parse_optional_float(value)
    return parsed if status == CHANCE_STATUS_KNOWN else default


def _id_of(value: Any) -> str:
    if isinstance(value, dict):
        return str(value.get("id") or value.get("_id") or "").strip()
    if value is None:
        return ""
    return str(value).strip()


def _opt_coord_y(value: Any) -> float | None:
    if value is None or value == "" or isinstance(value, bool):
        return None
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return None
    return parsed if math.isfinite(parsed) else None


def map_xyz(raw: Any) -> dict[str, float | None] | None:
    """解析游戏坐标；接受 {x,y,z}、嵌套 position、或 [x,y,z]。缺失或无效 y 保留为 None。"""
    if isinstance(raw, dict):
        nested = raw.get("position")
        if isinstance(nested, dict) or isinstance(nested, (list, tuple)):
            parsed = map_xyz(nested)
            if parsed:
                return parsed
        try:
            x = float(raw.get("x"))
            z = float(raw.get("z"))
        except (TypeError, ValueError):
            return None
        if not (math.isfinite(x) and math.isfinite(z)):
            return None
        return {"x": x, "y": _opt_coord_y(raw.get("y")), "z": z}
    if isinstance(raw, (list, tuple)) and len(raw) >= 2:
        try:
            x = float(raw[0])
            if len(raw) >= 3:
                z = float(raw[2])
                if not (math.isfinite(x) and math.isfinite(z)):
                    return None
                return {"x": x, "y": _opt_coord_y(raw[1]), "z": z}
            z = float(raw[1])
            if not (math.isfinite(x) and math.isfinite(z)):
                return None
            return {"x": x, "y": None, "z": z}
        except (TypeError, ValueError):
            return None
    return None


def _slim_positions(raw: Any) -> list[dict[str, float]]:
    out: list[dict[str, float]] = []
    if isinstance(raw, list):
        for row in raw:
            point = map_xyz(row)
            if point:
                out.append(point)
        return out
    point = map_xyz(raw)
    return [point] if point else out


def _location_positions(loc: dict[str, Any]) -> list[dict[str, float]]:
    out = _slim_positions(loc.get("positions"))
    if out:
        return out
    point = map_xyz(loc)
    return [point] if point else []


def resolve_boss_slug(slug: str) -> str:
    key = (slug or "").strip().lower()
    return SLUG_ALIASES.get(key, key)


def _maps_blob(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        return {}
    blob = data.get("maps")
    return blob if isinstance(blob, dict) else {}


def _missing_lock_fields(row: Any) -> bool:
    return isinstance(row, dict) and "locks" not in row and "accessKeys" not in row


def copy_missing_map_locks(
    new_maps: dict[str, Any],
    old_maps: dict[str, Any],
) -> int:
    """只补完全省略门锁字段的地图。显式空列表清空旧值，变体不向母图取值。"""
    from app.services.tarkov.maps import resolve_map_slug

    def slug(row: dict[str, Any]) -> str:
        return resolve_map_slug(str(row.get("normalizedName") or ""))

    by_slug: dict[str, dict[str, Any] | None] = {}
    for raw in old_maps.values():
        if isinstance(raw, dict) and (name := slug(raw)):
            # ID 变化时只采用唯一匹配，不能让字典顺序决定恢复哪张图的门锁。
            by_slug[name] = raw if name not in by_slug else None

    copied = 0
    for key, raw in new_maps.items():
        if not _missing_lock_fields(raw):
            continue
        prev = old_maps.get(key)
        name = slug(raw)
        if not isinstance(prev, dict) or (name and slug(prev) and name != slug(prev)):
            prev = by_slug.get(name)
        if not isinstance(prev, dict):
            continue
        fields = {k: prev[k] for k in ("locks", "accessKeys") if isinstance(prev.get(k), list) and prev[k]}
        if fields:
            raw.update(fields)
            copied += 1
    return copied


def prepare_map_locks(db: Session, payload: dict[str, Any], note: str) -> tuple[dict[str, Any], str]:
    """全量和单栏共用一次补齐，保留下载原件，并在地图备注中区分旧门锁。"""
    from app.services.tarkov import upstream as upstream_svc

    maps = _maps_blob(payload)
    if not any(_missing_lock_fields(row) for row in maps.values()):
        return payload, note
    previous = upstream_svc.load_raw(db, "maps")
    if not previous:
        return payload, note
    rows = {key: dict(row) if isinstance(row, dict) else row for key, row in maps.items()}
    count = copy_missing_map_locks(rows, _maps_blob(previous))
    if not count:
        return payload, note
    if isinstance(payload.get("data"), dict):
        payload = {**payload, "data": {**payload["data"], "maps": rows}}
    else:
        payload = {**payload, "maps": rows}
    return payload, f"{note}{upstream_svc.MAP_LOCK_FALLBACK}{count} 张地图"


def _mobs_blob(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    data = payload.get("data") if isinstance(payload.get("data"), dict) else payload
    if not isinstance(data, dict):
        return {}
    blob = data.get("mobs")
    if isinstance(blob, dict):
        return blob
    return payload.get("mobs") if isinstance(payload.get("mobs"), dict) else {}


def _locale_lookup(locale: dict[str, Any], *keys: str) -> str:
    for key in keys:
        if not key:
            continue
        val = locale.get(key)
        if val is not None and str(val).strip():
            return str(val).strip()
    return ""


def _map_zh(raw: dict[str, Any], locale: dict[str, Any]) -> str:
    map_id = str(raw.get("id") or "").strip()
    slug = str(raw.get("normalizedName") or "").strip()
    loc = _locale_lookup(locale, f"{map_id} Name", map_id)
    if loc:
        return loc
    if slug in MAP_ZH:
        return MAP_ZH[slug]
    return str(raw.get("name") or slug or map_id)


def _mob_name(mob_id: str, raw: dict[str, Any], locale: dict[str, Any]) -> str:
    override = MOB_DISPLAY_NAMES.get(mob_id)
    if override:
        return override
    loc = _locale_lookup(locale, mob_id, f"{mob_id} Name")
    if loc and loc.lower() != mob_id.lower():
        return loc
    slug = str(raw.get("normalizedName") or "").strip()
    if slug:
        return slug.replace("-", " ").title()
    name = str(raw.get("name") or "").strip()
    return name or mob_id


def _behavior_zh(behavior: str) -> str:
    text = (behavior or "").strip()
    if not text:
        return ""
    return BEHAVIOR_ZH.get(text, text)


def _body_part_zh(part_id: str, locale_key: str, locale: dict[str, Any]) -> str:
    loc = _locale_lookup(locale, locale_key)
    if loc and not loc.startswith("QuestCondition"):
        return loc
    return BODY_PART_ZH.get(part_id, part_id)


def _slim_item_ids(raw: Any) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    if not isinstance(raw, list):
        return out
    for row in raw:
        ident = ""
        if isinstance(row, dict):
            ident = _id_of(row.get("id") or row.get("item") or row)
        else:
            ident = str(row or "").strip()
        if ident and ident not in seen:
            seen.add(ident)
            out.append(ident)
    return out


def _contains_entries(raw: Any) -> list[dict[str, Any]]:
    """兼容旧 slim（纯 id 列表）与 dump（{item, count}）。"""
    out: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for row in raw:
        ident = ""
        count = 1
        if isinstance(row, str):
            ident = row.strip()
        elif isinstance(row, dict):
            ident = _id_of(row.get("item") or row)
            count = _as_int(row.get("count") or row.get("quantity"), 1) or 1
        if not ident:
            continue
        out.append({"item": ident, "count": max(int(count), 1)})
    return out


# maps dump 把插板列为顶层 equipment，attributes.slot=Front_plate 等，没有 parentItemId。
# 挂到同一套配装里最近的 ArmorVest / TacticalVest（顺序上紧跟其后）。
ARMOR_PLATE_SLOTS = frozenset(
    {
        "front_plate",
        "back_plate",
        "left_side_plate",
        "right_side_plate",
    }
)
ARMOR_CARRIER_SLOTS = frozenset({"armorvest", "tacticalvest"})


def _normalize_equip_slot(value: Any) -> str:
    return str(value or "").strip().lower().replace(" ", "_")


def _attribute_map(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if not isinstance(raw, list):
        return {}
    out: dict[str, Any] = {}
    for row in raw:
        if not isinstance(row, dict):
            continue
        name = str(row.get("name") or row.get("key") or "").strip()
        if name and name not in out:
            out[name] = row.get("value")
    return out


def equipment_slot_name(row: dict[str, Any] | None) -> str:
    """dump attributes.slot，或已 slim 的 slot 字段。"""
    if not isinstance(row, dict):
        return ""
    direct = str(row.get("slot") or "").strip()
    if direct:
        return direct
    attrs = _attribute_map(row.get("attributes"))
    return str(attrs.get("slot") or attrs.get("slotNameId") or "").strip()


def _is_armor_plate_row(
    slot: str,
    catalog: dict[str, Any] | None,
    *,
    has_carrier: bool,
) -> bool:
    if _normalize_equip_slot(slot) in ARMOR_PLATE_SLOTS:
        return True
    if slot:
        return False
    return has_carrier and "armorplate" in _item_types(catalog)


def _is_armor_carrier_row(slot: str, catalog: dict[str, Any] | None) -> bool:
    if _normalize_equip_slot(slot) in ARMOR_CARRIER_SLOTS:
        return True
    if slot:
        return False
    types = _item_types(catalog)
    if "armorplate" in types:
        return False
    return "armor" in types or "rig" in types


def _find_equipped_item(
    buckets: dict[str, dict[str, Any]],
    item_id: str,
) -> dict[str, Any] | None:
    if not item_id:
        return None
    for bucket in buckets.values():
        hit = bucket["index"].get(item_id)
        if hit is not None:
            return hit
    return None


def _slim_equipment(raw: Any) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    if not isinstance(raw, list):
        return out
    for row in raw:
        if not isinstance(row, dict):
            continue
        item_id = _id_of(row.get("item"))
        if not item_id:
            continue
        count = _as_int(row.get("count") or row.get("quantity"), 1) or 1
        packed: dict[str, Any] = {
            "item": item_id,
            "count": max(int(count), 1),
            "contains": _contains_entries(row.get("contains") or row.get("containsItems")),
        }
        slot = equipment_slot_name(row)
        if slot:
            packed["slot"] = slot
        out.append(packed)
    return out


def mob_loot_item_ids(row: dict[str, Any] | None) -> set[str]:
    """该 mob 配装里可能掉出的物品：items 列表 + equipment 及内含。"""
    ids: set[str] = set()
    if not isinstance(row, dict):
        return ids
    for ident in _slim_item_ids(row.get("item_ids") or row.get("items")):
        ids.add(ident)
    for gear in row.get("equipment") or []:
        if not isinstance(gear, dict):
            continue
        ident = _gear_item_id(gear)
        if ident:
            ids.add(ident)
        for entry in _gear_contains(gear):
            nested = str(entry.get("item") or "").strip()
            if nested:
                ids.add(nested)
    return ids


_WEAPON_PART_PROPS = frozenset(
    {
        "itempropertiesweaponmod",
        "itempropertiesbarrel",
        "itempropertiesscope",
        "itempropertiessight",
        "itempropertiesstock",
        "itempropertieshandguard",
        "itempropertiespistolgrip",
        "itempropertiesmagazine",
    }
)


def _item_types(item: dict[str, Any] | None) -> set[str]:
    row = item if isinstance(item, dict) else {}
    return {str(t).strip().lower() for t in (row.get("types") or []) if t is not None and str(t).strip()}


def _item_props(item: dict[str, Any] | None) -> str:
    row = item if isinstance(item, dict) else {}
    return str(row.get("properties_type") or "").strip().lower()


def skip_equipment_slot_item(item: dict[str, Any] | None) -> bool:
    """枪配件/弹匣不当独立栏位；弹药挂在枪下。投掷物保留。"""
    types = _item_types(item)
    pt = _item_props(item)
    if "grenade" in types or pt == "itempropertiesgrenade":
        return False
    if "ammo" in types or "ammobox" in types or pt == "itempropertiesammo":
        return True
    if "mods" in types or pt in _WEAPON_PART_PROPS:
        return True
    return False


def is_stowed_content(item: dict[str, Any] | None) -> bool:
    """枪里塞的：弹匣 / 弹药；护甲里的插板。"""
    return contained_kind(item) in {"magazine", "ammo", "plate"}


def contained_kind(item: dict[str, Any] | None) -> str:
    types = _item_types(item)
    pt = _item_props(item)
    if pt == "itempropertiesmagazine":
        return "magazine"
    if "ammo" in types or "ammobox" in types or pt == "itempropertiesammo":
        return "ammo"
    if "armorplate" in types:
        return "plate"
    return "other"


def _armor_class(item: dict[str, Any] | None) -> int | None:
    row = item if isinstance(item, dict) else {}
    props = row.get("properties") if isinstance(row.get("properties"), dict) else {}
    value = props.get("class", props.get("armorClass", row.get("class")))
    n = _as_int(value, None)
    if n is None or n <= 0:
        return None
    return n


def _ammo_ballistics(item: dict[str, Any] | None) -> dict[str, int | None]:
    row = item if isinstance(item, dict) else {}
    props = row.get("properties") if isinstance(row.get("properties"), dict) else {}
    damage = props.get("damage", row.get("damage"))
    penetration = props.get(
        "penetrationPower",
        props.get("penetration", row.get("penetration")),
    )
    armor_damage = props.get(
        "armorDamage",
        props.get("armor_damage", row.get("armor_damage")),
    )
    return {
        "damage": _as_int(damage, None),
        "penetration": _as_int(penetration, None),
        "armor_damage": _as_int(armor_damage, None),
    }


def _gear_item_id(gear: dict[str, Any]) -> str:
    return _id_of(gear.get("item"))


def _gear_contains(gear: dict[str, Any]) -> list[dict[str, Any]]:
    return _contains_entries(gear.get("contains") or gear.get("containsItems"))


def equipment_slot_for_item(item: dict[str, Any] | None) -> tuple[str, str]:
    """按手册子类优先、其次 types，归到装备栏。"""
    row = item if isinstance(item, dict) else {}
    types = _item_types(row)
    pt = _item_props(row)
    if "armorplate" in types:
        return "armor", "身体护甲"
    if pt == "itempropertiesarmorattachment":
        return "face", "面部装备"
    if pt == "itempropertiesmelee":
        return "melee", "近战武器"
    if pt == "itempropertiesgrenade":
        return "grenade", "投掷物"
    handbook = {str(x).strip() for x in (row.get("handbook_ids") or []) if x is not None and str(x).strip()}
    for slot in EQUIPMENT_SLOTS:
        if slot.handbook_ids and handbook & slot.handbook_ids:
            return slot.key, slot.label
    for slot in EQUIPMENT_SLOTS:
        if slot.types and types & slot.types:
            return slot.key, slot.label
    return EQUIPMENT_SLOT_OTHER, EQUIPMENT_SLOT_OTHER_LABEL


def _gear_item_ref(
    items: dict[str, dict[str, Any]],
    item_id: str,
    *,
    count: int = 1,
) -> dict[str, Any]:
    row = items.get(item_id) or {}
    types = [str(t) for t in (row.get("types") or [])]
    packed: dict[str, Any] = {
        "item_id": str(row.get("id") or item_id),
        "name": str(row.get("name") or item_id),
        "short_name": str(row.get("short_name") or ""),
        "icon_link": str(row.get("icon_link") or ""),
        "types": types,
        "count": max(int(count or 1), 1),
    }
    if contained_kind(row) == "plate":
        packed["armor_class"] = _armor_class(row)
    return packed


def _contained_ref(
    items: dict[str, dict[str, Any]],
    item_id: str,
    *,
    count: int = 1,
) -> dict[str, Any]:
    packed = _gear_item_ref(items, item_id, count=count)
    catalog = items.get(item_id)
    kind = contained_kind(catalog)
    packed["kind"] = kind
    if kind == "ammo":
        packed.update(_ammo_ballistics(catalog))
    return packed


def _merge_contained(
    existing: list[dict[str, Any]],
    incoming: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    by_id: dict[str, dict[str, Any]] = {}
    order: list[dict[str, Any]] = []
    for row in existing:
        ident = str(row.get("item_id") or "")
        if not ident or ident in by_id:
            continue
        by_id[ident] = row
        order.append(row)
    for row in incoming:
        ident = str(row.get("item_id") or "")
        if not ident:
            continue
        prev = by_id.get(ident)
        if prev is None:
            by_id[ident] = row
            order.append(row)
            continue
        prev["count"] = max(int(prev.get("count") or 1), int(row.get("count") or 1))
    return order


def build_equipment_slots(
    row: dict[str, Any],
    items: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    buckets: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    last_carrier_id = ""
    for gear in row.get("equipment") or []:
        if not isinstance(gear, dict):
            continue
        item_id = _gear_item_id(gear)
        if not item_id:
            continue
        catalog = items.get(item_id)
        dump_slot = equipment_slot_name(gear)
        if _is_armor_plate_row(
            dump_slot,
            catalog,
            has_carrier=bool(last_carrier_id),
        ):
            parent = _find_equipped_item(buckets, last_carrier_id)
            if parent is not None:
                parent["contains"] = _merge_contained(
                    list(parent.get("contains") or []),
                    [
                        _contained_ref(
                            items,
                            item_id,
                            count=_as_int(gear.get("count"), 1) or 1,
                        )
                    ],
                )
                continue
        if skip_equipment_slot_item(catalog):
            continue
        slot_key, slot_label = equipment_slot_for_item(catalog)
        packed = _gear_item_ref(
            items,
            item_id,
            count=_as_int(gear.get("count"), 1) or 1,
        )
        nested: list[dict[str, Any]] = []
        for child in _gear_contains(gear):
            cid = str(child.get("item") or "").strip()
            if not cid:
                continue
            child_row = items.get(cid)
            if not is_stowed_content(child_row):
                continue
            nested.append(_contained_ref(items, cid, count=int(child.get("count") or 1)))
        packed["contains"] = _merge_contained([], nested)
        bucket = buckets.get(slot_key)
        if bucket is None:
            bucket = {"key": slot_key, "label": slot_label, "items": [], "index": {}}
            buckets[slot_key] = bucket
            order.append(slot_key)
        by_id: dict[str, dict[str, Any]] = bucket["index"]
        prev = by_id.get(item_id)
        if prev is None:
            by_id[item_id] = packed
            bucket["items"].append(packed)
        else:
            prev["count"] = max(int(prev.get("count") or 1), int(packed.get("count") or 1))
            prev["contains"] = _merge_contained(
                list(prev.get("contains") or []),
                nested,
            )
        if _is_armor_carrier_row(dump_slot, catalog):
            last_carrier_id = item_id
    order.sort(key=lambda key: EQUIPMENT_SLOT_INDEX.get(key, 999))
    out: list[dict[str, Any]] = []
    for key in order:
        bucket = buckets[key]
        items_out = [
            {
                "item_id": it.get("item_id") or "",
                "name": it.get("name") or "",
                "short_name": it.get("short_name") or "",
                "icon_link": it.get("icon_link") or "",
                "types": list(it.get("types") or []),
                "count": int(it.get("count") or 1),
                "armor_class": it.get("armor_class"),
                "contains": list(it.get("contains") or []),
            }
            for it in bucket["items"]
        ]
        out.append({"key": bucket["key"], "label": bucket["label"], "items": items_out})
    return out


def download_json_api_maps(*, lang: str = "zh") -> BossesUpstreamBundle:
    from app.services.tarkov import upstream as upstream_svc

    payload = upstream_svc.download_resource_with_locale("maps", lang=lang, timeout=180, error_cls=TarkovBossesError)
    if not _maps_blob(payload) or not _mobs_blob(payload):
        raise TarkovBossesError("json.tarkov.dev 未解析到地图 / BOSS")
    return BossesUpstreamBundle(
        source=SOURCE_JSON_API,
        payload=payload,
        note=f"json.tarkov.dev/{json_api_prefix()}/maps",
    )


def _health_parts(
    raw: list[dict[str, Any]],
    locale: dict[str, Any],
) -> tuple[int, list[dict[str, Any]]]:
    by_id: dict[str, dict[str, Any]] = {}
    for row in raw:
        part_id = str(row.get("id") or "").strip()
        if not part_id:
            continue
        by_id[part_id] = {
            "id": part_id,
            "name": _body_part_zh(part_id, str(row.get("bodyPart") or ""), locale),
            "max": int(row.get("max") or 0),
        }
    ordered: list[dict[str, Any]] = []
    seen: set[str] = set()
    for part_id in BODY_PART_ORDER:
        if part_id in by_id:
            ordered.append(by_id[part_id])
            seen.add(part_id)
    for part_id, row in by_id.items():
        if part_id not in seen:
            ordered.append(row)
    total = sum(int(p.get("max") or 0) for p in ordered)
    return total, ordered


def _kebab_id(mob_id: str) -> str:
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1-\2", mob_id)
    text = re.sub(r"([A-Z]+)([A-Z][a-z])", r"\1-\2", text)
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return text or mob_id.lower()


def _exusec_family(mob_id: str, slug: str = "") -> bool:
    ident = (mob_id or "").strip().lower()
    sl = (slug or "").strip().lower()
    return ident.startswith("exusec") or sl.startswith("exusec")


def _black_division_family(mob_id: str, slug: str = "") -> bool:
    ident = (mob_id or "").strip().lower()
    sl = (slug or "").strip().lower()
    return "blackdiv" in ident or "black-div" in sl or sl == "black-division"


def classify_boss_kind(mob_id: str, slug: str = "") -> str:
    """区分具名 BOSS、精英小队、地图 dump 里的阵营小兵。"""
    ident = (mob_id or "").strip().lower()
    sl = (slug or "").strip().lower()
    if ident in SOLDIER_MOB_IDS or sl in SOLDIER_SLUGS or ident.startswith("vsrf"):
        return BOSS_KIND_SOLDIER
    if (
        ident in ELITE_MOB_IDS
        or sl in ELITE_SLUGS
        or ident.startswith("sectant")
        or ident.startswith("arenafighter")
        or _exusec_family(mob_id, slug)
        or _black_division_family(mob_id, slug)
    ):
        return BOSS_KIND_ELITE
    return BOSS_KIND_BOSS


def _spawn_mob_ids(spawn: dict[str, Any]) -> list[str]:
    ids: list[str] = []
    mob_id = str(spawn.get("mob") or "").strip()
    if mob_id:
        ids.append(mob_id)
    for esc in spawn.get("escorts") or []:
        if not isinstance(esc, dict):
            continue
        esc_id = str(esc.get("mob") or "").strip()
        if esc_id:
            ids.append(esc_id)
    return ids


def _spawn_mobs(
    maps: dict[str, dict[str, Any]],
    mobs: dict[str, dict[str, Any]],
) -> dict[str, dict[str, Any]]:
    out: dict[str, dict[str, Any]] = {}
    for map_raw in maps.values():
        if not isinstance(map_raw, dict):
            continue
        for spawn in map_raw.get("bosses") or []:
            if not isinstance(spawn, dict):
                continue
            for mob_id in _spawn_mob_ids(spawn):
                if mob_id in out:
                    continue
                raw = mobs.get(mob_id)
                if isinstance(raw, dict):
                    out[mob_id] = raw
    return out


def _ensure_map_entry(
    row: dict[str, Any],
    *,
    map_id: str,
    map_slug: str,
    map_name: str,
    raid_duration: int = 0,
) -> dict[str, Any]:
    map_entry = next(
        (m for m in row["maps"] if m.get("id") == map_id or m.get("slug") == map_slug),
        None,
    )
    if map_entry is None:
        map_entry = {
            "id": map_id,
            "slug": map_slug,
            "name": map_name,
            "raid_duration": raid_duration,
            "spawns": [],
            "waves": [],
            "escorts": [],
        }
        row["maps"].append(map_entry)
    elif raid_duration and not map_entry.get("raid_duration"):
        map_entry["raid_duration"] = raid_duration
    map_entry.setdefault("waves", [])
    return map_entry


def assign_boss_slugs(mobs_by_id: dict[str, dict[str, Any]]) -> dict[str, str]:
    """同一 normalizedName 的多个 mob（如 af）各自保留独立 slug。"""
    bases: dict[str, str] = {}
    counts: dict[str, int] = {}
    for mob_id, raw in mobs_by_id.items():
        norm = str(raw.get("normalizedName") or "").strip()
        if not norm or norm.lower() in GENERIC_MOB_NORMS:
            base = _kebab_id(mob_id)
        else:
            base = norm
        bases[mob_id] = base
        counts[base] = counts.get(base, 0) + 1
    out: dict[str, str] = {}
    used: set[str] = set()
    for mob_id, base in bases.items():
        slug = base if counts[base] == 1 else _kebab_id(mob_id)
        candidate = slug
        n = 2
        while candidate in used:
            candidate = f"{slug}-{n}"
            n += 1
        used.add(candidate)
        out[mob_id] = candidate
    return out


def land_label(
    spawn_time: int | None,
    *,
    random: bool = False,
    trigger: str = "",
    raid_duration: int = 0,
    spawn_time_status: str | None = None,
) -> str:
    """落地文案：开局 / N分钟 / 触发 / 9999 或超局时则与战局时间无关 / 时间未知或无效。

    spawnTimeRandom 不单独成文案：社区按开局落地，不按局内随机时间。
    缺失或无效的 spawn_time 不再冒充 -1（开局）。
    """
    trig = str(trigger or "").strip()
    if spawn_time is None:
        if trig:
            return "触发后落地"
        if random:
            return "开局"
        if spawn_time_status == CHANCE_STATUS_INVALID:
            return "时间无效"
        return "时间未知"
    time = int(spawn_time)
    raid_sec = max(int(raid_duration or 0), 0) * 60
    if time >= 9999 or (raid_sec > 0 and time > raid_sec):
        return "与战局时间无关"
    if trig:
        return "触发后落地"
    if random:
        return "开局"
    if time <= -1:
        return "开局"
    if time >= 60:
        mins = int(round(time / 60))
        return f"{mins}分钟"
    return f"{time}秒"


def _resolve_location_chance(
    spawn_chance: float | None,
    loc: dict[str, Any],
    locations: list[Any],
    *,
    spawn_chance_status: str | None = None,
) -> tuple[float | None, bool, str, bool]:
    """解析地点概率，返回 (chance, known, status, inherited_from_wave)。

    - 显式 0 保持 known=True、0.0，不再回退波次概率。
    - 缺失或无效返回 None 与 missing/invalid，不伪造 0 或波次概率。
    - 地点权重 >= 0.999（100% 必选/均摊）时，沿用波次概率；波次概率未知时保持未知。
    """
    _ = locations  # 保留参数签名兼容
    loc_chance, loc_status = _parse_chance(loc.get("chance"))
    if loc_status != CHANCE_STATUS_KNOWN or loc_chance is None:
        return None, False, loc_status, False
    if loc_chance >= 0.999:
        wave_status = spawn_chance_status or (
            CHANCE_STATUS_KNOWN if spawn_chance is not None else CHANCE_STATUS_MISSING
        )
        if wave_status == CHANCE_STATUS_KNOWN and spawn_chance is not None:
            return float(spawn_chance), True, CHANCE_STATUS_KNOWN, True
        return None, False, wave_status, True
    return float(loc_chance), True, CHANCE_STATUS_KNOWN, False


def _location_chance(
    spawn_chance: float | None,
    loc: dict[str, Any],
    locations: list[Any],
    *,
    spawn_chance_status: str | None = None,
) -> float | None:
    chance, _, _, _ = _resolve_location_chance(
        spawn_chance,
        loc,
        locations,
        spawn_chance_status=spawn_chance_status,
    )
    return chance


def _escort_recipe_key(escorts: list[dict[str, Any]]) -> tuple[tuple[str, str, int | None, str, int | None], ...]:
    items: list[tuple[str, str, int | None, str, int | None]] = []
    for e in escorts:
        count_status = str(
            e.get("count_status") or (CHANCE_STATUS_KNOWN if e.get("count_known", True) else CHANCE_STATUS_MISSING)
        )
        raw_count = e.get("count_value") if "count_value" in e else e.get("count")
        count_key = int(raw_count) if count_status == CHANCE_STATUS_KNOWN and raw_count is not None else None
        chance_status = str(
            e.get("chance_status") or (CHANCE_STATUS_KNOWN if e.get("chance_known", True) else CHANCE_STATUS_MISSING)
        )
        raw_chance = e.get("chance_value") if "chance_value" in e else e.get("chance")
        chance_key = (
            round(float(raw_chance) * 10000)
            if chance_status == CHANCE_STATUS_KNOWN and raw_chance is not None
            else None
        )
        items.append((str(e.get("slug") or ""), count_status, count_key, chance_status, chance_key))
    return tuple(sorted(items))


def _escort_slug(
    mob_id: str,
    raw: dict[str, Any] | None,
    slugs: dict[str, str] | None,
) -> str:
    """随从跳转用 assign_boss_slugs 的结果，避免 af 这种占位 normalizedName。"""
    assigned = str((slugs or {}).get(mob_id) or "").strip()
    if assigned:
        return assigned
    row = raw if isinstance(raw, dict) else {}
    norm = str(row.get("normalizedName") or "").strip()
    if norm and norm.lower() not in GENERIC_MOB_NORMS:
        return norm
    return _kebab_id(mob_id) if mob_id else ""


def _pack_escort_entry(
    *,
    mob_id: str,
    slug: str,
    name: str,
    count: int | None,
    count_status: str,
    chance: float | None,
    chance_status: str,
    map_name: str = "",
    map_slug: str = "",
) -> dict[str, Any]:
    count_known = count_status == CHANCE_STATUS_KNOWN and count is not None
    chance_known = chance_status == CHANCE_STATUS_KNOWN and chance is not None
    entry: dict[str, Any] = {
        "mob_id": mob_id,
        "slug": slug,
        "name": name,
        "count": int(count) if count_known else 0,
        "count_known": count_known,
        "count_status": count_status,
        "count_value": int(count) if count_known else None,
        "chance": float(chance) if chance_known else 0.0,
        "chance_known": chance_known,
        "chance_status": chance_status,
        "chance_value": float(chance) if chance_known else None,
    }
    if map_name or map_slug:
        entry["map"] = map_name
        entry["map_slug"] = map_slug
    return entry


def _wave_escorts(
    spawn: dict[str, Any],
    mobs: dict[str, dict[str, Any]],
    locale: dict[str, Any],
    *,
    map_name: str,
    map_slug: str,
    slugs: dict[str, str] | None = None,
) -> list[dict[str, Any]]:
    escorts: list[dict[str, Any]] = []
    for esc in spawn.get("escorts") or []:
        if not isinstance(esc, dict):
            continue
        esc_mob_id = str(esc.get("mob") or "").strip()
        if not esc_mob_id:
            continue
        esc_mob = mobs.get(esc_mob_id) if isinstance(mobs.get(esc_mob_id), dict) else {}
        esc_slug = _escort_slug(esc_mob_id, esc_mob, slugs)
        esc_name = _mob_name(esc_mob_id, esc_mob, locale) if esc_mob else esc_mob_id
        raw_amounts = esc.get("amount")
        valid_amounts = [amt for amt in raw_amounts if isinstance(amt, dict)] if isinstance(raw_amounts, list) else []
        if not valid_amounts:
            escorts.append(
                _pack_escort_entry(
                    mob_id=esc_mob_id,
                    slug=esc_slug,
                    name=esc_name,
                    count=None,
                    count_status=CHANCE_STATUS_MISSING,
                    chance=None,
                    chance_status=CHANCE_STATUS_MISSING,
                    map_name=map_name,
                    map_slug=map_slug,
                )
            )
            continue
        for amt in valid_amounts:
            count, count_status = _parse_count(amt.get("count"))
            chance, chance_status = _parse_chance(amt.get("chance"))
            escorts.append(
                _pack_escort_entry(
                    mob_id=esc_mob_id,
                    slug=esc_slug,
                    name=esc_name,
                    count=count,
                    count_status=count_status,
                    chance=chance,
                    chance_status=chance_status,
                    map_name=map_name,
                    map_slug=map_slug,
                )
            )
    return escorts


def _merge_location_entry(
    target: list[dict[str, Any]],
    incoming: dict[str, Any],
) -> None:
    inc_val = incoming.get("chance_value")
    inc_status = incoming.get("chance_status") or CHANCE_STATUS_KNOWN
    inc_key = (
        str(incoming.get("map_slug") or ""),
        str(incoming.get("name") or ""),
        inc_status,
        round(float(inc_val) * 10000) if inc_status == CHANCE_STATUS_KNOWN and inc_val is not None else None,
    )
    for existing in target:
        ex_val = existing.get("chance_value")
        ex_status = existing.get("chance_status") or CHANCE_STATUS_KNOWN
        ex_key = (
            str(existing.get("map_slug") or ""),
            str(existing.get("name") or ""),
            ex_status,
            round(float(ex_val) * 10000) if ex_status == CHANCE_STATUS_KNOWN and ex_val is not None else None,
        )
        if ex_key == inc_key:
            seen_pos = {
                (
                    round(float(p["x"]), 2),
                    None if p.get("y") is None else round(float(p["y"]), 2),
                    round(float(p["z"]), 2),
                )
                for p in existing.get("positions") or []
            }
            for p in incoming.get("positions") or []:
                pkey = (
                    round(float(p["x"]), 2),
                    None if p.get("y") is None else round(float(p["y"]), 2),
                    round(float(p["z"]), 2),
                )
                if pkey not in seen_pos:
                    seen_pos.add(pkey)
                    existing.setdefault("positions", []).append(p)
            return
    target.append(incoming)


def _strip_escort_for_group(e: dict[str, Any]) -> dict[str, Any]:
    return {
        "mob_id": str(e.get("mob_id") or ""),
        "slug": str(e.get("slug") or ""),
        "name": str(e.get("name") or ""),
        "count": int(e.get("count") or 0),
        "count_known": bool(e.get("count_known", True)),
        "count_status": str(e.get("count_status") or CHANCE_STATUS_KNOWN),
        "count_value": e.get("count_value") if "count_value" in e else int(e.get("count") or 0),
        "chance": float(e.get("chance") or 0),
        "chance_known": bool(e.get("chance_known", True)),
        "chance_status": str(e.get("chance_status") or CHANCE_STATUS_KNOWN),
        "chance_value": e.get("chance_value") if "chance_value" in e else float(e.get("chance") or 0),
    }


def _build_spawn_groups(row: dict[str, Any]) -> list[dict[str, Any]]:
    buckets: dict[tuple[Any, ...], dict[str, Any]] = {}
    order: list[tuple[Any, ...]] = []
    for m in row.get("maps") or []:
        raid = int(m.get("raid_duration") or 0)
        waves = list(m.get("waves") or [])
        if not waves:
            for spawn in m.get("spawns") or []:
                spawn_chance = spawn.get("chance")
                spawn_chance_status = str(
                    spawn.get("chance_status")
                    or (CHANCE_STATUS_KNOWN if spawn_chance is not None else CHANCE_STATUS_MISSING)
                )
                waves.append(
                    {
                        "chance": spawn_chance,
                        "chance_known": spawn_chance_status == CHANCE_STATUS_KNOWN and spawn_chance is not None,
                        "chance_status": spawn_chance_status,
                        "locations": spawn.get("locations") or [],
                        "escorts": m.get("escorts") or [],
                        "escort_amounts": [],
                        "spawn_time": None,
                        "spawn_time_known": False,
                        "spawn_time_status": CHANCE_STATUS_MISSING,
                        "spawn_time_random": False,
                        "trigger": "",
                        "is_escort": bool(spawn.get("is_escort")),
                        "parent_mob_id": str(spawn.get("parent_mob_id") or ""),
                        "parent_slug": str(spawn.get("parent_slug") or ""),
                        "parent_name": str(spawn.get("parent_name") or ""),
                        "parent_wave_key": str(spawn.get("parent_wave_key") or ""),
                    }
                )
        for wave in waves:
            raw_chance = wave.get("chance")
            chance_status = str(
                wave.get("chance_status") or (CHANCE_STATUS_KNOWN if raw_chance is not None else CHANCE_STATUS_MISSING)
            )
            spawn_chance = (
                float(raw_chance) if chance_status == CHANCE_STATUS_KNOWN and raw_chance is not None else None
            )
            spawn_chance_known = spawn_chance is not None and chance_status == CHANCE_STATUS_KNOWN

            raw_time = wave.get("spawn_time")
            time_status = str(
                wave.get("spawn_time_status")
                or (CHANCE_STATUS_KNOWN if raw_time is not None else CHANCE_STATUS_MISSING)
            )
            spawn_time = int(raw_time) if time_status == CHANCE_STATUS_KNOWN and raw_time is not None else None
            spawn_time_known = spawn_time is not None and time_status == CHANCE_STATUS_KNOWN
            spawn_time_random = bool(wave.get("spawn_time_random"))
            trigger = str(wave.get("trigger") or "").strip()
            land = land_label(
                spawn_time,
                random=spawn_time_random,
                trigger=trigger,
                raid_duration=raid,
                spawn_time_status=time_status,
            )

            is_escort_wave = bool(wave.get("is_escort"))
            parent_mob_id = str(wave.get("parent_mob_id") or "")
            parent_slug = str(wave.get("parent_slug") or "")
            parent_name = str(wave.get("parent_name") or "")
            parent_wave_key = str(wave.get("parent_wave_key") or "")
            source_mob_id = str(wave.get("source_mob_id") or row.get("id") or "")
            source_mob_name = str(wave.get("source_mob_name") or row.get("name") or source_mob_id)

            escorts = [_strip_escort_for_group(e) for e in (wave.get("escorts") or []) if isinstance(e, dict)]
            escort_amounts = [
                _strip_escort_for_group(e) for e in (wave.get("escort_amounts") or []) if isinstance(e, dict)
            ]
            recipe_items = escort_amounts if is_escort_wave else escorts
            chance_key = _chance_bucket_key(spawn_chance, chance_status)
            timing_key = (
                time_status,
                spawn_time if not spawn_time_random else None,
                spawn_time_random,
                trigger,
                land,
            )
            key = (
                source_mob_id,
                is_escort_wave,
                parent_mob_id if is_escort_wave else "",
                _escort_recipe_key(recipe_items),
                chance_key,
                timing_key,
            )
            bucket = buckets.get(key)
            if bucket is None:
                chance_text = _spawn_percent([spawn_chance]) if spawn_chance_known else ""
                bucket = {
                    "maps": [],
                    "land_label": land,
                    "locations": [],
                    "escorts": escorts,
                    "escort_amounts": escort_amounts,
                    "chances": [],
                    "chance_entries": [],
                    "spawn_chance_known": spawn_chance_known,
                    "spawn_chance_status": chance_status,
                    "spawn_time": spawn_time,
                    "spawn_time_known": spawn_time_known,
                    "spawn_time_status": time_status,
                    "spawn_time_random": spawn_time_random,
                    "spawn_trigger": trigger,
                    "is_escort_wave": is_escort_wave,
                    "parent_mob_id": parent_mob_id,
                    "parent_slug": parent_slug,
                    "parent_name": parent_name,
                    "parent_wave_key": parent_wave_key,
                    "parent_spawn_chance": chance_text if is_escort_wave else "",
                    "parent_spawn_chance_known": spawn_chance_known if is_escort_wave else False,
                    "parent_spawn_chance_status": chance_status if is_escort_wave else "",
                    "source_mob_id": source_mob_id,
                    "source_mob_name": source_mob_name,
                }
                buckets[key] = bucket
                order.append(key)
            chance_text = _spawn_percent([spawn_chance]) if spawn_chance_known else ""
            map_id = str(m.get("id") or "")
            map_slug = str(m.get("slug") or "")
            existing_map = next(
                (item for item in bucket["maps"] if item.get("id") == map_id or item.get("slug") == map_slug),
                None,
            )
            if existing_map is None:
                bucket["maps"].append(
                    {
                        "id": map_id,
                        "slug": map_slug,
                        "name": str(m.get("name") or map_slug),
                        "spawn_chance": chance_text,
                        "spawn_chance_known": spawn_chance_known,
                        "spawn_chance_status": chance_status,
                        "wave_count": 1,
                    }
                )
                bucket["chances"].append(chance_text)
                bucket["chance_entries"].append((spawn_chance, chance_status))
            else:
                existing_map["wave_count"] = int(existing_map.get("wave_count") or 1) + 1
            locs = wave.get("locations") or []
            for loc in locs:
                if not isinstance(loc, dict):
                    continue
                name = str(loc.get("name") or "").strip()
                if not name:
                    continue
                resolved, loc_known, loc_status, inherited = _resolve_location_chance(
                    spawn_chance,
                    loc,
                    locs,
                    spawn_chance_status=chance_status,
                )
                _merge_location_entry(
                    bucket["locations"],
                    {
                        "map": m.get("name") or "",
                        "map_slug": map_slug,
                        "name": name,
                        "chance": float(resolved) if resolved is not None else 0.0,
                        "chance_known": loc_known,
                        "chance_status": loc_status,
                        "chance_value": resolved,
                        "chance_inherited": inherited,
                        "positions": _location_positions(loc),
                    },
                )
    groups: list[dict[str, Any]] = []
    for key in order:
        bucket = buckets[key]
        shared, shared_known, shared_status = _summarize_chance_entries(bucket["chance_entries"])
        if shared_status not in (CHANCE_STATUS_KNOWN,) or len(bucket["maps"]) == 0:
            shared_text = ""
        else:
            chances = [c for c in bucket["chances"] if c]
            shared_text = (
                chances[0]
                if chances and len(chances) == len(bucket["maps"]) and all(c == chances[0] for c in chances)
                else ""
            )
        loc_keys = {
            (
                str(loc.get("chance_status") or CHANCE_STATUS_KNOWN),
                round(float(loc["chance_value"]) * 1000)
                if loc.get("chance_known") and loc.get("chance_value") is not None
                else None,
            )
            for loc in bucket["locations"]
        }
        has_unknown_loc = any(not loc.get("chance_known", True) for loc in bucket["locations"])
        groups.append(
            {
                "maps": bucket["maps"],
                "shared_spawn_chance": shared_text,
                "spawn_chance_known": bucket["spawn_chance_known"] and shared_known,
                "spawn_chance_status": bucket["spawn_chance_status"],
                "land_label": bucket["land_label"],
                "spawn_time": bucket["spawn_time"],
                "spawn_time_known": bucket["spawn_time_known"],
                "spawn_time_status": bucket["spawn_time_status"],
                "spawn_time_random": bucket["spawn_time_random"],
                "spawn_trigger": bucket["spawn_trigger"],
                "locations": bucket["locations"],
                "escorts": bucket["escorts"],
                "escort_amounts": bucket["escort_amounts"],
                "is_escort_wave": bucket["is_escort_wave"],
                "parent_mob_id": bucket["parent_mob_id"],
                "parent_slug": bucket["parent_slug"],
                "parent_name": bucket["parent_name"],
                "parent_wave_key": bucket["parent_wave_key"],
                "parent_spawn_chance": bucket["parent_spawn_chance"],
                "parent_spawn_chance_known": bucket["parent_spawn_chance_known"],
                "parent_spawn_chance_status": bucket["parent_spawn_chance_status"],
                "source_mob_id": bucket["source_mob_id"],
                "source_mob_name": bucket["source_mob_name"],
                "show_location_chance": len(loc_keys) > 1 or has_unknown_loc,
            }
        )
    return groups


def _format_spawn_summary_label(text: str, status: str) -> str:
    if status == CHANCE_STATUS_KNOWN:
        return text
    if status == CHANCE_STATUS_PARTIAL:
        return f"{text}·含未知" if text else "部分未知"
    if status == CHANCE_STATUS_INVALID:
        return "无效"
    return "未知"


def _finish_boss_row(row: dict[str, Any]) -> dict[str, Any]:
    spawn_bits: list[str] = []
    map_names: list[str] = []
    escorts: list[dict[str, Any]] = []
    locations: list[dict[str, Any]] = []
    all_chance_entries: list[tuple[float | None, str]] = []
    for m in row["maps"]:
        map_name = str(m.get("name") or m.get("slug") or "")
        map_names.append(map_name)
        spawns = list(m.get("spawns") or [])
        chance_entries = [
            (
                float(s["chance"])
                if s.get("chance_status") == CHANCE_STATUS_KNOWN and s.get("chance") is not None
                else None,
                str(
                    s.get("chance_status")
                    or (CHANCE_STATUS_KNOWN if s.get("chance") is not None else CHANCE_STATUS_MISSING)
                ),
            )
            for s in spawns
        ]
        all_chance_entries.extend(chance_entries)
        pct, _, status = _summarize_chance_entries(chance_entries)
        label = _format_spawn_summary_label(pct, status)
        if label:
            escort_only = bool(spawns) and all(bool(s.get("is_escort")) for s in spawns)
            prefix = "随父波次 " if escort_only else ""
            spawn_bits.append(f"{prefix}{label}（{map_name}）")
        escorts.extend(m.get("escorts") or [])
        for spawn in spawns:
            raw_chance = spawn.get("chance")
            spawn_chance_status = str(
                spawn.get("chance_status") or (CHANCE_STATUS_KNOWN if raw_chance is not None else CHANCE_STATUS_MISSING)
            )
            spawn_chance = (
                float(raw_chance) if spawn_chance_status == CHANCE_STATUS_KNOWN and raw_chance is not None else None
            )
            locs = spawn.get("locations") or []
            for loc in locs:
                if not isinstance(loc, dict):
                    continue
                name = str(loc.get("name") or "").strip()
                if not name:
                    continue
                resolved, loc_known, loc_status, inherited = _resolve_location_chance(
                    spawn_chance,
                    loc,
                    locs,
                    spawn_chance_status=spawn_chance_status,
                )
                locations.append(
                    {
                        "map": m.get("name"),
                        "map_slug": m.get("slug"),
                        "name": name,
                        "chance": float(resolved) if resolved is not None else 0.0,
                        "chance_known": loc_known,
                        "chance_status": loc_status,
                        "chance_value": resolved,
                        "chance_inherited": inherited,
                        "positions": _location_positions(loc),
                    }
                )
    row["maps_label"] = "、".join([n for n in map_names if n])
    row["spawn_label"] = "，".join(spawn_bits)
    row["escorts"] = escorts
    row["spawn_locations"] = locations
    row["spawn_groups"] = _build_spawn_groups(row)
    return row


def _spawn_percent(chances: list[float | None]) -> str:
    known = [float(c) for c in chances if c is not None]
    if not known:
        return ""
    lo = min(known)
    hi = max(known)
    lo_p = round(lo * 100)
    hi_p = round(hi * 100)
    if lo_p == hi_p:
        return f"{hi_p}%"
    return f"{lo_p}–{hi_p}%"


def _project_mob(
    mob_id: str,
    raw: dict[str, Any],
    locale: dict[str, Any],
    *,
    slug: str,
) -> dict[str, Any]:
    norm = str(raw.get("normalizedName") or "").strip()
    static = BOSS_STATIC.get(slug) or BOSS_STATIC.get(norm) or BOSS_STATIC.get(mob_id) or {}
    i18n = BOSS_I18N.get(slug) or BOSS_I18N.get(norm) or BOSS_I18N.get(mob_id.lower()) or {}
    if _exusec_family(mob_id, slug):
        static = static or BOSS_STATIC.get("rogue") or {}
        i18n = i18n or BOSS_I18N.get("rogue") or {}
    behavior = str(static.get("behavior") or "").strip()
    wiki = str(static.get("wiki") or "").strip()
    if not wiki and slug:
        wiki = f"https://escapefromtarkov.fandom.com/wiki/{slug}"
    total_hp, parts = _health_parts(
        raw.get("health") if isinstance(raw.get("health"), list) else [],
        locale,
    )
    return {
        "id": str(raw.get("id") or mob_id),
        "slug": slug,
        "kind": classify_boss_kind(str(raw.get("id") or mob_id), slug),
        "normalized_name": norm,
        "name": _mob_name(str(raw.get("id") or mob_id), raw, locale),
        "behavior": behavior,
        "behavior_zh": _behavior_zh(behavior),
        "description": str(i18n.get("description") or "").strip(),
        "bio": str(i18n.get("bio") or "").strip(),
        "wiki_link": safe_http_url(wiki),
        "portrait_link": str(raw.get("imagePortraitLink") or ""),
        "poster_link": str(raw.get("imagePosterLink") or ""),
        "health_total": total_hp,
        "health": parts,
        "maps": [],
        "item_ids": list(raw.get("items") or []),
        "equipment": _slim_equipment(raw.get("equipment")),
        "parent_ids": [],
        "folded_mobs": [],
    }


# 显式产品约定（无损聚合）：
# 列表页将同阵营同名的上游分身（黑色军团 4 个子 mob、游荡者 2 个子 mob）收拢为单一百科入口，
# 同时严格无损保留每个上游原始 mob ID（folded_mobs）、逐波次来源标识（source_mob_id）、
# 全部子单位的装备并集与有效生命值兜底（如 exUsecFree 上游 HP=0 时沿用 ExUsec 775 HP）。
_FOLD_GROUPS: tuple[tuple[str, tuple[str, ...], str], ...] = (
    ("blackDivision", ("bossBullyBlackDiv", "followerBullyBlackDiv", "pmcBotBlackDiv"), "black-division"),
    ("exUsecFree", ("ExUsec",), "ex-usec-free"),
)


def _folded_mob_snapshot(member: dict[str, Any]) -> dict[str, Any]:
    waves = [w for m in (member.get("maps") or []) for w in (m.get("waves") or [])]
    eq_ids = {_gear_item_id(g) for g in (member.get("equipment") or []) if isinstance(g, dict) and _gear_item_id(g)}
    return {
        "id": str(member.get("id") or ""),
        "slug": str(member.get("slug") or ""),
        "name": str(member.get("name") or member.get("id") or ""),
        "health_total": int(member.get("health_total") or 0),
        "maps_label": str(member.get("maps_label") or ""),
        "spawn_label": str(member.get("spawn_label") or ""),
        "equipment_count": len(eq_ids),
        "item_count": len(_slim_item_ids(member.get("item_ids"))),
        "is_escort_only": bool(waves) and all(bool(w.get("is_escort")) for w in waves),
    }


def _absorb_boss_maps(primary: dict[str, Any], extra: dict[str, Any]) -> None:
    by_key = {str(row.get("slug") or row.get("id") or ""): row for row in primary.get("maps") or []}
    for incoming in extra.get("maps") or []:
        if not isinstance(incoming, dict):
            continue
        key = str(incoming.get("slug") or incoming.get("id") or "")
        host = by_key.get(key)
        if host is None:
            primary.setdefault("maps", []).append(incoming)
            if key:
                by_key[key] = incoming
            continue
        host.setdefault("waves", []).extend(incoming.get("waves") or [])
        host.setdefault("spawns", []).extend(incoming.get("spawns") or [])
        host.setdefault("escorts", []).extend(incoming.get("escorts") or [])


def _merge_folded_gear_and_health(primary: dict[str, Any], extra: dict[str, Any]) -> None:
    """无损合并被聚合子单位的装备池、掉落物品与缺失生命值（不丢弃任一子单位的独有装备）。"""
    extra_gear = [g for g in (extra.get("equipment") or []) if isinstance(g, dict)]
    if extra_gear:
        primary.setdefault("equipment", []).extend(extra_gear)
    seen = {str(item) for item in primary.get("item_ids") or []}
    merged = list(primary.get("item_ids") or [])
    for item in extra.get("item_ids") or []:
        key = str(item)
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
    primary["item_ids"] = merged
    if int(primary.get("health_total") or 0) <= 0 and int(extra.get("health_total") or 0) > 0:
        primary["health_total"] = int(extra["health_total"])
        primary["health"] = list(extra.get("health") or [])
    for field in ("portrait_link", "poster_link", "description", "bio", "wiki_link"):
        if not str(primary.get(field) or "").strip() and str(extra.get(field) or "").strip():
            primary[field] = extra[field]


def collapse_folded_bosses(rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """同名分身无损聚合成一条：保留每个上游原始 mob ID（folded_mobs）与各自独立刷法（source_mob_id）。"""
    by_id = {str(row.get("id") or ""): row for row in rows}
    drop: set[str] = set()
    touched: set[str] = set()
    folded_slug_map: dict[str, tuple[str, str]] = {}
    for canonical_id, member_ids, slug in _FOLD_GROUPS:
        present = [by_id[item] for item in (canonical_id, *member_ids) if item in by_id]
        if len(present) < 2:
            continue
        primary = by_id.get(canonical_id) or present[0]
        ordered = [primary, *(member for member in present if member is not primary)]
        primary["folded_mobs"] = [_folded_mob_snapshot(member) for member in ordered]
        primary_name = str(primary.get("name") or "")
        folded_slug_map[str(primary.get("id") or "")] = (slug, primary_name)
        for extra in present:
            if extra is primary:
                continue
            _absorb_boss_maps(primary, extra)
            _merge_folded_gear_and_health(primary, extra)
            extra_id = str(extra.get("id") or "")
            drop.add(extra_id)
            folded_slug_map[extra_id] = (slug, primary_name)
            for parent_id in extra.get("parent_ids") or []:
                if (
                    parent_id
                    and parent_id != primary.get("id")
                    and parent_id not in primary.setdefault("parent_ids", [])
                ):
                    primary["parent_ids"].append(parent_id)
        primary["slug"] = slug
        touched.add(str(primary.get("id") or ""))
    kept: list[dict[str, Any]] = []
    for row in rows:
        ident = str(row.get("id") or "")
        if ident in drop:
            continue
        row["parent_ids"] = [parent for parent in (row.get("parent_ids") or []) if parent and parent != ident]
        # 若护卫的父级 mob 被折叠，同步把可跳转的 parent_slug 更新为合并后的 slug，保留原始 parent_mob_id 供追溯。
        for m in row.get("maps") or []:
            for wave in m.get("waves") or []:
                if not wave.get("is_escort"):
                    continue
                pmob = str(wave.get("parent_mob_id") or "")
                mapped = folded_slug_map.get(pmob)
                if mapped:
                    new_slug, new_name = mapped
                    if wave.get("parent_slug") != new_slug:
                        wave["parent_slug"] = new_slug
                        touched.add(ident)
                    if not wave.get("parent_name") and new_name:
                        wave["parent_name"] = new_name
                        touched.add(ident)
        if ident in touched:
            _finish_boss_row(row)
        kept.append(row)
    return kept


def parse_boss_rows(payload: dict[str, Any]) -> list[dict[str, Any]]:
    maps = _maps_blob(payload)
    mobs = _mobs_blob(payload)
    locale = payload.get("locale") if isinstance(payload.get("locale"), dict) else {}

    spawn_mobs = _spawn_mobs(maps, mobs)
    slugs = assign_boss_slugs(spawn_mobs)
    by_id: dict[str, dict[str, Any]] = {
        mob_id: _project_mob(mob_id, raw, locale, slug=slugs[mob_id]) for mob_id, raw in spawn_mobs.items()
    }

    for map_raw in maps.values():
        if not isinstance(map_raw, dict):
            continue
        map_slug = str(map_raw.get("normalizedName") or "").strip()
        map_name = _map_zh(map_raw, locale)
        map_id = str(map_raw.get("id") or "").strip()
        raid_duration = _as_int(map_raw.get("raidDuration"), 0) or 0
        for wave_idx, spawn in enumerate(map_raw.get("bosses") or []):
            if not isinstance(spawn, dict):
                continue
            mob_id = str(spawn.get("mob") or "").strip()
            row = by_id.get(mob_id)
            if row is None:
                continue
            map_entry = _ensure_map_entry(
                row,
                map_id=map_id,
                map_slug=map_slug,
                map_name=map_name,
                raid_duration=int(raid_duration),
            )
            spawn_chance, spawn_chance_status = _parse_chance(spawn.get("spawnChance"))
            spawn_chance_known = spawn_chance_status == CHANCE_STATUS_KNOWN and spawn_chance is not None
            escorts = _wave_escorts(
                spawn,
                mobs,
                locale,
                map_name=map_name,
                map_slug=map_slug,
                slugs=slugs,
            )
            locations = spawn.get("spawnLocations") or []
            spawn_time, spawn_time_status = _parse_optional_int(spawn.get("spawnTime"))
            spawn_time_known = spawn_time_status == CHANCE_STATUS_KNOWN and spawn_time is not None
            spawn_time_random = bool(spawn.get("spawnTimeRandom"))
            trigger = str(spawn.get("spawnTrigger") or "").strip()
            wave_key = f"{map_slug or map_id}:{mob_id}:{wave_idx}"
            map_entry["spawns"].append(
                {
                    "chance": spawn_chance,
                    "chance_known": spawn_chance_known,
                    "chance_status": spawn_chance_status,
                    "locations": locations,
                    "is_escort": False,
                }
            )
            map_entry["waves"].append(
                {
                    "wave_key": wave_key,
                    "source_mob_id": mob_id,
                    "source_mob_name": str(row.get("name") or mob_id),
                    "chance": spawn_chance,
                    "chance_known": spawn_chance_known,
                    "chance_status": spawn_chance_status,
                    "locations": locations,
                    "escorts": escorts,
                    "escort_amounts": [],
                    "spawn_time": spawn_time,
                    "spawn_time_known": spawn_time_known,
                    "spawn_time_status": spawn_time_status,
                    "spawn_time_random": spawn_time_random,
                    "trigger": trigger,
                    "is_escort": False,
                }
            )
            if not map_entry["escorts"]:
                map_entry["escorts"] = escorts

            grouped_escorts: dict[str, list[dict[str, Any]]] = {}
            for esc_entry in escorts:
                emob = str(esc_entry.get("mob_id") or "").strip()
                if not emob or emob == mob_id:
                    continue
                grouped_escorts.setdefault(emob, []).append(esc_entry)

            for esc_mob_id, esc_entries in grouped_escorts.items():
                esc_row = by_id.get(esc_mob_id)
                if esc_row is None:
                    continue
                parents = esc_row.setdefault("parent_ids", [])
                if mob_id and mob_id not in parents:
                    parents.append(mob_id)
                esc_map = _ensure_map_entry(
                    esc_row,
                    map_id=map_id,
                    map_slug=map_slug,
                    map_name=map_name,
                    raid_duration=int(raid_duration),
                )
                parent_slug = slugs.get(mob_id, "")
                parent_name = str(row.get("name") or mob_id)
                esc_map["spawns"].append(
                    {
                        "chance": spawn_chance,
                        "chance_known": spawn_chance_known,
                        "chance_status": spawn_chance_status,
                        "locations": locations,
                        "is_escort": True,
                        "parent_mob_id": mob_id,
                        "parent_slug": parent_slug,
                        "parent_name": parent_name,
                        "parent_wave_key": wave_key,
                    }
                )
                esc_map["waves"].append(
                    {
                        "wave_key": f"{wave_key}:escort:{esc_mob_id}",
                        "source_mob_id": esc_mob_id,
                        "source_mob_name": str(esc_row.get("name") or esc_mob_id),
                        "chance": spawn_chance,
                        "chance_known": spawn_chance_known,
                        "chance_status": spawn_chance_status,
                        "locations": locations,
                        "escorts": [],
                        "escort_amounts": [_strip_escort_for_group(e) for e in esc_entries],
                        "spawn_time": spawn_time,
                        "spawn_time_known": spawn_time_known,
                        "spawn_time_status": spawn_time_status,
                        "spawn_time_random": spawn_time_random,
                        "trigger": trigger,
                        "is_escort": True,
                        "parent_mob_id": mob_id,
                        "parent_slug": parent_slug,
                        "parent_name": parent_name,
                        "parent_wave_key": wave_key,
                    }
                )

    rows: list[dict[str, Any]] = []
    for row in by_id.values():
        if not row["maps"]:
            continue
        rows.append(_finish_boss_row(row))
    rows = collapse_folded_bosses(rows)
    rows.sort(
        key=lambda r: (
            BOSS_KIND_ORDER.get(str(r.get("kind") or ""), 9),
            str(r.get("name") or "").lower(),
        )
    )
    return rows


def _lookup_items(db: Session, item_ids: set[str]) -> dict[str, dict[str, Any]]:
    """BOSS 配装的物品名 / 图标；与藏身处侧共用 catalog.lookup_item_rows。"""
    from app.services.tarkov import catalog as catalog_svc

    return catalog_svc.lookup_item_rows(db, item_ids)


def get_maps_raw(db: Session) -> TarkovMapsRaw | None:
    from app.services.tarkov import upstream as upstream_svc

    return upstream_svc.load_raw_row(db, "maps")


def persist_maps_bundle(db: Session, bundle: BossesUpstreamBundle) -> dict[str, Any]:
    from app.services.tarkov import upstream as upstream_svc

    rows = parse_boss_rows(bundle.payload)
    if not rows:
        raise TarkovBossesError("未解析到 BOSS 数据")
    now = now_naive()
    store = {k: v for k, v in bundle.payload.items() if k != "locale"}
    if isinstance(store.get("maps"), dict):
        store = {
            "data": {
                "maps": store["maps"],
                "mobs": store.get("mobs") or {},
            }
        }
    store, note = prepare_map_locks(db, store, bundle.note)
    upstream_svc.persist_raw(
        db,
        "maps",
        store,
        source=bundle.source,
        note=note,
        commit=False,
    )
    upstream_svc.persist_locale_if_present(
        db,
        "maps",
        bundle.payload,
        source=bundle.source,
        note=bundle.note,
    )
    db.commit()
    _parsed_cache.clear()

    from app.services.tarkov.maps import clear_maps_caches

    clear_maps_caches()
    return {
        "boss_count": len(rows),
        "source": bundle.source,
        "synced_at": now.isoformat() if now else None,
        "note": note,
    }


def _sync_current_mode(db: Session) -> dict[str, Any]:
    logger.info("syncing tarkov bosses from upstream (%s)", parse_game_mode())
    return persist_maps_bundle(db, download_json_api_maps(lang="zh"))


def sync_from_upstream(db: Session, *, game_mode: str | None = None) -> dict[str, Any]:
    return run_for_modes(
        lambda: _sync_current_mode(db),
        game_mode=game_mode,
        error_cls=TarkovBossesError,
        label="BOSS",
    )


def _load_payload(db: Session) -> tuple[str, dict[str, Any], str | None, str | None]:
    from app.services.tarkov import upstream as upstream_svc

    return upstream_svc.load_main_payload(
        db,
        "maps",
        error_cls=TarkovBossesError,
        missing="无地图 raw",
        invalid="地图 raw_json 无效",
    )


def load_parsed_bosses(db: Session) -> tuple[str, list[dict[str, Any]], str | None, str | None]:
    """地图和中文表头均未变时复用进程缓存，不再读取两份 raw 正文。"""
    from app.services.tarkov import upstream as upstream_svc

    row = get_maps_raw(db)
    locale_at = upstream_svc.locale_synced(db, "maps")
    if row is not None:
        source, synced, note = upstream_svc.raw_row_header(row)
        hit = _parsed_cache.get(cache_key(synced or "", locale_at))
        if hit is not None:
            return source or "", hit, synced, note
    source, payload, synced_at, note = _load_payload(db)
    rows = parse_boss_rows(payload)
    _parsed_cache.put(cache_key(synced_at or "", locale_at), rows)
    return source, rows, synced_at, note


def ensure_maps(db: Session) -> None:
    sync_lock.fill_once(
        db,
        lambda: get_maps_raw(db) is None,
        lambda: sync_from_upstream(db, game_mode=parse_game_mode()),
    )


def _map_detail_summary(m: dict[str, Any]) -> dict[str, Any]:
    spawns = list(m.get("spawns") or [])
    entries = [
        (
            float(s["chance"])
            if s.get("chance_status") == CHANCE_STATUS_KNOWN and s.get("chance") is not None
            else None,
            str(
                s.get("chance_status")
                or (CHANCE_STATUS_KNOWN if s.get("chance") is not None else CHANCE_STATUS_MISSING)
            ),
        )
        for s in spawns
    ]
    pct, known, status = _summarize_chance_entries(entries)
    return {
        "id": m.get("id") or "",
        "slug": m.get("slug") or "",
        "name": m.get("name") or "",
        "spawn_chance": pct,
        "spawn_chance_known": known,
        "spawn_chance_status": status,
        "wave_count": len(m.get("waves") or spawns),
    }


def _public_summary(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row.get("id") or "",
        "slug": row.get("slug") or "",
        "name": row.get("name") or "",
        "kind": row.get("kind") or BOSS_KIND_BOSS,
        "behavior": row.get("behavior") or "",
        "behavior_zh": row.get("behavior_zh") or "",
        "maps_label": row.get("maps_label") or "",
        "spawn_label": row.get("spawn_label") or "",
        "health_total": int(row.get("health_total") or 0),
        "portrait_link": row.get("portrait_link") or "",
        "poster_link": row.get("poster_link") or "",
        "wiki_link": safe_http_url(row.get("wiki_link")),
        "parent_ids": list(row.get("parent_ids") or []),
        "folded_mobs": list(row.get("folded_mobs") or []),
        "spawn_groups": list(row.get("spawn_groups") or []),
    }


def list_bosses(db: Session, *, ensure: bool = True) -> dict[str, Any]:
    if ensure:
        ensure_maps(db)
    source, rows, synced_at, note = load_parsed_bosses(db)
    return {
        "items": [_public_summary(r) for r in rows],
        "boss_count": len(rows),
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }


def _find_boss_row(rows: list[dict[str, Any]], slug: str) -> dict[str, Any] | None:
    raw = (slug or "").strip().lower()
    if not raw:
        return None
    keys = [raw]
    aliased = SLUG_ALIASES.get(raw)
    if aliased and aliased not in keys:
        keys.append(aliased)

    def _by_slug(key: str) -> dict[str, Any] | None:
        for row in rows:
            if str(row.get("slug") or "") == key:
                return row
        return None

    for key in keys:
        hit = _by_slug(key)
        if hit is not None:
            return hit
    for key in keys:
        for row in rows:
            if str(row.get("id") or "").lower() == key:
                return row
    for key in keys:
        hits = [r for r in rows if str(r.get("normalized_name") or "") == key]
        if len(hits) == 1:
            return hits[0]
    return None


def get_boss_detail(db: Session, slug: str) -> dict[str, Any]:
    slug = (slug or "").strip()
    if not slug:
        raise TarkovBossesError("BOSS slug 无效")
    ensure_maps(db)
    source, rows, synced_at, note = load_parsed_bosses(db)
    row = _find_boss_row(rows, slug)
    if row is None:
        raise TarkovBossesError(f"未找到 BOSS: {slug}")
    needed: set[str] = set()
    for gear in row.get("equipment") or []:
        if not isinstance(gear, dict):
            continue
        ident = _gear_item_id(gear)
        if ident:
            needed.add(ident)
        for entry in _gear_contains(gear):
            cid = str(entry.get("item") or "")
            if cid:
                needed.add(cid)
    items = _lookup_items(db, needed)
    equipment_slots = build_equipment_slots(row, items)
    return {
        **_public_summary(row),
        "description": row.get("description") or "",
        "bio": row.get("bio") or "",
        "health": row.get("health") or [],
        "maps": [_map_detail_summary(m) for m in row.get("maps") or []],
        "spawn_locations": row.get("spawn_locations") or [],
        "escorts": row.get("escorts") or [],
        "equipment_slots": equipment_slots,
        "source": source,
        "synced_at": synced_at,
        "note": note,
    }
