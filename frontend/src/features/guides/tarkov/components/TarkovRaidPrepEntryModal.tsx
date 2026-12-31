import { Alert, Input, Modal } from "antd";
import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createTarkovRaidRoom,
  fetchTarkovMaps,
  joinTarkovRaidRoom,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import {
  TARKOV_RAID_PREP_PATH,
  tarkovRaidRoomHref,
} from "@/features/guides/tarkov/model/tarkovHomeNav";
import { tarkovMapThumbUrl } from "@/features/guides/tarkov/model/tarkovMapThumbs";
import {
  defaultRaidRoomTitle,
  parseRaidRoomPublicId,
  RAID_ROOM_TITLE_MAX,
  raidRoomJoinNeedsPassword,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import { RAID_ROOM_TITLE_POLICY } from "@/features/legal/model/legalDocs";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import {
  raidPrepMapOptions,
  type RaidPrepMapOption,
} from "@/features/guides/tarkov/model/tarkovRaidPrep";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovRaidSeatBoard } from "@/features/guides/tarkov/components/TarkovRaidSeatBoard";
import { TarkovGoonSightingHint } from "@/features/guides/tarkov/components/TarkovGoonTrackerBanner";
import { TarkovLoginPrompt } from "@/features/guides/tarkov/components/TarkovLoginPrompt";
import { useTarkovGoonTracker } from "@/features/guides/tarkov/hooks/useTarkovGoonTracker";
import mapStyles from "./TarkovMapsPanel.module.css";
import styles from "./TarkovRaidPrepPanel.module.css";

export type RaidPrepEntryStep = "create" | "join" | "solo";

type Props = {
  open: boolean;
  /** 打开时的起始步骤；更换地图时用 solo */
  step?: RaidPrepEntryStep;
  /** 更换地图时预选当前图 */
  currentMapId?: string;
  onClose: () => void;
  /** 单人选图后回调；不传则默认跳转 `/raid-prep?map=` */
  onSoloMap?: (mapId: string) => void;
};

function MapThumb({ slug, icon }: { slug: string; icon: string }) {
  const [broken, setBroken] = useState(false);
  const src = tarkovMapThumbUrl(slug);
  if (!src || broken) {
    return (
      <svg className={mapStyles.thumbFallback} viewBox="0 0 24 24" aria-hidden>
        <path fill="currentColor" d={icon} />
      </svg>
    );
  }
  return (
    <img
      className={mapStyles.thumb}
      src={src}
      alt=""
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setBroken(true)}
    />
  );
}

export function MapPickGrid({
  options,
  selectedId,
  goonMapSlug,
  onPick,
}: {
  options: RaidPrepMapOption[];
  selectedId?: string;
  goonMapSlug?: string;
  onPick: (id: string) => void;
}) {
  return (
    <div className={`${mapStyles.grid} ${styles.entryMapGrid}`}>
      {options.map((option) => {
        const on = option.id === selectedId;
        const goon = Boolean(goonMapSlug && option.id === goonMapSlug);
        return (
          <button
            key={option.id}
            type="button"
            className={`${mapStyles.card} ${styles.pickCard} ${
              on ? styles.entryMapOn : ""
            } ${goon ? styles.entryMapGoon : ""}`}
            onClick={() => onPick(option.id)}
          >
            <div className={mapStyles.thumbWrap}>
              <MapThumb slug={option.id} icon={option.icon} />
            </div>
            <div className={mapStyles.body}>
              <div className={`${mapStyles.name} ${styles.pickName}`}>{option.label}</div>
              <div className={mapStyles.english}>{option.english}</div>
              {goon ? <TarkovGoonSightingHint mapId={option.id} /> : null}
            </div>
          </button>
        );
      })}
    </div>
  );
}

function modalTitle(step: RaidPrepEntryStep): string {
  if (step === "solo") return "选择地图";
  if (step === "join") return "加入房间";
  return "创建房间";
}

