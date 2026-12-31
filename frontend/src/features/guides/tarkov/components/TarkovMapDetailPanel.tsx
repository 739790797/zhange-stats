import { Alert, Spin, message } from "antd";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  fetchTarkovMapDetail,
  fetchTarkovTaskDetail,
  type TarkovMapDetail,
} from "@/features/guides/tarkov/api/guidesApi";
import { useTarkovMapPlaceEditor } from "@/features/guides/tarkov/components/TarkovMapPlaceEditor";
import { apiError } from "@/shared/api/apiError";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useTarkovDocumentTitle } from "@/features/guides/tarkov/hooks/useTarkovDocumentTitle";
import {
  parseTarkovMaintainMode,
  tarkovTaskHref,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { logMapLabel } from "@/features/guides/tarkov/model/tarkovGameLogs";
import { findInteractiveMap, findRasterMap } from "@/features/guides/tarkov/model/tarkovMapImages";
import { inventoryThumbUrl } from "@/features/guides/tarkov/model/tarkovItemImages";
import { itemHrefFromTypesOrHandbook } from "@/features/guides/tarkov/model/tarkovItemTypes";
import {
  mapLayerFloorBands,
  tarkovMapPageFollowHref,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  useTarkovLastLogMapId,
  useTarkovLastLogPhase,
} from "@/features/guides/tarkov/hooks/useTarkovLiveWatch";
import {
  resolveTarkovMapTaskContext,
  tarkovMapHrefWithTask,
  tarkovMapViewerLayerProps,
  type TarkovMapTaskContext,
} from "@/features/guides/tarkov/model/tarkovMapViewerDetail";
import type { TarkovMapFocusRequest } from "@/features/guides/tarkov/components/TarkovMapViewer";
import { isAdminUser } from "@/features/auth/model/isAdminUser";
import { useAuthStore } from "@/features/auth/model/authStore";
import { PanelFallback } from "@/shared/ui/PanelFallback";
import { TarkovDataFreshness } from "@/features/guides/tarkov/components/TarkovDataFreshness";
import styles from "./TarkovMapsPanel.module.css";

const TarkovMapViewer = lazy(() =>
  import("@/features/guides/tarkov/components/TarkovMapViewer").then((m) => ({
    default: m.TarkovMapViewer,
  })),
);

type Props = {
  slug: string;
  taskContext?: TarkovMapTaskContext | null;
};

export function TarkovMapDetailPanel({ slug, taskContext }: Props) {
  const gameMode = useTarkovGameMode();
  const navigate = useNavigate();
  const lastLogMapId = useTarkovLastLogMapId();
  const lastLogPhase = useTarkovLastLogPhase();
  const autoMapSigRef = useRef("");
  const followHref = tarkovMapPageFollowHref({
    currentSlug: slug,
    logMapId: lastLogPhase?.mapId || lastLogMapId,
    phaseKind: lastLogPhase?.kind,
  });
  useEffect(() => {
    if (!followHref) return;
    const sig = `${followHref}:${lastLogPhase?.raidId || ""}:${lastLogPhase?.kind || "idle"}`;
    if (autoMapSigRef.current === sig) return;
    autoMapSigRef.current = sig;
    navigate(followHref);
    message.info(`已按游戏日志切换到${logMapLabel(lastLogPhase?.mapId || lastLogMapId)}`);
  }, [
    followHref,
    lastLogMapId,
    lastLogPhase?.kind,
    lastLogPhase?.mapId,
    lastLogPhase?.raidId,
    navigate,
  ]);
  const detailQuery = useQuery({
    queryKey: ["guides-tarkov-map", gameMode, slug],
    queryFn: () => fetchTarkovMapDetail(slug),
    staleTime: 5 * 60_000,
    retry: 1,
    enabled: Boolean(slug),
  });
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
        message="地图页加载失败"
        description={apiError(detailQuery.error, "地图页加载失败")}
      />
    );
  }

  const detail = detailQuery.data;
  if (!detail) return null;

  return <TarkovMapDetailReady key={slug} slug={slug} detail={detail} taskContext={taskContext} />;
}

