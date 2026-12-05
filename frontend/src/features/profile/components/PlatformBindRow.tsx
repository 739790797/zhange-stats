import { Button, Popconfirm } from "antd";
import { PlatformIcon } from "@/features/platforms/shared/components/PlatformIcon";
import { BindActionSlots } from "@/features/profile/components/BindActionSlots";
import { BIND_ROW_ICON_SIZE, BindStatusTitle } from "@/features/profile/components/BindStatusTitle";
import type { PlatformIconName } from "@/features/platforms/shared/model/platformIcons";

type PlatformBindRowProps = {
  name: string;
  icon: PlatformIconName;
  bound: boolean;
  /** 已绑定时凭证是否可用；false = 失效 */
  credentialOk?: boolean | null;
  /** 已绑定时探测接口本身失败（网络/5xx） */
  probeError?: boolean;
  errMsg: string | null;
  borderTop?: boolean;
  unbindConfirmTitle: string;
  unbindPending: boolean;
  onOpenModal: () => void;
  onUnbind: () => void;
  /** 已绑定时：打开该平台角色选用 */
  onOpenRoles?: () => void;
};

export function PlatformBindRow({
  name,
  icon,
  bound,
  credentialOk,
  probeError = false,
  errMsg,
  borderTop = false,
  unbindConfirmTitle,
  unbindPending,
  onOpenModal,
  onUnbind,
  onOpenRoles,
}: PlatformBindRowProps) {
  const invalid = bound && credentialOk === false;

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 16,
        padding: "16px 4px",
        borderTop: borderTop ? "1px solid rgba(0,0,0,0.06)" : undefined,
      }}
    >
      <div style={{ minWidth: 0 }}>
        <BindStatusTitle
          name={name}
          bound={bound}
          credentialOk={credentialOk}
          probeError={probeError}
          leading={<PlatformIcon name={icon} size={BIND_ROW_ICON_SIZE} />}
        />
      </div>
      <BindActionSlots
        roles={
          bound && onOpenRoles ? (
            <Button block disabled={!!errMsg || invalid} onClick={onOpenRoles}>
              加入角色
            </Button>
          ) : undefined
        }
        primary={
          <Button
            block
            type={bound ? (invalid ? "primary" : "default") : "primary"}
            disabled={!!errMsg}
            onClick={onOpenModal}
          >
            {bound ? (invalid ? "重新绑定" : "换绑") : "绑定"}
          </Button>
        }
        danger={
          bound ? (
            <Popconfirm
              title={unbindConfirmTitle}
              okText="确定"
              cancelText="取消"
              onConfirm={onUnbind}
            >
              <Button block danger loading={unbindPending} disabled={!!errMsg}>
                解绑
              </Button>
            </Popconfirm>
          ) : undefined
        }
      />
    </div>
  );
}