export function TarkovRaidPrepEntryModal({
  open,
  step: stepProp = "create",
  currentMapId = "",
  onClose,
  onSoloMap,
}: Props) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const gameMode = useTarkovGameMode();
  const loggedIn = Boolean(useAuthStore((s) => s.user));
  const displayName = useAuthStore((s) => s.user?.display_name);
  const [step, setStep] = useState<RaidPrepEntryStep>(stepProp);
  const [joinText, setJoinText] = useState("");
  const [joinError, setJoinError] = useState("");
  const [listed, setListed] = useState(true);
  const [title, setTitle] = useState("");
  const [password, setPassword] = useState("");
  const mapsQuery = useQuery({
    queryKey: ["guides-tarkov-maps", gameMode],
    queryFn: fetchTarkovMaps,
    staleTime: 5 * 60_000,
    retry: 1,
    enabled: open && step === "solo",
  });
  const mapOptions = useMemo(
    () => raidPrepMapOptions(mapsQuery.data?.items),
    [mapsQuery.data?.items],
  );
  const { status: goonStatus } = useTarkovGoonTracker();

  useEffect(() => {
    if (!open) return;
    setStep(stepProp);
    setJoinText("");
    setJoinError("");
    setListed(true);
    setTitle(defaultRaidRoomTitle(displayName));
    setPassword("");
  }, [open, stepProp, displayName]);

  const pickSolo = (mapId: string) => {
    if (onSoloMap) {
      onSoloMap(mapId);
      onClose();
      return;
    }
    onClose();
    navigate(`${TARKOV_RAID_PREP_PATH}?map=${encodeURIComponent(mapId)}`);
  };

  const enterRoom = (publicId: string) => {
    onClose();
    navigate(tarkovRaidRoomHref(publicId));
  };

  const createMut = useMutation({
    mutationFn: () =>
      createTarkovRaidRoom({
        gameMode,
        title: title.trim() || undefined,
        listed,
        password: listed ? undefined : password.trim(),
      }),
    onSuccess: (room) => {
      void queryClient.invalidateQueries({
        queryKey: ["guides-tarkov-raid-rooms"],
      });
      enterRoom(room.public_id);
    },
  });

  const joinByCodeMut = useMutation({
    mutationFn: (publicId: string) => joinTarkovRaidRoom(publicId, { gameMode }),
    onSuccess: (room) => {
      void queryClient.invalidateQueries({
        queryKey: ["guides-tarkov-raid-rooms"],
      });
      enterRoom(room.public_id);
    },
    onError: (error, publicId) => {
      if (raidRoomJoinNeedsPassword(error)) {
        enterRoom(publicId);
        return;
      }
      setJoinError(apiError(error, "加入失败"));
    },
  });

  const createBlocked = createMut.isPending;

  return (
    <Modal
      title={modalTitle(step)}
      open={open}
      onCancel={onClose}
      footer={null}
      width={step === "create" ? 440 : 960}
      destroyOnClose
      classNames={{ body: styles.entryModalBody }}
    >
      {step === "create" ? (
        loggedIn ? (
          <form
            className={styles.entryCreate}
            onSubmit={(event) => {
              event.preventDefault();
              if (createBlocked) return;
              createMut.mutate();
            }}
          >
            <div>
              <div className={styles.entryFieldLabel}>房间性质</div>
              <div className={styles.entryKind}>
                <label className={styles.entryKindLabel}>
                  <input
                    type="radio"
                    name="raid-room-listed"
                    checked={listed}
                    onChange={() => {
                      setListed(true);
                      setPassword("");
                    }}
                  />
                  公开
                </label>
                <label className={styles.entryKindLabel}>
                  <input
                    type="radio"
                    name="raid-room-listed"
                    checked={!listed}
                    onChange={() => setListed(false)}
                  />
                  私密
                </label>
              </div>
            </div>
            <label>
              <div className={styles.entryFieldLabel}>房间名称</div>
              <input
                className={styles.dockSearch}
                value={title}
                maxLength={RAID_ROOM_TITLE_MAX}
                onChange={(event) => setTitle(event.target.value)}
                placeholder={defaultRaidRoomTitle(displayName)}
                aria-label="房间名称"
              />
            </label>
            {listed ? null : (
              <label>
                <div className={styles.entryFieldLabel}>房间密码（可选）</div>
                <Input.Password
                  value={password}
                  maxLength={32}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="留空则凭链接或房号直接加入"
                  autoComplete="new-password"
                />
              </label>
            )}
            <p className={styles.entryHint}>
              {RAID_ROOM_TITLE_POLICY} 若你已在其他房间，创建后会自动离开。地图进房后再选。
            </p>
            {createMut.isError ? (
              <Alert type="error" showIcon message={apiError(createMut.error, "创建房间失败")} />
            ) : null}
            <button type="submit" className={styles.dockChip} disabled={createBlocked}>
              {createMut.isPending ? "创建中…" : "创建房间"}
            </button>
          </form>
        ) : (
          <TarkovLoginPrompt feature="创建联机房间" />
        )
      ) : null}

      {step === "solo" ? (
        <MapPickGrid
          options={mapOptions}
          selectedId={currentMapId || undefined}
          goonMapSlug={goonStatus?.map_slug || undefined}
          onPick={pickSolo}
        />
      ) : null}

      {step === "join" ? (
        <div className={styles.lobby}>
          {loggedIn ? (
            <form
              className={styles.joinForm}
              onSubmit={(event) => {
                event.preventDefault();
                const parsed = parseRaidRoomPublicId(joinText, gameMode);
                if (!parsed) {
                  setJoinError("填写房间码或粘贴房间链接");
                  return;
                }
                setJoinError("");
                joinByCodeMut.mutate(parsed);
              }}
            >
              <input
                className={styles.dockSearch}
                value={joinText}
                onChange={(event) => {
                  setJoinText(event.target.value);
                  if (joinError) setJoinError("");
                }}
                placeholder="填写房间码"
                aria-label="房间码"
              />
              <button type="submit" className={styles.dockChip} disabled={joinByCodeMut.isPending}>
                {joinByCodeMut.isPending ? "加入中…" : "加入"}
              </button>
            </form>
          ) : (
            <TarkovLoginPrompt feature="用房间码加入" />
          )}
          {joinError ? <Alert type="error" showIcon message={joinError} /> : null}
          <TarkovRaidSeatBoard onEntered={onClose} />
        </div>
      ) : null}
    </Modal>
  );
}
