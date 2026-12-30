import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Spin } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { fetchPlatformFeaturesEffective } from "@/features/platforms/shared/api/platformFeaturesApi";
import { FeatureUnavailablePage } from "@/app/router/FeatureUnavailablePage";
import { isFeatureOn } from "@/features/platforms/shared/model/platformFeatures";
import { LOCAL_QUERY_STALE_MS, isInitialQueryPending } from "@/shared/lib/queryCache";
import { useAuthStore } from "@/features/auth/model/authStore";

const FEATURE_DISABLED_DETAIL = "该功能未启用";

type ErrorWithMeta = {
  config?: { url?: string };
  response?: {
    status?: number;
    data?: { detail?: unknown };
    headers?: Record<string, unknown>;
  };
};

function readHeader(headers: Record<string, unknown> | undefined, name: string): string {
  if (!headers) return "";
  const lower = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string") {
      return value.trim();
    }
  }
  return "";
}

function queryMatchesFeature(
  queryKey: readonly unknown[],
  error: unknown,
  featureId: string,
): boolean {
  const err = error as ErrorWithMeta | undefined;
  const disabledHeader = readHeader(err?.response?.headers, "x-feature-disabled");
  if (disabledHeader) {
    return disabledHeader === featureId;
  }
  const head = typeof queryKey[0] === "string" ? queryKey[0] : "";
  const url = typeof err?.config?.url === "string" ? err.config.url : "";
  if (featureId === "guides.tarkov") {
    return head.startsWith("guides-tarkov") || url.includes("/guides/tarkov");
  }
  if (featureId === "tavern") {
    return head.startsWith("articles") || head.startsWith("tavern") || url.includes("/articles");
  }
  return false;
}

function isFeatureDisabledError(
  queryKey: readonly unknown[],
  error: unknown,
  featureId: string,
): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as ErrorWithMeta;
  if (err.response?.status !== 403) return false;
  const disabledHeader = readHeader(err.response.headers, "x-feature-disabled");
  const detail =
    typeof err.response.data?.detail === "string" ? err.response.data.detail.trim() : "";
  if (disabledHeader !== featureId && detail !== FEATURE_DISABLED_DETAIL) {
    return false;
  }
  return queryMatchesFeature(queryKey, error, featureId);
}

type FeatureDisabledState = {
  disabled: boolean;
  disabledAt: number;
};

function getLatestFeatureDisabledState(
  queryClient: QueryClient,
  featureId: string,
): FeatureDisabledState {
  let latestDisabledAt = 0;
  let latestSuccessAt = 0;
  for (const query of queryClient.getQueryCache().getAll()) {
    const state = query.state;
    if (
      state.status === "error" &&
      isFeatureDisabledError(query.queryKey, state.error, featureId)
    ) {
      latestDisabledAt = Math.max(latestDisabledAt, state.errorUpdatedAt || 1);
    } else if (
      state.status === "success" &&
      queryMatchesFeature(query.queryKey, undefined, featureId)
    ) {
      latestSuccessAt = Math.max(latestSuccessAt, state.dataUpdatedAt || 0);
    }
  }
  return {
    disabled: latestDisabledAt > 0 && latestDisabledAt > latestSuccessAt,
    disabledAt: latestDisabledAt,
  };
}

export function PlatformRoute({
  featureId,
  children,
  allowGuest = false,
}: {
  featureId: string;
  children: ReactNode;
  allowGuest?: boolean;
}) {
  const token = Boolean(useAuthStore((s) => s.user));
  const skipGate = allowGuest && !token;
  const queryClient = useQueryClient();
  const [disabledState, setDisabledState] = useState<FeatureDisabledState>(() =>
    getLatestFeatureDisabledState(queryClient, featureId),
  );

  useEffect(() => {
    setDisabledState(getLatestFeatureDisabledState(queryClient, featureId));
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" && event.type !== "removed") return;
      if (
        event.type === "updated" &&
        !queryMatchesFeature(event.query.queryKey, event.query.state.error, featureId)
      ) {
        return;
      }
      setDisabledState(getLatestFeatureDisabledState(queryClient, featureId));
    });
  }, [featureId, queryClient]);

  const featuresQuery = useQuery({
    queryKey: ["platform-features-effective"],
    queryFn: fetchPlatformFeaturesEffective,
    staleTime: LOCAL_QUERY_STALE_MS,
    enabled: !skipGate,
  });

  const reEnabledByFeatures =
    !skipGate &&
    featuresQuery.isSuccess &&
    isFeatureOn(featuresQuery.data, featureId) &&
    featuresQuery.dataUpdatedAt > disabledState.disabledAt;

  if (disabledState.disabled && !reEnabledByFeatures) {
    return <FeatureUnavailablePage featureId={featureId} />;
  }

  if (skipGate) return <>{children}</>;

  if (isInitialQueryPending(featuresQuery)) {
    return (
      <div style={{ padding: 48, textAlign: "center" }}>
        <Spin />
      </div>
    );
  }

  if (featuresQuery.isError || !isFeatureOn(featuresQuery.data, featureId)) {
    return <FeatureUnavailablePage featureId={featureId} loadError={featuresQuery.isError} />;
  }

  return <>{children}</>;
}
