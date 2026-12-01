import { ArrowDownOutlined, ArrowUpOutlined, SearchOutlined } from "@ant-design/icons";
import { Empty, Pagination } from "antd";
import { useMemo, type ReactNode } from "react";
import { formatBeijing } from "@/shared/lib/time";
import { ArknightsOperatorAvatar } from "./ArknightsOperatorAvatar";
import { professionIconSrc } from "./assets";
import {
  DEFAULT_OPERATOR_FILTERS,
  getOperatorPage,
  OPERATOR_POSITIONS,
  OPERATOR_PROFESSIONS,
  type OperatorListFilters,
  type OperatorSort,
  type ReleaseOperator,
} from "./operatorListModel";
import styles from "./ArknightsOperatorList.module.css";

const RARITIES = [1, 2, 3, 4, 5, 6];
const STAT_COLUMNS = [
  ["hp", "生命"],
  ["attack", "攻击"],
  ["defense", "防御"],
  ["resistance", "法抗"],
  ["redeploy_seconds", "再部署", "s"],
  ["cost", "费用"],
  ["block", "阻挡"],
  ["attack_interval_seconds", "间隔", "s"],
] as const;
const sortFields: Record<OperatorSort, string> = {
  releasedAt: "实装时间",
  rarity: "稀有度",
  name: "干员名称",
};

function FilterGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.filterGroup} role="group" aria-label={label}>
      <b>{label}</b>
      <div className={styles.filterChoices}>{children}</div>
    </div>
  );
}

function toggle<Value>(selection: Value[], value: Value) {
  return selection.includes(value)
    ? selection.filter((item) => item !== value)
    : [...selection, value];
}

