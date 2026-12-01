import {
  DeleteOutlined,
  InboxOutlined,
  ImportOutlined,
  ReloadOutlined,
  SyncOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Input,
  Modal,
  Segmented,
  Select,
  Space,
  Spin,
  Table,
  Tag,
  Typography,
  Upload,
  message,
} from "antd";
import type { TableColumnsType, UploadFile, UploadProps } from "antd";
import { useState, type ReactNode } from "react";
import {
  arknightsGachaRolesQueryKey,
  confirmArknightsGachaImport,
  deleteArknightsGachaHistory,
  fetchArknightsGachaRoles,
  fetchArknightsGachaSummary,
  previewArknightsGachaImport,
  requestArknightsGachaSync,
} from "@/features/platforms/skland/api/arknightsGachaApi";
import type {
  ArknightsGachaPool,
  ArknightsGachaPreview,
  ArknightsGachaPreviewRequest,
  ArknightsGachaRoles,
  ArknightsGachaSync,
} from "@/features/platforms/skland/api/arknightsGachaApi";
import { apiError } from "@/shared/api/apiError";
import { LOCAL_QUERY_STALE_MS } from "@/shared/lib/queryCache";
import { PanelFallback } from "@/shared/ui/PanelFallback";
import styles from "./ArknightsGacha.module.css";

const MAX_FILE_BYTES = 5 * 1024 * 1024;

type ImportMode = "file" | "url";

const officialSyncLabels: Record<ArknightsGachaSync["status"], string> = {
  disabled: "站点已关闭官网同步",
  not_joined: "角色加入本站后会自动归档官网记录",
  pending: "等待同步",
  partial: "已保存本批记录，正在分批补齐",
  ok: "同步完成",
  retry: "同步遇到异常，稍后自动重试",
  reauth: "官网会话失效，请重新绑定森空岛后重试",
  not_bound: "官网账号下找不到该角色，请检查账号绑定",
  limited: "官网请求受限，稍后自动重试",
  paused: "官网同步已暂停",
};

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatDate(timestamp: number) {
  return new Intl.DateTimeFormat("zh-CN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Shanghai",
  }).format(timestamp * 1000);
}

function formatRate(rate: number) {
  return `${rate.toFixed(2)}%`;
}

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className={styles.stat}>
      <span className={styles.statLabel}>{label}</span>
      <strong className={styles.statValue}>{value}</strong>
      <span className={styles.statNote}>{note}</span>
    </div>
  );
}

export function ArknightsGachaPanel({ bindFallback }: { bindFallback: ReactNode }) {
  const rolesQuery = useQuery({
    queryKey: arknightsGachaRolesQueryKey,
    queryFn: fetchArknightsGachaRoles,
    retry: false,
    staleTime: LOCAL_QUERY_STALE_MS,
  });

  if (rolesQuery.isPending) return <PanelFallback />;
  if (rolesQuery.isError) {
    return (
      <Alert
        showIcon
        type="warning"
        message={apiError(rolesQuery.error, "无法读取森空岛角色，请检查绑定状态后重试。")}
        action={
          <Button icon={<ReloadOutlined />} onClick={() => void rolesQuery.refetch()}>
            重试
          </Button>
        }
      />
    );
  }
  if (!rolesQuery.data.bound) return bindFallback;
  if (!rolesQuery.data.roles.length) {
    return (
      <Alert
        showIcon
        type="warning"
        message="未发现明日方舟角色"
        description="请在森空岛 App 中确认已绑定明日方舟角色。"
      />
    );
  }
  return <ArknightsGachaHistory roles={rolesQuery.data.roles} />;
}

