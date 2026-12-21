import { FlagOutlined, LinkOutlined, UserOutlined } from "@ant-design/icons";
import type { PropsWithChildren } from "react";
import type {
  StrongholdDiaryEffectHistory,
  StrongholdDiaryEffectRevision,
  StrongholdDiaryEffectVersion,
} from "@/features/platforms/skland/api/strongholdApi";
import { gameImageSrc, professionIconSrc } from "./assets";
import { PROFESSION_CLASS_FILE } from "./constants";
import { BattleIcon, VersionBadge } from "./StrongholdBattleUI";
import { EffectCaption, EffectContent, EffectPopup } from "./StrongholdEffectPopup";
import { strongholdRankIcon } from "./strongholdRankIcon";
import { versionLabel } from "./strongholdVersion";
import styles from "./StrongholdDiary.module.css";

type Effect = {
  name?: string | null;
  icon_url?: string | null;
  description?: string | null;
  effect_history?: StrongholdDiaryEffectHistory | null;
  char_id?: string | null;
};
type Kind = "strategy" | "bond" | "operator";
type Trait = NonNullable<StrongholdDiaryEffectVersion["normal_traits"]>[number];
type BondOperator = NonNullable<StrongholdDiaryEffectVersion["operators"]>[number];

const occupationNames: Readonly<Record<string, string>> = {
  PIONEER: "先锋",
  WARRIOR: "近卫",
  TANK: "重装",
  SNIPER: "狙击",
  CASTER: "术师",
  MEDIC: "医疗",
  SUPPORT: "辅助",
  SPECIAL: "特种",
};

const branchDecals = import.meta.glob<string>("../../assets/stronghold/branch_*.png", {
  eager: true,
  import: "default",
  query: "?url",
});

function EffectIcon({
  kind,
  src,
  charId,
}: {
  kind: Kind;
  src?: string | null;
  charId?: string | null;
}) {
  if (kind === "operator") {
    return (
      <BattleIcon
        kind="bond"
        src={src ?? gameImageSrc("avatar", charId)}
        fallback={<UserOutlined />}
      />
    );
  }
  return (
    <BattleIcon
      kind={kind}
      src={src}
      fallback={kind === "strategy" ? <FlagOutlined /> : undefined}
    />
  );
}

function cardRevisions(version: StrongholdDiaryEffectVersion): StrongholdDiaryEffectRevision[] {
  if (version.revisions?.length) return version.revisions;
  return [
    {
      version_id: version.version_id,
      resource_revision: version.resource_revision,
      revision_at: version.revision_at,
    },
  ];
}

function revisionLabels(revisions: StrongholdDiaryEffectRevision[]) {
  return revisions.map(({ version_id, resource_revision, revision_at }) => {
    if (!resource_revision) return version_id;
    const label = versionLabel(version_id, resource_revision);
    const sameDay = revisions.filter(
      (item) => item.resource_revision?.day === resource_revision.day,
    );
    if (!revision_at || sameDay.length < 2) return label;
    const minute = revision_at.slice(11, 16);
    const sameMinute = sameDay.filter((item) => item.revision_at?.slice(11, 16) === minute);
    return `${label} ${sameMinute.length > 1 ? revision_at.slice(11, 19) : minute}`;
  });
}

