import { Avatar } from "antd";
import type {
  StrongholdCommunity,
  StrongholdMember,
} from "@/features/platforms/skland/api/strongholdApi";
import { StrongholdDiaryChart, type DiaryMemberPalette } from "./StrongholdDiaryChart";
import { EffectCaption } from "./StrongholdEffectPopup";
import { roleNamesLabel } from "./strongholdLabels";
import { versionLabel } from "./strongholdVersion";
import sharedStyles from "./ArknightsStronghold.module.css";
import styles from "./StrongholdDiary.module.css";

type Covenant = StrongholdCommunity["covenants"][number];
type Layer = StrongholdCommunity["layers"][number];
type VersionFor = (key?: string | null) => string;

const countFormat = new Intl.NumberFormat("zh-CN");
const memberColors = [
  "#20896f",
  "#bd7240",
  "#536aa4",
  "#a14f6b",
  "#70813e",
  "#397c98",
  "#947249",
  "#74598f",
];

function diaryMemberPalette(
  effects: StrongholdCommunity["strategies" | "covenants"][number][],
): DiaryMemberPalette {
  const members = new Map(
    effects.flatMap(({ contributors }) =>
      (contributors ?? []).map(({ member }) => [member.id, member] as const),
    ),
  );
  return new Map(
    [...members.entries()]
      .sort(([a], [b]) => a - b)
      .map(([id, member], index) => [
        id,
        {
          id,
          name: roleNamesLabel(member.role_names),
          color: memberColors[index] ?? `hsl(${(index * 137.5) % 360} 42% 43%)`,
        },
      ]),
  );
}

function covenantKey(covenant: Covenant | Layer) {
  return JSON.stringify([covenant.version_key, covenant.bond_id]);
}

export function DiaryMember({ member }: { member: StrongholdMember }) {
  return <span className={sharedStyles.member}>{roleNamesLabel(member.role_names)}</span>;
}

function Podium({
  ranking,
  matches,
}: {
  ranking: StrongholdCommunity["ranking"];
  matches: number;
}) {
  return (
    <section className={styles.podiumBand} aria-label="卫戍大王">
      <header className={styles.heading}>
        <h3>卫戍大王</h3>
        <span>共 {countFormat.format(matches)} 局</span>
      </header>
      {ranking.length ? (
        <ol className={styles.podium} aria-label="卫戍大王前三名">
          {ranking.slice(0, 3).map(({ rank, member, matches: played }) => {
            const name = roleNamesLabel(member.role_names);
            const count = countFormat.format(played);
            return (
              <li
                key={member.id}
                data-rank={rank}
                aria-label={`第 ${rank} 名，${name}，参战 ${count} 局`}
              >
                <div className={styles.podiumEntry}>
                  <span className={styles.portraitSlot} aria-hidden="true">
                    <span className={styles.portrait}>
                      <Avatar
                        shape="square"
                        src={member.avatar_url || undefined}
                        className={styles.avatar}
                      >
                        {Array.from(member.nickname || name)[0]}
                      </Avatar>
                      <span className={styles.medal}>{String(rank).padStart(2, "0")}</span>
                    </span>
                  </span>
                  <strong className={styles.roleName}>{name}</strong>
                  <small className={styles.rankCount}>参战 {count} 局</small>
                </div>
              </li>
            );
          })}
        </ol>
      ) : (
        <p className={styles.empty}>当前筛选暂无参战记录</p>
      )}
    </section>
  );
}

function CovenantTotals({ covenant, layer }: { covenant: Covenant; layer?: Layer }) {
  return (
    <>
      <EffectCaption>
        {covenant.matches > 0 && `覆盖 ${countFormat.format(covenant.matches)} 局 · `}
        {covenant.layers == null
          ? "视角叠层未知"
          : `战报视角累计 ${countFormat.format(covenant.layers)} 层`}
      </EffectCaption>
      {layer ? (
        <ul className={styles.contributions} aria-label="成员战报视角叠层">
          {layer.contributors.map(({ member, layers }) => (
            <li key={member.id}>
              <DiaryMember member={member} />
              <span>{countFormat.format(layers)} 层</span>
            </li>
          ))}
          {layer.unattributed_layers > 0 ? (
            <li>
              <span>未归属视角</span>
              <span>{countFormat.format(layer.unattributed_layers)} 层</span>
            </li>
          ) : null}
          {layer.team_layers != null ? (
            <li>
              <span>另计团队口径</span>
              <span>{countFormat.format(layer.team_layers)} 层</span>
            </li>
          ) : null}
        </ul>
      ) : null}
    </>
  );
}

export function StrongholdDiaryMetrics({ data }: { data: StrongholdCommunity }) {
  const { strategies = [], covenants = [], coverage } = data;
  const versions = new Map(
    data.versions.map((version) => [version.key, version.resource_revision]),
  );
  const versionFor: VersionFor = (key) => versionLabel(key, key ? versions.get(key) : undefined);
  const palette = diaryMemberPalette([...strategies, ...covenants]);
  const layers = new Map(data.layers.map((row) => [covenantKey(row), row]));
  return (
    <section className={styles.metrics} aria-label="统计总览">
      <Podium ranking={data.ranking} matches={coverage.matches} />
      <StrongholdDiaryChart
        kind="strategy"
        effects={strategies}
        palette={palette}
        versionFor={versionFor}
      />
      <StrongholdDiaryChart
        kind="bond"
        effects={covenants}
        palette={palette}
        versionFor={versionFor}
        detailsFor={(effect) => (
          <CovenantTotals covenant={effect} layer={layers.get(covenantKey(effect))} />
        )}
        footer={
          coverage.roles_with_conflicting_layers ? (
            <p className={styles.note}>
              {coverage.roles_with_conflicting_layers} 个对局视角的冲突层数未计入。
            </p>
          ) : null
        }
      />
    </section>
  );
}
