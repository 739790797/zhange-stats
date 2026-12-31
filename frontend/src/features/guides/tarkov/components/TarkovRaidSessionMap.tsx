import { Alert, Spin } from "antd";
import { Suspense, lazy } from "react";
import type { TarkovMapDetail } from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { tarkovMapViewerLayerProps } from "@/features/guides/tarkov/model/tarkovMapViewerDetail";
import type { TarkovRaidRoomLiveMapProps } from "@/features/guides/tarkov/components/TarkovRaidRoomLiveMap";
import { PanelFallback } from "@/shared/ui/PanelFallback";
import catalogCss from "./TarkovItemCatalogPanel.module.css";

const TarkovRaidRoomLiveMap = lazy(() =>
  import("@/features/guides/tarkov/components/TarkovRaidRoomLiveMap").then((m) => ({
    default: m.TarkovRaidRoomLiveMap,
  })),
);

type Props = Omit<
  TarkovRaidRoomLiveMapProps,
  | "parentSlug"
  | "extracts"
  | "bosses"
  | "spawns"
  | "locks"
  | "padlocks"
  | "hazards"
  | "switches"
  | "stationaryWeapons"
  | "btrStops"
  | "lootContainers"
  | "lootLoose"
  | "lootLooseCategories"
  | "places"
> & {
  detail?: TarkovMapDetail | null;
  loading?: boolean;
  error?: unknown;
};

export function TarkovRaidSessionMap({ detail, loading, error, ...live }: Props) {
  if (loading) {
    return (
      <div className={catalogCss.status}>
        <Spin tip="加载地图…" />
      </div>
    );
  }
  if (error) {
    return (
      <Alert
        type="error"
        showIcon
        message="地图加载失败"
        description={apiError(error, "地图加载失败")}
      />
    );
  }
  return (
    <Suspense fallback={<PanelFallback tip="加载地图…" />}>
      <TarkovRaidRoomLiveMap {...live} {...tarkovMapViewerLayerProps(detail)} />
    </Suspense>
  );
}