function OperatorRow({ operator }: { operator: ReleaseOperator }) {
  const { reference, rarity } = operator;
  const stats = reference?.base_stats;
  const position = OPERATOR_POSITIONS.find(([key]) => key === reference?.position)?.[1];
  return (
    <tr>
      <th scope="row" className={styles.operatorCell}>
        <div className={styles.operator}>
          <ArknightsOperatorAvatar compact operator={operator} />
          <div>
            <strong>{operator.name}</strong>
            {reference?.appellation && <small>{reference.appellation}</small>}
            <div className={styles.operatorCode}>
              {rarity != null && (
                <span data-rarity={rarity} aria-label={`${rarity}星`}>
                  {"★".repeat(rarity)}
                </span>
              )}
              {reference?.code && <span>{reference.code}</span>}
            </div>
            <small>
              <time dateTime={operator.released_at}>
                {formatBeijing(operator.released_at, "YYYY-MM-DD")}
              </time>
              {operator.upcoming && <b className={styles.upcoming}>未开放</b>}
            </small>
          </div>
        </div>
      </th>
      <td>
        <b>{reference?.branch ?? operator.profession_label ?? "—"}</b>
        {position && <small>{position}</small>}
        {reference?.trait && <div className={styles.trait}>{reference.trait}</div>}
      </td>
      {STAT_COLUMNS.map(([key, , unit]) => (
        <td className={styles.number} key={key}>
          {stats?.[key] ?? "—"}
          {stats?.[key] != null && unit && <span>{unit}</span>}
        </td>
      ))}
      <td>
        <b>{reference?.affiliations?.length ? reference.affiliations.join(" · ") : "—"}</b>
        {operator.acquisition_method && <small>{operator.acquisition_method}</small>}
      </td>
      <td>
        {reference?.tags?.length ? (
          <div className={styles.tags}>
            {reference.tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

export function ArknightsOperatorList({
  operators,
  filters,
  setFilters,
}: {
  operators: ReleaseOperator[];
  filters: OperatorListFilters;
  setFilters: (next: OperatorListFilters) => void;
}) {
  const { total, page, rows } = useMemo(
    () => getOperatorPage(operators, filters),
    [operators, filters],
  );
  const update = (next: Partial<OperatorListFilters>) =>
    setFilters({ ...filters, page: 1, ...next });
  const hasFilter = Boolean(
    filters.search ||
      filters.professions.length ||
      filters.rarities.length ||
      filters.positions.length,
  );

  return (
    <div className={styles.list}>
      <div className={styles.filters}>
        <div className={styles.filterRow}>
          <FilterGroup label="职业">
            {OPERATOR_PROFESSIONS.map(([key, label]) => (
              <button
                type="button"
                className={styles.chip}
                key={key}
                aria-pressed={filters.professions.includes(key)}
                onClick={() => update({ professions: toggle(filters.professions, key) })}
              >
                <img src={professionIconSrc(key)} alt="" />
                {label}
              </button>
            ))}
          </FilterGroup>
        </div>
        <div className={styles.filterRow}>
          <FilterGroup label="稀有度">
            {RARITIES.map((value) => (
              <button
                type="button"
                className={styles.chip}
                key={value}
                aria-label={`${value}星`}
                aria-pressed={filters.rarities.includes(value)}
                onClick={() => update({ rarities: toggle(filters.rarities, value) })}
              >
                <span data-rarity={value}>★</span>
                {value}
              </button>
            ))}
          </FilterGroup>
          <FilterGroup label="位置">
            {OPERATOR_POSITIONS.map(([key, label]) => (
              <button
                type="button"
                className={styles.chip}
                key={key}
                aria-pressed={filters.positions.includes(key)}
                onClick={() => update({ positions: toggle(filters.positions, key) })}
              >
                {label}
              </button>
            ))}
          </FilterGroup>
        </div>
      </div>
      <div className={styles.toolbar}>
        <label className={styles.search}>
          <SearchOutlined aria-hidden="true" />
          <input
            type="search"
            aria-label="搜索干员"
            placeholder="搜索干员名称 / 代号 / 特性"
            value={filters.search}
            onChange={(event) => update({ search: event.target.value })}
          />
        </label>
        <div className={styles.sortTools}>
          <label className={styles.sort}>
            排序
            <select
              value={filters.sort}
              onChange={(event) => update({ sort: event.target.value as OperatorSort })}
            >
              {Object.entries(sortFields).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className={styles.chip}
            onClick={() => update({ descending: !filters.descending })}
          >
            {filters.descending ? (
              <>
                降序 <ArrowDownOutlined />
              </>
            ) : (
              <>
                升序 <ArrowUpOutlined />
              </>
            )}
          </button>
          {hasFilter && (
            <button
              type="button"
              className={styles.chip}
              onClick={() => update({ search: "", professions: [], rarities: [], positions: [] })}
            >
              清除筛选
            </button>
          )}
        </div>
      </div>
      <div className={styles.results}>
        <span className={styles.count} aria-live="polite">
          共 <strong>{total}</strong> 位干员
        </span>
        <div className={styles.paging}>
          <label className={styles.sort}>
            每页
            <select
              value={filters.pageSize}
              onChange={(event) => update({ pageSize: Number(event.target.value) })}
            >
              {[25, DEFAULT_OPERATOR_FILTERS.pageSize, 100].map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
          {total > filters.pageSize && (
            <Pagination
              size="small"
              current={page}
              pageSize={filters.pageSize}
              total={total}
              showSizeChanger={false}
              showLessItems
              onChange={(next) => update({ page: next })}
            />
          )}
        </div>
      </div>
      {rows.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={operators.length ? "没有符合条件的干员" : "尚无干员上线数据"}
        />
      ) : (
        <>
          <div
            className={styles.tableScroll}
            // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- 键盘用户需要聚焦可滚动区域
            tabIndex={0}
            role="region"
            aria-label="干员检索结果，可横向滚动"
          >
            <table
              className={styles.table}
              aria-label="干员检索结果"
              aria-describedby="ark-operator-stat-note"
            >
              <colgroup>
                <col className={styles.operatorCol} />
                <col className={styles.branchCol} />
                {STAT_COLUMNS.map(([key]) => (
                  <col key={key} className={styles.statCol} />
                ))}
                <col className={styles.affiliationCol} />
                <col className={styles.tagsCol} />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">干员</th>
                  <th scope="col">分支 / 特性</th>
                  {STAT_COLUMNS.map(([key, label]) => (
                    <th className={styles.number} key={key} scope="col">
                      {label}
                    </th>
                  ))}
                  <th scope="col">势力 / 获取</th>
                  <th scope="col">标签</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((operator) => (
                  <OperatorRow key={operator.char_id ?? operator.name} operator={operator} />
                ))}
              </tbody>
            </table>
          </div>
          <p className={styles.statNote} id="ark-operator-stat-note">
            基础属性按最高精英阶段满级、潜能 1、信赖 0% 显示。
          </p>
        </>
      )}
    </div>
  );
}
