import { FlagOutlined } from "@ant-design/icons";
import type { PropsWithChildren, ReactNode } from "react";
import type {
  StrongholdDiaryEffectHistory,
  StrongholdDiaryEffectVersion,
} from "@/features/platforms/skland/api/strongholdApi";
import { BattleIcon, VersionBadge } from "./StrongholdBattleUI";
import { EffectCaption, EffectContent, EffectPopup } from "./StrongholdEffectPopup";
import { versionLabel } from "./strongholdVersion";
import styles from "./StrongholdDiary.module.css";

type Effect = {
  name?: string | null;
  icon_url?: string | null;
  description?: string | null;
  effect_history?: StrongholdDiaryEffectHistory | null;
};
type Kind = "strategy" | "bond";

function EffectIcon({ kind, src }: { kind: Kind; src?: string | null }) {
  return (
    <BattleIcon
      kind={kind}
      src={src}
      fallback={kind === "strategy" ? <FlagOutlined /> : undefined}
    />
  );
}

function revisionLabels(versions: StrongholdDiaryEffectVersion[]) {
  return versions.map(({ version_id, resource_revision, revision_at }) => {
    if (!resource_revision) return version_id;
    const label = versionLabel(version_id, resource_revision);
    const sameDay = versions.filter(
      (version) => version.resource_revision?.day === resource_revision.day,
    );
    if (!revision_at || sameDay.length < 2) return label;
    const minute = revision_at.slice(11, 16);
    const sameMinute = sameDay.filter((version) => version.revision_at?.slice(11, 16) === minute);
    return `${label} ${sameMinute.length > 1 ? revision_at.slice(11, 19) : minute}`;
  });
}

function CovenantRoster({ version }: { version: StrongholdDiaryEffectVersion }) {
  if (version.show_operators === false) return null;
  const { operators, added_operators, removed_operators } = version;
  const names = (rows: NonNullable<typeof operators>) =>
    rows.map(({ name, char_id }) => name || char_id).join("、");
  return (
    <div className={styles.effectRoster}>
      <div>
        <strong>所属干员</strong> {operators ? names(operators) || "无" : "资料未收录"}
      </div>
      {added_operators?.length ? (
        <div>
          <strong>加入</strong> {names(added_operators)}
        </div>
      ) : null}
      {removed_operators?.length ? (
        <div>
          <strong>移出</strong> {names(removed_operators)}
        </div>
      ) : null}
    </div>
  );
}

export function StrongholdDiaryEffectPopup({
  className,
  label,
  kind,
  effect,
  fallbackName,
  fallbackVersion,
  totals,
  children,
}: PropsWithChildren<{
  className: string;
  label: string;
  kind: Kind;
  effect: Effect;
  fallbackName: string;
  fallbackVersion: string;
  totals: ReactNode;
}>) {
  const history = effect.effect_history;
  const missingEffect = kind === "strategy" ? "同版本策略效果未收录" : "同版本盟约效果未收录";
  const versions = history?.versions ?? [];
  const labels = revisionLabels(versions);
  return (
    <EffectPopup
      className={className}
      label={label}
      version={versions.length ? undefined : fallbackVersion}
      scrollablePreview={Boolean(history)}
      content={
        <>
          {history?.reference && <EffectCaption>版本参考 · 检索日期早于该版本开放</EffectCaption>}
          {history?.has_gap && versions.length > 0 && (
            <EffectCaption>
              {kind === "bond"
                ? "检索范围内部分日期或干员归属资料未收录"
                : "检索范围内部分版本资料未收录"}
            </EffectCaption>
          )}
          {versions.length ? (
            <div className={styles.effectHistory} role="group" aria-label="效果版本">
              {versions.map((version, index) => (
                <section
                  className={styles.effectCard}
                  aria-label={`版本 ${labels[index]}`}
                  key={`${version.revision_at ?? version.version_id}/${index}`}
                >
                  <div className={styles.effectCardVersion}>
                    {version.partial && <small>资料不全</small>}
                    <VersionBadge label={labels[index]} />
                  </div>
                  <EffectContent
                    icon={<EffectIcon kind={kind} src={version.icon_url} />}
                    name={version.name || fallbackName}
                    description={version.description || missingEffect}
                  >
                    {kind === "bond" && <CovenantRoster version={version} />}
                  </EffectContent>
                </section>
              ))}
              {history && history.older_count > 0 && (
                <div className={styles.effectOmitted}>… 另有 {history.older_count} 个较早版本</div>
              )}
            </div>
          ) : (
            <EffectContent
              icon={<EffectIcon kind={kind} src={effect.icon_url} />}
              name={effect.name || fallbackName}
              description={
                history?.has_gap
                  ? "该范围内暂无可确认的版本资料"
                  : effect.description || missingEffect
              }
            />
          )}
          {history ? (
            <div className={styles.effectTotals} role="group" aria-label="检索范围合计">
              <strong>检索范围合计</strong>
              {totals}
            </div>
          ) : (
            totals
          )}
        </>
      }
    >
      {children}
    </EffectPopup>
  );
}
