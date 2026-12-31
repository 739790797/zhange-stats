import { useMemo } from "react";
import {
  EnvironmentOutlined,
  EyeOutlined,
  HeartOutlined,
  LineChartOutlined,
} from "@ant-design/icons";
import { Alert, Spin } from "antd";
import { useQuery } from "@tanstack/react-query";
import { fetchTarkovBossDetail, fetchTarkovBosses } from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { safeHttpUrl } from "@/shared/lib/safeHttpUrl";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useTarkovDocumentTitle } from "@/features/guides/tarkov/hooks/useTarkovDocumentTitle";
import {
  showBossKindBadge,
  TARKOV_BOSS_KIND_LABELS,
} from "@/features/guides/tarkov/model/tarkovBossKinds";
import { buildBossPortraitIndex } from "@/features/guides/tarkov/model/tarkovBossHeatmap";
import { Link } from "react-router-dom";
import { tarkovBossHref } from "@/features/guides/tarkov/model/tarkovHomeNav";
import {
  escortQtyLabel,
  resolveBossSpawnGroups,
  spawnGroupComboNumbers,
  type BossSpawnEscortChip,
} from "@/features/guides/tarkov/model/tarkovBossSpawnGroups";
import styles from "./TarkovBossPanel.module.css";
import {
  TarkovBossEscortChips,
  TarkovBossLocationChips,
  TarkovBossMapChips,
} from "./TarkovBossSpawnChips";
import { TarkovBossEquipment } from "./TarkovBossEquipment";
import { TarkovBossSpawnMap } from "./TarkovBossSpawnMap";

type Props = {
  slug: string;
};

