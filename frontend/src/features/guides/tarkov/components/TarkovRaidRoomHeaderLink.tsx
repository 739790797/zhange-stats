import { useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Modal, Radio, Space } from "antd";
import {
  fetchTarkovRaidRoomMine,
  keepTarkovRaidRoom,
  type TarkovRaidRoomMine,
} from "@/features/guides/tarkov/api/guidesApi";
import { getTarkovProgressSession } from "@/features/guides/tarkov/model/tarkovProgressOwner";
import { progressQueryFn } from "@/features/guides/tarkov/model/tarkovProgressQuery";
import { apiError } from "@/shared/api/apiError";
import { raidRoomReturnHref } from "@/features/guides/tarkov/model/tarkovRaidRoomLinks";
import { useDocumentHidden, visibleRefetchInterval } from "@/shared/hooks/visibleRefetchInterval";
import { useAuthStore } from "@/features/auth/model/authStore";
import styles from "./TarkovRaidRoomHeaderLink.module.css";

const roomsKey = ["guides-tarkov-raid-rooms"] as const;
type Seats = NonNullable<TarkovRaidRoomMine["conflicts"]>;

function SeatChoice({ seats, userId }: { seats: Seats; userId: number }) {
  const client = useQueryClient();
  const session = getTarkovProgressSession();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [confirming, setConfirming] = useState(false);
  const keep = seats.find((room) => room.public_id === selected);
  const save = useMutation({
    mutationFn: async (id: string) => {
      if (!session.isCurrent() || session.userId !== userId) throw new Error("请刷新后重新选择");
      return keepTarkovRaidRoom(id, {
        user_id: userId,
        expected_public_ids: seats.map((room) => room.public_id),
      });
    },
    onSuccess: (room) => {
      if (!session.isCurrent()) return;
      setOpen(false);
      client.setQueryData<TarkovRaidRoomMine>([...roomsKey, "mine", userId], {
        item: room,
        conflicts: [],
      });
      void client.invalidateQueries({ queryKey: roomsKey });
    },
    onError: () => {
      setConfirming(false);
      if (session.isCurrent()) void client.invalidateQueries({ queryKey: roomsKey });
    },
  });
  return (
    <>
      <Button
        className={styles.link}
        onClick={() => {
          save.reset();
          setSelected("");
          setConfirming(false);
          setOpen(true);
        }}
      >
        选择房间
      </Button>
      <Modal
        open={open}
        title={confirming ? "确认退出其他房间？" : "选择要保留的房间"}
        okText={confirming ? "确认退出其他房间" : "下一步"}
        cancelText={confirming ? "返回选择" : "取消"}
        confirmLoading={save.isPending}
        okButtonProps={{ disabled: !keep, danger: confirming }}
        cancelButtonProps={{ disabled: save.isPending }}
        closable={!save.isPending}
        maskClosable={false}
        onCancel={() => {
          if (save.isPending) return;
          if (confirming) setConfirming(false);
          else setOpen(false);
        }}
        onOk={() => {
          if (!keep || save.isPending) return;
          if (confirming) save.mutate(keep.public_id);
          else setConfirming(true);
        }}
      >
        {confirming && keep ? (
          <>
            <p>
              保留「{keep.title}」({keep.public_id})，退出以下房间：
            </p>
            <ul>
              {seats
                .filter((room) => room.public_id !== selected)
                .map((room) => (
                  <li key={room.public_id}>
                    {room.title} ({room.public_id})
                  </li>
                ))}
            </ul>
            <Alert
              type="warning"
              showIcon
              message="退出会清除你在这些房间的认领、钥匙、目标完成记录和标点。房主会移交给其他成员，空房会解散。"
            />
          </>
        ) : (
          <>
            <p>你目前在 {seats.length} 个房间有座位。选择一间保留，下一步再确认退出其余房间。</p>
            <Radio.Group value={selected} onChange={(event) => setSelected(event.target.value)}>
              <Space direction="vertical">
                {seats.map((room) => (
                  <Radio key={room.public_id} value={room.public_id}>
                    {room.title} ({room.public_id}) · {room.game_mode === "pve" ? "PvE" : "正式"} ·{" "}
                    {room.member_count} 人{room.host_user_id === userId ? " · 我是房主" : ""}
                  </Radio>
                ))}
              </Space>
            </Radio.Group>
            {save.isError && (
              <Alert
                type="error"
                showIcon
                message={apiError(save.error, "未能保留房间，请刷新后重试")}
              />
            )}
          </>
        )}
      </Modal>
    </>
  );
}

export function TarkovRaidRoomHeaderLink() {
  const { pathname } = useLocation();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const session = getTarkovProgressSession();
  const hidden = useDocumentHidden();
  const mineQuery = useQuery({
    queryKey: [...roomsKey, "mine", userId],
    queryFn: progressQueryFn(session, fetchTarkovRaidRoomMine),
    enabled: userId !== null,
    staleTime: 15_000,
    refetchInterval: visibleRefetchInterval(15_000, hidden),
    retry: 1,
  });
  if (!userId || session.userId !== userId || !session.isCurrent()) return null;
  const seats = mineQuery.data?.conflicts;
  if (seats && seats.length > 1) {
    return (
      <SeatChoice
        key={seats.map((room) => room.public_id).join("/")}
        seats={seats}
        userId={userId}
      />
    );
  }
  const href = raidRoomReturnHref(mineQuery.data?.item ? [mineQuery.data.item] : [], pathname);
  if (!href) return null;

  return (
    <Link to={href} className={styles.link}>
      回到房间
    </Link>
  );
}
