import { Glyph, type GlyphId } from "../BridgeIcons";
import { RichStatText } from "../RichStatText";
import { statInfo, type StatId } from "../../model/statInfo";
import { useMemo, useState } from "react";
import { Tag } from "antd";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import {
  BASE_ROUND_INCOME,
  DEFAULT_EQUIPMENT_SLOTS,
  INITIAL_GOLD,
  INITIAL_LEVEL,
  INITIAL_PLAYER_HP,
  LEVEL_TABLE,
  LOSS_ROUND_GOLD,
  MAIN_STORY_FINAL_ROUND,
  MAX_BENCH_SIZE,
  PASSIVE_XP_PER_ROUND,
  POOL_COPIES_BY_COST,
  SCORE_CLEARED_BONUS,
  SCORE_PER_HP,
  SCORE_PER_ROUND,
  WIN_ROUND_GOLD,
  getStreakBonus,
} from "@/features/autochess/data/economy";
import { CONSTELLATION_TIER_LABELS } from "@/features/autochess/data/equipment";
import { GOLD_VALUE_BUDGET, STOCK_DEFINITIONS } from "@/features/autochess/data/freeMarket";
import { getMilestoneRarityPool } from "@/features/autochess/data/items";
import {
  buildPveOpponentForRound,
  getMilestoneBonusGold,
} from "@/features/autochess/data/pveWaves";
import { COST_COLORS, ROLE_META } from "@/features/autochess/data/traits";
import { getUnitDef } from "@/features/autochess/data/units";
import { resolveUnitSpriteAsset } from "@/features/autochess/engine/assetLoader";
import {
  BOARD_HEIGHT,
  BOARD_WIDTH,
  FRENZY_DURATION_SEC,
  MAX_DURATION_SEC,
  NORMAL_DURATION_SEC,
  TPS,
} from "@/features/autochess/engine/combat";
import { BASE_CRIT_DAMAGE } from "@/features/autochess/engine/formulas";
import {
  MIHOYO_SHARD_REFUND,
  MIHOYO_UNIT_HIT_RATE,
  MIHOYO_UNIT_PITY_GOLD,
  MIHOYO_UNIT_SINGLE_COST,
  MIHOYO_UNIT_TEN_COST,
  MIHOYO_WEAPON_HIT_RATE,
  MIHOYO_WEAPON_PITY_GOLD,
  MIHOYO_WEAPON_SINGLE_COST,
  MIHOYO_WEAPON_TEN_COST,
} from "@/features/autochess/engine/runManager";
import type { FriendDisplayStrategy, UnitCost } from "@/features/autochess/engine/types";
import { GROWTH_KIND_META } from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexMechanicsSectionProps {
  friendDisplayStrategy: FriendDisplayStrategy;
  onNavigateToUnit: (unitId: string) => void;
}

type MechanicChapter = "all" | "combat" | "damage" | "economy" | "progression" | "specials";

const systemLegend = {
  gold: "金币",
  interest: "利息",
  refresh: "刷新商店",
  freeRefresh: "免费刷新",
  lock: "锁店",
  unlock: "解锁商店",
  xp: "经验",
  population: "人口",
  pool: "牌库",
  star: "升星",
  growth: "成长",
  signature: "专武",
  constellation: "命座",
  craft: "合成",
  equip: "穿戴",
  remove: "卸下",
  sell: "出售",
  physical: "物理伤害",
  magic: "魔法伤害",
  true: "真实伤害",
  heal: "治疗",
  control: "控制",
  burn: "灼烧",
  frenzy: "狂暴",
  death: "阵亡",
  attack_mode: "攻击模式",
  fortify_shield: "固守",
  cleave_strike: "斩击",
  snipe_shot: "狙击",
  rapid_volley: "齐射",
  arcane_blast: "奥术爆发",
  shadow_strike: "影袭",
  blink_strike: "瞬移突袭",
  ally_heal: "友军治疗",
  team_barrier: "团队护盾",
  team_heal_barrier: "全队疗盾",
  pve_warmup: "PVE 试炼",
  pvp: "PVP 镜像",
  pve_elite: "精英试炼",
  pve_mini_boss: "阶段小 Boss",
  pve_mid_boss: "强化 Boss",
  pve_final_boss: "最终 Boss",
  endless_pvp: "无尽镜像",
  endless_boss: "无尽 Boss",
  reward: "奖励",
  endless: "无尽模式",
  score: "积分",
  banners: "双卡池",
  pity: "保底",
  answer: "版本答案",
  intel: "侦察",
  market: "自由市场",
  positions: "持仓",
  frozen: "冻结",
  liquidation: "强平",
  codex: "图鉴",
  rules: "规则",
  ranking: "排行榜",
  report: "战报",
  settings: "设置",
  home: "主站",
} satisfies Partial<Record<GlyphId, string>>;
const PVE_MILESTONE_ROUNDS = [1, 5, 10, 15, 20, 25] as const;
const GROWTH_UNIT_IDS = [
  "wol_squire",
  "uesugi_apprentice",
  "tarkov_hatchet",
  "mihoyo_traveler",
] as const;

