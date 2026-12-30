import { Button, Modal, Slider } from "antd";
import { useEffect, useState } from "react";
import {
  DEFAULT_REMINDER_LEAD_MINUTES,
  MAX_REMINDER_LEAD_MINUTES,
  MIN_REMINDER_LEAD_MINUTES,
  clampReminderLeadMinutes,
} from "@/features/guides/tarkov/model/tarkovTraderRestock";
import type { TarkovGameMode } from "@/features/guides/tarkov/model/tarkovGameMode";
import styles from "./TarkovRestockReminderModal.module.css";

export type RestockReminderTarget = {
  slug: string;
  english: string;
  portraitLink: string;
};

type Props = {
  open: boolean;
  gameMode: TarkovGameMode;
  target: RestockReminderTarget | null;
  existingLeadMinutes: number | null;
  onSave: (slug: string, leadMinutes: number) => void;
  onRemove: (slug: string) => void;
  onClose: () => void;
};

const SLIDER_MARKS: Record<number, string> = {
  0: "补货时",
  15: "15分",
  30: "30分",
  45: "45分",
  60: "60分",
};

function leadText(minutes: number): string {
  return minutes === 0 ? "补货时立即提醒" : `补货前 ${minutes} 分钟提醒`;
}

export function TarkovRestockReminderModal({
  open,
  gameMode,
  target,
  existingLeadMinutes,
  onSave,
  onRemove,
  onClose,
}: Props) {
  const [leadMinutes, setLeadMinutes] = useState(DEFAULT_REMINDER_LEAD_MINUTES);

  useEffect(() => {
    if (!open) return;
    setLeadMinutes(
      existingLeadMinutes !== null
        ? clampReminderLeadMinutes(existingLeadMinutes)
        : DEFAULT_REMINDER_LEAD_MINUTES,
    );
  }, [open, existingLeadMinutes, target?.slug]);

  if (!target) return null;

  const isEditing = existingLeadMinutes !== null;
  const modeLabel = gameMode.toUpperCase();
  const notificationSupported = typeof Notification !== "undefined";
  const permissionDenied = notificationSupported && Notification.permission === "denied";

  const handleSave = () => {
    onSave(target.slug, leadMinutes);
    onClose();
  };

  const handleRemove = () => {
    onRemove(target.slug);
    onClose();
  };

  return (
    <Modal
      open={open}
      onCancel={onClose}
      title="补货提醒"
      footer={
        <div className={styles.footer}>
          <div className={styles.footerLeft}>
            {isEditing ? <Button onClick={handleRemove}>取消提醒</Button> : null}
          </div>
          <div className={styles.footerRight}>
            <Button onClick={onClose}>关闭</Button>
            <Button type="primary" onClick={handleSave}>
              保存提醒
            </Button>
          </div>
        </div>
      }
      destroyOnClose
    >
      <div className={styles.body}>
        <div className={styles.header}>
          <img className={styles.avatar} src={target.portraitLink} alt="" width={48} height={48} />
          <div className={styles.meta}>
            <div className={styles.nameRow}>
              <span className={styles.name}>{target.english}</span>
              <span className={styles.modeTag}>{modeLabel}</span>
            </div>
            <p className={styles.desc}>
              在 {target.english}（{modeLabel}）补货前自动发送桌面通知与站内提示。
            </p>
          </div>
        </div>

        <div className={styles.control}>
          <div className={styles.controlHead}>
            <span className={styles.controlLabel}>提前提醒时间</span>
            <span className={styles.controlValue}>{leadText(leadMinutes)}</span>
          </div>
          <div className={styles.sliderWrap}>
            <Slider
              min={MIN_REMINDER_LEAD_MINUTES}
              max={MAX_REMINDER_LEAD_MINUTES}
              step={1}
              value={leadMinutes}
              marks={SLIDER_MARKS}
              tooltip={{
                formatter: (val) => (val === 0 ? "补货时" : `提前 ${val} 分钟`),
              }}
              onChange={(val) => setLeadMinutes(clampReminderLeadMinutes(val))}
            />
          </div>
        </div>

        <div className={styles.hint}>
          网页端提醒需保持标签页打开，仅保存在当前浏览器（PVP / PVE 独立配置）。
          {permissionDenied ? " 当前浏览器已禁用桌面通知权限，到点时将仅通过站内提示通知您。" : ""}
        </div>
      </div>
    </Modal>
  );
}