function ArknightsGachaHistory({ roles }: { roles: ArknightsGachaRoles["roles"] }) {
  const [messageApi, messageContext] = message.useMessage();
  const queryClient = useQueryClient();
  const [selectedUid, setSelectedUid] = useState<string>();
  const [importOpen, setImportOpen] = useState(false);
  const [importMode, setImportMode] = useState<ImportMode>("file");
  const [fileList, setFileList] = useState<UploadFile[]>([]);
  const [shareUrl, setShareUrl] = useState("");
  const [preview, setPreview] = useState<ArknightsGachaPreview>();
  const [importError, setImportError] = useState("");

  const activeRole = roles.find((role) => role.uid === selectedUid) ?? roles[0];
  const uid = activeRole?.uid;

  const summaryQuery = useQuery({
    queryKey: ["arknights-gacha-summary", uid],
    queryFn: () => fetchArknightsGachaSummary(uid || ""),
    enabled: Boolean(uid),
    retry: false,
    refetchInterval: ({ state }) => {
      const status = state.data?.official_sync?.status;
      return status === "pending" || status === "partial" ? 10_000 : false;
    },
  });
  const previewMutation = useMutation({ mutationFn: previewArknightsGachaImport });
  const confirmMutation = useMutation({ mutationFn: confirmArknightsGachaImport });
  const deleteMutation = useMutation({ mutationFn: deleteArknightsGachaHistory });
  const syncMutation = useMutation({ mutationFn: requestArknightsGachaSync });
  const summary = summaryQuery.data;
  const officialSync = summary?.official_sync;
  const canSync = officialSync && !["disabled", "not_joined"].includes(officialSync.status);

  const columns: TableColumnsType<ArknightsGachaPool> = [
    { title: "卡池", dataIndex: "pool_name", key: "pool_name", width: 220 },
    { title: "抽数", dataIndex: "total_pulls", key: "total_pulls", align: "right", width: 88 },
    {
      title: "六星",
      dataIndex: "six_star_count",
      key: "six_star_count",
      align: "right",
      width: 80,
    },
    {
      title: "观测六星率",
      dataIndex: "observed_six_star_rate",
      key: "observed_six_star_rate",
      align: "right",
      width: 116,
      render: (rate: number) => formatRate(rate),
    },
    {
      title: "同池平均间隔",
      dataIndex: "average_six_star_gap",
      key: "average_six_star_gap",
      align: "right",
      width: 132,
      render: (gap: number | null) => (gap == null ? "—" : `${gap.toFixed(1)} 抽`),
    },
  ];

  const openImport = () => {
    setImportMode("file");
    setFileList([]);
    setShareUrl("");
    setPreview(undefined);
    setImportError("");
    setImportOpen(true);
  };

  const closeImport = () => {
    setImportOpen(false);
    setPreview(undefined);
    setImportError("");
  };

  const chooseFile: UploadProps["beforeUpload"] = (file) => {
    if (file.size > MAX_FILE_BYTES) {
      setImportError("JSON 文件不能超过 5 MB");
      return Upload.LIST_IGNORE;
    }
    setImportError("");
    setPreview(undefined);
    return false;
  };

  const createPreview = async () => {
    if (!uid) return;
    setImportError("");
    let payload: ArknightsGachaPreviewRequest;
    if (importMode === "url") {
      if (!shareUrl.trim()) {
        setImportError("请粘贴小黑盒导出分享链接");
        return;
      }
      payload = { uid, url: shareUrl.trim() };
    } else {
      const file = fileList[0]?.originFileObj;
      if (!file) {
        setImportError("请选择小黑盒导出的 JSON 文件");
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        setImportError("JSON 文件不能超过 5 MB");
        return;
      }
      try {
        const fileText = (await file.text()).replace(/^\uFEFF/, "");
        const parsed: unknown = JSON.parse(fileText);
        if (!isObject(parsed)) throw new Error("导出内容必须是 JSON 对象");
        payload = { uid, data: parsed };
      } catch (error) {
        setImportError(error instanceof Error ? error.message : "JSON 文件无法解析");
        return;
      }
    }

    try {
      setPreview(await previewMutation.mutateAsync(payload));
    } catch (error) {
      setImportError(apiError(error, "无法生成导入预览"));
    }
  };

  const confirmImport = async () => {
    if (!uid || !preview) return;
    try {
      const result = await confirmMutation.mutateAsync({ uid, preview_id: preview.preview_id });
      await queryClient.invalidateQueries({ queryKey: ["arknights-gacha-summary", uid] });
      messageApi.success(`已导入 ${result.imported_pulls} 条记录`);
      setFileList([]);
      setShareUrl("");
      closeImport();
    } catch (error) {
      setImportError(apiError(error, "确认导入失败，请重新生成预览"));
    }
  };

  const queueSync = async () => {
    if (!uid) return;
    try {
      await syncMutation.mutateAsync(uid);
      await queryClient.invalidateQueries({ queryKey: ["arknights-gacha-summary", uid] });
      messageApi.success("已加入官网同步队列");
    } catch (error) {
      messageApi.error(apiError(error, "无法提交官网同步"));
    }
  };

  const deleteHistory = () => {
    if (!uid) return;
    Modal.confirm({
      title: "删除该角色的抽卡记录？",
      content: "将删除本站保存的全部抽卡记录并暂停此角色的官网同步。之后可手动恢复同步。",
      okText: "删除记录",
      cancelText: "保留记录",
      okButtonProps: { danger: true, loading: deleteMutation.isPending },
      onOk: async () => {
        try {
          const result = await deleteMutation.mutateAsync(uid);
          await queryClient.invalidateQueries({ queryKey: ["arknights-gacha-summary", uid] });
          messageApi.success(`已删除 ${result.deleted_pulls} 条记录`);
        } catch (error) {
          messageApi.error(apiError(error, "删除记录失败"));
          throw error;
        }
      },
    });
  };

  const uploadProps: UploadProps = {
    accept: ".json,application/json",
    beforeUpload: chooseFile,
    fileList,
    maxCount: 1,
    onChange: ({ fileList: next }) => {
      setFileList(next.slice(-1));
      setPreview(undefined);
      setImportError("");
    },
  };

  return (
    <>
      {messageContext}
      <div className={styles.panel}>
        <div className={styles.toolbar}>
          <Select
            aria-label="明日方舟角色"
            className={styles.roleSelect}
            value={uid}
            placeholder="选择角色"
            options={roles.map((role) => ({
              value: role.uid,
              label: `${role.role_name} · ${role.channel_name} · ${role.uid}`,
            }))}
            onChange={setSelectedUid}
          />
          <Space wrap>
            {canSync && (
              <Button icon={<SyncOutlined />} loading={syncMutation.isPending} onClick={queueSync}>
                {officialSync.status === "paused" ? "恢复官网同步" : "同步官网记录"}
              </Button>
            )}
            <Button type="primary" icon={<ImportOutlined />} disabled={!uid} onClick={openImport}>
              导入记录
            </Button>
            <Button
              danger
              icon={<DeleteOutlined />}
              disabled={!summary?.total_pulls || deleteMutation.isPending}
              onClick={deleteHistory}
            >
              删除记录
            </Button>
          </Space>
        </div>

        {officialSync && (
          <Typography.Text type="secondary" className={styles.syncStatus} role="status">
            {officialSyncLabels[officialSync.status]}
            {officialSync.last_synced_at
              ? ` · 最近同步 ${formatDate(officialSync.last_synced_at)}`
              : ""}
          </Typography.Text>
        )}

        {summaryQuery.isLoading ? (
          <div className={styles.loading}>
            <Spin />
          </div>
        ) : summaryQuery.isError ? (
          <Alert
            showIcon
            type="error"
            message="抽卡记录加载失败"
            description={apiError(summaryQuery.error, "请稍后重试")}
            action={
              <Button
                aria-label="重试加载抽卡记录"
                icon={<ReloadOutlined />}
                onClick={() => void summaryQuery.refetch()}
              />
            }
          />
        ) : summary?.total_pulls ? (
          <>
            <section className={styles.stats} aria-label="抽卡汇总">
              <Stat
                label="累计抽数"
                value={summary.total_pulls.toLocaleString()}
                note="本站归档记录"
              />
              <Stat
                label="六星干员"
                value={summary.six_star_count.toLocaleString()}
                note="跨卡池合计"
              />
              <Stat
                label="观测六星率"
                value={formatRate(summary.observed_six_star_rate)}
                note="六星数量 / 总抽数"
              />
              <Stat
                label="同池六星平均间隔"
                value={
                  summary.average_six_star_gap == null
                    ? "—"
                    : `${summary.average_six_star_gap.toFixed(1)} 抽`
                }
                note="相邻六星间的抽数"
              />
            </section>

            <div className={styles.analysisGrid}>
              <section className={styles.section}>
                <h3>稀有度分布</h3>
                <div className={styles.rarityList}>
                  {summary.rarity_distribution.map((item) => (
                    <div className={styles.rarityRow} key={item.rarity}>
                      <span className={styles.rarityLabel}>{item.rarity} 星</span>
                      <div className={styles.rarityTrack}>
                        <span
                          className={styles.rarityFill}
                          data-rarity={item.rarity}
                          style={{ width: `${Math.min(item.observed_rate, 100)}%` }}
                        />
                      </div>
                      <span className={styles.rarityCount}>{item.count.toLocaleString()}</span>
                      <span className={styles.rarityRate}>{formatRate(item.observed_rate)}</span>
                    </div>
                  ))}
                </div>
              </section>

              <section className={styles.section}>
                <h3>月度抽取</h3>
                {summary.timeline.length ? (
                  <div className={styles.timeline} role="list" aria-label="月度抽卡和六星数量">
                    {(() => {
                      const months = summary.timeline.slice(-36);
                      const maxPulls = Math.max(...months.map((row) => row.total_pulls), 1);
                      return months.map((month) => (
                        <div
                          className={styles.timelineColumn}
                          key={month.month}
                          role="listitem"
                          title={`${month.month}：${month.total_pulls} 抽，${month.six_star_count} 名六星`}
                        >
                          <span className={styles.timelineCount}>{month.total_pulls}</span>
                          <span
                            className={styles.timelineBar}
                            style={{
                              height: `${Math.max(4, (month.total_pulls / maxPulls) * 100)}%`,
                            }}
                          />
                          <span className={styles.timelineMonth}>{month.month.slice(2)}</span>
                          <span className={styles.timelineSix}>六星 {month.six_star_count}</span>
                        </div>
                      ));
                    })()}
                  </div>
                ) : (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无时间分布" />
                )}
              </section>
            </div>

            <section className={styles.section}>
              <h3>卡池记录</h3>
              <Table<ArknightsGachaPool>
                columns={columns}
                dataSource={summary.pools}
                rowKey="pool_name"
                pagination={false}
                size="small"
                scroll={{ x: 620 }}
              />
            </section>

            <section className={styles.section}>
              <h3>最近六星</h3>
              <div className={styles.history}>
                {summary.latest_six_stars.map((item, index) => (
                  <div
                    className={styles.historyRow}
                    key={`${item.gacha_ts}-${item.operator_name}-${item.pool_name}-${index}`}
                  >
                    <Tag color="volcano">6 星</Tag>
                    <strong>{item.operator_name}</strong>
                    <span className={styles.historyPool}>{item.pool_name}</span>
                    <time dateTime={new Date(item.gacha_ts * 1000).toISOString()}>
                      {formatDate(item.gacha_ts)}
                    </time>
                    <span className={styles.historyGap}>
                      {item.gap_pulls == null ? "该池首次记录" : `同池间隔 ${item.gap_pulls} 抽`}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <Typography.Text className={styles.disclaimer} type="secondary">
              统计覆盖本站已归档和已导入的记录。六星率与同池间隔为历史观测值。
            </Typography.Text>
          </>
        ) : (
          <div className={styles.emptyState}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该角色尚无抽卡记录" />
            <Button type="primary" icon={<ImportOutlined />} disabled={!uid} onClick={openImport}>
              导入抽卡记录
            </Button>
          </div>
        )}
      </div>

      <Modal
        title="导入小黑盒抽卡记录"
        open={importOpen}
        onCancel={closeImport}
        onOk={preview ? confirmImport : createPreview}
        okText={preview ? "确认导入" : "生成预览"}
        cancelText="取消"
        confirmLoading={preview ? confirmMutation.isPending : previewMutation.isPending}
        okButtonProps={{
          disabled: importMode === "url" ? !shareUrl.trim() : fileList.length === 0,
        }}
        destroyOnClose
      >
        <div className={styles.importForm}>
          <Descriptions size="small" column={1}>
            <Descriptions.Item label="导入角色">
              {activeRole
                ? `${activeRole.role_name} · ${activeRole.channel_name} · ${activeRole.uid}`
                : uid}
            </Descriptions.Item>
          </Descriptions>
          <Segmented
            block
            value={importMode}
            options={[
              { label: "JSON 文件", value: "file" },
              { label: "分享链接", value: "url" },
            ]}
            onChange={(value) => {
              setImportMode(value as ImportMode);
              setPreview(undefined);
              setImportError("");
            }}
          />
          {importMode === "file" ? (
            <Upload.Dragger {...uploadProps}>
              <p className="ant-upload-drag-icon">
                <InboxOutlined />
              </p>
              <p className="ant-upload-text">选择或拖入小黑盒 JSON 导出文件</p>
              <p className="ant-upload-hint">文件上限 5 MB</p>
            </Upload.Dragger>
          ) : (
            <Input
              aria-label="小黑盒分享链接"
              placeholder="粘贴 HTTPS 分享链接"
              value={shareUrl}
              onChange={(event) => {
                setShareUrl(event.target.value);
                setPreview(undefined);
                setImportError("");
              }}
            />
          )}
          <Typography.Text type="secondary">
            文件仅用于生成预览；确认后保存解析出的抽卡记录，不保存原始文件或分享链接。
          </Typography.Text>
          {importError ? <Alert showIcon type="error" message={importError} /> : null}
          {preview ? (
            <div className={styles.preview}>
              <Descriptions size="small" column={1}>
                <Descriptions.Item label="记录 UID">{preview.uid}</Descriptions.Item>
                <Descriptions.Item label="时间范围">
                  {formatDate(preview.first_gacha_ts)} 至 {formatDate(preview.last_gacha_ts)}
                </Descriptions.Item>
                <Descriptions.Item label="记录数量">
                  {preview.total_pulls} 条 · 新增 {preview.new_pulls} · 重复{" "}
                  {preview.duplicate_pulls}
                </Descriptions.Item>
              </Descriptions>
              {preview.unknown_operators.length ? (
                <Alert
                  showIcon
                  type="warning"
                  message={`有 ${preview.unknown_operators.length} 个干员未匹配图鉴`}
                  description={
                    <span>
                      仍会保留原始名称：{preview.unknown_operators.slice(0, 8).join("、")}
                      {preview.unknown_operators.length > 8 ? " 等" : ""}
                    </span>
                  }
                />
              ) : null}
            </div>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
