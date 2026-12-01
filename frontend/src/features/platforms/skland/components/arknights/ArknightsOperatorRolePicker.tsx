import { ReloadOutlined } from "@ant-design/icons";
import { Button } from "antd";
import { formatBeijing } from "@/shared/lib/time";
import styles from "./ArknightsOperatorRolePicker.module.css";
import type { useArknightsOperatorRole } from "./useArknightsOperatorRole";

const STATUS_LABEL = {
  unbound: "绑定森空岛后可查看已获得干员及练度",
  no_role: "森空岛未绑定明日方舟角色",
  unavailable: "当前角色的干员练度暂不可用",
} as const;

export function ArknightsOperatorRolePicker({
  role,
}: {
  role: ReturnType<typeof useArknightsOperatorRole>;
}) {
  const { uid, roles, selectRole, ownership } = role;
  const info = ownership.data;
  let status: string;
  if (ownership.isPending) status = "正在读取角色练度…";
  else if (!info) status = STATUS_LABEL.unavailable;
  else if (info.status !== "ok") status = STATUS_LABEL[info.status];
  else
    status = info.synced_at
      ? `练度更新于 ${formatBeijing(info.synced_at, "YYYY-MM-DD HH:mm")}`
      : "已读取角色练度";

  const labelFor = (roleInfo: NonNullable<typeof roles>[number]) =>
    [roleInfo.role_name || roleInfo.uid, roleInfo.channel_name].filter(Boolean).join(" · ");

  return (
    <div className={styles.ownership}>
      {roles?.length === 1 && (
        <span className={styles.role}>
          <b>练度角色</b>
          {labelFor(roles[0])}
        </span>
      )}
      {roles && roles.length > 1 && (
        <label className={styles.role}>
          <b>练度角色</b>
          <select value={uid ?? ""} onChange={(event) => selectRole(event.target.value)}>
            {roles.map((roleInfo) => (
              <option key={roleInfo.uid} value={roleInfo.uid}>
                {labelFor(roleInfo)} · UID {roleInfo.uid}
              </option>
            ))}
          </select>
        </label>
      )}
      <span role="status">{status}</span>
      {(ownership.isError || info?.status === "unavailable") && (
        <Button
          size="small"
          type="text"
          icon={<ReloadOutlined />}
          loading={ownership.isFetching}
          onClick={() => void ownership.refetch()}
        >
          重试练度
        </Button>
      )}
    </div>
  );
}