function RosterChipGroup({
  label,
  rows,
  change,
}: {
  label: string;
  rows: BondOperator[];
  change?: "added" | "removed";
}) {
  return (
    <div className={styles.effectRosterGroup}>
      <strong>{label}</strong>
      <ul className={styles.effectRosterList}>
        {rows.map((operator, index) => (
          <li
            className={styles.effectRosterChip}
            data-change={change}
            key={`${operator.id}-${operator.char_id}-${index}`}
          >
            <BattleIcon
              className={styles.effectRosterAvatar}
              src={gameImageSrc("avatar", operator.char_id)}
              fallback={<UserOutlined />}
            />
            <span>{operator.name || operator.char_id}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function CovenantRoster({ version }: { version: StrongholdDiaryEffectVersion }) {
  if (version.show_operators === false) return null;
  const { operators, added_operators, removed_operators } = version;
  return (
    <div className={styles.effectRoster}>
      {operators?.length ? (
        <RosterChipGroup label="所属干员" rows={operators} />
      ) : (
        <div className={styles.effectRosterGroup}>
          <strong>所属干员</strong>{" "}
          <span className={styles.operatorEmpty}>{operators ? "无" : "资料未收录"}</span>
        </div>
      )}
      {added_operators?.length ? (
        <RosterChipGroup label="加入" rows={added_operators} change="added" />
      ) : null}
      {removed_operators?.length ? (
        <RosterChipGroup label="移出" rows={removed_operators} change="removed" />
      ) : null}
    </div>
  );
}

function traitSignature(traits?: Trait[] | null) {
  if (!traits) return null;
  return JSON.stringify(
    traits.map(({ id, name, description }) => [id, name ?? "", description ?? ""]),
  );
}

function TraitList({ label, traits }: { label: string; traits: Trait[] }) {
  return (
    <div className={styles.operatorSection}>
      <strong>{label}</strong>
      {traits.length ? (
        <div className={styles.operatorTraits}>
          {traits.map((trait, index) => (
            <div className={styles.operatorTrait} key={`${trait.id}-${index}`}>
              <BattleIcon
                className={styles.operatorTraitIcon}
                src={trait.icon_url}
                fallback={<LinkOutlined />}
              />
              <div>
                <strong>{trait.name || trait.id}</strong>
                {trait.description ? <p>{trait.description}</p> : null}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <span className={styles.operatorEmpty}>无</span>
      )}
    </div>
  );
}

function OperatorBaseInfo({
  version,
  fallbackName,
  charId,
}: {
  version: StrongholdDiaryEffectVersion;
  fallbackName: string;
  charId?: string | null;
}) {
  const profession =
    version.profession &&
    Object.prototype.hasOwnProperty.call(PROFESSION_CLASS_FILE, version.profession)
      ? professionIconSrc(version.profession)
      : undefined;
  const occupation =
    version.profession && Object.prototype.hasOwnProperty.call(occupationNames, version.profession)
      ? occupationNames[version.profession]
      : undefined;
  const branchIcon =
    (version.branch_id
      ? branchDecals[`../../assets/stronghold/branch_${version.branch_id}.png`]
      : undefined) ?? profession;
  const rankIcon = strongholdRankIcon(version.tier);
  const normal = version.normal_traits;
  const elite = version.elite_traits;
  const sameTraits =
    normal != null && elite != null && traitSignature(normal) === traitSignature(elite);

  return (
    <EffectContent
      icon={<EffectIcon kind="operator" src={version.icon_url} charId={charId} />}
      name={version.name || fallbackName}
      eyebrow={
        <span className={styles.operatorMeta}>
          {profession || occupation ? (
            <span className={styles.operatorMetaItem}>
              {profession ? (
                <img className={styles.operatorMetaIcon} src={profession} alt="" />
              ) : null}
              {occupation}
            </span>
          ) : null}
          {branchIcon || version.branch_name ? (
            <span className={styles.operatorMetaItem}>
              {branchIcon ? (
                <img className={styles.operatorMetaIcon} src={branchIcon} alt="" />
              ) : null}
              {version.branch_name}
            </span>
          ) : null}
          {version.tier != null ? (
            <span className={styles.operatorMetaItem}>
              {rankIcon ? <img className={styles.operatorRankIcon} src={rankIcon} alt="" /> : null}
              {version.tier} 阶
            </span>
          ) : null}
        </span>
      }
      description=""
    >
      {version.bonds ? (
        <div className={styles.operatorSection}>
          <strong>所属盟约</strong>
          {version.bonds.length ? (
            <div className={styles.operatorBonds}>
              {version.bonds.map((bond) => (
                <span className={styles.operatorBondTag} key={bond.bond_id}>
                  <BattleIcon
                    className={styles.operatorBondIcon}
                    src={bond.icon_url}
                    fallback={<LinkOutlined />}
                  />
                  <span>{bond.name || bond.bond_id}</span>
                </span>
              ))}
            </div>
          ) : (
            <span className={styles.operatorEmpty}>无</span>
          )}
        </div>
      ) : null}
      {sameTraits ? (
        <TraitList label="特质" traits={normal} />
      ) : (
        <>
          {normal ? <TraitList label={elite ? "普通特质" : "特质"} traits={normal} /> : null}
          {elite ? <TraitList label="精锐特质" traits={elite} /> : null}
        </>
      )}
      {!normal && !elite ? (
        <div className={styles.operatorSection}>
          <strong>特质</strong>
          <span className={styles.operatorEmpty}>资料未收录</span>
        </div>
      ) : null}
    </EffectContent>
  );
}

export function StrongholdDiaryEffectPopup({
  className,
  label,
  kind,
  effect,
  fallbackName,
  fallbackVersion,
  children,
}: PropsWithChildren<{
  className: string;
  label: string;
  kind: Kind;
  effect: Effect;
  fallbackName: string;
  fallbackVersion: string;
}>) {
  const history = effect.effect_history;
  const missingEffect =
    kind === "strategy"
      ? "同版本策略效果未收录"
      : kind === "bond"
        ? "同版本盟约效果未收录"
        : "同版本干员基础资料未收录";
  const versions = history?.versions ?? [];
  const expanded = versions.map(cardRevisions);
  const flatRevisions = expanded.flat();
  const flatLabels = revisionLabels(flatRevisions);
  let cursor = 0;
  const cardLabels = expanded.map((revs) => {
    const slice = flatLabels.slice(cursor, cursor + revs.length);
    cursor += revs.length;
    return slice;
  });

  return (
    <EffectPopup
      className={className}
      label={label}
      version={versions.length ? undefined : fallbackVersion}
      content={
        <>
          {history?.reference && <EffectCaption>版本参考 · 检索日期早于该版本开放</EffectCaption>}
          {history?.has_gap && versions.length > 0 && (
            <EffectCaption>
              {kind === "bond"
                ? "检索范围内部分日期或干员归属资料未收录"
                : kind === "operator"
                  ? "检索范围内部分版本干员基础资料未收录"
                  : "检索范围内部分版本资料未收录"}
            </EffectCaption>
          )}
          {versions.length ? (
            <div className={styles.effectHistory} role="group" aria-label="效果版本">
              {versions.map((version, index) => {
                const labels = cardLabels[index];
                return (
                  <section
                    className={styles.effectCard}
                    aria-label={`版本 ${labels.join("、")}`}
                    key={`${version.revision_at ?? version.version_id}/${index}`}
                  >
                    {kind === "operator" ? (
                      <OperatorBaseInfo
                        version={version}
                        fallbackName={fallbackName}
                        charId={effect.char_id}
                      />
                    ) : (
                      <EffectContent
                        icon={<EffectIcon kind={kind} src={version.icon_url} />}
                        name={version.name || fallbackName}
                        description={version.description || missingEffect}
                      >
                        {kind === "bond" && <CovenantRoster version={version} />}
                      </EffectContent>
                    )}
                    <div className={styles.effectCardVersion}>
                      {version.partial && <small>资料不全</small>}
                      {labels.map((badgeLabel, badgeIndex) => (
                        <VersionBadge key={`${badgeLabel}-${badgeIndex}`} label={badgeLabel} />
                      ))}
                    </div>
                  </section>
                );
              })}
              {history && history.older_count > 0 && (
                <div className={styles.effectOmitted}>… 另有 {history.older_count} 个较早版本</div>
              )}
            </div>
          ) : (
            <EffectContent
              icon={<EffectIcon kind={kind} src={effect.icon_url} charId={effect.char_id} />}
              name={effect.name || fallbackName}
              description={
                history?.has_gap
                  ? "该范围内暂无可确认的版本资料"
                  : effect.description || missingEffect
              }
            />
          )}
        </>
      }
    >
      {children}
    </EffectPopup>
  );
}
