import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeftOutlined,
  CloudOutlined,
  DeleteOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  FullscreenExitOutlined,
  FullscreenOutlined,
  ReloadOutlined,
  SaveOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Popconfirm,
  Result,
  Skeleton,
  Space,
  Tag,
  Tooltip,
  Typography,
  message,
} from "antd";
import { deleteMoyuSave, fetchMoyuGame, fetchMoyuSave } from "@/features/moyu/api/moyuApi";
import { MoyuGameLogo } from "@/features/moyu/components/MoyuGameLogo";
import { formatMoyuSyncTime, languageTagColor } from "@/features/moyu/model/moyuFilter";
import { MOYU_PATH } from "@/features/moyu/model/moyuNav";
import { apiError } from "@/shared/api/apiError";
import "@/features/moyu/styles/moyu.css";

type SaveStatusState = {
  status: "empty" | "dirty" | "saving" | "saved" | "conflict" | "error";
  revision: number;
  saveBytes: number;
  updatedAt: string | null;
  message?: string;
};

function saveStatusTag(state: SaveStatusState) {
  switch (state.status) {
    case "saved":
      return (
        <Tooltip
          title={`数据库存档 v${state.revision} · 存档更新时间：${formatMoyuSyncTime(state.updatedAt, "暂无存档")}`}
        >
          <Tag color="green" icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
            {state.updatedAt ? `云端已存 · ${formatMoyuSyncTime(state.updatedAt)}` : "云端已存"}
          </Tag>
        </Tooltip>
      );
    case "saving":
      return (
        <Tag color="processing" icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
          正在入库…
        </Tag>
      );
    case "dirty":
      return (
        <Tag color="gold" icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
          待同步…
        </Tag>
      );
    case "conflict":
      return (
        <Tooltip title={state.message || "其他标签页或设备已更新存档，请刷新游戏"}>
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            存档冲突
          </Tag>
        </Tooltip>
      );
    case "error":
      return (
        <Tooltip title={state.message || "写入数据库失败"}>
          <Tag color="error" style={{ marginInlineEnd: 0 }}>
            保存失败
          </Tag>
        </Tooltip>
      );
    default:
      return (
        <Tag icon={<CloudOutlined />} style={{ marginInlineEnd: 0 }}>
          暂无云存档
        </Tag>
      );
  }
}

export default function MoyuPlayPage() {
  const { gameId = "" } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const shellRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [saveState, setSaveState] = useState<SaveStatusState>({
    status: "empty",
    revision: 0,
    saveBytes: 0,
    updatedAt: null,
  });

  const gameQuery = useQuery({
    queryKey: ["moyu-game", gameId],
    queryFn: () => fetchMoyuGame(gameId),
    enabled: Boolean(gameId),
    staleTime: 30_000,
    retry: false,
  });

  useEffect(() => {
    const g = gameQuery.data;
    if (!g) return;
    setSaveState({
      status: g.has_save ? "saved" : "empty",
      revision: g.save_revision ?? 0,
      saveBytes: g.save_bytes ?? 0,
      updatedAt: g.save_updated_at ?? null,
    });
  }, [gameQuery.data]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.origin !== window.location.origin) return;
      const data = event.data as
        | {
            type?: string;
            gameId?: string;
            status?: SaveStatusState["status"];
            revision?: number;
            saveBytes?: number;
            updatedAt?: string | null;
            message?: string;
          }
        | undefined;
      if (!data || data.type !== "zhange-moyu-save-status" || data.gameId !== gameId) return;
      if (!data.status) return;
      setSaveState({
        status: data.status,
        revision: Number(data.revision ?? 0),
        saveBytes: Number(data.saveBytes ?? 0),
        updatedAt: data.updatedAt ?? null,
        message: data.message,
      });
      if (data.status === "saved") {
        void queryClient.invalidateQueries({ queryKey: ["moyu-games"] });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [gameId, queryClient]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  const resetSaveMutation = useMutation({
    mutationFn: () => deleteMoyuSave(gameId),
    onSuccess: () => {
      message.success("已清空云端存档，即将重新开始");
      setSaveState({ status: "empty", revision: 0, saveBytes: 0, updatedAt: null });
      setReloadNonce((n) => n + 1);
      void queryClient.invalidateQueries({ queryKey: ["moyu-games"] });
      void queryClient.invalidateQueries({ queryKey: ["moyu-game", gameId] });
    },
    onError: (err: unknown) => {
      message.error(apiError(err, "清空存档失败"));
    },
  });

  const handleFlushSave = () => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: "zhange-moyu-flush-save", gameId },
      window.location.origin,
    );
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
  const frameSrc = game.play_url.includes("?")
    ? `${game.play_url}&_r=${reloadNonce}`
    : `${game.play_url}?_r=${reloadNonce}`;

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
          {game.synced ? saveStatusTag(saveState) : null}
          {game.warning ? (
            <Tooltip title={game.warning}>
              <ExclamationCircleOutlined style={{ color: "#faad14" }} />
            </Tooltip>
          ) : null}
        </div>

        <Space size={6} className="moyu-player-actions">
          {game.synced ? (
            <>
              <Tooltip title="立即把当前进度写入数据库">
                <Button size="small" icon={<SaveOutlined />} onClick={handleFlushSave}>
                  保存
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
                title="清空云端存档？"
                description="将删除本站数据库中你在这部游戏里的存档并重新开始，操作不可恢复。"
                okText="确认清空"
                okButtonProps={{ danger: true }}
                cancelText="取消"
                onConfirm={() => resetSaveMutation.mutate()}
              >
                <Tooltip title="清空云端存档">
                  <Button
                    size="small"
                    danger
                    icon={<DeleteOutlined />}
                    aria-label="清空云端存档"
                    loading={resetSaveMutation.isPending}
                  />
                </Tooltip>
              </Popconfirm>
            </>
          ) : null}
          <Tooltip title={game.save_hint}>
            <Button
              size="small"
              icon={<ReloadOutlined />}
              onClick={() => setReloadNonce((n) => n + 1)}
            >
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
      ) : (
        <div className="moyu-player-frame-wrap">
          <iframe
            ref={iframeRef}
            key={`${game.id}-${reloadNonce}`}
            className="moyu-player-frame"
            src={frameSrc}
            title={`${game.name}（${game.english_name}）`}
            allow="fullscreen"
          />
        </div>
      )}
    </div>
  );
}
