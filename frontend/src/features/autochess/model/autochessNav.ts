export const AUTOCHESS_PATH = "/autochess";
export const AUTOCHESS_TITLE = "战鸽自走棋";
export const AUTOCHESS_FEATURE_ID = "guides.autochess";

export interface AutochessPlanPhase {
  key: string;
  stage: string;
  title: string;
  status: "active" | "upcoming";
  summary: string;
  deliverables: string[];
}

export interface AutochessStarterUnit {
  id: string;
  name: string;
  cost: 1 | 2 | 3 | 4 | 5;
  faction: "公安兄弟" | "上杉家族";
  role: "坦克" | "战士" | "射手" | "法师" | "刺客" | "辅助";
  manaOnHit: boolean;
}

export const AUTOCHESS_PLAN_PHASES: readonly AutochessPlanPhase[] = [
  {
    key: "phase-0",
    stage: "M0",
    title: "入口与架构底座",
    status: "active",
    summary: "落地规范文档、登录态 /autochess 路由、侧栏「游戏」入口与模块骨架。",
    deliverables: [
      "规范文档入库 docs/zhange-autochess.md",
      "PrivateRoute + lazyWithReload 路由与侧栏游戏菜单接入",
      "frontend/src/features/autochess/ 分层骨架就绪",
    ],
  },
  {
    key: "phase-1",
    stage: "M1",
    title: "确定性战斗与对局引擎",
    status: "upcoming",
    summary: "在纯 TypeScript 层完成 20 TPS 战斗模拟、LOL 伤害管线与 20 回合经济/商店状态机。",
    deliverables: [
      "12×5 连续空间移动、圆形防重叠、60s+30s 狂暴与平局裁定",
      "公安兄弟（10s 放逐监狱/提前出狱）与上杉家族（递归继承/破 3 装上限）",
      "5+3+3 三栏商店、独立有限牌库、锁店、升本、3 合 1 升星与 Vitest 单测",
    ],
  },
  {
    key: "phase-2",
    stage: "M2",
    title: "单机 20 回合可玩界面",
    status: "upcoming",
    summary: "接入 Canvas 2D 无贴图降级战场与 Ant Design 备战交互壳，打通单机闭环。",
    deliverables: [
      "5×5 备战网格拖拽/落子、备战席、装备合成无损卸下与道具栏",
      "Canvas 2D 内存态直出渲染（含 1x/2x/4x 倍速与跳过战斗）",
      "R1~R20 里程碑奖励、三选一弹窗与无尽模式入口",
    ],
  },
  {
    key: "phase-3",
    stage: "M3",
    title: "后端持久化、异步 PVP 与排行榜",
    status: "upcoming",
    summary: "新增数据表、Alembic 迁移、镜像匹配池与服务端权威计分排行榜。",
    deliverables: [
      "autochess_runs / autochess_snapshots 模型与 SQLite/MariaDB 迁移",
      "/api/autochess/* 接口、platform_limiter 限流与 OpenAPI 生成物同步",
      "断线自动续玩、异步群友镜像匹配（含 PVE 兜底）与排行榜抄作业弹窗",
    ],
  },
  {
    key: "phase-4",
    stage: "M4",
    title: "内容扩充与个性化迭代",
    status: "upcoming",
    summary: "替换默认「攻击模式」为单卡专属技能，接入圈子贴图、肉鸽道具与拓展玩法。",
    deliverables: [
      "12 枚首批棋子专属技能实装与贴图接入",
      "转职纹章、双铲冠冕、海克斯强化与中立缓冲地块",
      "战斗回放、嚣张宣言与全站通缉大魔王榜单",
    ],
  },
];

export const AUTOCHESS_STARTER_UNITS: readonly AutochessStarterUnit[] = [
  { id: "dandan", name: "蛋蛋", cost: 1, faction: "公安兄弟", role: "坦克", manaOnHit: true },
  { id: "bingbing", name: "饼饼", cost: 1, faction: "公安兄弟", role: "射手", manaOnHit: false },
  { id: "xiangshao", name: "翔少", cost: 2, faction: "公安兄弟", role: "刺客", manaOnHit: false },
  { id: "kaibao", name: "凯宝", cost: 3, faction: "公安兄弟", role: "战士", manaOnHit: true },
  { id: "dasi", name: "大司", cost: 4, faction: "公安兄弟", role: "法师", manaOnHit: false },
  { id: "juzhang", name: "局长", cost: 5, faction: "公安兄弟", role: "辅助", manaOnHit: false },
  {
    id: "uesugi_apprentice",
    name: "武士学徒",
    cost: 1,
    faction: "上杉家族",
    role: "战士",
    manaOnHit: true,
  },
  { id: "runchang", name: "润肠", cost: 1, faction: "上杉家族", role: "辅助", manaOnHit: false },
  { id: "xiaolang", name: "小浪", cost: 2, faction: "上杉家族", role: "法师", manaOnHit: false },
  { id: "longge", name: "龙割", cost: 3, faction: "上杉家族", role: "坦克", manaOnHit: true },
  { id: "baiyi", name: "白衣", cost: 4, faction: "上杉家族", role: "刺客", manaOnHit: false },
  { id: "wulaoban", name: "吴老板", cost: 5, faction: "上杉家族", role: "射手", manaOnHit: false },
];

export function isAutochessPath(pathname: string): boolean {
  return pathname === AUTOCHESS_PATH || pathname.startsWith(`${AUTOCHESS_PATH}/`);
}
