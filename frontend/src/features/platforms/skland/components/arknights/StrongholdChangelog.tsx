import { useId, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { DatabaseOutlined, FlagOutlined, LinkOutlined, UserOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Spin, Tooltip } from "antd";
import {
  fetchStrongholdChangelog,
  strongholdQueryKey,
  type StrongholdChangelogBond,
  type StrongholdChangelogBondRosterMember,
  type StrongholdChangelogDetail,
  type StrongholdChangelogEntry,
  type StrongholdChangelogOperator,
  type StrongholdChangelogOperatorPhase,
  type StrongholdChangelogOther,
} from "@/features/platforms/skland/api/strongholdApi";
import { apiError } from "@/shared/api/apiError";
import { formatBeijing } from "@/shared/lib/time";
import { gameImageSrc } from "./assets";
import { BattleIcon } from "./StrongholdBattleUI";
import { strongholdRankIcon } from "./strongholdRankIcon";
import {
  changeKindLabels,
  formatChangelogValue,
  groupBondRoster,
  groupChangelogEntry,
  groupOperatorBonds,
  hasBondRosterLevelChange,
  operatorFieldRows,
  phaseLabels,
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
          <ChangeLines
            kind={kind}
            before={formatChangelogValue(before)}
            after={formatChangelogValue(after)}
          />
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
  const stage = phase === "both" ? null : phaseLabels[phase];
  const label = stage ? `${changeKindLabels[kind]}（${stage}）` : changeKindLabels[kind];
  return (
    <span
      className={styles.memberSign}
      data-kind={kind}
      role="img"
      aria-label={label}
      title={label}
    >
      {changeKindLabels[kind]}
    </span>
  );
}

function RosterMember({
  member,
  alignRight = false,
}: {
  member: StrongholdChangelogBondRosterMember;
  alignRight?: boolean;
}) {
  const { char_id, name, shop_level, previous_shop_level, phase, added_phase, removed_phase } =
    member;
  const levelChanged = hasBondRosterLevelChange(member);
  const membershipChange =
    added_phase && removed_phase
      ? "mixed"
      : added_phase
        ? "added"
        : removed_phase
          ? "removed"
          : undefined;
  const changedForms = [
    [added_phase, "新增"],
    [removed_phase, "移除"],
  ].flatMap(([form, label]) =>
    form === "normal" || form === "elite" ? [`${phaseLabels[form]}${label}`] : [],
  );
  const note = changedForms.join(" / ") || (phase === "both" ? "" : phaseLabels[phase]);
  return (
    <li
      data-membership-change={membershipChange}
      data-level-changed={levelChanged || undefined}
      data-align-right={alignRight || undefined}
      title={levelChanged ? `${name}：商店等级 ${previous_shop_level} → ${shop_level}` : undefined}
    >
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
            {sameLevel.map((member, index) => (
              <RosterMember
                key={`${member.operator_id}:${member.added_phase ?? ""}:${member.removed_phase ?? ""}`}
                alignRight={index === sameLevel.findIndex(hasBondRosterLevelChange)}
                member={member}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function BondEffect({ card }: { card: StrongholdChangelogBond }) {
  if (card.fields?.some(({ label }) => label === "效果说明")) return null;
  return (
    <div className={styles.bondEffect}>
      <span className={styles.fieldLabel}>效果说明</span>
      <p>{card.description ?? "效果说明缺少历史留档"}</p>
    </div>
  );
}

function OperatorBondTags({ phases }: { phases: StrongholdChangelogOperatorPhase[] }) {
  const bonds = groupOperatorBonds(phases);
  if (!bonds.length) return null;
  return (
    <ul className={styles.bondTags} aria-label="干员盟约">
      {bonds.map(({ bond, phase }) => {
        const status = bond.kind === "retained" ? null : changeKindLabels[bond.kind];
        const form = phase === "both" ? null : phaseLabels[phase];
        return (
          <li key={`${bond.id}:${bond.kind}`}>
            <Tooltip
              placement="top"
              mouseEnterDelay={0.15}
              overlayStyle={{ maxWidth: "min(360px, calc(100vw - 24px))" }}
              trigger={["hover", "focus", "click"]}
              title={
                <div className={styles.bondTooltip}>
                  <strong>{bond.name}</strong>
                  {(status || form) && <small>{[status, form].filter(Boolean).join(" · ")}</small>}
                  <div>{bond.description ?? "效果说明缺少历史留档"}</div>
                </div>
              }
            >
              <button type="button" className={styles.bondTag} data-kind={bond.kind}>
                <BattleIcon
                  className={styles.bondTagIcon}
                  src={bond.icon_url}
                  fallback={<LinkOutlined />}
                />
                {bond.name}
                {status && <span className={styles.bondTagStatus}>{status}</span>}
                {form && <small>{form}</small>}
              </button>
            </Tooltip>
          </li>
        );
      })}
    </ul>
  );
}

function ProfileValue({ value, previous }: { value: ReactNode; previous?: ReactNode }) {
  return previous === undefined ? (
    <>{value}</>
  ) : (
    <div className={styles.profileChange}>
      <del>
        <span className={styles.srOnly}>旧值 </span>
        {previous}
      </del>
      <ins>
        <span className={styles.srOnly}>新值 </span>
        {value}
      </ins>
    </div>
  );
}

function ProfileFields({
  current,
  fields,
  kind,
}: {
  current: StrongholdChangelogOperatorPhase["current_fields"];
  fields?: StrongholdChangelogDetail[];
  kind: ChangelogCard["kind"];
}) {
  const rows = operatorFieldRows(current, fields, kind);
  if (!rows.length) return null;
  return (
    <dl className={styles.profileFields}>
      {rows.map(({ label, previous, value }) => (
        <div key={label} data-wide={label.length > 8 || undefined}>
          <dt>{label}</dt>
          <dd>
            <ProfileValue
              previous={previous !== undefined ? formatChangelogValue(previous) : undefined}
              value={formatChangelogValue(value)}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function LoadoutValue({ value, icons }: { value: string; icons?: readonly string[] }) {
  if (!icons?.length) return value;
  return (
    <span className={styles.loadoutValue}>
      <BattleIcon
        className={styles.loadoutIcon}
        src={icons[0]}
        fallbackSources={icons.slice(1)}
        fallback={null}
      />
      <span>{value}</span>
    </span>
  );
}

type OperatorFieldRow = ReturnType<typeof operatorFieldRows>[number];
type OperatorFieldIcons = NonNullable<StrongholdChangelogOperator["field_icons"]>[string];

function LoadoutChangeValue({ row, icons }: { row: OperatorFieldRow; icons?: OperatorFieldIcons }) {
  return (
    <ProfileValue
      previous={
        row.previous !== undefined ? (
          <LoadoutValue value={formatChangelogValue(row.previous)} icons={icons?.before} />
        ) : undefined
      }
      value={<LoadoutValue value={formatChangelogValue(row.value)} icons={icons?.after} />}
    />
  );
}

function ShopRankValue({ row }: { row: OperatorFieldRow }) {
  const current = typeof row.value === "number" ? row.value : null;
  const previous =
    typeof row.previous === "number" && Number.isInteger(row.previous) ? row.previous : null;
  if (current == null || !Number.isInteger(current) || current < 1) {
    return <LoadoutChangeValue row={row} />;
  }
  const changed = previous != null && previous !== current;
  const label = changed
    ? `商店等级从 ${previous} 级变更为 ${current} 级`
    : `商店等级 ${current} 级`;
  return (
    <span className={styles.shopRanks} role="img" aria-label={label}>
      {previous != null && changed && (
        <>
          <RankIcon level={previous} />
          <span className={styles.shopRankArrow} aria-hidden="true">
            →
          </span>
        </>
      )}
      <RankIcon level={current} />
    </span>
  );
}

function OperatorLoadout({ card }: { card: StrongholdChangelogOperator }) {
  const rows = operatorFieldRows(
    { 商店等级: card.shop_level, ...card.current_fields },
    card.fields,
    card.kind,
  ).filter(({ label }) => !label.startsWith("替补"));
  return (
    <dl className={styles.operatorLoadout} aria-label="干员预设配置">
      {rows.map(({ label, previous, value }) => {
        const shop = label === "商店等级";
        const extra = !shop && label !== "预设技能" && label !== "预设模组";
        const icons = card.field_icons?.[label];
        return (
          <div key={label} data-shop={shop || undefined} data-extra={extra || undefined}>
            <dt>{label}</dt>
            <dd>
              {shop ? (
                <ShopRankValue row={{ label, previous, value }} />
              ) : (
                <LoadoutChangeValue row={{ label, previous, value }} icons={icons} />
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function EffectList({ effects }: { effects: string[] }) {
  return effects.length ? (
    <span className={styles.effectList}>
      {effects.map((effect, index) => (
        <span key={`${index}:${effect}`}>{effect}</span>
      ))}
    </span>
  ) : (
    "无"
  );
}

function OperatorPhase({
  phase,
  kind,
}: {
  phase: StrongholdChangelogOperatorPhase;
  kind: ChangelogCard["kind"];
}) {
  const traits = phase.current_traits ?? (phase.traits_changed ? phase.traits_after : null);
  return (
    <section className={styles.phase} aria-label={`${phaseLabels[phase.phase]}干员资料`}>
      <strong className={styles.phaseLabel}>{phaseLabels[phase.phase]}</strong>
      <ProfileFields current={phase.current_fields} fields={phase.fields} kind={kind} />
      {traits !== null && (
        <div className={styles.trait}>
          <span className={styles.fieldLabel}>特质</span>
          <ProfileValue
            previous={
              kind === "modified" && phase.traits_changed ? (
                <EffectList effects={phase.traits_before} />
              ) : undefined
            }
            value={<EffectList effects={traits} />}
          />
        </div>
      )}
    </section>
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
  return (
    <div className={styles.operatorDetails}>
      {phases.every((phase) => phase.current_fields == null) && (
        <p className={styles.rosterUnavailable}>完整干员资料缺少历史留档</p>
      )}
      <div className={styles.phases} data-compare={phases.length === 2 || undefined}>
        {phases.map((phase) => (
          <OperatorPhase key={phase.phase} phase={phase} kind={kind} />
        ))}
      </div>
    </div>
  );
}

type ChangelogVisualCategory = Exclude<ChangelogCategory, "other">;

function Change({ card, category }: { card: ChangelogCard; category: ChangelogVisualCategory }) {
  const FallbackIcon = fallbackIcons[category];
  const operator = "phases" in card ? card : null;
  const avatar = operator && gameImageSrc("avatar", operator.char_id);
  const skill = "skill_icon_id" in card && gameImageSrc("skill", card.skill_icon_id);
  const showLoadout = operator !== null && operator.kind !== "removed";
  return (
    <li className={styles.change} data-category={category}>
      <div className={styles.changeHeader} data-loadout={showLoadout || undefined}>
        <BattleIcon
          className={styles.changeIcon}
          kind={category === "bond" ? "bond" : undefined}
          src={card.icon_url ?? (avatar || skill || null)}
          fallback={<FallbackIcon />}
        />
        <div className={styles.changeContent}>
          <div className={styles.changeTitle}>
            <strong>{card.name}</strong>
            {!operator && (
              <span className={styles.kind} data-kind={card.kind}>
                {changeKindLabels[card.kind]}
              </span>
            )}
          </div>
          {operator ? (
            <OperatorBondTags phases={operator.phases} />
          ) : (
            <>
              {category === "bond" && <BondEffect card={card} />}
              <ChangeFields fields={card.fields} kind={card.kind} />
            </>
          )}
        </div>
        {showLoadout && <OperatorLoadout card={operator} />}
      </div>
      {category === "bond" && <BondRoster card={card} />}
      {showLoadout && <OperatorDetails phases={operator.phases} kind={operator.kind} />}
    </li>
  );
}

function OtherChange({ card }: { card: StrongholdChangelogOther }) {
  return (
    <li className={styles.otherChange} data-category="other">
      <div className={styles.otherHeader}>
        <strong>{card.name}</strong>
        <span className={styles.kind} data-kind={card.kind}>
          {changeKindLabels[card.kind]}
        </span>
      </div>
      <dl className={styles.otherFields}>
        {(card.fields ?? []).map(({ label, before, after }) => {
          const icons = card.field_icons?.[label];
          const displayLabel = label === "替补干员" ? "替补" : label.replace(/^替补预设/, "");
          return (
            <div key={label}>
              <dt>{displayLabel}</dt>
              <dd>
                <ChangeLines
                  kind={card.kind}
                  before={
                    <LoadoutValue value={formatChangelogValue(before)} icons={icons?.before} />
                  }
                  after={<LoadoutValue value={formatChangelogValue(after)} icons={icons?.after} />}
                />
              </dd>
            </div>
          );
        })}
      </dl>
    </li>
  );
}

function jumpTo(event: MouseEvent<HTMLAnchorElement>, id: string) {
  if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  const heading = document.getElementById(id);
  const scroller = heading?.closest<HTMLElement>("#app-main");
  if (!heading || !scroller) return;
  event.preventDefault();
  // scrollIntoView also moves the document if the last section cannot align near the top.
  const offset = Number.parseFloat(getComputedStyle(heading).scrollMarginBlockStart) || 0;
  scroller.scrollTo({
    top:
      scroller.scrollTop +
      heading.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      scroller.clientTop -
      offset,
  });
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
          {groups.map(({ category, label, count, kinds }) => (
            <li key={category}>
              <SectionLink id={anchor(category)}>
                <span>{label}</span>
                <small>{count}</small>
              </SectionLink>
              {kinds.length > 0 && (
                <ul className={styles.tocKinds}>
                  {kinds.map(({ id, label: kindLabel }) => (
                    <li key={id}>
                      <SectionLink id={anchor(id)}>{kindLabel}</SectionLink>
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
            {entry.effective_at ? (
              <>
                实际更新时间（北京时间）{" "}
                <time dateTime={entry.effective_at}>{formatBeijing(entry.effective_at)}</time>
              </>
            ) : (
              "上游未提供实际更新时间"
            )}
          </p>
        </header>
        {groups.map(({ category, label, count, historicalGap, kinds }) => (
          <section
            className={styles.group}
            key={category}
            data-section={category}
            aria-labelledby={anchor(category)}
          >
            <h4 id={anchor(category)} tabIndex={-1}>
              {label}
            </h4>
            {(historicalGap || count === 0) && (
              <p className={styles.emptyGroup}>{historicalGap ? "历史资料不足" : "本次无变化"}</p>
            )}
            {kinds.map(({ id, label: kindLabel, lists }) => (
              <div className={styles.changeSection} key={id}>
                <h5 className={styles.kindHeading} id={anchor(id)} tabIndex={-1}>
                  {kindLabel}
                </h5>
                {lists.map(({ id: listId, heading, shopLevel, cards }) => (
                  <div className={styles.changeBatch} key={listId}>
                    {heading && (
                      <h6 className={styles.shopLevel} id={anchor(listId)} tabIndex={-1}>
                        {shopLevel != null && <RankIcon level={shopLevel} />}
                        {heading}
                      </h6>
                    )}
                    <ul className={styles.changeList}>
                      {cards.map((card) =>
                        category === "other" ? (
                          <OtherChange key={card.item_id} card={card as StrongholdChangelogOther} />
                        ) : (
                          <Change
                            key={card.item_id}
                            card={card}
                            category={category as ChangelogVisualCategory}
                          />
                        ),
                      )}
                    </ul>
                  </div>
                ))}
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
                  {item.effective_at ? (
                    <time dateTime={item.effective_at}>
                      {formatBeijing(item.effective_at, "YYYY-MM-DD HH:mm:ss")}
                    </time>
                  ) : (
                    <span className={styles.unknownTime}>时间未提供</span>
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
