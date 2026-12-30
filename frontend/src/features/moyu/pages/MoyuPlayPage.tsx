import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeftOutlined,
  CloudDownloadOutlined,
  CloudOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  PauseCircleOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  App,
  Button,
  Modal,
  Popconfirm,
  Result,
  Skeleton,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from "antd";
import { deleteMoyuSave, fetchMoyuGame, fetchMoyuSave } from "@/features/moyu/api/moyuApi";
import { MoyuGameLogo } from "@/features/moyu/components/MoyuGameLogo";
import {
  formatMoyuSaveSize,
  formatMoyuSyncTime,
  languageTagColor,
} from "@/features/moyu/model/moyuFilter";
import { MOYU_PATH } from "@/features/moyu/model/moyuNav";
import {
  buildMoyuFrameSrc,
  canManualSaveMoyu,
  formatMoyuCountdownSeconds,
  getMoyuManualSaveMessage,
  isMoyuAutoSavePaused,
  isMoyuConflictStatus,
  moyuActionRevision,
  type MoyuSaveStatus,
  type MoyuSaveStatusState,
} from "@/features/moyu/model/moyuSaveSync";
import { apiError, apiStatus } from "@/shared/api/apiError";
import "@/features/moyu/styles/moyu.css";

function renderSaveStatusChips(state: MoyuSaveStatusState, nowMs: number) {
  const cloudTimeChip = state.cloudExists ? (
    <Tooltip
      title={`数据库存档 v${state.cloudRevision} · ${formatMoyuSaveSize(state.cloudSaveBytes)}`}
    >
      <Tag color="green" icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
        云存档时间：{formatMoyuSyncTime(state.cloudUpdatedAt, "已保存")}
      </Tag>
    </Tooltip>
  ) : (
    <Tag icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
      {state.cloudExists === false ? "暂无云存档" : "云存档待确认"}
    </Tag>
  );

  let dynamicChip = null;
  switch (state.status) {
    case "checking":
      dynamicChip = (
        <Tag color="processing" icon={<CloudDownloadOutlined />} style={{ marginInlineEnd: 0 }}>
          正在同步云端…
        </Tag>
      );
      break;
    case "saving":
      dynamicChip = (
        <Tag color="processing" icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
          正在上传…
        </Tag>
      );
      break;
    case "dirty": {
      const countdown = formatMoyuCountdownSeconds(state.nextSaveAt, nowMs);
      const label =
        countdown === null
          ? "等待自动存档"
          : countdown > 0
            ? `${countdown}秒后自动存档`
            : "即将自动存档…";
      dynamicChip = (
        <Tooltip title="存在本地修改，倒计时结束后自动上传，也可点击「保存」立即上传">
          <Tag color="gold" style={{ marginInlineEnd: 0 }}>
            {label}
          </Tag>
        </Tooltip>
      );
      break;
    }
    case "paused":
      dynamicChip = (
        <Tooltip title={state.message || "自动存档已暂停，当前会话不会覆盖云端进度"}>
          <Tag color="gold" icon={<PauseCircleOutlined />} style={{ marginInlineEnd: 0 }}>
            自动存档已暂停
          </Tag>
        </Tooltip>
      );
      break;
    case "cloud_newer":
      dynamicChip = (
        <Tooltip title={state.message || "检测到云端有更新的存档，已暂停自动存档"}>
          <Tag color="gold" icon={<CloudDownloadOutlined />} style={{ marginInlineEnd: 0 }}>
            {state.cloudExists === false ? "云存档已重置" : "云端有新存档"}
          </Tag>
        </Tooltip>
      );
      break;
    case "error": {
      const retryCountdown = formatMoyuCountdownSeconds(state.retryAt, nowMs);
      const label =
        state.errorCode === 429 && retryCountdown !== null
          ? retryCountdown > 0
            ? `限流 · ${retryCountdown}秒后重试`
            : "限流 · 即将重试…"
          : state.errorCode === 413
            ? "存档超限"
            : "存档失败";
      dynamicChip = (
        <Tooltip title={state.message || "写入数据库失败，可点击「重试上传」"}>
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            {label}
          </Tag>
        </Tooltip>
      );
      break;
    }
    case "sync_error":
      dynamicChip = (
        <Tooltip title={state.message || "云存档检查失败，已暂停自动存档"}>
          <Tag color="error" icon={<PauseCircleOutlined />} style={{ marginInlineEnd: 0 }}>
            云同步失败
          </Tag>
        </Tooltip>
      );
      break;
    case "conflict":
      dynamicChip = (
        <Tooltip title={state.message || "其他标签页或设备已更新存档，已暂停自动存档"}>
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            存档冲突
          </Tag>
        </Tooltip>
      );
      break;
    default:
      dynamicChip = null;
  }

  return (
    <>
      {cloudTimeChip}
      {dynamicChip}
    </>
  );
}