function TarkovMapDetailReady({
  slug,
  detail,
  taskContext: taskContextProp,
}: {
  slug: string;
  detail: TarkovMapDetail;
  taskContext?: TarkovMapTaskContext | null;
}) {
  const gameMode = useTarkovGameMode();
  const [searchParams, setSearchParams] = useSearchParams();
  const maintain = parseTarkovMaintainMode(searchParams.get("maintain"));
  const urlTask = (searchParams.get("task") || "").trim();
  const urlObj = (searchParams.get("obj") || "").trim();
  const taskContext = useMemo(() => {
    if (taskContextProp !== undefined) return taskContextProp;
    if (!urlTask) return null;
    return urlObj ? { taskId: urlTask, objectiveId: urlObj } : { taskId: urlTask };
  }, [taskContextProp, urlTask, urlObj]);
  const isAdmin = isAdminUser(useAuthStore((s) => s.user));
  const [floor, setFloor] = useState("");
  const editor = useTarkovMapPlaceEditor({
    slug,
    parentSlug: detail.parent_slug || undefined,
    places: detail.places || [],
    floor,
  });
  const taskQuery = useQuery({
    queryKey: ["guides-tarkov-task", gameMode, taskContext?.taskId || ""],
    queryFn: () => fetchTarkovTaskDetail(taskContext?.taskId || ""),
    staleTime: 5 * 60_000,
    retry: 1,
    enabled: Boolean(taskContext?.taskId),
  });
  const floorBands = useMemo(
    () => mapLayerFloorBands(findInteractiveMap(slug, detail.parent_slug || undefined)),
    [slug, detail.parent_slug],
  );
  const taskResolution = useMemo(
    () =>
      resolveTarkovMapTaskContext({
        task: taskContext ? taskQuery.data : null,
        mapSlug: slug,
        parentSlug: detail.parent_slug || undefined,
        objectiveId: taskContext?.objectiveId,
        floorBands,
      }),
    [taskContext, taskQuery.data, slug, detail.parent_slug, floorBands],
  );
  const [focusRequest, setFocusRequest] = useState<TarkovMapFocusRequest | null>(null);
  const focusX = taskResolution.focusPoint?.x;
  const focusY = taskResolution.focusPoint?.y;
  const focusZ = taskResolution.focusPoint?.z;
  const focusTargetKey =
    focusX !== undefined && focusZ !== undefined
      ? `${slug}:${taskContext?.taskId || ""}:${taskResolution.selectedObjectiveId}:${focusX}:${focusY ?? ""}:${focusZ}`
      : "";
  useEffect(() => {
    if (focusX === undefined || focusZ === undefined || !focusTargetKey) {
      setFocusRequest(null);
      return;
    }
    const nextPoint =
      focusY !== undefined ? { x: focusX, y: focusY, z: focusZ } : { x: focusX, z: focusZ };
    setFocusRequest((prev) => ({
      ...nextPoint,
      seq: (prev?.seq ?? 0) + 1,
    }));
  }, [focusTargetKey, focusX, focusY, focusZ]);
  const setObjectiveParam = (objectiveId?: string) => {
    if (!taskContext) return;
    const next = new URLSearchParams(searchParams);
    next.set("task", taskContext.taskId);
    if (objectiveId) next.set("obj", objectiveId);
    else next.delete("obj");
    setSearchParams(next);
  };
  const clearTaskContext = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("task");
    next.delete("obj");
    setSearchParams(next);
  };
  const variantHref = (id: string) => tarkovMapHrefWithTask(id, taskContext, { maintain });
  const showPlaceEditor = Boolean(maintain) && isAdmin;
  const activeTaskId = taskContext ? taskQuery.data?.id || taskContext.taskId : "";
  const accessKeys = detail.access_keys || [];
  const hasBasemap = Boolean(
    findInteractiveMap(slug, detail.parent_slug || undefined) ||
      findRasterMap(slug, detail.parent_slug || undefined),
  );
  const transitCount = (detail.extracts || []).filter((e) => e.faction === "转图").length;
  const extractCount = (detail.extracts || []).length - transitCount;

  return (
    <div className={`${styles.stack} ${styles.stackFill}`}>
      {(detail.max_player_level > 0 && detail.max_player_level < 99) || accessKeys.length > 0 ? (
        <div className={styles.editBar} role="note" aria-label="地图入场要求">
          {detail.max_player_level > 0 && detail.max_player_level < 99 ? (
            <span className={styles.meta}>
              等级分段：{detail.min_player_level || 1}–{detail.max_player_level} 级
            </span>
          ) : null}
          {accessKeys.length > 0 ? (
            <div className={styles.accessKeys}>
              <span className={styles.meta}>
                入场钥匙
                {detail.access_keys_min_player_level > 0
                  ? `（${detail.access_keys_min_player_level} 级起）`
                  : ""}
                ：
              </span>
              {accessKeys.map((key) => {
                const label = (key.name || key.short_name || key.id).trim();
                const thumb = inventoryThumbUrl(key.icon_link, key.id);
                const href = itemHrefFromTypesOrHandbook(key.id, key.types, key.handbook_ids);
                return (
                  <Link key={key.id} className={styles.accessKeyChip} to={href}>
                    {thumb ? (
                      <img src={thumb} alt="" width={18} height={18} loading="lazy" />
                    ) : null}
                    <span>{label}</span>
                  </Link>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}
      {showPlaceEditor && editor.bar ? <div className={styles.editBar}>{editor.bar}</div> : null}
      {taskContext ? (
        <div className={styles.editBar} role="region" aria-label="任务目标定位">
          <Link className={styles.variant} to={tarkovTaskHref(taskContext.taskId)}>
            返回任务：{taskQuery.data?.name || taskContext.taskId}
          </Link>
          {taskResolution.objectives.length > 1 ? (
            <>
              <button
                type="button"
                className={`${styles.variant} ${!taskResolution.selectedObjectiveId ? styles.variantOn : ""}`}
                onClick={() => setObjectiveParam(undefined)}
              >
                全部目标（{taskResolution.objectives.length}）
              </button>
              {taskResolution.objectives.map((opt, index) => (
                <button
                  key={opt.id}
                  type="button"
                  className={`${styles.variant} ${taskResolution.selectedObjectiveId === opt.id ? styles.variantOn : ""}`}
                  onClick={() => setObjectiveParam(opt.id)}
                >
                  目标 {index + 1}：{opt.label}
                </button>
              ))}
            </>
          ) : null}
          {taskQuery.isLoading ? <span className={styles.meta}>加载任务标点…</span> : null}
          {taskQuery.isError ? (
            <span className={styles.meta} role="status">
              未能加载该任务，已显示常规地图。
            </span>
          ) : null}
          {!taskQuery.isLoading &&
          !taskQuery.isError &&
          taskResolution.fallbackReason === "missing_objective" ? (
            <span className={styles.meta} role="status">
              目标点位已失效或不在当前地图，已显示该任务在本图的全部标点。
            </span>
          ) : null}
          {!taskQuery.isLoading &&
          !taskQuery.isError &&
          taskResolution.fallbackReason === "no_geometry" ? (
            <span className={styles.meta} role="status">
              该任务在当前地图暂无标点数据。
            </span>
          ) : null}
          <button type="button" className={styles.variant} onClick={clearTaskContext}>
            清除定位
          </button>
        </div>
      ) : null}
      <div className={styles.mapSlot}>
        {hasBasemap ? (
          <Suspense fallback={<PanelFallback tip="加载地图…" />}>
            <TarkovMapViewer
              key={slug}
              slug={slug}
              fill
              {...tarkovMapViewerLayerProps(detail)}
              questOverlays={taskContext ? taskResolution.overlays : undefined}
              highlightTaskId={activeTaskId}
              highlightObjectiveId={taskResolution.selectedObjectiveId}
              ensureQuestsVisible={Boolean(taskContext && taskResolution.overlays.length)}
              focusRequest={focusRequest}
              placeEdit={showPlaceEditor ? editor.placeEdit : undefined}
              onFloorChange={setFloor}
            />
          </Suspense>
        ) : (
          <div className={styles.noBasemapCard} role="region" aria-label="地图元数据">
            <div className={styles.noBasemapTitle}>{detail.name || slug} 暂未发布可嵌入底图</div>
            <p className={styles.meta}>
              上游暂未提供该地图的 SVG 或瓦片底图资源，以下为当前已同步的地图元数据：
            </p>
            <div className={styles.noBasemapStats}>
              {detail.raid_duration ? <span>突袭时长：{detail.raid_duration} 分钟</span> : null}
              {detail.players ? <span>玩家人数：{detail.players}</span> : null}
              {extractCount > 0 ? <span>撤离点：{extractCount} 处</span> : null}
              {transitCount > 0 ? <span>转图通道：{transitCount} 处</span> : null}
              {(detail.bosses || []).length > 0 ? (
                <span>Boss / 阵营：{(detail.bosses || []).length} 种</span>
              ) : null}
              {(detail.locks || []).length > 0 ? (
                <span>门锁：{(detail.locks || []).length} 处</span>
              ) : null}
              {(detail.padlocks || []).length > 0 ? (
                <span>挂锁：{(detail.padlocks || []).length} 处</span>
              ) : null}
            </div>
            {detail.description ? (
              <p className={styles.noBasemapDesc}>{detail.description}</p>
            ) : null}
          </div>
        )}
      </div>
      {showPlaceEditor ? editor.modal : null}

      {detail.variants?.length ? (
        <div>
          <div className={styles.section}>地图变体</div>
          <div className={styles.variants}>
            <Link
              className={`${styles.variant} ${!detail.parent_slug ? styles.variantOn : ""}`}
              to={variantHref(detail.parent_slug || detail.slug)}
            >
              常规
            </Link>
            {detail.variants.map((row) => (
              <Link
                key={row.slug}
                className={`${styles.variant} ${row.slug === detail.slug ? styles.variantOn : ""}`}
                to={variantHref(row.slug)}
              >
                {row.name || row.slug}
                {row.raid_duration ? ` · ${row.raid_duration} 分` : ""}
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      <TarkovDataFreshness source={detail.source} syncedAt={detail.synced_at} note={detail.note} />
    </div>
  );
}
