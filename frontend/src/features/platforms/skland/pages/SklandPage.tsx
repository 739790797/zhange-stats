import { useQuery } from "@tanstack/react-query";
import { lazy, useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import { fetchPlatformFeaturesEffective } from "@/features/platforms/shared/api/platformFeaturesApi";
import {
  arknightsGachaRolesQueryKey,
  fetchArknightsGachaRoles,
} from "@/features/platforms/skland/api/arknightsGachaApi";
import {
  fetchSklandStatus,
  triggerSklandCheckin,
  updateSklandRolePref,
} from "@/features/platforms/skland/api/sklandApi";
import { ArknightsAttendanceCalendarButton } from "@/features/platforms/skland/components/arknights/ArknightsAttendanceCalendar";
import { EndfieldAttendanceCalendarButton } from "@/features/platforms/skland/components/endfield/EndfieldAttendanceCalendar";
import { CheckinPageTemplate } from "@/features/daily/components/CheckinPageTemplate";
import {
  PlatformFeatureTabsPage,
  type PlatformFeatureTabItem,
} from "@/features/platforms/shared/components/PlatformFeatureTabsPage";
import { SklandBindPanel } from "@/features/platforms/skland/components/skland/SklandBindPanel";
import { SKLAND_APP_LOGOUT_HINT } from "@/features/platforms/skland/model/sklandCredentialCopy";
import { useRoleMembershipPicker } from "@/features/profile/hooks/useRoleMembershipPicker";
import { isFeatureOn } from "@/features/platforms/shared/model/platformFeatures";
import { LOCAL_QUERY_STALE_MS } from "@/shared/lib/queryCache";

const ArknightsTabPanel = lazy(() =>
  import("@/features/platforms/skland/components/arknights/ArknightsTabPanel").then((m) => ({
    default: m.ArknightsTabPanel,
  })),
);

const EndfieldBoxPanel = lazy(() =>
  import("@/features/platforms/skland/components/endfield/EndfieldBoxPanel").then((m) => ({
    default: m.EndfieldBoxPanel,
  })),
);

export default function SklandPage() {
  const [searchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const requestedPane = searchParams.get("pane");
  const endfieldCatalogRequested = requestedTab === "endfield" && requestedPane === "operators";
  const arknightsCatalogRequested = requestedTab === "arknights" && requestedPane === "compare";
  const gachaRequested = requestedTab === "arknights" && requestedPane === "gacha";

  // 角色树挂在页面级：绑定成功后会卸载 BindPanel，弹窗不能跟它一起卸掉
  const { openPicker, modal: rolePickerModal } = useRoleMembershipPicker("skland");

  const featuresQuery = useQuery({
    queryKey: ["platform-features-effective"],
    queryFn: fetchPlatformFeaturesEffective,
    staleTime: LOCAL_QUERY_STALE_MS,
  });

  const featuresReady = featuresQuery.isSuccess && Boolean(featuresQuery.data);
  const showCheckin = featuresReady && isFeatureOn(featuresQuery.data, "skland.checkin");
  const showArknights = featuresReady && isFeatureOn(featuresQuery.data, "skland.arknights");
  const showStronghold =
    showArknights && isFeatureOn(featuresQuery.data, "skland.arknights.stronghold");
  const showEndfield = featuresReady && isFeatureOn(featuresQuery.data, "skland.endfield");
  const catalogActiveOrLoading =
    (endfieldCatalogRequested && (!featuresReady || showEndfield)) ||
    (arknightsCatalogRequested && (!featuresReady || showArknights));
  const gachaActive = showArknights && gachaRequested;

  const statusQuery = useQuery({
    // 卫戍协议沿用原有角色来源；抽卡分析单独读取绑定角色。
    queryKey: ["skland-status"],
    queryFn: () => fetchSklandStatus(true, true),
    enabled:
      showArknights && requestedTab === "arknights" && !arknightsCatalogRequested && !gachaActive,
    retry: false,
    staleTime: 30_000,
  });

  const tabItems = useMemo(() => {
    const items: PlatformFeatureTabItem[] = [];
    if (showCheckin) {
      items.push({
        key: "checkin",
        label: "签到",
        children: (
          <CheckinPageTemplate
            contentOnly
            title="森空岛"
            bindName="森空岛"
            statusQueryKey={["skland-status"]}
            fetchStatus={fetchSklandStatus}
            triggerCheckin={triggerSklandCheckin}
            updateRolePref={updateSklandRolePref}
            platformIcon="skland"
            onSelectRoles={() => openPicker()}
            renderResultExtra={(row) => {
              if (!row.role_uid) return null;
              if (row.game_code === "arknights") {
                return (
                  <ArknightsAttendanceCalendarButton
                    uid={row.role_uid}
                    roleName={row.role_name}
                    channelName={row.channel_name}
                  />
                );
              }
              if (row.game_code === "endfield") {
                return (
                  <EndfieldAttendanceCalendarButton
                    uid={row.role_uid}
                    roleName={row.role_name}
                    channelName={row.channel_name}
                  />
                );
              }
              return null;
            }}
          />
        ),
      });
    }
    if (showArknights) {
      items.push({
        key: "arknights",
        label: "明日方舟",
        renderPage: ({ bound, bindFallback }) => (
          <ArknightsTabPanel
            bound={bound}
            bindFallback={bindFallback}
            strongholdEnabled={showStronghold}
            roles={statusQuery.data?.roles}
          />
        ),
      });
    }
    if (showEndfield) {
      items.push({
        key: "endfield",
        label: "明日方舟：终末地",
        renderPage: ({ bound, bindFallback }) => (
          <EndfieldBoxPanel bound={bound} bindFallback={bindFallback} />
        ),
      });
    }
    return items;
  }, [showArknights, showCheckin, showEndfield, showStronghold, statusQuery.data, openPicker]);

  return (
    <PlatformFeatureTabsPage
      title="森空岛"
      bindName="森空岛"
      bindHint={SKLAND_APP_LOGOUT_HINT}
      statusEnabled={!catalogActiveOrLoading && (!gachaRequested || featuresReady)}
      statusQueryKey={gachaActive ? arknightsGachaRolesQueryKey : ["skland-status"]}
      fetchStatus={
        gachaActive ? () => fetchArknightsGachaRoles() : () => fetchSklandStatus(true, true)
      }
      bindPanel={
        <SklandBindPanel
          title="绑定森空岛账号"
          openRolePickerOnBind={false}
          onSuccess={() => {
            window.setTimeout(() => openPicker(), 0);
          }}
        />
      }
      rolePickerModal={catalogActiveOrLoading ? null : rolePickerModal}
      featuresReady={featuresReady}
      tabItems={tabItems}
      emptyFeaturesMessage="森空岛子功能均未启用"
      emptyFeaturesDescription="请联系管理员在「任务配置」中开启签到或养成相关功能。"
    />
  );
}
