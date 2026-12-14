import { useState, type ReactNode } from "react";
import { Tooltip, Segmented } from "antd";
import { TRAIT_CATEGORY_LABELS, TRAIT_DEFINITIONS, getActiveTraitTier } from "../data/traits";
import { getRogueItemDef, RARITY_META } from "../data/items";
import { resolveRogueItemIconAsset } from "../engine/assetLoader";
import type { RunState, TraitCategory, TraitId } from "../engine/types";
import { Glyph, Modifiers, TraitMark } from "./BridgeIcons";
import { PixelAssetIcon } from "./PixelAssetIcon";
import s from "./Bridge.module.css";

type Filter = "active" | TraitCategory;
export function FleetRail({
  run,
  counts,
  children,
}: {
  run: RunState;
  counts: Record<TraitId, number>;
  children?: ReactNode;
}) {
  const [filter, setFilter] = useState<Filter>("active");
  const passives = run.items.filter(
    (i) => !i.consumed && getRogueItemDef(i.itemId)?.trigger === "passive",
  );
  const roster = TRAIT_DEFINITIONS.map((tr) => {
    const n = counts[tr.id];
    const tier = getActiveTraitTier(tr.id, n);
    const next = tr.tiers.find((t) => t.count > n)?.count;
    return { tr, n, tier, next, gap: next ? next - n : 0 };
  });
  const active = roster.filter((t) => t.n > 0);
  const list = (filter === "active" ? active : roster.filter((t) => t.tr.category === filter)).sort(
    (a, b) => Number(!!b.tier) - Number(!!a.tier) || a.gap - b.gap || b.n - a.n,
  );
  const last = run.lastBattle;
  return (
    <aside className={s.left} aria-label="阵容情报">
      <section className={s.traits}>
        <h2>
          <Glyph id="traits" />
          阵容羁绊
          <small>
            {active.length} / {roster.length}
          </small>
        </h2>
        <Segmented
          block
          value={filter}
          onChange={setFilter}
          options={(["active", "faction", "class", "high"] as const).map((value) => ({
            value,
            label: { active: "上场", faction: "阵营", class: "职业", high: "高阶" }[value],
          }))}
        />
        <div className={s.traitList}>
          {list.length === 0 ? (
            <p>部署棋子后查看羁绊进度</p>
          ) : (
            list.map(({ tr, n, tier, next }) => (
              <Tooltip
                zIndex={980}
                key={tr.id}
                placement="right"
                trigger={["hover", "focus", "click"]}
                title={
                  <div>
                    <strong>
                      {tr.name} · {TRAIT_CATEGORY_LABELS[tr.category]}
                    </strong>
                    <p>{tr.description}</p>
                    {tr.tiers.map((t) => (
                      <p key={t.count} style={{ color: n >= t.count ? "#ffc65c" : "#bed1e8" }}>
                        {t.count} 人 · {t.summary}
                      </p>
                    ))}
                  </div>
                }
              >
                <button
                  type="button"
                  className={`${s.trait} ${s.infoTrigger}`}
                  data-lit={!!tier}
                  aria-label={`${tr.name} ${n} 人，查看阶层详情`}
                >
                  <TraitMark id={tr.id} size={30} />
                  <span>
                    <b>{tr.name}</b>
                    <span className={s.tiers}>
                      {tr.tiers.map((t) => (
                        <span data-lit={n >= t.count} key={t.count}>
                          {t.count}
                        </span>
                      ))}
                    </span>
                  </span>
                  <strong>
                    {n}
                    {next ? <small> / {next}</small> : <Glyph id="star" size={12} />}
                  </strong>
                </button>
              </Tooltip>
            ))
          )}
        </div>
      </section>
      <section className={s.relics}>
        <h2>
          <Glyph id="reward" />
          遗物与增益<small>{passives.length + run.nextBattleBuffs.length}</small>
        </h2>
        <div>
          {passives.map(({ uid, itemId }) => {
            const def = getRogueItemDef(itemId)!;
            return (
              <Tooltip
                zIndex={980}
                key={uid}
                trigger={["hover", "focus", "click"]}
                title={
                  <>
                    <b>{def.name}</b>
                    <p>{def.description}</p>
                  </>
                }
              >
                <button
                  type="button"
                  className={s.infoTrigger}
                  style={{ borderColor: RARITY_META[def.rarity].color }}
                >
                  <PixelAssetIcon {...resolveRogueItemIconAsset(itemId)} alt={def.name} size={34} />
                </button>
              </Tooltip>
            );
          })}
          {run.nextBattleBuffs.map((mod, i) => (
            <Tooltip
              zIndex={980}
              key={i}
              trigger={["hover", "focus", "click"]}
              title={
                <>
                  <b>下战强化</b>
                  <Modifiers stats={mod} />
                </>
              }
            >
              <button type="button" className={s.infoTrigger} aria-label="查看下战强化">
                <Glyph id="ad" color="#ffc65c" />
              </button>
            </Tooltip>
          ))}
          {!passives.length && !run.nextBattleBuffs.length && (
            <small>可从商店或回合奖励中获取</small>
          )}
        </div>
      </section>
      {children ?? (
        <section className={s.log}>
          <h2>
            <Glyph id="report" />
            上回合战报
          </h2>
          {last ? (
            <>
              <div className={s.result}>
                <strong style={{ color: last.winner === "enemy" ? "#ff687d" : "#56d9f4" }}>
                  {last.winner === "ally" ? "胜利" : last.winner === "draw" ? "平局" : "战败"}
                </strong>
                {last.durationSec.toFixed(1)} 秒 <span>总伤 {last.allyDamageTotal}</span>
              </div>
              <DamageRows rows={last.telemetry.filter((t) => t.side === "ally")} />
            </>
          ) : (
            <small>战斗结束后展示伤害排行</small>
          )}
        </section>
      )}
    </aside>
  );
}
export interface DamageRow {
  uid: string;
  name: string;
  damageDealt: number;
}
export function DamageRows({ rows, enemy = false }: { rows: DamageRow[]; enemy?: boolean }) {
  const sorted = [...rows].sort((a, b) => b.damageDealt - a.damageDealt);
  return (
    <div className={s.damage} data-enemy={enemy}>
      {sorted.map((row) => (
        <div key={row.uid}>
          <span>{row.name}</span>
          <i>
            <span
              style={{ width: `${(row.damageDealt / Math.max(1, sorted[0].damageDealt)) * 100}%` }}
            />
          </i>
          <b>{Math.round(row.damageDealt)}</b>
        </div>
      ))}
    </div>
  );
}
