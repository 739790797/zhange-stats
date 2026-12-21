import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ExclamationCircleOutlined, ExportOutlined, PlayCircleOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Alert, Badge, Button, Card, Empty, Skeleton, Tooltip, Typography } from "antd";
import { isAdminUser } from "@/features/auth/model/isAdminUser";
import { useAuthStore } from "@/features/auth/model/authStore";
import { fetchMoyuGames } from "@/features/moyu/api/moyuApi";
import { MoyuGameLogo } from "@/features/moyu/components/MoyuGameLogo";
import {
  DEFAULT_MOYU_FILTERS,
  filterAndSortMoyuGames,
  formatMoyuSyncTime,
} from "@/features/moyu/model/moyuFilter";
import { moyuPlayPath } from "@/features/moyu/model/moyuNav";
import { apiError } from "@/shared/api/apiError";
import "@/features/moyu/styles/moyu.css";

export default function MoyuHubPage() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(user);

  const gamesQuery = useQuery({
    queryKey: ["moyu-games"],
    queryFn: fetchMoyuGames,
    staleTime: 30_000,
  });

  const games = useMemo(() => gamesQuery.data?.games ?? [], [gamesQuery.data?.games]);
  const totalCount = gamesQuery.data?.total_count ?? games.length;
  const syncedCount = gamesQuery.data?.synced_count ?? 0;

  const untranslatedGames = useMemo(
    () => games.filter((g) => g.language_status === "英文原版"),
    [games],
  );
  const orderedGames = useMemo(() => filterAndSortMoyuGames(games, DEFAULT_MOYU_FILTERS), [games]);

  return (
    <div className="moyu-hub app-motion-page">
      <section className="moyu-hero" aria-label="摸鱼合集">
        <Typography.Title level={3} style={{ color: "#fff", margin: 0 }}>
          摸鱼合集
        </Typography.Title>
      </section>

      {gamesQuery.isError ? (
        <Alert
          type="error"
          showIcon
          message="加载摸鱼合集失败"
          description={apiError(gamesQuery.error, "请稍后重试")}
          action={
            <Button size="small" onClick={() => void gamesQuery.refetch()}>
              重试
            </Button>
          }
        />
      ) : null}

      {!gamesQuery.isLoading && !gamesQuery.isError && syncedCount === 0 && totalCount > 0 ? (
        <Alert
          type="info"
          showIcon
          message="外部游戏仓库尚未完成首次同步"
          description={
            isAdmin
              ? "请前往「管理 → 任务配置」运行「摸鱼合集外部仓库更新」，完成后所有游戏即可直接站内开玩。"
              : "管理员完成首次仓库同步后即可在此直接游玩。"
          }
          action={
            isAdmin ? (
              <Link to="/settings/jobs">
                <Button size="small">查看任务日志</Button>
              </Link>
            ) : undefined
          }
        />
      ) : null}

      {!gamesQuery.isLoading && !gamesQuery.isError && untranslatedGames.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          message="以下游戏暂无完整中文汉化"
          description={`${untranslatedGames.map((g) => `${g.name}（${g.english_name}）`).join("、")}：目前无可用的完整中文汉化仓库，暂保留官方英文原版并保持自动同步。`}
        />
      ) : null}

      {gamesQuery.isLoading ? (
        <div className="moyu-games-grid">
          {Array.from({ length: 6 }).map((_, idx) => (
            <Card key={idx} className="moyu-game-card">
              <Skeleton active paragraph={{ rows: 3 }} />
            </Card>
          ))}
        </div>
      ) : orderedGames.length === 0 ? (
        <Card>
          <Empty description="暂无收录游戏" />
        </Card>
      ) : (
        <div className="moyu-games-grid">
          {orderedGames.map((game) => (
            <Card key={game.id} className="moyu-game-card">
              <div className="moyu-game-head">
                <MoyuGameLogo game={game} />
                <div className="moyu-game-meta">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 6,
                    }}
                  >
                    <Typography.Title level={5} style={{ margin: 0 }} ellipsis>
                      {game.name}
                    </Typography.Title>
                    <Badge
                      status={game.synced ? "success" : "default"}
                      text={
                        <span style={{ fontSize: 12 }}>{game.synced ? "已就绪" : "待同步"}</span>
                      }
                    />
                  </div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }} ellipsis>
                    {game.english_name}
                  </Typography.Text>
                </div>
              </div>

              <p className="moyu-game-desc">{game.description}</p>

              {game.language_status === "英文原版" ? (
                <Typography.Text type="warning" style={{ fontSize: 12 }}>
                  <ExclamationCircleOutlined /> 暂无完整中文汉化，当前为英文原版
                </Typography.Text>
              ) : null}

              {game.warning ? (
                <Typography.Text type="warning" style={{ fontSize: 12 }}>
                  <ExclamationCircleOutlined /> {game.warning}
                </Typography.Text>
              ) : null}

              <div className="moyu-game-footer">
                <div className="moyu-sync-row">
                  <span>仓库更新时间：{formatMoyuSyncTime(game.updated_at)}</span>
                  <span>
                    存档更新时间：
                    {game.has_save
                      ? formatMoyuSyncTime(game.save_updated_at, "暂无存档")
                      : "暂无存档"}
                  </span>
                </div>
                <div className="moyu-actions-row">
                  <Button
                    type="primary"
                    block
                    icon={<PlayCircleOutlined />}
                    onClick={() => navigate(moyuPlayPath(game.id))}
                  >
                    {game.synced ? "开始游玩" : "查看状态"}
                  </Button>
                  {game.synced ? (
                    <Tooltip title="在新标签页打开">
                      <Button
                        icon={<ExportOutlined />}
                        aria-label={`在新标签页打开${game.name}`}
                        onClick={() => {
                          window.open(game.play_url, "_blank", "noopener,noreferrer");
                        }}
                      />
                    </Tooltip>
                  ) : null}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