export function CodexMechanicsSection({
  friendDisplayStrategy,
  onNavigateToUnit,
}: CodexMechanicsSectionProps) {
  const [chapter, setChapter] = useState<MechanicChapter>("all");

  const pvePreviewWaves = useMemo(
    () =>
      PVE_MILESTONE_ROUNDS.map((round) => ({
        round,
        bonusGold: getMilestoneBonusGold(round),
        rarityLabel: round >= 10 ? getMilestoneRarityPool(round).label : null,
        payload: buildPveOpponentForRound(round, 2026),
      })),
    [],
  );

  const show = (target: Exclude<MechanicChapter, "all">) => chapter === "all" || chapter === target;

  return (
    <div className={styles.codexShell}>
      <div className={styles.filterPanel}>
        <div className={styles.filterRow}>
          <span className={styles.filterLabel}>机制专题：</span>
          {(
            [
              ["all", "全部 5 章"],
              ["combat", "1. 战场与战斗结算"],
              ["damage", "2. 伤害抗性与韧性"],
              ["economy", "3. 牌库概率与经济"],
              ["progression", "4. 3 大地图路线与计分"],
              ["specials", "5. 特色体系机制"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`${styles.filterPill} ${chapter === key ? styles.filterPillActive : ""}`}
              onClick={() => setChapter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <details className={styles.glossary}>
        <summary>
          <Glyph id="codex" /> 属性与机制图例
        </summary>
        <div>
          {(Object.keys(statInfo) as StatId[]).map((id) => {
            const [name, color, hint] = statInfo[id];
            return (
              <span key={id}>
                <Glyph id={id} color={color} />
                <b>
                  {name}
                  {id.endsWith("Pct") ? " %" : ""}
                </b>
                {hint}
              </span>
            );
          })}
        </div>
        <div>
          {Object.entries({
            ...systemLegend,
            ...Object.fromEntries(STOCK_DEFINITIONS.map((stock) => [stock.id, stock.name])),
          }).map(([key, label]) => (
            <span key={key}>
              <Glyph id={key as GlyphId} color="#ffc65c" />
              {label}
            </span>
          ))}
        </div>
      </details>
      <div className={styles.mechanicsWrap}>
        {/* 1. Battlefield & Combat Resolution */}
        {show("combat") && (
          <section className={styles.mechCard}>
            <div className={styles.mechTitle}>
              <Glyph id="play" color="#56d9f4" size={22} />
              一、12×5 战场布局、站位先手与战斗时长
            </div>

            <div className={styles.boardSchematic}>
              <div className={styles.schematicAlly}>
                <strong>我方备战盘（5×5）</strong>
                <div>Col 1（后排）→ Col 5（最前排）</div>
                <div>备战阶段自由布阵，不限时间</div>
              </div>
              <div className={styles.schematicNeutral}>
                <strong>中立缓冲（2×5）</strong>
                <div>开战无归属</div>
                <div>接战与推进走廊</div>
              </div>
              <div className={styles.schematicEnemy}>
                <strong>敌方备战盘（5×5）</strong>
                <div>Col 5（最前排）← Col 1（后排）</div>
                <div>异步镜像 / 固定 PVE 关卡</div>
              </div>
            </div>

            <div className={styles.mechGrid2}>
              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>确定性引擎与站位触发顺序</div>
                <ul className={styles.mechList}>
                  <li>
                    总逻辑空间{" "}
                    <strong>
                      {BOARD_WIDTH}×{BOARD_HEIGHT}
                    </strong>
                    ；开战后脱离网格，在连续平面自由寻敌与移动，支持多棋子围殴及圆形防重叠挤压。
                  </li>
                  <li>
                    采用固定逻辑帧率 <strong>{TPS} TPS</strong>（每 Tick 50ms）+ 确定性种子，确保
                    1x/2x/4x 倍速、跳过战斗与掉线续算 100% 一致。
                  </li>
                  <li>
                    <strong>同 Tick 触发优先级</strong>：① 靠近中线列优先（Col 5 → Col 1）；②
                    同列从上到下（Row 1 → Row 5）；③ 有效
                    <RichStatText text="攻击速度 / 移动速度" />
                    高者优先；④ 种子决胜。
                  </li>
                  <li>
                    <strong>刺客开局突进与站位</strong>：开战前 3 秒（60
                    Tick）内，刺客优先索敌敌方初始列（initCol）最靠后的目标；常规刺客拥有{" "}
                    <RichStatText text="55 初始法力值" />
                    （方块人为 <RichStatText text="80 初始法力值" />
                    ），推荐部署在中排 Col 3 避免开局被前排集火秒杀。
                  </li>
                </ul>
              </div>

              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>普攻、回蓝与狂暴/平局</div>
                <ul className={styles.mechList}>
                  <li>
                    <strong>普攻伤害属性</strong>：<strong>法师 / 辅助</strong> 普攻为{" "}
                    <strong>
                      <RichStatText text="0.35 攻击力 + 0.85 法术强度的魔法伤害" />
                    </strong>
                    ；其余 4 定位普攻为{" "}
                    <strong>
                      <RichStatText text="1.0 攻击力的物理伤害" />
                    </strong>
                    。
                  </li>
                  <li>
                    <strong>受击回蓝归属</strong>：仅 <strong>坦克 / 战士</strong> 默认自带{" "}
                    <RichStatText text="+8 受击回蓝" />
                    ；射手/法师/刺客/辅助默认仅靠普攻（
                    <RichStatText text="+10 攻击回蓝" />
                    /次）或罗德岛等羁绊回蓝。
                  </li>
                  <li>
                    <strong>
                      {NORMAL_DURATION_SEC} 秒常规 / {MAX_DURATION_SEC} 秒判平
                    </strong>
                    ：超过 <strong>{NORMAL_DURATION_SEC} 秒</strong> 进入 <strong>狂暴模式</strong>
                    （<RichStatText text="全员造成伤害与攻击速度翻倍，治疗与护盾强度降至 25%" />
                    ）；持续 {FRENZY_DURATION_SEC} 秒仍未分胜负则判<strong>平局</strong>
                    （玩家不扣血、不断连胜/连败）。
                  </li>
                </ul>
              </div>
            </div>
          </section>
        )}

        {/* 2. Damage, Resistance & CC */}
        {show("damage") && (
          <section className={styles.mechCard}>
            <div className={styles.mechTitle}>
              <Glyph id="physical" color="#56d9f4" size={22} />
              二、伤害管线、护甲与魔法抗性穿透及韧性机制
            </div>
            <div className={styles.mechGrid2}>
              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>LOL 式穿透与伤害结算顺序</div>
                <div className={styles.formulaBlock}>
                  <div>
                    <RichStatText
                      text={`暴击倍率：基础 ${Math.round(BASE_CRIT_DAMAGE * 100)}% 暴击伤害（真实伤害跳过护甲与魔法抗性）`}
                    />
                  </div>
                  <div>
                    <RichStatText text="① 护甲与魔法抗性削减（Shred）：可降为负抗（先固定再百分比）" />
                  </div>
                  <div>
                    <RichStatText text="② 百分比护甲穿透与法术穿透：仅在抗性 > 0 时削减" />
                  </div>
                  <div>
                    <RichStatText text="③ 固定护甲穿透与固定法术穿透：穿透至最低 0（不能穿成负抗）" />
                  </div>
                  <div>④ 伤害倍率：R ≥ 0 → 100/(100+R)；R &lt; 0 → 2 - 100/(100-R)</div>
                </div>
                <ul className={styles.mechList}>
                  <li>
                    伤害事件通过先进先出（FIFO）队列处理，反伤、灼烧、爆典溅射等派生事件带防递归标记，不会引发无限互弹。
                  </li>
                </ul>
              </div>

              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>控制与韧性豁免规则</div>
                <div className={styles.formulaBlock}>
                  <div>常规控制（晕眩 / 禁锢 / 减速 / 沉默）：</div>
                  <div>
                    实际时长 = max(0.1秒, 原时长 × (1 - min(1, <RichStatText text="韧性" />
                    )))
                  </div>
                  <div>
                    豁免控制：放逐（公安兄弟监狱）/ 击飞 → 100% 无视
                    <RichStatText text="韧性" />
                  </div>
                </div>
                <ul className={styles.mechList}>
                  <li>
                    <strong>放逐状态</strong>
                    ：期间不可选中、不受伤、无法行动或回蓝；若一方全员被关押，监狱立即提前释放。
                  </li>
                  <li>
                    <strong>装备槽与突破上限</strong>：常规单卡最多携带{" "}
                    <strong>{DEFAULT_EQUIPMENT_SLOTS} 件装备</strong>
                    ；激活【上杉家族(6)】继承装备时可突破 3 件上限。
                  </li>
                </ul>
              </div>
            </div>
          </section>
        )}

        {/* 3. Level Odds, Pool, Stars & Economy */}
        {show("economy") && (
          <section className={styles.mechCard}>
            <div className={styles.mechTitle}>
              <Glyph id="gold" color="#56d9f4" size={22} />
              三、等级概率表、有限牌库、升星与经济规则
            </div>

            <div className={styles.dataTableWrap}>
              <table className={styles.dataTable}>
                <thead>
                  <tr>
                    <th>玩家等级</th>
                    <th>升至下级所需 XP</th>
                    <th>1费概率</th>
                    <th>2费概率</th>
                    <th>3费概率</th>
                    <th>4费概率</th>
                    <th>5费概率</th>
                  </tr>
                </thead>
                <tbody>
                  {LEVEL_TABLE.map((row) => (
                    <tr key={row.level}>
                      <td>
                        <strong>Lv.{row.level}</strong>
                      </td>
                      <td>{row.xpToNext > 0 ? `${row.xpToNext} XP` : "已满级"}</td>
                      {row.shopOdds.map((odd, idx) => {
                        const cost = (idx + 1) as UnitCost;
                        return (
                          <td key={cost} style={{ color: odd > 0 ? COST_COLORS[cost] : "#475569" }}>
                            {odd}%
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className={styles.mechGrid2}>
              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>个人独立有限牌库 & 升星</div>
                <ul className={styles.mechList}>
                  <li>
                    每局为自己生成一份<strong>独立有限牌库</strong>（不与他人卡池互相卡牌）：
                    {(Object.entries(POOL_COPIES_BY_COST) as [string, number][]).map(
                      ([cost, count], idx) => (
                        <span key={cost}>
                          {idx > 0 ? " / " : ""}
                          <strong style={{ color: COST_COLORS[Number(cost) as UnitCost] }}>
                            {cost}费 {count}张
                          </strong>
                        </span>
                      ),
                    )}
                    。买卡扣库存、卖卡/刷新未购退回牌库。
                  </li>
                  <li>
                    <strong>3 合 1 自动升星</strong>：1★(1倍) → 2★(3张，
                    <strong>
                      <RichStatText text="1.8× 最大生命值 / 攻击力 / 法术强度" />
                    </strong>
                    ) → 3★(9张，
                    <strong>
                      <RichStatText text="3.2× 最大生命值 / 攻击力 / 法术强度" />
                    </strong>
                    )；备战席共 <strong>{MAX_BENCH_SIZE} 格</strong>，凑够 3
                    枚时即使满席也可直接购买触发合成。
                  </li>
                  <li>
                    <strong>卖价公式</strong>：1★ 原价，2★ 为 <code>3×费用 - 1</code>，3★ 为{" "}
                    <code>9×费用 - 2</code>（全额无折损或极小折损）。
                  </li>
                </ul>
              </div>

              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>经济收入、利息与战败扣血</div>
                <ul className={styles.mechList}>
                  <li>
                    开局{" "}
                    <strong>
                      <RichStatText text={`${INITIAL_PLAYER_HP} 生命值`} /> / {INITIAL_GOLD} 金 /
                      Lv.
                      {INITIAL_LEVEL}
                    </strong>
                    ，底栏含 <strong>6 栏位装备商店</strong>
                    （移除底部道具商店，支持棋子与装备独立锁定）；商店刷新 2 金、买经验 4 金 (+4
                    XP)，每次战斗与商店/营火节点结束固定 <strong>+{PASSIVE_XP_PER_ROUND} XP</strong>
                    。
                  </li>
                  <li>
                    <strong>战斗与非战斗节点收益</strong>：战斗节点结算基础{" "}
                    <strong>{BASE_ROUND_INCOME} 金</strong> + 胜场{" "}
                    <strong>+{WIN_ROUND_GOLD}</strong> / 负·平 <strong>+{LOSS_ROUND_GOLD}</strong> +
                    连胜/连败（3连 +{getStreakBonus(3)} / 4连 +{getStreakBonus(4)} / 5+连 +
                    {getStreakBonus(5)}）+ <strong>利息</strong>（每 10 金 +1，默认上限 +5）；
                    <strong>商店节点与营火节点不结算战斗金币</strong>，仅发放 +2 XP
                    并触发「每回合」永久成长。
                  </li>
                  <li>
                    <strong>战败扣血公式</strong>：{" "}
                    <code>
                      max(1, 阶段基础伤害 + 敌方存活数 + floor(敌方存活星级和 × 0.5) - 减伤遗物)
                    </code>
                    （阶段 1~4 基础伤害依次为 4 / 7 / 10 / 14，无尽每阶段 +3 起步 16）。
                  </li>
                </ul>
              </div>
            </div>
          </section>
        )}

        {/* 4. Progression, Bosses & Score */}
        {show("progression") && (
          <section className={styles.mechCard}>
            <div className={styles.mechTitle}>
              <Glyph id="score" color="#56d9f4" size={22} />
              四、3 大地图路线（Act 1~3 × 10 步）、商店/营火与积分算法
            </div>

            <div className={styles.pveNodeGrid}>
              {pvePreviewWaves.map(({ round, bonusGold, rarityLabel, payload }) => (
                <div key={round} className={styles.pveNodeCard}>
                  <div className={styles.controlLine}>
                    <strong>{payload.opponentName}</strong>
                    <Tag
                      color={round >= 20 ? "error" : round >= 10 ? "gold" : "cyan"}
                      style={{ margin: 0 }}
                    >
                      胜 +{bonusGold}金
                    </Tag>
                  </div>
                  <span className={styles.statName}>
                    战力评估 {payload.powerRating}
                    {rarityLabel ? ` · 战后道具三选一（${rarityLabel}）` : " · 战后道具三选一"}
                  </span>
                  <div className={styles.memberStrip}>
                    {payload.board.slice(0, 4).map((mob) => {
                      const name = mob.customName ?? mob.unitId;
                      const role = mob.customRole ?? "warrior";
                      const sprite = resolveUnitSpriteAsset({
                        unitId: mob.unitId,
                        role,
                        spriteKey: mob.spriteKey,
                      });
                      return (
                        <Tag key={mob.uid} style={{ margin: 0, fontSize: 12 }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <PixelAssetIcon url={sprite.url} alt={name} size={14} isUnitSprite />
                            <span>
                              {name} {mob.star}★
                            </span>
                          </span>
                        </Tag>
                      );
                    })}
                    {payload.board.length > 4 && (
                      <Tag style={{ margin: 0, fontSize: 12 }}>
                        +{payload.board.length - 4} 单位
                      </Tag>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className={styles.mechGrid2}>
              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>主线 3 大地图（共 30 步）与无尽模式</div>
                <ul className={styles.mechList}>
                  <li>
                    <strong>10 步分支路线图（每章 Act）</strong>：常规路径含{" "}
                    <strong>8~9 场战斗（每章固定 2~3 处精英试炼）</strong>、
                    <strong>1~2 个神秘商店</strong>与 <strong>0~2 处营火休整</strong>
                    ；后半程开放金色虚线「提前直冲 Boss 近路」。红色虚线为慢速推进的追兵防线（步 2
                    后保持缓冲并永不锁死）。
                  </li>
                  <li>
                    <strong>战后奖励清单与 Boss 专属道具</strong>：每次战斗结束后弹出堆栈式奖励清单
                    （包含道具三选一，胜场总价值更高；
                    <strong>8 个羁绊之魂 + 3 个转职礼盒共 11 件羁绊道具仅在 Boss 战利品出现</strong>
                    ），可逐项领取或随时点击「放弃」。
                  </li>
                  <li>
                    <strong>神秘商店与营火节点</strong>：商店节点在右侧 5×5 左两排摆满 10 件道具（
                    <strong>4 普通 / 3 稀有 / 2 史诗 / 1 传说</strong>
                    ，购后售罄不刷新，不结算战斗金币）；营火可选休息（回复{" "}
                    <code>
                      max(18, <RichStatText text="30% 最大生命值" />)
                    </code>
                    ）、探索（普通道具三选一）或招募（棋子三选一）。
                  </li>
                  <li>
                    <strong>战力评估 & Boss 重战保护</strong>：异步 PVP 节点按
                    <RichStatText text="有效生命值 × 有效造成伤害" />
                    战力评估在同战次 ±12%/±25% 自适应战力带匹配；各章 Boss 战败若未阵亡将留在当前
                    Boss 节点保留锁定对手与 0 奖励重战；击败 Act 3
                    终极鸽王后可荣耀结算或进无尽模式（<strong>Act 4+</strong>）。
                  </li>
                </ul>
              </div>

              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>站内排行榜权威计分公式</div>
                <div className={styles.formulaBlock}>
                  <div>
                    综合积分 = 通关奖励 ({SCORE_CLEARED_BONUS} 分，击败 Act 3 终极 Boss 或达到 R
                    {MAIN_STORY_FINAL_ROUND}+ 胜利通关)
                  </div>
                  <div>+ 存活步数分 ({SCORE_PER_ROUND} × min(累计步数, 200))</div>
                  <div>
                    <RichStatText
                      text={`+ 剩余生命值分 (${SCORE_PER_HP} × min(剩余生命值, 500))`}
                    />
                  </div>
                </div>
                <ul className={styles.mechList}>
                  <li>
                    通过近路提前挑战并击败 Act 3 Boss 同样可完整获得 {SCORE_CLEARED_BONUS}{" "}
                    分通关奖励；最终积分由后端复算核验并写入排行榜（离线试玩不上榜）。
                  </li>
                </ul>
              </div>
            </div>
          </section>
        )}

        {/* 5. Special Systems Deep Dive */}
        {show("specials") && (
          <section className={styles.mechCard}>
            <div className={styles.mechTitle}>
              <Glyph id="mechanics" color="#56d9f4" size={22} />
              五、特色阵营与隐藏机制专题
            </div>

            {/* Mihoyo + Growth */}
            <div className={styles.mechGrid2}>
              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>
                  <Glyph id="banners" /> 米卫兵：双卡池、命座、版本答案与「孝」
                </div>
                <ul className={styles.mechList}>
                  <li>
                    激活 <strong>【米卫兵(2)】</strong>{" "}
                    解锁双卡池与下场敌阵透视（不改变已锁定的对手）： 角色池{" "}
                    <strong>
                      {MIHOYO_UNIT_SINGLE_COST}金单抽 / {MIHOYO_UNIT_TEN_COST}金十连
                    </strong>
                    （出率 {Math.round(MIHOYO_UNIT_HIT_RATE * 100)}%，{MIHOYO_UNIT_PITY_GOLD}
                    金小保底）；专武池{" "}
                    <strong>
                      {MIHOYO_WEAPON_SINGLE_COST}金单抽 / {MIHOYO_WEAPON_TEN_COST}金十连
                    </strong>
                    （出率 {Math.round(MIHOYO_WEAPON_HIT_RATE * 100)}%，{MIHOYO_WEAPON_PITY_GOLD}
                    金必出，且仅能给对应绑定棋子穿戴）。
                  </li>
                  <li>
                    激活 <strong>【米卫兵(8)】</strong> 后两座卡池 <strong>100% 必定出货</strong>
                    。每枚命座分解固定返还 {MIHOYO_SHARD_REFUND} 金。
                  </li>
                  <li>
                    同名米卫兵棋子或同名专武可拖拽合并提升 <strong>+1 ~ +6 命座</strong>（独立于 1~3
                    星之外）：
                    <RichStatText text={CONSTELLATION_TIER_LABELS.join("；")} />
                    （+6 命经济增幅按场上拥有 +6 命的单位与专武总数叠加）。
                  </li>
                </ul>
              </div>

              <div className={styles.mechSubBox}>
                <div className={styles.mechSubTitle}>
                  <Glyph id="growth" /> 1 费养成棋子与特工隐藏商店
                </div>
                <ul className={styles.mechList}>
                  <li>
                    以下 4 枚 1 费卡拥有永久跨回合成长能力，且可被遗物【萌新特训营】翻倍收益：
                  </li>
                </ul>
                <div className={styles.memberStrip}>
                  {GROWTH_UNIT_IDS.map((uid) => {
                    const def = getUnitDef(uid);
                    if (!def || !def.growthKind) return null;
                    const sprite = resolveUnitSpriteAsset({
                      unitId: def.id,
                      role: def.role,
                      isFriendUnit: def.isFriendUnit,
                      spriteKey: def.spriteKey,
                      avatarUrl: def.avatarUrl,
                      strategy: friendDisplayStrategy,
                    });
                    return (
                      <button
                        key={def.id}
                        type="button"
                        className={styles.clickableChipBtn}
                        onClick={() => onNavigateToUnit(def.id)}
                      >
                        <PixelAssetIcon url={sprite.url} alt={def.name} size={18} isUnitSprite />
                        <span>{def.name}</span>
                        <span className={styles.statName}>
                          ({GROWTH_KIND_META[def.growthKind].label})
                        </span>
                      </button>
                    );
                  })}
                </div>
                <ul className={styles.mechList}>
                  <li>
                    <strong>特工隐藏商店</strong>：激活 2
                    特工后，突击无人机与治疗无人机不再进入棋子商店与营火/定向卡池，而是与 4
                    件特工专属装备一起
                    <strong>仅在装备商店第 1 格专属池均匀刷新（未锁定时生效）</strong>；5
                    费「治疗无人机」需 Lv.6+ 才可加入首格专属池（定位为 {ROLE_META.support.label}{" "}
                    全队疗盾核心），装备商店第 2~6 格仅刷新普通散件与至多 1 枚金铲铲。
                  </li>
                </ul>
              </div>
            </div>

            {/* Free Market Stock Exchange */}
            <div className={styles.mechSubBox}>
              <div className={styles.mechSubTitle}>
                自由市场（2 / 4 / 6）：属性股票、杠杆、做空与停盘机制
              </div>
              <div className={styles.dataTableWrap}>
                <table className={styles.dataTable}>
                  <thead>
                    <tr>
                      <th>代码 / 名称</th>
                      <th>风味层级</th>
                      <th>初始价 (区间)</th>
                      <th>单局涨跌幅</th>
                      <th>全队属性折算与上限</th>
                    </tr>
                  </thead>
                  <tbody>
                    {STOCK_DEFINITIONS.map((stk) => (
                      <tr key={stk.id}>
                        <td>
                          <strong>
                            <Glyph id={stk.id} /> {stk.code} · {stk.name}
                          </strong>
                        </td>
                        <td>{stk.tierLabel}</td>
                        <td>
                          {stk.initialPrice}g（{stk.minPrice}g ~ {stk.maxPrice}g）
                        </td>
                        <td>
                          ±{Math.round(stk.minChangePct * 100)}% ~ ±
                          {Math.round(stk.maxChangePct * 100)}%
                        </td>
                        <td>
                          <RichStatText text={stk.statPerGoldLabel} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <ul className={styles.mechList}>
                <li>
                  <strong>独立保证金账户</strong>
                  ：买股资金脱离现金储备（不计入利息基数）；胜场按结算伤害推动全盘上涨，败场按扣血推动下跌，平局停盘不波动。
                </li>
                <li>
                  <strong>阶梯权限与强平</strong>：2 羁绊开户（1x 做多）；4 羁绊解锁{" "}
                  <strong>2x / 3x 杠杆</strong>；6 羁绊解锁<strong>做空</strong>
                  （借股卖空全队属性反向受挫，股价下跌盈利）。当净值跌至保证金{" "}
                  <strong>
                    {Math.round(GOLD_VALUE_BUDGET.liquidationEquityRatio * 100)}%
                  </strong>{" "}
                  及以下时触发强制平仓并损失本金。
                </li>
                <li>
                  <strong>停盘冻结与防锁死地板</strong>：自由市场羁绊跌破 2
                  时立即停盘（停止涨跌与属性加减，但可随时平仓变现）；即使满仓做空，战斗全队属性仍保有安全下限（
                  <RichStatText text="最大生命值 ≥35%、攻击力与法术强度 ≥30%、护甲与魔法抗性 ≥-45、造成伤害减成至多 -50%" />
                  ）。
                </li>
              </ul>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
