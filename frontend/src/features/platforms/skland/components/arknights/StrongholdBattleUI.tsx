import {
  CheckOutlined,
  CloseOutlined,
  DeploymentUnitOutlined,
  FlagOutlined,
  QuestionOutlined,
  SafetyOutlined,
  UserOutlined,
} from "@ant-design/icons";
import type { ReactNode } from "react";
import type { StrongholdScope } from "@/features/platforms/skland/api/strongholdApi";
import { modeLabels } from "./strongholdLabels";
import { useImageFallback } from "./useImageFallback";
import styles from "./ArknightsStronghold.module.css";

const modeIcons = {
  single: UserOutlined,
  multi: DeploymentUnitOutlined,
  local: FlagOutlined,
};

export function VersionBadge({
  label,
  name,
  className,
}: {
  label: string;
  name?: string | null;
  className?: string;
}) {
  return (
    <small className={className ? `${styles.versionBadge} ${className}` : styles.versionBadge}>
      <span>版本</span> <span>{name && name !== label ? `${name} · ${label}` : label}</span>
    </small>
  );
}

export function BattleScope({ scope }: { scope: StrongholdScope }) {
  const ModeIcon = scope.mode_type ? modeIcons[scope.mode_type] : null;
  return (
    <span className={styles.scopeLine}>
      {scope.mode_type && ModeIcon ? (
        <span>
          <ModeIcon /> {modeLabels[scope.mode_type]}
        </span>
      ) : null}
      <span className={styles.difficulty} data-abyss={scope.difficulty_id === "abyss"}>
        {scope.difficulty_label}
      </span>
    </span>
  );
}

export function ResultMark({ result }: { result: boolean | null }) {
  return (
    <span
      className={styles.result}
      data-result={result == null ? "unknown" : result ? "win" : "loss"}
    >
      {result == null ? <QuestionOutlined /> : result ? <CheckOutlined /> : <CloseOutlined />}
      {result == null ? "结果未知" : result ? "模拟完成" : "模拟中断"}
    </span>
  );
}

export function BattleIcon({
  src,
  fallbackSources = [],
  kind,
  className,
  fallback = <SafetyOutlined />,
}: {
  src?: string | null;
  fallbackSources?: readonly (string | null | undefined)[];
  kind?: "bond" | "strategy";
  className?: string;
  fallback?: ReactNode;
}) {
  const image = useImageFallback([src, ...fallbackSources]);
  return (
    <span className={className ?? styles.battleIcon} data-kind={kind} aria-hidden="true">
      {image.src ? (
        <img
          key={image.src}
          src={image.src}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={image.onError}
        />
      ) : (
        fallback
      )}
    </span>
  );
}
