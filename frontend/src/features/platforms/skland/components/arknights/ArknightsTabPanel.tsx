import {
  BarChartOutlined,
  CalendarOutlined,
  DeploymentUnitOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { ConfigProvider } from "antd";
import { Suspense, lazy, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useDocumentTitle } from "@/shared/hooks/documentTitle";
import { PanelFallback } from "@/shared/ui/PanelFallback";
import type { SklandStatus } from "@/features/platforms/skland/api/types";
import { EffectPopupGroup } from "./StrongholdEffectPopup";
import styles from "./Arknights.module.css";

const SklandGameEventsPanel = lazy(() =>
  import("@/features/platforms/skland/components/skland/SklandGameEventsPanel").then((m) => ({
    default: m.SklandGameEventsPanel,
  })),
);
const ArknightsGachaPanel = lazy(() =>
  import("./ArknightsGachaPanel").then((m) => ({ default: m.ArknightsGachaPanel })),
);
const ArknightsOperatorInfo = lazy(() =>
  import("./ArknightsOperatorInfo").then((m) => ({ default: m.ArknightsOperatorInfo })),
);
const ArknightsStrongholdPanel = lazy(() =>
  import("./ArknightsStrongholdPanel").then((m) => ({ default: m.ArknightsStrongholdPanel })),
);

const panes = [
  { key: "calendar", label: "活动日历", Icon: CalendarOutlined },
  { key: "compare", label: "干员信息", Icon: TeamOutlined },
  { key: "gacha", label: "抽卡分析", Icon: BarChartOutlined },
  { key: "protocol", label: "卫戍协议", Icon: DeploymentUnitOutlined },
] as const;

const arknightsTheme = {
  token: {
    colorPrimary: "#303741",
    colorLink: "#a23f1b",
    colorText: "#17191c",
    colorTextSecondary: "#575e65",
    colorBorder: "#c8cbcf",
    borderRadius: 2,
  },
  components: {
    DatePicker: {
      cellActiveWithRangeBg: "color-mix(in srgb, var(--ark-ink) 10%, var(--ark-panel))",
    },
  },
};

export function ArknightsTabPanel({
  bound,
  bindFallback,
  strongholdEnabled,
  roles,
}: {
  bound: boolean;
  bindFallback: ReactNode;
  strongholdEnabled: boolean;
  roles?: SklandStatus["roles"];
}) {
  const [params] = useSearchParams();
  const available = panes.filter(({ key }) => key !== "protocol" || strongholdEnabled);
  const current = available.find(({ key }) => key === params.get("pane")) ?? panes[0];
  useDocumentTitle(`${current.label} · 明日方舟`);

  return (
    <ConfigProvider theme={arknightsTheme}>
      <section className={styles.shell} aria-label="明日方舟" data-pane={current.key}>
        <header className={styles.topBar}>
          <h1>明日方舟</h1>
          <nav className={styles.navigation} aria-label="明日方舟功能">
            {available.map(({ key, label, Icon }) => (
              <Link
                key={key}
                className={styles.navLink}
                to={{
                  search: key === "calendar" ? "?tab=arknights" : `?tab=arknights&pane=${key}`,
                }}
                aria-current={current.key === key ? "page" : undefined}
              >
                <Icon aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </nav>
          <div className={styles.barPattern} aria-hidden="true" />
        </header>
        <div className={styles.content}>
          {current.key !== "protocol" && current.key !== "compare" ? (
            <header className={styles.sectionHeader}>
              <h2>{current.label}</h2>
            </header>
          ) : null}
          <Suspense key={current.key} fallback={<PanelFallback />}>
            {current.key === "protocol" ? (
              <EffectPopupGroup>
                <ArknightsStrongholdPanel
                  title={current.label}
                  bound={bound}
                  roles={roles}
                  bindFallback={bindFallback}
                />
              </EffectPopupGroup>
            ) : current.key === "compare" ? (
              <ArknightsOperatorInfo />
            ) : current.key === "gacha" ? (
              <ArknightsGachaPanel bindFallback={bindFallback} />
            ) : !bound ? (
              bindFallback
            ) : (
              <SklandGameEventsPanel game="arknights" variant="arknights" />
            )}
          </Suspense>
        </div>
      </section>
    </ConfigProvider>
  );
}
