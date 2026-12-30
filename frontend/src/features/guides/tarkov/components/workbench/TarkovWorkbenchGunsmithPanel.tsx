import { Alert, Button, Space } from "antd";
import type { TarkovWorkbenchStats } from "@/features/guides/tarkov/api/guidesApi";
import {
  categoryGroupKey,
  formatGunsmithConstraint,
  gunsmithLiveCheck,
  isGunsmithConstraintLive,
  orderedGunsmithConstraints,
  type GunsmithSpec,
} from "@/features/guides/tarkov/model/tarkovWorkbenchGunsmith";
import styles from "./TarkovWorkbenchBuild.module.css";

type PendingCandidate = {
  reason: string;
  pairCount: number;
  onApply: () => void;
  onDismiss: () => void;
};

type Props = {
  spec: GunsmithSpec;
  stats: TarkovWorkbenchStats | null;
  installedIds: string[];
  installedCategoryIds: string[];
  solving?: boolean;
  pendingCandidate?: PendingCandidate | null;
  onSolve: () => void;
  onClear: () => void;
};

function mark(ok: boolean): string {
  return ok ? "✓" : "×";
}

export function TarkovWorkbenchGunsmithPanel({
  spec,
  stats,
  installedIds,
  installedCategoryIds,
  solving,
  pendingCandidate,
  onSolve,
  onClear,
}: Props) {
  const check = gunsmithLiveCheck(spec, stats, installedIds, installedCategoryIds);
  const constraints = orderedGunsmithConstraints(spec.constraints);
  const unverifiedCount = check?.unverifiedConstraints.length || 0;
  const conflictsCount = check?.constraintConflicts.length || 0;

  return (
    <div className={styles.gunsmithPanel}>
      <div className={styles.paneHead}>
        <span>枪匠任务</span>
        <button type="button" className={styles.gunsmithClear} onClick={onClear}>
          退出
        </button>
      </div>
      <div className={styles.gunsmithTitle}>{spec.task_name}</div>
      {spec.trader_name || spec.weapon_name ? (
        <div className={styles.gunsmithMeta}>
          {[spec.trader_name, spec.weapon_name].filter(Boolean).join(" · ")}
        </div>
      ) : null}
      {check ? (
        <div className={styles.gunsmithMeta} data-verification-status={check.verificationStatus}>
          {check.verificationStatus === "verified"
            ? "可核验条件已全部满足"
            : check.verificationStatus === "partial"
              ? `已满足可核验项，另有 ${unverifiedCount} 项待上交/暂不支持核验`
              : "尚有未满足项或冲突"}
          {conflictsCount ? `（含 ${conflictsCount} 条矛盾约束）` : ""}
        </div>
      ) : null}
      {constraints.length ? (
        <ul className={styles.gunsmithChecks}>
          {constraints.map(([key, value]) => {
            const live = isGunsmithConstraintLive(key);
            const unmet = live && check?.unmetConstraints.includes(key);
            const hint =
              key === "min_durability"
                ? "（上交时）"
                : key === "max_width" || key === "max_height"
                  ? "（工作台暂不按折叠对照）"
                  : !live
                    ? "（暂不支持核验）"
                    : "";
            return (
              <li key={key} data-ok={live ? (unmet ? "false" : "true") : "note"}>
                {live ? mark(!unmet) : "·"} {formatGunsmithConstraint(key, Number(value))}
                {hint}
              </li>
            );
          })}
        </ul>
      ) : null}
      {(spec.required_items || []).length ? (
        <ul className={styles.gunsmithChecks}>
          {(spec.required_items || []).map((item) => {
            const missing = check?.missingItemIds.includes(item.id);
            return (
              <li key={item.id} data-ok={missing ? "false" : "true"}>
                {mark(!missing)} 必装 {item.name || item.id}
              </li>
            );
          })}
        </ul>
      ) : null}
      {(spec.required_category_groups || []).map((group, index) => {
        const key = categoryGroupKey(group);
        const missing = (check?.missingCategoryGroups || []).some(
          (row) => categoryGroupKey(row) === key,
        );
        const label = group.map((row) => row.name || row.id).join(" / ");
        return (
          <ul key={`cat-${index}`} className={styles.gunsmithChecks}>
            <li data-ok={missing ? "false" : "true"}>
              {mark(!missing)} 配件分类：{label}
            </li>
          </ul>
        );
      })}
      {pendingCandidate ? (
        <Alert
          type="warning"
          showIcon
          message={pendingCandidate.reason || "求解结果未完全达标，未自动覆盖当前装配"}
          description={`参考候选含 ${pendingCandidate.pairCount} 件配件，确认后才会替换当前装配。`}
          action={
            <Space>
              <Button size="small" type="primary" onClick={pendingCandidate.onApply}>
                应用参考方案
              </Button>
              <Button size="small" onClick={pendingCandidate.onDismiss}>
                忽略
              </Button>
            </Space>
          }
        />
      ) : null}
      <Button
        type="primary"
        size="small"
        loading={solving}
        disabled={!spec.loadable}
        onClick={onSolve}
      >
        求解
      </Button>
    </div>
  );
}
