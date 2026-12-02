import { useId, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { DatabaseOutlined, FlagOutlined, LinkOutlined, UserOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Spin } from "antd";
import {
  fetchStrongholdChangelog,
  strongholdQueryKey,
  type StrongholdChangelogBond,
  type StrongholdChangelogBondRosterMember,
  type StrongholdChangelogDetail,
  type StrongholdChangelogEntry,
  type StrongholdChangelogOperatorPhase,
} from "@/features/platforms/skland/api/strongholdApi";
import { apiError } from "@/shared/api/apiError";
import { formatBeijing } from "@/shared/lib/time";
import { gameImageSrc } from "./assets";
import { BattleIcon } from "./StrongholdBattleUI";
import { strongholdRankIcon } from "./strongholdRankIcon";
import {
  changeKindLabels,
  groupBondRoster,
  groupChangelogEntry,
  sharedOperatorBonds,
  type ChangelogCard,
  type ChangelogCategory,
} from "./strongholdChangelogModel";
import styles from "./StrongholdChangelog.module.css";

const fallbackIcons = {
  strategy: FlagOutlined,
  bond: LinkOutlined,
  item: DatabaseOutlined,
  operator: UserOutlined,
};
const phaseLabels = { normal: "普通", elite: "精锐", both: "" };

function detailValue(value: StrongholdChangelogDetail["before"]): ReactNode {
  if (value === null) return "无";
  if (Array.isArray(value)) return value.length ? value.join("、") : "无";
  if (typeof value === "boolean") return value ? "是" : "否";
  return value;
}

function ChangeLines({
  kind,
  before,
  after,
}: {
  kind: ChangelogCard["kind"];
  before: ReactNode;
  after: ReactNode;
}) {
  return (
    <div className={styles.values}>
      {kind !== "added" && (
        <div className={styles.value} data-side="before">
          <span>旧</span>
          <div>{before}</div>
        </div>
      )}
      {kind !== "removed" && (
        <div className={styles.value} data-side="after">
          <span>新</span>
          <div>{after}</div>
        </div>
      )}
    </div>
  );
}

function ChangeFields({
  fields,
  kind,
}: {
  fields?: StrongholdChangelogDetail[];
  kind: ChangelogCard["kind"];
}) {
  if (!fields?.length) return null;
  return (
    <ul className={styles.fields}>
      {fields.map(({ label, before, after }) => (
        <li key={label}>
          <span className={styles.fieldLabel}>{label}</span>
          <ChangeLines kind={kind} before={detailValue(before)} after={detailValue(after)} />
        </li>
      ))}
    </ul>
  );
}

function RankIcon({ level }: { level: number }) {
  const icon = strongholdRankIcon(level);
  const label = `${level} 级商店`;
  return (
    <span className={styles.rankIcon} title={label}>
      {icon ? <img src={icon} alt={label} /> : <span aria-label={label}>{level}</span>}
    </span>
  );
}

function MembershipBadge({
  phase,
  kind,
}: {
  phase: StrongholdChangelogBondRosterMember["added_phase"];
  kind: "added" | "removed";
}) {
  if (!phase) return null;
  const stage = phaseLabels[phase];
  const label = stage ? `${changeKindLabels[kind]}（${stage}）` : changeKindLabels[kind];
  return (
    <span
      className={styles.memberSign}
      data-kind={kind}
      role="img"
      aria-label={label}
      title={label}
    >
      {kind === "added" ? "+" : "−"}
    </span>
  );
}

function RosterMember({ member }: { member: StrongholdChangelogBondRosterMember }) {
  const { char_id, name, shop_level, phase, added_phase, removed_phase } = member;
  let note = phaseLabels[added_phase ?? removed_phase ?? phase];
  if (added_phase && removed_phase) {
    note = `${phaseLabels[added_phase]}＋ / ${phaseLabels[removed_phase]}−`;
  }
  return (
    <li>
      <div className={styles.memberPicture}>
        <BattleIcon
          className={styles.memberAvatar}
          src={gameImageSrc("avatar", char_id)}
          fallback={<UserOutlined />}
        />
        {(added_phase || removed_phase) && (
          <div className={styles.memberSigns}>
            <MembershipBadge kind="added" phase={added_phase} />
            <MembershipBadge kind="removed" phase={removed_phase} />
          </div>
        )}
        <RankIcon level={shop_level} />
      </div>
      <span className={styles.memberName}>{name}</span>
      {note && <small>{note}</small>}
    </li>
  );
}

function BondRoster({ card }: { card: StrongholdChangelogBond }) {
  const members =
    card.roster ??
    card.members?.map(({ kind, ...member }) => ({
      ...member,
      added_phase: kind === "added" ? member.phase : null,
      removed_phase: kind === "removed" ? member.phase : null,
    })) ??
    [];
  if (card.roster?.length === 0) return null;
  const rows = groupBondRoster(members);
  return (
    <div className={styles.roster} role="group" aria-label={`${card.name}所属干员`}>
      {card.roster == null && <p className={styles.rosterUnavailable}>完整干员名单缺少历史留档</p>}
      {rows.map(({ level, members: sameLevel }) => (
        <div className={styles.rosterLevel} key={level}>
          <span className={styles.rosterLevelLabel}>{level} 级</span>
          <ul className={styles.members} aria-label={`${level} 级商店干员`}>
            {sameLevel.map((member) => (
              <RosterMember
                key={`${member.operator_id}:${member.added_phase ?? ""}:${member.removed_phase ?? ""}`}
                member={member}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function BondTags({ bonds }: { bonds: StrongholdChangelogOperatorPhase["bonds"] }) {
  if (!bonds.length) return null;
  return (
    <ul className={styles.bondTags} aria-label="干员盟约">
      {bonds.map((bond) => (
        <li data-kind={bond.kind} key={bond.id}>
          <BattleIcon
            className={styles.bondTagIcon}
            src={bond.icon_url}
            fallback={<LinkOutlined />}
          />
          {bond.kind !== "retained" && (
            <span role="img" aria-label={changeKindLabels[bond.kind]}>
              {bond.kind === "added" ? "+" : "−"}
            </span>
          )}
          {bond.name}
        </li>
      ))}
    </ul>
  );
}

function EffectList({ effects }: { effects: string[] }) {
  return effects.length
    ? effects.map((effect, index) => <div key={`${index}:${effect}`}>{effect}</div>)
    : "无";
}

function OperatorPhase({
  phase,
  kind,
  showBonds,
}: {
  phase: StrongholdChangelogOperatorPhase;
  kind: ChangelogCard["kind"];
  showBonds: boolean;
}) {
  return (
    <div className={styles.phase} data-phase={phase.phase}>
      {phaseLabels[phase.phase] && (
        <strong className={styles.phaseLabel}>{phaseLabels[phase.phase]}</strong>
      )}
      {showBonds && <BondTags bonds={phase.bonds} />}
      {phase.traits_changed && (
        <div className={styles.trait}>
          <span className={styles.fieldLabel}>特质</span>
          <ChangeLines
            kind={kind}
            before={<EffectList effects={phase.traits_before} />}
            after={<EffectList effects={phase.traits_after} />}
          />
        </div>
      )}
      <ChangeFields fields={phase.fields} kind={kind} />
    </div>
  );
}

function OperatorDetails({
  phases,
  kind,
}: {
  phases: StrongholdChangelogOperatorPhase[];
  kind: ChangelogCard["kind"];
}) {
  if (!phases.length) return null;
  const sharedBonds = sharedOperatorBonds(phases);
  const showPhases = phases.some(
    (phase) => phase.phase !== "both" || phase.traits_changed || phase.fields.length > 0,
  );
  return (
    <div className={styles.operatorDetails}>
      {!!sharedBonds?.length && (
        <div className={styles.sharedBonds}>
          <span className={styles.fieldLabel}>盟约</span>
          <BondTags bonds={sharedBonds} />
        </div>
      )}
      {showPhases && (
        <div className={styles.phases} data-compare={phases.length === 2 || undefined}>
          {phases.map((phase) => (
            <OperatorPhase
              key={phase.phase}
              phase={phase}
              kind={kind}
              showBonds={sharedBonds === null}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function Change({ card, category }: { card: ChangelogCard; category: ChangelogCategory }) {
  const FallbackIcon = fallbackIcons[category];
  const avatar = "char_id" in card && gameImageSrc("avatar", card.char_id);
  const skill = "skill_icon_id" in card && gameImageSrc("skill", card.skill_icon_id);
  const phases = "phases" in card ? card.phases : [];
  const changedTraits = phases.some((phase) => phase.traits_changed);
  const changedBonds = phases.some((phase) => phase.bonds.some((bond) => bond.kind !== "retained"));
  return (
    <li className={styles.change} data-category={category}>
      <BattleIcon
        className={styles.changeIcon}
        src={card.icon_url ?? (avatar || skill || null)}
        fallback={<FallbackIcon />}
      />
      <div className={styles.changeContent}>
        <div className={styles.changeTitle}>
          <strong>{card.name}</strong>
          <span className={styles.kind} data-kind={card.kind}>
            {changeKindLabels[card.kind]}
          </span>
          {card.kind === "modified" && changedTraits && (
            <span className={styles.indicator}>特质改动</span>
          )}
          {card.kind === "modified" && changedBonds && (
            <span className={styles.indicator} data-bond>
              盟约变动
            </span>
          )}
        </div>
        <ChangeFields fields={card.fields} kind={card.kind} />
      </div>
      {category === "bond" && <BondRoster card={card} />}
      {"phases" in card && <OperatorDetails phases={phases} kind={card.kind} />}
    </li>
  );
}

function jumpTo(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const heading = document.getElementById(id);
  if (!heading) return;
  event.preventDefault();
  heading.scrollIntoView({ block: "start" });
  heading.focus({ preventScroll: true });
}

function SectionLink({ id, children }: { id: string; children: ReactNode }) {
  return (
    <a href={`#${id}`} onClick={(event) => jumpTo(event, id)}>
      {children}
    </a>
  );
}

function EntryBody({
  entry,
  detailId,
  titleId,
}: {
  entry: StrongholdChangelogEntry;
  detailId: string;
  titleId: string;
}) {
  const groups = useMemo(() => groupChangelogEntry(entry), [entry]);
  const anchor = (key: string) => `stronghold-log-${key}`;
  return (
    <>
      <nav className={styles.toc} aria-label="更新日志目录">
        <p>本次更新</p>
        <ul>
          {groups.map(({ category, label, count, lists }) => (
            <li key={category}>
              <SectionLink id={anchor(category)}>
                <span>{label}</span>
                <small>{count}</small>
              </SectionLink>
              {category === "operator" && lists.length > 0 && (
                <ul className={styles.tocLevels}>
                  {lists.map(({ id, heading }) => (
                    <li key={id}>
                      <SectionLink id={anchor(id)}>{heading}</SectionLink>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      </nav>
      <article className={styles.detail} id={detailId} aria-labelledby={titleId}>
        <header className={styles.detailHeader}>
          <h3 id={titleId} tabIndex={-1}>
            {entry.version_label !== entry.version_id && (
              <span className={styles.versionLabel}>{entry.version_label}</span>
            )}
            {entry.previous_version_id && `${entry.previous_version_id} → `}
            {entry.version_id}
          </h3>
          <p className={styles.source}>
            {entry.collected_at ? (
              <>
                本站收录时间（北京时间）{" "}
                <time dateTime={entry.collected_at}>{formatBeijing(entry.collected_at)}</time>
              </>
            ) : (
              "历史留档 · 收录时间未记录"
            )}
          </p>
        </header>
        {groups.map(({ category, label, count, historicalGap, lists }) => (
          <section className={styles.group} key={category} aria-labelledby={anchor(category)}>
            <h4 id={anchor(category)} tabIndex={-1}>
              {label}
            </h4>
            {(historicalGap || count === 0) && (
              <p className={styles.emptyGroup}>{historicalGap ? "历史资料不足" : "本次无变化"}</p>
            )}
            {lists
              .filter(({ cards }) => cards.length)
              .map(({ id, heading, cards }) => (
                <div className={styles.changeSection} key={id}>
                  {heading && (
                    <h5 className={styles.shopLevel} id={anchor(id)} tabIndex={-1}>
                      {heading}
                    </h5>
                  )}
                  <ul className={styles.changeList}>
                    {cards.map((card) => (
                      <Change key={card.item_id} card={card} category={category} />
                    ))}
                  </ul>
                </div>
              ))}
          </section>
        ))}
      </article>
    </>
  );
}

export function StrongholdChangelog() {
  const detailId = useId();
  const titleId = useId();
  const [selectedId, setSelectedId] = useState<string>();
  const query = useQuery({
    queryKey: [...strongholdQueryKey, "changelog"],
    queryFn: ({ signal }) => fetchStrongholdChangelog(signal),
    retry: false,
  });
  const entries = query.data?.entries ?? [];
  const entry = entries.find((item) => item.id === selectedId) ?? entries[0];

  return (
    <section className={entry ? styles.changelog : styles.state} aria-label="更新日志">
      {query.isPending && (
        <div role="status" className={styles.loading}>
          <Spin size="small" />
          正在读取资源变更
        </div>
      )}
      {query.isError && (
        <div className={styles.error}>
          <Alert
            type="error"
            showIcon
            message={apiError(query.error, "更新日志加载失败")}
            action={
              <Button size="small" loading={query.isFetching} onClick={() => void query.refetch()}>
                重试
              </Button>
            }
          />
        </div>
      )}
      {!entry && query.isSuccess && <Empty description="暂无可比对的资源变更" />}
      {entry && (
        <>
          <ul className={styles.entries} aria-label="资源修订">
            {entries.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={item.id === entry.id}
                  aria-controls={detailId}
                  onClick={() => setSelectedId(item.id)}
                >
                  <span>
                    {item.version_label === item.version_id
                      ? item.version_id
                      : `${item.version_label} · ${item.version_id}`}
                  </span>
                  {item.collected_at ? (
                    <time dateTime={item.collected_at}>
                      {formatBeijing(item.collected_at, "YYYY-MM-DD HH:mm:ss")}
                    </time>
                  ) : (
                    <span className={styles.unknownTime}>历史留档</span>
                  )}
                </button>
              </li>
            ))}
          </ul>
          <EntryBody key={entry.id} entry={entry} detailId={detailId} titleId={titleId} />
        </>
      )}
    </section>
  );
}
