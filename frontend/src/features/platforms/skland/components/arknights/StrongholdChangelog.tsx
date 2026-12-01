import { useId, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Empty, Spin } from "antd";
import {
  fetchStrongholdChangelog,
  strongholdQueryKey,
  type StrongholdChangelogChange,
  type StrongholdChangelogField,
} from "@/features/platforms/skland/api/strongholdApi";
import { apiError } from "@/shared/api/apiError";
import { formatBeijing } from "@/shared/lib/time";
import styles from "./StrongholdChangelog.module.css";

const categories = {
  strategy: "策略",
  bond: "盟约",
  operator: "棋子",
  trait: "特质",
} satisfies Record<StrongholdChangelogChange["category"], string>;

const fieldLabels: Record<StrongholdChangelogField["field"], string> = {
  name: "名称",
  description: "效果说明",
  initial_hp: "初始生命值",
  activation_rule: "激活条件",
  activation_count: "激活人数",
  members: "成员",
  character: "干员",
  is_elite: "精锐状态",
  tier: "等阶",
  skill_level: "技能等级",
  module_level: "模组等级",
  traits: "特质",
};

const kindLabels = { added: "新增", removed: "移除", modified: "调整" };
const activationLabels: Record<string, string> = {
  at_least: "至少指定人数",
  at_most: "至多指定人数",
  golden: "达到指定精锐人数",
};

function changeValue(
  field: StrongholdChangelogField["field"],
  value: StrongholdChangelogField["before"],
) {
  if (value === null) return "—";
  if (Array.isArray(value)) return value.length ? value.join("、") : "无";
  if (typeof value === "boolean") return value ? "是" : "否";
  if (field === "activation_rule" && typeof value === "string") {
    return activationLabels[value] ?? value;
  }
  return value;
}

function Change({ change }: { change: StrongholdChangelogChange }) {
  return (
    <div className={styles.change}>
      <dt>
        <span className={styles.kind} data-kind={change.kind}>
          {kindLabels[change.kind]}
        </span>
        <span>{change.name}</span>
      </dt>
      <dd>
        {change.fields.length > 0 ? (
          <ul className={styles.fields}>
            {change.fields.map(({ field, before, after }) => (
              <li className={styles.field} key={field}>
                <span className={styles.fieldLabel}>{fieldLabels[field]}</span>
                <div className={styles.values} data-kind={change.kind}>
                  {change.kind !== "added" ? (
                    <div className={styles.value}>
                      <span>原值</span>
                      <div>{changeValue(field, before)}</div>
                    </div>
                  ) : null}
                  {change.kind !== "removed" ? (
                    <div className={styles.value}>
                      <span>新值</span>
                      <div>{changeValue(field, after)}</div>
                    </div>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </dd>
    </div>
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
      {query.isPending ? (
        <div role="status" className={styles.loading}>
          <Spin size="small" />
          正在读取资源变更
        </div>
      ) : null}
      {query.isError ? (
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
      ) : null}
      {!entry && query.isSuccess ? <Empty description="暂无可比对的资源变更" /> : null}
      {entry ? (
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
          <article className={styles.detail} id={detailId} aria-labelledby={titleId}>
            <header className={styles.detailHeader}>
              <h3 id={titleId}>
                {entry.version_label === entry.version_id
                  ? entry.version_id
                  : `${entry.version_label} · ${entry.version_id}`}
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
            {(Object.keys(categories) as StrongholdChangelogChange["category"][]).map(
              (category) => {
                const changes = entry.changes.filter((change) => change.category === category);
                if (!changes.length) return null;
                return (
                  <div className={styles.group} key={category}>
                    <h4>{categories[category]}</h4>
                    <dl>
                      {changes.map((change) => (
                        <Change change={change} key={change.item_id} />
                      ))}
                    </dl>
                  </div>
                );
              },
            )}
          </article>
        </>
      ) : null}
    </section>
  );
}
