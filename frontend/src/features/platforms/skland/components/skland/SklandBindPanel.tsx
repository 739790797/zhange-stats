import { useQueryClient } from "@tanstack/react-query";
import { Alert, message } from "antd";
import { arknightsGachaRolesQueryKey } from "@/features/platforms/skland/api/arknightsGachaApi";
import {
  arknightsOperatorOwnershipQueryKey,
  bindSklandPassword,
  bindSklandSms,
  fetchSklandStatus,
  pollSklandQrBind,
  sendSklandSms,
  startSklandQrBind,
} from "@/features/platforms/skland/api/sklandApi";
import { strongholdQueryKey } from "@/features/platforms/skland/api/strongholdApi";
import type { SklandStatus } from "@/features/platforms/skland/api/types";
import { PhoneAuthBindTemplate } from "@/features/auth/components/PhoneAuthBindTemplate";
import { preferredPhoneAuthMode, type PhoneAuthMode } from "@/features/auth/model/phoneAuth";
import { useQrBindSession } from "@/features/platforms/shared/hooks/useQrBindSession";
import { useRoleMembershipPicker } from "@/features/profile/hooks/useRoleMembershipPicker";
import { SKLAND_APP_LOGOUT_HINT } from "@/features/platforms/skland/model/sklandCredentialCopy";

const SKLAND_MODES: PhoneAuthMode[] = ["qr", "sms", "password"];
const STATUS_KEY = ["skland-status"] as const;

export function SklandBindPanel({
  title = "绑定森空岛",
  onSuccess,
  openRolePickerOnBind = true,
}: {
  title?: string;
  onSuccess?: () => void;
  /** 绑定成功后是否在本组件内打开角色树；个人中心由父级托管时应为 false */
  openRolePickerOnBind?: boolean;
}) {
  const queryClient = useQueryClient();
  const { openPicker, modal } = useRoleMembershipPicker("skland");
  const resolvedDefault = preferredPhoneAuthMode(SKLAND_MODES);

  const finishOk = async (status?: SklandStatus | null, msg = "森空岛绑定成功") => {
    await queryClient.cancelQueries({ queryKey: STATUS_KEY });
    let next = status;
    if (!next?.bound || next.token_ok === false) {
      next = await fetchSklandStatus(true, true);
    }
    if (next?.bound) {
      queryClient.setQueryData(STATUS_KEY, next);
    }
    if (next?.bound && next.token_ok === false) {
      message.warning(next.token_error || "绑定已写入，但凭证校验未通过，请稍后刷新或重试");
    } else {
      message.success(msg);
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["profile-me"] }),
      queryClient.invalidateQueries({ queryKey: strongholdQueryKey }),
      queryClient.resetQueries({ queryKey: arknightsGachaRolesQueryKey }),
      queryClient.resetQueries({ queryKey: arknightsOperatorOwnershipQueryKey }),
    ]);
    onSuccess?.();
    if (openRolePickerOnBind && next?.bound && next.token_ok !== false) {
      openPicker();
    }
  };

  const { qrPanel, onModeChange } = useQrBindSession({
    waitingHint: `请使用森空岛 App 扫码，并在手机上确认登录。${SKLAND_APP_LOGOUT_HINT}`,
    imageAlt: "森空岛登录二维码",
    initialMode: resolvedDefault,
    start: startSklandQrBind,
    poll: pollSklandQrBind,
    onBound: async (msg) => {
      await finishOk(null, msg || "森空岛绑定成功");
    },
  });

  return (
    <>
      <PhoneAuthBindTemplate
        title={title}
        modes={SKLAND_MODES}
        onModeChange={onModeChange}
        onSendSms={async (phone) => {
          await sendSklandSms(phone);
        }}
        onBindSms={async (phone, code) => {
          const status = await bindSklandSms(phone, code);
          await finishOk(status);
        }}
        onBindPassword={async (phone, password) => {
          const status = await bindSklandPassword(phone, password);
          await finishOk(status);
        }}
        qrPanel={qrPanel}
      />
      <Alert type="info" showIcon style={{ marginTop: 12 }} message={SKLAND_APP_LOGOUT_HINT} />
      {modal}
    </>
  );
}
