import s from "./Bridge.module.css";
import { Glyph, Modifiers } from "./BridgeIcons";
import { RichStatText } from "./RichStatText";
import { useState } from "react";
import { Avatar, Button, Descriptions, Empty, Modal, Select, Space, Table, Tag } from "antd";
import { UserOutlined } from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { formatBeijing } from "@/shared/lib/time";
import {
  fetchAutochessLeaderboard,
  fetchAutochessRunDetail,
  type AutochessLeaderboardEntryOut,
} from "@/features/autochess/api/autochessApi";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { getEquipmentDisplayName } from "@/features/autochess/data/equipment";
import { getRogueItemDef } from "@/features/autochess/data/items";
import { formatUnitDisplayName, getUnitDef } from "@/features/autochess/data/units";
import { COST_COLORS, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  resolveEquipmentIconAsset,
  resolveRogueItemIconAsset,
  resolveUnitSpriteAsset,
} from "@/features/autochess/engine/assetLoader";
import type { FriendDisplayStrategy } from "@/features/autochess/engine/types";

interface LeaderboardModalProps {
  open: boolean;
  friendDisplayStrategy?: FriendDisplayStrategy;
  onClose: () => void;
}

export function LeaderboardModal({
  open,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  onClose,
}: LeaderboardModalProps) {
  const [selectedVersion, setSelectedVersion] = useState<string>("v0.2");
  const [inspectRunId, setInspectRunId] = useState<string | null>(null);

  const lbQuery = useQuery({
    queryKey: ["autochess", "leaderboard", selectedVersion],
    queryFn: () => fetchAutochessLeaderboard(50, selectedVersion),
    enabled: open,
    staleTime: 15_000,
  });

  const detailQuery = useQuery({
    queryKey: ["autochess", "run-detail", inspectRunId],
    queryFn: () => fetchAutochessRunDetail(inspectRunId!),
    enabled: open && Boolean(inspectRunId),
  });

  const availableVersions = lbQuery.data?.available_versions?.length
    ? lbQuery.data.available_versions
    : ["v0.2", "v0.1"];
  const versionOptions = [
    ...availableVersions.map((ver) => ({ label: ver, value: ver })),
    { label: "全部版本", value: "all" },
  ];

  return (
    <>
      <Modal
        className={s.consoleModal}
        open={open}
        onCancel={onClose}
        footer={null}
        width={960}
        title={
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 12,
              flexWrap: "wrap",
              paddingRight: 28,
            }}
          >
            <Space>
              <Glyph id="ranking" color="#ffc65c" size={23} /> 战鸽自走棋 · 站内排行榜
            </Space>
            <Space size={6}>
              <span style={{ fontSize: 12, fontWeight: 400, opacity: 0.8 }}>版本：</span>
              <Select
                size="small"
                aria-label="排行榜版本筛选"
                value={selectedVersion}
                onChange={setSelectedVersion}
                options={versionOptions}
                style={{ width: 120 }}
              />
            </Space>
          </div>
        }
      >
        <Table<AutochessLeaderboardEntryOut>
          size="small"
          rowKey="run_id"
          scroll={{ x: 680 }}
          loading={lbQuery.isLoading}
          dataSource={lbQuery.data?.items ?? []}
          pagination={{ pageSize: 10 }}
          locale={{ emptyText: <Empty description="暂无已结算战绩，快去打完第一局上榜吧！" /> }}
          columns={[
            {
              title: "#",
              dataIndex: "rank",
              width: 48,
              render: (rank: number) => (
                <strong className={s.rank} data-top={rank <= 3}>
                  {rank}
                </strong>
              ),
            },
            {
              title: "玩家",
              dataIndex: "display_name",
              render: (name: string, row) => (
                <Space size={8}>
                  <Avatar size="small" src={row.avatar_url || undefined} icon={<UserOutlined />} />
                  <span>{name}</span>
                </Space>
              ),
            },
            {
              title: "版本",
              dataIndex: "game_version",
              width: 72,
              render: (ver: string) => <Tag style={{ margin: 0 }}>{ver || "v0.1"}</Tag>,
            },
            {
              title: "综合积分",
              dataIndex: "score",
              width: 92,
              render: (score: number) => <strong>{score}</strong>,
            },
            {
              title: "回合",
              dataIndex: "round_reached",
              width: 90,
              render: (r: number, row) => (
                <Space size={4}>
                  <span>R{r}</span>
                  {row.cleared && (
                    <Tag color={row.is_endless ? "purple" : "green"}>
                      {row.is_endless ? "无尽" : "通关"}
                    </Tag>
                  )}
                </Space>
              ),
            },
            {
              title: "余血",
              dataIndex: "hp_remaining",
              width: 62,
            },
            {
              title: "日期",
              dataIndex: "finished_at",
              width: 136,
              render: (ts: string | null | undefined) => (
                <span style={{ fontSize: 12, opacity: 0.82 }}>
                  {ts ? formatBeijing(ts, "YYYY-MM-DD HH:mm") : "—"}
                </span>
              ),
            },
            {
              title: "阵容",
              key: "action",
              width: 96,
              render: (_, row) => (
                <Button type="link" size="small" onClick={() => setInspectRunId(row.run_id)}>
                  抄作业 ({row.unit_count})
                </Button>
              ),
            },
          ]}
        />
      </Modal>

      <Modal
        className={s.consoleModal}
        open={Boolean(inspectRunId)}
        onCancel={() => setInspectRunId(null)}
        footer={null}
        width={780}
        title={
          detailQuery.data
            ? `${detailQuery.data.display_name} 的结算阵容（${detailQuery.data.score} 分）`
            : "阵容快照"
        }
      >
        {detailQuery.data ? (
          <Space direction="vertical" size={28} style={{ width: "100%" }}>
            <Descriptions size="small" column={{ xs: 1, sm: 3 }} bordered>
              <Descriptions.Item label="综合积分">{detailQuery.data.score}</Descriptions.Item>
              <Descriptions.Item label="到达回合">
                R{detailQuery.data.round_reached}
              </Descriptions.Item>
              <Descriptions.Item label={<RichStatText text="剩余生命值" />}>
                <RichStatText text={`${detailQuery.data.hp_remaining} 生命值`} />
              </Descriptions.Item>
              <Descriptions.Item label="版本">
                <Tag style={{ margin: 0 }}>{detailQuery.data.game_version || "v0.1"}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label="结算时间" span={2}>
                {detailQuery.data.finished_at
                  ? formatBeijing(detailQuery.data.finished_at, "YYYY-MM-DD HH:mm")
                  : "—"}
              </Descriptions.Item>
            </Descriptions>
            {detailQuery.data.final_context && (
              <Space wrap>
                {Object.keys(detailQuery.data.final_context.freeMarketMod).length > 0 && (
                  <>
                    <Glyph id="market" />
                    市场 <Modifiers stats={detailQuery.data.final_context.freeMarketMod} />
                  </>
                )}
                {!!detailQuery.data.final_context.extraBuffs?.length && (
                  <Tag>临时强化 ×{detailQuery.data.final_context.extraBuffs.length}</Tag>
                )}
              </Space>
            )}

            <div>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>终局棋子与装备</div>
              <Space size={[8, 8]} wrap>
                {(detailQuery.data.final_board ?? []).length === 0 ? (
                  <span style={{ opacity: 0.65 }}>空阵</span>
                ) : (
                  (detailQuery.data.final_board ?? []).map((u) => {
                    const def = getUnitDef(u.unitId);
                    const eqIds = u.equipmentIds ?? [];
                    const displayName = formatUnitDisplayName(
                      def?.name ?? u.unitId,
                      u.constellation,
                    );
                    const sprite = resolveUnitSpriteAsset({
                      unitId: u.unitId,
                      role: def?.role,
                      isFriendUnit: def?.isFriendUnit,
                      spriteKey: def?.spriteKey,
                      avatarUrl: def?.avatarUrl,
                      strategy: friendDisplayStrategy,
                    });
                    return (
                      <Tag
                        key={u.uid}
                        className={s.finishUnit}
                        style={{ borderLeftColor: def ? COST_COLORS[def.cost] : undefined }}
                      >
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            flexWrap: "wrap",
                          }}
                        >
                          <PixelAssetIcon
                            url={sprite.url}
                            alt={displayName}
                            size={46}
                            isUnitSprite
                            accentColor={def ? COST_COLORS[def.cost] : undefined}
                            fallbackLabel={displayName.slice(0, 2)}
                          />
                          <span>
                            {displayName} {"★".repeat(u.star)}{" "}
                            {u.growthStacks > 0 ? `成长 +${u.growthStacks} ` : ""}
                            {u.uid === detailQuery.data?.final_context?.versionAnswerUid
                              ? "版本答案 "
                              : ""}
                            [{def ? def.factions.map((f) => TRAIT_MAP[f]?.name ?? f).join("/") : ""}
                            ] (C{u.col}·R{u.row})
                          </span>
                          {eqIds.map((id, eqIdx) => {
                            const eqIcon = resolveEquipmentIconAsset(id);
                            return (
                              <PixelAssetIcon
                                key={`${id}-${eqIdx}`}
                                url={eqIcon.url}
                                secondaryUrl={eqIcon.secondaryUrl}
                                badgeText={eqIcon.badgeText}
                                alt={getEquipmentDisplayName(id)}
                                size={28}
                                accentColor={eqIcon.accentColor}
                              />
                            );
                          })}
                          {eqIds.length > 0 && (
                            <span>
                              · {eqIds.map((id) => getEquipmentDisplayName(id)).join("/")}
                            </span>
                          )}
                        </span>
                      </Tag>
                    );
                  })
                )}
              </Space>
            </div>

            <div>
              <div style={{ fontWeight: 600, marginBottom: 8 }}>携带肉鸽道具</div>
              <Space size={[6, 6]} wrap>
                {(detailQuery.data.final_items ?? []).length === 0 ? (
                  <span style={{ opacity: 0.65 }}>无</span>
                ) : (
                  (detailQuery.data.final_items ?? []).map((id, i) => {
                    const itemDef = getRogueItemDef(id);
                    const itemIcon = resolveRogueItemIconAsset(id);
                    return (
                      <Tag key={`${id}-${i}`}>
                        <span style={{ display: "inline-flex", alignItems: "center", gap: 5 }}>
                          <PixelAssetIcon
                            url={itemIcon.url}
                            secondaryUrl={itemIcon.secondaryUrl}
                            alt={itemDef?.name ?? id}
                            size={32}
                          />
                          <span>{itemDef?.name ?? id}</span>
                        </span>
                      </Tag>
                    );
                  })
                )}
              </Space>
            </div>
          </Space>
        ) : (
          <Empty description={detailQuery.isLoading ? "加载中..." : "暂无数据"} />
        )}
      </Modal>
    </>
  );
}