export function TarkovBossPanel({ slug }: Props) {
  const gameMode = useTarkovGameMode();
  const detailQuery = useQuery({
    queryKey: ["guides-tarkov-boss", gameMode, slug],
    queryFn: () => fetchTarkovBossDetail(slug),
    staleTime: 60_000,
    retry: 1,
    enabled: Boolean(slug),
  });
  const catalogQuery = useQuery({
    queryKey: ["guides-tarkov-bosses", gameMode],
    queryFn: fetchTarkovBosses,
    staleTime: 5 * 60_000,
  });
  const portraits = useMemo(
    () => buildBossPortraitIndex(catalogQuery.data?.items ?? []),
    [catalogQuery.data?.items],
  );
  useTarkovDocumentTitle(detailQuery.data?.name || "");

  if (detailQuery.isLoading) {
    return (
      <div className={styles.status}>
        <Spin />
      </div>
    );
  }

  if (detailQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="BOSS 页加载失败"
        description={apiError(detailQuery.error, "BOSS 页加载失败")}
      />
    );
  }

  const detail = detailQuery.data;
  if (!detail) return null;

  const spawnGroups = resolveBossSpawnGroups(detail);
  const comboNumbers = spawnGroupComboNumbers(spawnGroups);
  const hasEscortWaves = spawnGroups.some((group) => group.isEscortWave);
  const foldedMobs = detail.folded_mobs ?? [];
  const hasFoldedMobs = foldedMobs.length > 1;
  const wikiHref = safeHttpUrl(detail.wiki_link);

  return (
    <div className={styles.stack}>
      <section className={styles.hero}>
        <div className={styles.heroTop}>
          <div>
            <div className={styles.headRow}>
              {showBossKindBadge(detail.id, detail.parent_ids) ? (
                <span className={styles.badge}>{TARKOV_BOSS_KIND_LABELS.boss}</span>
              ) : null}
              <h2 className={styles.name}>{detail.name}</h2>
              {wikiHref ? (
                <a className={styles.wiki} href={wikiHref} target="_blank" rel="noreferrer">
                  Wiki
                </a>
              ) : null}
            </div>
            {detail.bio ? <p className={styles.bio}>{detail.bio}</p> : null}
            {detail.description ? (
              <>
                <span className={styles.sectionLabel}>行为</span>
                <p className={styles.desc}>{detail.description}</p>
              </>
            ) : null}
            <div className={styles.stats}>
              <div>
                <div className={styles.statLabel}>
                  <EyeOutlined className={styles.statIcon} />
                  行为
                </div>
                <div className={styles.statValue}>{detail.behavior_zh || "—"}</div>
              </div>
              <div>
                <div className={styles.statLabel}>
                  <EnvironmentOutlined className={styles.statIcon} />
                  地图
                </div>
                <div className={styles.statValue}>{detail.maps_label || "—"}</div>
              </div>
              <div>
                <div className={styles.statLabel}>
                  <LineChartOutlined className={styles.statIcon} />
                  刷新概率
                </div>
                <div className={styles.statValue}>
                  {detail.spawn_label || (spawnGroups.length ? "未知" : "—")}
                </div>
              </div>
              <div>
                <div className={styles.statLabel}>
                  <HeartOutlined className={styles.statIcon} />
                  生命值
                </div>
                <div className={styles.statValue}>
                  <div className={styles.healthTotal}>{detail.health_total || "—"}</div>
                  {detail.health?.length ? (
                    <div className={styles.healthParts}>
                      {detail.health.map((part) => `${part.name} ${part.max}`).join(" · ")}
                    </div>
                  ) : null}
                </div>
              </div>
            </div>
          </div>
          <div className={styles.posterWrap}>
            {detail.poster_link || detail.portrait_link ? (
              <img
                className={styles.poster}
                src={detail.poster_link || detail.portrait_link}
                alt=""
              />
            ) : null}
          </div>
        </div>
        <TarkovBossSpawnMap detail={detail} />
      </section>

      <TarkovBossEquipment slots={detail.equipment_slots ?? []} />

      {hasFoldedMobs ? (
        <section className={styles.section} aria-label="上游原始单位明细">
          <div className={styles.lootHead}>上游原始单位（无损聚合明细）</div>
          <div className={styles.spawnTableWrap}>
            <table className={styles.spawnTable}>
              <thead>
                <tr>
                  <th>原始 mob ID</th>
                  <th>上游名称</th>
                  <th>刷新地图与概率</th>
                  <th>生命 / 装备池</th>
                </tr>
              </thead>
              <tbody>
                {foldedMobs.map((mob) => (
                  <tr key={mob.id}>
                    <td>
                      <code className={styles.mobIdCode}>{mob.id}</code>
                      {mob.is_escort_only ? (
                        <span className={styles.mobRoleTag}>仅护卫</span>
                      ) : null}
                    </td>
                    <td>{mob.name || mob.id}</td>
                    <td>{mob.spawn_label || mob.maps_label || "—"}</td>
                    <td>
                      <span>
                        {mob.health_total > 0 ? `${mob.health_total} HP` : "HP 上游未提供"}
                      </span>
                      {" · "}
                      <span>
                        {mob.equipment_count > 0 ? `${mob.equipment_count} 件装备` : "无独立装备池"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {spawnGroups.length ? (
        <section className={styles.section}>
          <div className={styles.lootHead}>刷新</div>
          <div className={styles.spawnTableWrap}>
            <table className={styles.spawnTable}>
              <thead>
                <tr>
                  <th>地图</th>
                  <th>落地</th>
                  <th>区域</th>
                  <th>{hasEscortWaves ? "随从 / 护卫条件" : "随从"}</th>
                </tr>
              </thead>
              <tbody>
                {spawnGroups.map((group, index) => (
                  <tr
                    key={`${group.sourceMobId || ""}-${group.parentMobId || "self"}-${group.maps.map((row) => row.slug || row.name).join("|")}-${index}`}
                  >
                    <td>
                      {hasFoldedMobs && group.sourceMobId ? (
                        <div className={styles.spawnMobTag}>
                          <code className={styles.mobIdCode}>{group.sourceMobId}</code>
                        </div>
                      ) : null}
                      {comboNumbers[index] ? (
                        <div className={styles.spawnCombo}>组合{comboNumbers[index]}</div>
                      ) : null}
                      {group.isEscortWave ? (
                        <div className={styles.spawnCombo}>
                          随{" "}
                          {group.parentSlug ? (
                            <Link to={tarkovBossHref(group.parentSlug)}>
                              {group.parentName || group.parentMobId || "父首领"}
                            </Link>
                          ) : (
                            group.parentName || group.parentMobId || "父首领"
                          )}
                        </div>
                      ) : null}
                      <TarkovBossMapChips group={group} />
                    </td>
                    <td className={styles.spawnLand}>{group.landLabel || "时间未知"}</td>
                    <td>
                      <TarkovBossLocationChips group={group} />
                    </td>
                    <td>
                      {group.isEscortWave ? (
                        <EscortWaveCondition amounts={group.escortAmounts ?? []} />
                      ) : (
                        <TarkovBossEscortChips group={group} portraits={portraits} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function EscortWaveCondition({ amounts }: { amounts: readonly BossSpawnEscortChip[] }) {
  if (!amounts.length) return <span className={styles.spawnEmpty}>数量未知</span>;
  return (
    <span className={styles.spawnEmpty}>
      数量条件：{amounts.map((row) => escortQtyLabel(row)).join(" / ")}
    </span>
  );
}
