import { Avatar } from "antd";
import type {
  StrongholdCommunity,
  StrongholdMember,
} from "@/features/platforms/skland/api/strongholdApi";
import { StrongholdDiaryChart } from "./StrongholdDiaryChart";
import { roleNamesLabel } from "./strongholdLabels";
import { versionLabel } from "./strongholdVersion";
import sharedStyles from "./ArknightsStronghold.module.css";
import styles from "./StrongholdDiary.module.css";

type VersionFor = (key?: string | null) => string;

const countFormat = new Intl.NumberFormat("zh-CN");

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

export function StrongholdDiaryMetrics({ data }: { data: StrongholdCommunity }) {
  const { strategies = [], covenants = [], operators = [], coverage } = data;
  const versions = new Map(
    data.versions.map((version) => [version.key, version.resource_revision]),
  );
  const versionFor: VersionFor = (key) => versionLabel(key, key ? versions.get(key) : undefined);
  return (
    <section className={styles.metrics} aria-label="统计总览">
      <Podium ranking={data.ranking} matches={coverage.matches} />
      <StrongholdDiaryChart kind="strategy" effects={strategies} versionFor={versionFor} />
      <StrongholdDiaryChart
        kind="bond"
        effects={covenants}
        versionFor={versionFor}
        footer={
          coverage.roles_with_conflicting_layers ? (
            <p className={styles.note}>
              {coverage.roles_with_conflicting_layers} 个对局视角的冲突层数未计入。
            </p>
          ) : null
        }
      />
      <StrongholdDiaryChart kind="operator" effects={operators} versionFor={versionFor} />
    </section>
  );
}
