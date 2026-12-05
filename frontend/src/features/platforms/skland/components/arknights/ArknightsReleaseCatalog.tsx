import { ExportOutlined, ReloadOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Skeleton } from "antd";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchArknightsOperatorReleases } from "@/features/platforms/skland/api/sklandApi";
import { apiError } from "@/shared/api/apiError";
import type { components } from "@/shared/api/generated/schema";
import { LOCAL_QUERY_STALE_MS } from "@/shared/lib/queryCache";
import { safeHttpUrl } from "@/shared/lib/safeHttpUrl";
import { formatBeijing } from "@/shared/lib/time";
import arkStyles from "./Arknights.module.css";
import { ArknightsOperatorAvatar } from "./ArknightsOperatorAvatar";
import { ArknightsOperatorList } from "./ArknightsOperatorList";
import styles from "./ArknightsReleaseCatalog.module.css";
import { DEFAULT_OPERATOR_FILTERS, type ReleaseOperator } from "./operatorListModel";
import { EffectPopupGroup } from "./StrongholdEffectPopup";

function ReleasePortrait({ operator, showDate }: { operator: ReleaseOperator; showDate: boolean }) {
  return (
    <li className={styles.operator}>
      <ArknightsOperatorAvatar operator={operator} />
      <span className={styles.operatorName}>{operator.name}</span>
      {operator.upcoming && <span className={styles.upcoming}>未开放</span>}
      {(operator.first_up_pool || operator.acquisition_method || operator.preview_theme) && (
        <div className={styles.operatorMeta}>
          {operator.first_up_pool && (
            <span title={`首发寻访途径：${operator.first_up_pool}`}>
              <b>首发寻访</b> {operator.first_up_pool}
            </span>
          )}
          {operator.acquisition_method && (
            <span title={`主要获得方式：${operator.acquisition_method}`}>
              <b>获取</b> {operator.acquisition_method}
            </span>
          )}
          {operator.preview_theme && (
            <span title={`干员预告：${operator.preview_theme}`}>
              <b>预告</b> {operator.preview_theme}
            </span>
          )}
        </div>
      )}
      {(showDate || operator.upcoming) && (
        <time
          className={styles.operatorDate}
          dateTime={operator.released_at}
          title={formatBeijing(operator.released_at)}
        >
          {formatBeijing(operator.released_at, showDate ? "MM-DD HH:mm" : "HH:mm")}
        </time>
      )}
    </li>
  );
}

function VersionGroups({
  groups,
}: {
  groups: components["schemas"]["ArknightsReleaseGroupOut"][];
}) {
  return (
    <>
      {groups.length === 0 && (
        <div className={styles.state}>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无干员上线数据" />
        </div>
      )}
      {groups.map((group) => {
        const first = formatBeijing(group.first_release_at, "YYYY-MM-DD");
        const last = formatBeijing(group.last_release_at, "YYYY-MM-DD");
        const versionDate = group.client_version_released_on;
        const showOperatorDate = group.first_release_at !== group.last_release_at;
        return (
          <section className={styles.release} key={group.key}>
            <header className={styles.releaseHeader}>
              <h3>
                {group.client_version ? `客户端版本 ${group.client_version}` : "客户端版本未确认"}
              </h3>
              {versionDate && (
                <span className={styles.releaseDate}>
                  版本上线于 <time dateTime={versionDate}>{versionDate}</time>
                </span>
              )}
              <span className={styles.releaseDate}>
                干员实装：<time dateTime={group.first_release_at}>{first}</time>
                {last !== first && (
                  <>
                    <span className={styles.dateSeparator}>至</span>
                    <time dateTime={group.last_release_at}>{last}</time>
                  </>
                )}
              </span>
              {group.client_version_activities.length > 0 && (
                <div className={styles.versionActivities} aria-label="该版本关联活动">
                  {group.client_version_activities.map((activity) => (
                    <span className={styles.versionActivity} key={activity} title={activity}>
                      {activity}
                    </span>
                  ))}
                </div>
              )}
            </header>
            <ul className={styles.operators}>
              {group.operators.map((operator) => (
                <ReleasePortrait
                  key={operator.char_id ?? operator.name}
                  operator={operator}
                  showDate={showOperatorDate}
                />
              ))}
            </ul>
          </section>
        );
      })}
    </>
  );
}

const views = [
  { list: false, label: "按版本" },
  { list: true, label: "检索列表" },
] as const;
export function ArknightsReleaseCatalog() {
  const [params] = useSearchParams();
  const listView = params.get("view") === "list";
  const [filters, setFilters] = useState(DEFAULT_OPERATOR_FILTERS);
  const catalog = useQuery({
    queryKey: ["skland", "arknights", "operator-releases"],
    queryFn: ({ signal }) => fetchArknightsOperatorReleases(signal),
    staleTime: LOCAL_QUERY_STALE_MS,
    retry: false,
  });
  const operators = useMemo(
    () => catalog.data?.groups.flatMap((group) => group.operators) ?? [],
    [catalog.data],
  );

  return (
    <div className={styles.catalog}>
      <header className={`${arkStyles.sectionHeader} ${styles.header}`}>
        <h2>干员信息</h2>
        <nav className={styles.viewNav} aria-label="干员信息视图">
          {views.map(({ list, label }) => {
            const next = new URLSearchParams(params);
            if (list) next.set("view", "list");
            else next.delete("view");
            return (
              <Link
                key={label}
                to={{ search: next.toString() }}
                aria-current={list === listView ? "page" : undefined}
              >
                {label}
              </Link>
            );
          })}
        </nav>
      </header>
      {catalog.isPending ? (
        <div className={styles.state} aria-busy="true" aria-label="正在加载明日方舟干员资料">
          <Skeleton active title paragraph={{ rows: 4 }} />
        </div>
      ) : !catalog.data ? (
        <Alert
          showIcon
          type="error"
          message="加载明日方舟干员资料失败"
          description={apiError(catalog.error, "请稍后重试")}
          action={
            <Button
              size="small"
              icon={<ReloadOutlined />}
              loading={catalog.isFetching}
              onClick={() => void catalog.refetch()}
            >
              重新加载
            </Button>
          }
        />
      ) : (
        <>
          <div className={styles.source}>
            {(() => {
              const sourceHref = safeHttpUrl(catalog.data.source_url);
              const clientHref = safeHttpUrl(catalog.data.client_version_source_url);
              return (
                <>
                  {sourceHref ? (
                    <a href={sourceHref} target="_blank" rel="noopener noreferrer">
                      干员上线、预告与获取资料：PRTS Wiki <ExportOutlined aria-hidden="true" />
                    </a>
                  ) : (
                    <span>干员上线、预告与获取资料：PRTS Wiki</span>
                  )}
                  {clientHref ? (
                    <a href={clientHref} target="_blank" rel="noopener noreferrer">
                      客户端版本时间线：PRTS Wiki <ExportOutlined aria-hidden="true" />
                    </a>
                  ) : (
                    <span>客户端版本时间线：PRTS Wiki</span>
                  )}
                </>
              );
            })()}
            {catalog.data.synced_at && (
              <time dateTime={catalog.data.synced_at}>
                资料更新于 {formatBeijing(catalog.data.synced_at, "YYYY-MM-DD HH:mm")}
              </time>
            )}
          </div>
          <EffectPopupGroup key="operator-catalog">
            {listView ? (
              <ArknightsOperatorList
                operators={operators}
                filters={filters}
                setFilters={setFilters}
              />
            ) : (
              <VersionGroups groups={catalog.data.groups} />
            )}
          </EffectPopupGroup>
        </>
      )}
    </div>
  );
}
