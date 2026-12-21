"""定时任务目录与平台映射。"""

from __future__ import annotations

from typing import Any

from app.services.job_run_progress import SYNC_JOB_CATEGORIES

JOB_CATALOG: list[dict[str, Any]] = [
    {
        "id": "steam_presence",
        "name": "Steam 在线状态轮询",
        "description": "轮询圈子成员 Steam 在线状态与游玩记录",
        "kind": "interval",
        "platform": "steam",
    },
    {
        "id": "skland_checkin",
        "name": "森空岛每日签到",
        "description": "按用户自设时间巡检签到",
        "kind": "user_schedule",
        "platform": "skland",
    },
    {
        "id": "arknights_stronghold_sync",
        "sync_category": SYNC_JOB_CATEGORIES["arknights_stronghold_sync"],
        "name": "卫戍协议战绩同步",
        "description": "按角色增量保存森空岛卫戍战绩并更新版本资源",
        "kind": "interval",
        "platform": "skland",
    },
    {
        "id": "arknights_gacha_sync",
        "name": "寻访记录同步",
        "description": "为已加入本站的明日方舟角色分页归档官网寻访记录",
        "kind": "interval",
        "platform": "arknights_gacha",
    },
    {
        "id": "arknights_box_sync",
        "sync_category": SYNC_JOB_CATEGORIES["arknights_box_sync"],
        "name": "干员练度更新",
        "description": "按绑定用户同步森空岛干员练度快照（技能 / 模组等）",
        "kind": "cron",
        "platform": "arknights_box",
    },
    {
        "id": "arknights_release_sync",
        "sync_category": SYNC_JOB_CATEGORIES["arknights_release_sync"],
        "name": "干员上线时间同步",
        "description": "从 PRTS Wiki 同步干员上线、客户端版本时间线、预告主题、首发寻访途径与主要获取方式；校验失败保留旧资料",
        "kind": "cron",
        "platform": "arknights_release",
    },
    {
        "id": "game_schedule_arknights_sync",
        "sync_category": SYNC_JOB_CATEGORIES["game_schedule_arknights_sync"],
        "name": "活动日历更新",
        "description": "从 game-schedule 同步明日方舟活动日历并落库",
        "kind": "cron",
        "platform": "arknights_schedule",
    },
    {
        "id": "game_schedule_endfield_sync",
        "sync_category": SYNC_JOB_CATEGORIES["game_schedule_endfield_sync"],
        "name": "活动日历更新",
        "description": "从 game-schedule 同步终末地活动日历并落库",
        "kind": "cron",
        "platform": "endfield_schedule",
    },
    {
        "id": "tarkov_full_sync",
        "sync_category": SYNC_JOB_CATEGORIES["tarkov_full_sync"],
        "name": "攻略数据全量更新",
        "description": "回源 json.tarkov.dev 全文件，并从本地 tarkov-data-overlay 克隆读 overlay，整站落本地库后再投影现有栏目",
        "kind": "cron",
        "platform": "tarkov_full",
    },
    {
        "id": "endfield_repo_sync",
        "sync_category": SYNC_JOB_CATEGORIES["endfield_repo_sync"],
        "name": "外部仓库更新",
        "description": "同步 rmxlinux/EndfieldData 到 data/repos/endfield-data",
        "kind": "cron",
        "platform": "endfield_repo",
    },
    {
        "id": "arknights_repo_sync",
        "sync_category": SYNC_JOB_CATEGORIES["arknights_repo_sync"],
        "name": "游戏数据同步",
        "description": "同步 ArknightsGameData 国服游戏表并校验干员图鉴",
        "kind": "interval",
        "platform": "arknights_repo",
    },
    {
        "id": "arknights_assets_repo_sync",
        "sync_category": SYNC_JOB_CATEGORIES["arknights_assets_repo_sync"],
        "name": "图片资源同步",
        "description": "同步 ArknightsGameResource，提供本地头像、立绘、物品、技能、敌人与皮肤图片",
        "kind": "interval",
        "platform": "arknights_repo",
    },
    {
        "id": "tarkov_overlay_repo_sync",
        "sync_category": SYNC_JOB_CATEGORIES["tarkov_overlay_repo_sync"],
        "name": "外部仓库更新",
        "description": "同步 MiwiDots/tarkov-data-overlay 到 data/repos/tarkov-data-overlay",
        "kind": "cron",
        "platform": "tarkov_overlay_repo",
    },
    {
        "id": "tarkov_svg_repo_sync",
        "sync_category": SYNC_JOB_CATEGORIES["tarkov_svg_repo_sync"],
        "name": "外部仓库更新",
        "description": "同步 the-hideout/tarkov-dev-svg-maps 到 data/repos/tarkov-dev-svg-maps",
        "kind": "cron",
        "platform": "tarkov_svg_repo",
    },
    {
        "id": "moyu_repos_sync",
        "sync_category": SYNC_JOB_CATEGORIES["moyu_repos_sync"],
        "name": "摸鱼合集外部仓库更新",
        "description": "自动同步摸鱼合集登记的外部 Git 网页游戏仓库（data/repos/moyu-*）",
        "kind": "cron",
        "platform": "moyu_repos",
    },
    {
        "id": "texteller_model_sync",
        "sync_category": SYNC_JOB_CATEGORIES["texteller_model_sync"],
        "name": "公式识别模型",
        "description": "对照 hf-mirror 上的 OleehyO/TexTeller 更新本地公式识别权重（data/models/texteller）",
        "kind": "cron",
        "platform": "zhange",
    },
    {
        "id": "taygedo_checkin",
        "name": "塔吉多每日签到",
        "description": "按用户自设时间巡检签到",
        "kind": "user_schedule",
        "platform": "taygedo",
    },
    {
        "id": "exilium_checkin",
        "name": "追放社区每日签到",
        "description": "按用户自设时间巡检签到",
        "kind": "user_schedule",
        "platform": "exilium",
    },
    {
        "id": "kujiequ_checkin",
        "name": "库街区每日签到",
        "description": "按用户自设时间巡检签到",
        "kind": "user_schedule",
        "platform": "kujiequ",
    },
    {
        "id": "mihoyo_checkin",
        "name": "米游社每日签到",
        "description": "按用户自设时间巡检签到",
        "kind": "user_schedule",
        "platform": "mihoyo",
    },
    {
        "id": "job_runs_prune",
        "name": "任务日志清理",
        "description": "删除超过保留期的 job_runs 与 *_checkin_logs（默认 90 天）；删除超过 14 天的浏览器 RUM 样本",
        "kind": "cron",
        "platform": None,
    },
]

_CHECKIN_PLATFORMS = frozenset({"skland", "taygedo", "exilium", "kujiequ", "mihoyo"})
# 与侧栏平台菜单顺序一致（不含 Steam）
CHECKIN_PLATFORM_ORDER: tuple[str, ...] = (
    "skland",
    "taygedo",
    "kujiequ",
    "mihoyo",
    "exilium",
)
_KNOWN_JOB_IDS = {str(m["id"]) for m in JOB_CATALOG}
_PLATFORM_TO_JOB = {str(m["platform"]): str(m["id"]) for m in JOB_CATALOG if m.get("platform")}