export default function MoyuPlayPage() {
  const { gameId = "" } = useParams();
  const navigate = useNavigate();
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const shellRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [launchNonce, setLaunchNonce] = useState(() => Date.now());
  const [manualNoSync, setManualNoSync] = useState(false);
  const [conflictModalOpen, setConflictModalOpen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [countdownNow, setCountdownNow] = useState(() => Date.now());
  const [saveState, setSaveState] = useState<MoyuSaveStatusState>({
    status: "checking",
    revision: 0,
    saveBytes: 0,
    updatedAt: null,
    nextSaveAt: null,
    retryAt: null,
    errorCode: null,
    autoSaveEnabled: false,
  });

  useEffect(() => {
    const hasDirtyCountdown =
      saveState.status === "dirty" && typeof saveState.nextSaveAt === "number";
    const hasRetryCountdown = saveState.status === "error" && typeof saveState.retryAt === "number";
    if (!hasDirtyCountdown && !hasRetryCountdown) return;
    setCountdownNow(Date.now());
    const id = window.setInterval(() => {
      setCountdownNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [saveState.status, saveState.nextSaveAt, saveState.retryAt]);

  const gameQuery = useQuery({
    queryKey: ["moyu-game", gameId],
    queryFn: () => fetchMoyuGame(gameId),
    enabled: Boolean(gameId),
    staleTime: 30_000,
    retry: false,
  });

  const synced = Boolean(gameQuery.data?.synced);

  // Steam Cloud pre-launch check: always fetch fresh authoritative cloud save before mounting iframe.
  const saveCheckQuery = useQuery({
    queryKey: ["moyu-save-check", gameId, launchNonce],
    queryFn: () => fetchMoyuSave(gameId),
    enabled: Boolean(gameId && synced),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });

  const restartWithCloudSync = useCallback(() => {
    setManualNoSync(false);
    setConflictModalOpen(false);
    setSaveState({
      status: "checking",
      revision: 0,
      saveBytes: 0,
      updatedAt: null,
      autoSaveEnabled: false,
    });
    setLaunchNonce((prev) => Math.max(Date.now(), prev + 1));
  }, []);

  useEffect(() => {
    if (!synced) return;
    if (manualNoSync) return;
    if (saveCheckQuery.isFetching) {
      setSaveState((prev) => ({
        ...prev,
        status: "checking",
        autoSaveEnabled: false,
      }));
      return;
    }
    if (saveCheckQuery.isError) {
      setSaveState({
        status: "sync_error",
        revision: 0,
        saveBytes: 0,
        updatedAt: null,
        autoSaveEnabled: false,
        message: apiError(saveCheckQuery.error, "无法下载云存档，已禁用自动存档以避免覆盖云端进度"),
      });
      return;
    }
    if (saveCheckQuery.data) {
      const s = saveCheckQuery.data;
      setSaveState({
        status: s.exists ? "saved" : "empty",
        revision: s.revision ?? 0,
        saveBytes: s.save_bytes ?? 0,
        updatedAt: s.updated_at ?? null,
        cloudExists: s.exists,
        cloudRevision: s.revision ?? 0,
        cloudSaveBytes: s.save_bytes ?? 0,
        cloudUpdatedAt: s.updated_at ?? null,
        autoSaveEnabled: true,
      });
    }
  }, [
    synced,
    manualNoSync,
    saveCheckQuery.isFetching,
    saveCheckQuery.isError,
    saveCheckQuery.error,
    saveCheckQuery.data,
  ]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (
        event.origin !== window.location.origin ||
        event.source !== iframeRef.current?.contentWindow
      ) {
        return;
      }
      const data = event.data as
        | {
            type?: string;
            gameId?: string;
            status?: MoyuSaveStatus;
            revision?: number;
            saveBytes?: number;
            updatedAt?: string | null;
            nextSaveAt?: number | null;
            retryAt?: number | null;
            errorCode?: number | null;
            trigger?: string;
            unchanged?: boolean;
            cloudExists?: boolean;
            cloudRevision?: number;
            cloudSaveBytes?: number;
            cloudUpdatedAt?: string | null;
            autoSaveEnabled?: boolean;
            message?: string;
          }
        | undefined;
      if (!data || data.type !== "zhange-moyu-save-status" || data.gameId !== gameId) return;
      if (!data.status) return;
      const revision = Number(data.revision ?? 0);
      setCountdownNow(Date.now());
      setSaveState({
        status: data.status,
        revision,
        saveBytes: Number(data.saveBytes ?? 0),
        updatedAt: data.updatedAt ?? null,
        nextSaveAt: typeof data.nextSaveAt === "number" ? data.nextSaveAt : null,
        retryAt: typeof data.retryAt === "number" ? data.retryAt : null,
        errorCode: typeof data.errorCode === "number" ? data.errorCode : null,
        cloudExists: data.cloudExists,
        cloudRevision: typeof data.cloudRevision === "number" ? data.cloudRevision : undefined,
        cloudSaveBytes: typeof data.cloudSaveBytes === "number" ? data.cloudSaveBytes : undefined,
        cloudUpdatedAt: data.cloudUpdatedAt ?? null,
        autoSaveEnabled: data.autoSaveEnabled,
        message: data.message,
      });
      const feedback = getMoyuManualSaveMessage({
        status: data.status,
        revision,
        trigger: data.trigger,
        unchanged: data.unchanged,
        message: data.message,
      });
      if (feedback) {
        message[feedback.level](feedback.text);
      }
      if (isMoyuConflictStatus(data.status)) {
        setConflictModalOpen(true);
      } else if (data.status === "saved" || data.status === "empty" || data.status === "paused") {
        setConflictModalOpen(false);
      }
      if (data.status === "saved") {
        void queryClient.invalidateQueries({ queryKey: ["moyu-games"] });
        void queryClient.invalidateQueries({ queryKey: ["moyu-game", gameId] });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [gameId, message, queryClient]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const resetRevision = moyuActionRevision(saveState, "reset");
  const overwriteRevision = moyuActionRevision(saveState, "overwrite");
  const resetSaveMutation = useMutation({
    mutationFn: (revision: number) => deleteMoyuSave(gameId, revision),
    onSuccess: () => {
      message.success("已清空云端存档，即将重新开始");
      void queryClient.invalidateQueries({ queryKey: ["moyu-games"] });
      void queryClient.invalidateQueries({ queryKey: ["moyu-game", gameId] });
      restartWithCloudSync();
    },
    onError: (err: unknown) => {
      message.error(apiError(err, "清空存档失败"));
      // 仅复查，不重新挂载游戏或丢弃尚未同步的本地进度。
      if (apiStatus(err) === 409) handleRetrySync();
    },
  });

  const handleFlushSave = () => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "zhange-moyu-flush-save", gameId },
      window.location.origin,
    );
  };

  const handlePauseSync = (reason?: string) => {
    setConflictModalOpen(false);
    iframeRef.current?.contentWindow?.postMessage(
      { type: "zhange-moyu-pause-sync", gameId, reason },
      window.location.origin,
    );
    setSaveState((prev) => ({
      ...prev,
      status: "paused",
      autoSaveEnabled: false,
      message: reason || "已暂停自动存档，当前会话不会覆盖云存档",
    }));
  };

  const handleForceUpload = () => {
    if (overwriteRevision === null) return;
    setConflictModalOpen(false);
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: "zhange-moyu-force-upload",
        gameId,
        expectedRevision: overwriteRevision,
      },
      window.location.origin,
    );
  };

  const handleRetrySync = () => {
    if (canLaunchFrame) {
      iframeRef.current?.contentWindow?.postMessage(
        { type: "zhange-moyu-retry-sync", gameId },
        window.location.origin,
      );
      return;
    }
    restartWithCloudSync();
  };

  const handlePlayWithoutCloud = () => {
    setManualNoSync(true);
    setConflictModalOpen(false);
    setSaveState({
      status: "paused",
      revision: 0,
      saveBytes: 0,
      updatedAt: null,
      autoSaveEnabled: false,
      message: "已暂不同步，自动存档已禁用，当前会话不会覆盖云存档",
    });
  };

  const handleExportSave = async () => {
    try {
      const save = await fetchMoyuSave(gameId);
      if (!save.exists) {
        message.info("当前游戏还没有云端存档");
        return;
      }
      const blob = new Blob([JSON.stringify(save, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${gameId}-cloud-save-v${save.revision}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err: unknown) {
      message.error(apiError(err, "导出云端存档失败"));
    }
  };

  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else if (shellRef.current?.requestFullscreen) {
        await shellRef.current.requestFullscreen();
      }
    } catch {
      // 浏览器拒绝全屏时静默降级
    }
  };

  const canLaunchFrame = synced && (manualNoSync || Boolean(saveCheckQuery.data));

  const frameSrc = useMemo(() => {
    const game = gameQuery.data;
    if (!game) return "";
    if (manualNoSync) {
      return buildMoyuFrameSrc(game.play_url, { nonce: launchNonce, noSync: true });
    }
    return buildMoyuFrameSrc(game.play_url, {
      nonce: launchNonce,
      expectedRevision: saveCheckQuery.data?.revision ?? 0,
    });
  }, [gameQuery.data, launchNonce, manualNoSync, saveCheckQuery.data?.revision]);

  if (gameQuery.isLoading) {
    return (
      <div style={{ padding: 24 }}>
        <Skeleton active paragraph={{ rows: 6 }} />
      </div>
    );
  }

  if (gameQuery.isError || !gameQuery.data) {
    return (
      <div style={{ padding: 24 }}>
        <Result
          status="404"
          title="未找到该游戏"
          subTitle={apiError(gameQuery.error, "请返回摸鱼合集重新选择")}
          extra={
            <Button type="primary" onClick={() => navigate(MOYU_PATH)}>
              返回摸鱼合集
            </Button>
          }
        />
      </div>
    );
  }

  const game = gameQuery.data;
  const cloudReset = saveState.cloudExists === false;
  const reloadLabel = cloudReset ? "载入重置后的游戏" : "下载并载入云存档";
  const isSaving = saveState.status === "saving";
  const isUploadError = saveState.status === "error";
  const retryCountdown = formatMoyuCountdownSeconds(saveState.retryAt, countdownNow);
  const saveButtonDisabled = !canLaunchFrame || (!isSaving && !canManualSaveMoyu(saveState.status));
  const saveButtonLabel = isSaving ? "保存中…" : isUploadError ? "重试上传" : "保存";
  const saveButtonTooltip = saveButtonDisabled
    ? isMoyuAutoSavePaused(saveState.status)
      ? "当前云同步未就绪或已暂停，已禁用保存以免覆盖云端存档"
      : "当前暂不可保存"
    : isUploadError
      ? "立即重新上传当前进度到云端"
      : saveState.status === "saved"
        ? "当前已是最新云存档，点击可检查同步状态"
        : "立即把当前进度上传到云端";

  return (
    <div className="moyu-player-shell" ref={shellRef}>
      <header className="moyu-player-bar">
        <div className="moyu-player-title">
          <Button size="small" icon={<ArrowLeftOutlined />} onClick={() => navigate(MOYU_PATH)}>
            返回合集
          </Button>
          <MoyuGameLogo game={game} size="sm" />
          <Typography.Text strong>{game.name}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {game.english_name}
          </Typography.Text>
          <Tag color={languageTagColor(game.language_status)} style={{ marginInlineEnd: 0 }}>
            {game.language_status}
          </Tag>
          {!game.synced ? (
            <Tag color="warning" style={{ marginInlineEnd: 0 }}>
              尚未同步
            </Tag>
          ) : null}
          {game.synced ? renderSaveStatusChips(saveState, countdownNow) : null}
          {game.warning ? (
            <Tooltip title={game.warning}>
              <ExclamationCircleOutlined style={{ color: "#faad14" }} />
            </Tooltip>
          ) : null}
        </div>

        <Space size={6} className="moyu-player-actions">
          {game.synced ? (
            <>
              <Tooltip title={saveButtonTooltip}>
                <Button
                  size="small"
                  type={isUploadError ? "primary" : "default"}
                  icon={isUploadError ? <ReloadOutlined /> : <SaveOutlined />}
                  loading={isSaving}
                  disabled={saveButtonDisabled}
                  onClick={handleFlushSave}
                >
                  {saveButtonLabel}
                </Button>
              </Tooltip>
              <Tooltip title="下载数据库存档备份（JSON）">
                <Button
                  size="small"
                  icon={<DownloadOutlined />}
                  aria-label="下载云端存档备份"
                  onClick={() => void handleExportSave()}
                />
              </Tooltip>
              <Popconfirm
                key={`${gameId}-${resetRevision}`}
                disabled={resetRevision === null || resetSaveMutation.isPending}
                title="清空云端存档？"
                description={`将清空云存档 v${resetRevision} 并重新开始，当前未同步进度也会丢失。操作不可恢复。`}
                okText="确认清空"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => {
                  if (resetRevision !== null) resetSaveMutation.mutate(resetRevision);
                }}
              >
                <Tooltip title="清空云端存档">
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label="清空云端存档"
                    disabled={resetRevision === null}
                    loading={resetSaveMutation.isPending}
                  />
                </Tooltip>
              </Popconfirm>
            </>
          ) : null}
          <Tooltip title="重新从云端检查存档并刷新游戏">
            <Button size="small" icon={<ReloadOutlined />} onClick={restartWithCloudSync}>
              刷新
            </Button>
          </Tooltip>
          <Tooltip title={isFullscreen ? "退出全屏" : "全屏游玩"}>
            <Button
              size="small"
              icon={isFullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
              aria-label={isFullscreen ? "退出全屏" : "全屏游玩"}
              onClick={() => void toggleFullscreen()}
            />
          </Tooltip>
          {game.synced ? (
            <Tooltip title="新标签页打开">
              <Button
                size="small"
                icon={<ExportOutlined />}
                aria-label="新标签页打开"
                onClick={() => window.open(game.play_url, "_blank", "noopener,noreferrer")}
              />
            </Tooltip>
          ) : null}
        </Space>
      </header>

      {!game.synced ? (
        <div style={{ padding: 24, flex: 1, background: "#f5f7fa" }}>
          <Alert
            type="info"
            showIcon
            message={`${game.name} 仓库尚未同步`}
            description={
              <Space direction="vertical" size={8}>
                <span>
                  该游戏通过外部 Git 仓库（{game.repo_id}）自动更新。请管理员在「管理 →
                  任务配置」执行「摸鱼合集外部仓库更新」后再刷新本页。
                </span>
                <Space size={8} wrap>
                  <Button type="primary" onClick={() => void gameQuery.refetch()}>
                    重新检查状态
                  </Button>
                  {game.homepage_url ? (
                    <Button
                      icon={<ExportOutlined />}
                      onClick={() => {
                        if (game.homepage_url) {
                          window.open(game.homepage_url, "_blank", "noopener,noreferrer");
                        }
                      }}
                    >
                      先去原站玩
                    </Button>
                  ) : null}
                </Space>
              </Space>
            }
          />
        </div>
      ) : !canLaunchFrame ? (
        <div className="moyu-sync-gate">
          <div className="moyu-sync-card">
            {saveCheckQuery.isError ? (
              <Space direction="vertical" size={16} style={{ width: "100%" }}>
                <Alert
                  type="error"
                  showIcon
                  message="无法同步云存档"
                  description={
                    <Space direction="vertical" size={4}>
                      <span>
                        {apiError(
                          saveCheckQuery.error,
                          "连接云端存档失败，请检查网络或登录状态后重试。",
                        )}
                      </span>
                      <span>为避免覆盖你在其他设备上的进度，自动存档已暂时禁用。</span>
                    </Space>
                  }
                />
                <Space size={8} wrap>
                  <Button
                    type="primary"
                    icon={<CloudDownloadOutlined />}
                    onClick={restartWithCloudSync}
                  >
                    重试下载云存档
                  </Button>
                  <Button onClick={handlePlayWithoutCloud}>
                    暂不同步，继续游玩（禁用自动存档）
                  </Button>
                </Space>
              </Space>
            ) : (
              <Space
                direction="vertical"
                size={12}
                align="center"
                style={{ width: "100%", textAlign: "center" }}
              >
                <Spin size="large" />
                <Typography.Text strong>正在检查并下载云存档…</Typography.Text>
                <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                  同步完成前已暂时禁用自动存档，避免覆盖其他设备的最新进度。
                </Typography.Text>
              </Space>
            )}
          </div>
        </div>
      ) : (
        <>
          {isUploadError ? (
            <Alert
              banner
              type="error"
              message={
                saveState.errorCode === 429 && retryCountdown !== null
                  ? retryCountdown > 0
                    ? `上传请求过于频繁，将于 ${retryCountdown} 秒后自动重试`
                    : "上传请求过于频繁，即将自动重试…"
                  : saveState.errorCode === 413
                    ? `${saveState.message || "存档体积超出上限"}，当前新进度暂未上传；可在游戏内清理存档后重试，或下载上次云备份。`
                    : saveState.message || "云存档上传失败，当前进度暂未写入数据库"
              }
              action={
                <Space size={8}>
                  {saveState.errorCode === 413 && saveState.cloudExists ? (
                    <Button size="small" onClick={() => void handleExportSave()}>
                      下载上次云备份
                    </Button>
                  ) : null}
                  <Button size="small" type="primary" onClick={handleFlushSave}>
                    重试上传
                  </Button>
                </Space>
              }
            />
          ) : null}
          {saveState.status === "sync_error" ? (
            <Alert
              banner
              type="error"
              message={saveState.message || "云存档检查失败，自动存档已暂停"}
              action={
                <Space size={8}>
                  <Button size="small" type="primary" onClick={handleRetrySync}>
                    重试同步
                  </Button>
                  <Button
                    size="small"
                    onClick={() => handlePauseSync("已暂停自动存档，当前会话不会覆盖云存档")}
                  >
                    仅本地继续
                  </Button>
                </Space>
              }
            />
          ) : null}
          {saveState.status === "paused" ? (
            <Alert
              banner
              type="info"
              message="自动存档已暂停（当前会话不会覆盖云端进度）"
              action={
                <Button
                  size="small"
                  icon={<CloudDownloadOutlined />}
                  onClick={restartWithCloudSync}
                >
                  检查并下载云存档
                </Button>
              }
            />
          ) : null}
          {isMoyuConflictStatus(saveState.status) && !conflictModalOpen ? (
            <Alert
              banner
              type="warning"
              message={saveState.message || "云端存档有变更，自动存档已暂停"}
              action={
                <Space size={8}>
                  <Button size="small" type="primary" onClick={restartWithCloudSync}>
                    {reloadLabel}
                  </Button>
                  <Button size="small" onClick={() => setConflictModalOpen(true)}>
                    处理冲突
                  </Button>
                </Space>
              }
            />
          ) : null}
          <div className="moyu-player-frame-wrap">
            <iframe
              ref={iframeRef}
              key={`${game.id}-${launchNonce}-${manualNoSync ? "nosync" : "sync"}`}
              className="moyu-player-frame"
              src={frameSrc}
              title={`${game.name}（${game.english_name}）`}
              allow="fullscreen"
            />
          </div>
        </>
      )}

      <Modal
        open={conflictModalOpen && isMoyuConflictStatus(saveState.status)}
        title={
          cloudReset
            ? "云存档已重置"
            : saveState.status === "conflict"
              ? "云存档冲突"
              : "检测到云端有新存档"
        }
        onCancel={() => handlePauseSync("已暂停自动存档，当前会话不会覆盖云存档")}
        footer={
          <Space size={8} wrap>
            <Button onClick={() => handlePauseSync("已暂停自动存档，当前会话不会覆盖云存档")}>
              保持现状（暂停自动存档）
            </Button>
            {overwriteRevision !== null ? (
              <Popconfirm
                key={overwriteRevision}
                title="用当前进度覆盖云端存档？"
                description={`云存档 v${overwriteRevision} 将被当前会话内容替换，操作不可恢复。`}
                okText="确认覆盖"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={handleForceUpload}
              >
                <Button danger>用当前进度覆盖云端</Button>
              </Popconfirm>
            ) : null}
            <Button type="primary" icon={<CloudDownloadOutlined />} onClick={restartWithCloudSync}>
              {reloadLabel}
            </Button>
          </Space>
        }
      >
        <Typography.Paragraph style={{ marginBottom: 8 }}>
          {saveState.message || "其他设备已上传更新的存档，已自动暂停自动存档以避免覆盖进度。"}
        </Typography.Paragraph>
        <div className="moyu-sync-compare">
          <div className="moyu-sync-compare-card">
            <Typography.Text strong>{cloudReset ? "云端已清空" : "云端存档"}</Typography.Text>
            <div style={{ marginTop: 6, fontSize: 12, color: "rgba(0, 0, 0, 0.65)" }}>
              <div>版本：v{saveState.cloudRevision ?? "?"}</div>
              <div>时间：{formatMoyuSyncTime(saveState.cloudUpdatedAt, "暂无时间")}</div>
              <div>大小：{formatMoyuSaveSize(saveState.cloudSaveBytes)}</div>
            </div>
          </div>
          <div className="moyu-sync-compare-card">
            <Typography.Text strong>当前会话</Typography.Text>
            <div style={{ marginTop: 6, fontSize: 12, color: "rgba(0, 0, 0, 0.65)" }}>
              <div>基线版本：{saveState.revision > 0 ? `v${saveState.revision}` : "无云存档"}</div>
              <div>状态：自动存档已暂停</div>
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
