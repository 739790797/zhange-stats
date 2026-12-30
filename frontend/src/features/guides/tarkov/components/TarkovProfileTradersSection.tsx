import { Tooltip } from "antd";
import { TarkovTraderThumb } from "@/features/guides/tarkov/components/TarkovTraderThumb";
import { traderDisplayName } from "@/features/guides/tarkov/model/tarkovHomeNav";
import { formatCompactMoney } from "@/features/guides/tarkov/model/tarkovPrestige";
import {
  TARKOV_PROFILE_TRADER_SLUGS,
  TARKOV_TRADER_LOYALTY_MAX,
  TARKOV_TRADER_LOYALTY_MIN,
  formatTraderStanding,
  nextTraderLoyaltySpec,
  parseTarkovTraderLoyalty,
  traderLoyaltyReqTitle,
  traderLoyaltySpec,
  type TarkovLoyaltyLevelReq,
} from "@/features/guides/tarkov/model/tarkovProfile";
import styles from "./TarkovProfilePanel.module.css";

const LOYALTY_LEVELS = Array.from(
  { length: TARKOV_TRADER_LOYALTY_MAX - TARKOV_TRADER_LOYALTY_MIN + 1 },
  (_, index) => TARKOV_TRADER_LOYALTY_MIN + index,
);

type Props = {
  traders: Record<string, number>;
  loyaltyBySlug: Map<string, TarkovLoyaltyLevelReq[]>;
  currencyBySlug: Map<string, string>;
  playerLevel: number;
  pending: boolean;
  onSelectLoyalty: (slug: string, level: number) => void;
};

function buildTraderSummaryTail(
  levels: TarkovLoyaltyLevelReq[] | undefined,
  current: number,
  currency: string | undefined,
): string {
  if (!levels?.length) return "";
  const definedMax = Math.max(...levels.map((row) => Number(row.level || 0)));
  if (definedMax <= 1) return "单级解锁";
  const currentSpec = current > 0 ? traderLoyaltySpec(levels, current) : undefined;
  const commerce = Number(currentSpec?.required_commerce ?? 0);
  if (currentSpec && currentSpec.required_commerce_known !== false && commerce > 0) {
    return `消费 ${formatCompactMoney(commerce, currency)}`;
  }
  const rep = Number(currentSpec?.required_reputation ?? 0);
  if (currentSpec && currentSpec.required_reputation_known !== false && rep > 0) {
    return `声望 ${formatTraderStanding(rep)}`;
  }
  const nextSpec = nextTraderLoyaltySpec(levels, current);
  if (!nextSpec) return current >= definedMax && current > 0 ? "已达最高" : "";
  const nextCommerce = Number(nextSpec.required_commerce ?? 0);
  if (nextSpec.required_commerce_known !== false && nextCommerce > 0) {
    return `下级消费 ${formatCompactMoney(nextCommerce, currency)}`;
  }
  const nextRep = Number(nextSpec.required_reputation ?? 0);
  if (nextSpec.required_reputation_known !== false && nextRep > 0) {
    return `下级声望 ${formatTraderStanding(nextRep)}`;
  }
  return "";
}

function formatLoyaltyCell(
  spec: TarkovLoyaltyLevelReq | undefined,
  level: number,
  playerLevel: number,
): { text: string; tone: "met" | "unmet" | "unset" } {
  if (!spec) return { text: "—", tone: "unset" };
  const needLevel = Number(spec.required_player_level ?? 0);
  const rep = Number(spec.required_reputation ?? 0);
  if (needLevel <= 1 && rep > 0 && spec.required_reputation_known !== false) {
    return { text: `声望 ${formatTraderStanding(rep)}`, tone: "unset" };
  }
  if (level === 1 && needLevel <= 1) {
    return { text: "Lv.1", tone: "unset" };
  }
  const target = needLevel > 0 ? needLevel : 1;
  const met = playerLevel >= target;
  return {
    text: met ? `Lv.${target} ✓` : `Lv.${target}`,
    tone: met ? "met" : "unmet",
  };
}

export function TarkovProfileTradersSection({
  traders,
  loyaltyBySlug,
  currencyBySlug,
  playerLevel,
  pending,
  onSelectLoyalty,
}: Props) {
  return (
    <section className={styles.tradersCard} aria-label="商人好感">
      <div className={styles.tradersHeader}>
        <h3 className={styles.sectionHeading}>
          <span className={styles.headingBar} aria-hidden />
          <span>商人好感</span>
        </h3>
        <span className={styles.subMeta}>
          已按当前 Lv.{playerLevel} 实时着色；悬停按钮可查看具体好感度与消费额要求
        </span>
      </div>

      <div className={styles.tradersGrid}>
        {TARKOV_PROFILE_TRADER_SLUGS.map((slug) => {
          const current = traders[slug] ? parseTarkovTraderLoyalty(traders[slug]) : 0;
          const levels = loyaltyBySlug.get(slug);
          const currency = currencyBySlug.get(slug);
          const name = traderDisplayName(slug);
          const tail = buildTraderSummaryTail(levels, current, currency);
          return (
            <div key={slug} className={styles.traderCard}>
              <div className={styles.traderMeta}>
                <div className={styles.portrait}>
                  <TarkovTraderThumb slug={slug} size={46} variant="portrait" />
                </div>
                <div className={styles.traderText}>
                  <div className={styles.traderName}>{name}</div>
                  <div className={styles.traderSummary}>
                    {current > 0 ? (
                      <>
                        当前 <span className={styles.traderCurrentLL}>LL{current}</span>
                      </>
                    ) : (
                      "未设置"
                    )}
                    {tail ? ` · ${tail}` : ""}
                  </div>
                </div>
              </div>

              <div className={styles.loyalty} role="radiogroup" aria-label={`${name} 好感`}>
                {LOYALTY_LEVELS.map((level) => {
                  const spec = traderLoyaltySpec(levels, level);
                  const cell = formatLoyaltyCell(spec, level, playerLevel);
                  const tooltip =
                    traderLoyaltyReqTitle(spec, currency) || `LL${level}：上游未定义该好感等级`;
                  const toneClass =
                    cell.tone === "met"
                      ? styles.reqMet
                      : cell.tone === "unmet"
                        ? styles.reqUnmet
                        : styles.reqUnset;
                  return (
                    <Tooltip key={level} title={tooltip} mouseEnterDelay={0.12}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={current === level}
                        className={`${styles.loyaltyBtn}${
                          current === level ? ` ${styles.loyaltyOn}` : ""
                        }`}
                        disabled={pending}
                        onClick={() => onSelectLoyalty(slug, level)}
                      >
                        <span className={styles.loyaltyLabel}>LL{level}</span>
                        <span className={`${styles.loyaltyReq} ${toneClass}`}>{cell.text}</span>
                      </button>
                    </Tooltip>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
