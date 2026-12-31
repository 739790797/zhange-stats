import { Button, Input, InputNumber, Modal, Popconfirm, Select, Spin, Tag, message } from "antd";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState, type ReactNode } from "react";
import {
  createTarkovMapPlace,
  deleteTarkovMapPlace,
  fetchTarkovMapPlaceSeedPreview,
  patchTarkovMapPlace,
  seedTarkovMapPlaces,
  type TarkovMapDetail,
  type TarkovMapPlace,
  type TarkovMapPlacePatch,
  type TarkovMapPlaceSeedPreviewItem,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { isAdminUser } from "@/features/auth/model/isAdminUser";
import {
  baseFloorLabel,
  findInteractiveMap,
  floorLabel,
} from "@/features/guides/tarkov/model/tarkovMapImages";
import {
  normalizePlaceName,
  placeLabelMovePatch,
  type TarkovMapPlaceEdit,
  type TarkovMapPlaceEditMode,
} from "@/features/guides/tarkov/model/tarkovMapPlaceLabels";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { useAuthStore } from "@/features/auth/model/authStore";
import styles from "./TarkovMapPlaceEditor.module.css";

type Draft = {
  kind: "point" | "box";
  id?: number;
  name: string;
  x: number;
  z: number;
  x2?: number;
  z2?: number;
  label_x?: number | null;
  label_z?: number | null;
  floor: string;
};

type Args = {
  slug: string;
  parentSlug?: string;
  places: TarkovMapPlace[];
  floor: string;
  onEditingChange?: (on: boolean) => void;
};

function roundCoord(value: number): number {
  return Math.round(value * 100) / 100;
}

export function useTarkovMapPlaceEditor({
  slug,
  parentSlug,
  places,
  floor,
  onEditingChange,
}: Args): {
  isAdmin: boolean;
  editing: boolean;
  setEditing: (on: boolean) => void;
  bar: ReactNode;
  modal: ReactNode;
  placeEdit?: TarkovMapPlaceEdit;
} {
  const me = useAuthStore((s) => s.user);
  const isAdmin = isAdminUser(me);
  const gameMode = useTarkovGameMode();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [mode, setMode] = useState<TarkovMapPlaceEditMode>("select");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [seedOpen, setSeedOpen] = useState(false);

  const interactive = useMemo(() => findInteractiveMap(slug, parentSlug), [slug, parentSlug]);
  const mapKey = (parentSlug || interactive?.normalizedName || slug || "").trim().toLowerCase();
  const floorOptions = useMemo(() => {
    const options: Array<{ value: string; label: string }> = [
      { value: "", label: `${baseFloorLabel(interactive)}（默认）` },
    ];
    const seen = new Set<string>([""]);
    for (const layer of interactive?.layers || []) {
      const name = (layer.name || "").trim();
      if (!name || seen.has(name)) continue;
      seen.add(name);
      options.push({ value: name, label: `${floorLabel(name)} (${name})` });
    }
    const current = (draft?.floor || "").trim();
    if (current && !seen.has(current)) {
      options.push({ value: current, label: `${floorLabel(current)} (${current})` });
    }
    return options;
  }, [draft?.floor, interactive]);

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["guides-tarkov-map"],
    });
  }, [queryClient]);

  const mergePlace = useCallback(
    (updated: TarkovMapPlace) => {
      queryClient.setQueryData<TarkovMapDetail>(
        ["guides-tarkov-map", gameMode, slug],
        (current) => {
          if (!current) return current;
          const list = current.places || [];
          return {
            ...current,
            places: list.some((row) => row.id === updated.id)
              ? list.map((row) => (row.id === updated.id ? updated : row))
              : [...list, updated],
          };
        },
      );
    },
    [gameMode, queryClient, slug],
  );

  const fail = (exc: unknown, fallback: string) => {
    message.error(apiError(exc, fallback));
  };

  const createMut = useMutation({
    mutationFn: (body: Draft) =>
      createTarkovMapPlace(slug, {
        kind: body.kind,
        name: normalizePlaceName(body.name),
        x: body.x,
        z: body.z,
        x2: body.kind === "box" ? body.x2 : null,
        z2: body.kind === "box" ? body.z2 : null,
        floor: body.floor || "",
      }),
    onSuccess: () => {
      setDraft(null);
      invalidate();
    },
    onError: (exc) => fail(exc, "保存地点失败"),
  });

  const patchMut = useMutation({
    mutationFn: (body: { id: number; patch: TarkovMapPlacePatch; keepDraft?: boolean }) =>
      patchTarkovMapPlace(slug, body.id, body.patch),
    onSuccess: (updated, vars) => {
      mergePlace(updated);
      if (vars.keepDraft) {
        const { patch } = vars;
        setDraft((prev) => {
          if (!prev || prev.id !== updated.id) return prev;
          return {
            ...prev,
            ...(patch.name !== undefined ? { name: updated.name } : {}),
            ...(patch.x !== undefined ? { x: updated.x } : {}),
            ...(patch.z !== undefined ? { z: updated.z } : {}),
            ...(patch.x2 !== undefined ? { x2: updated.x2 ?? undefined } : {}),
            ...(patch.z2 !== undefined ? { z2: updated.z2 ?? undefined } : {}),
            ...(patch.label_x !== undefined ? { label_x: updated.label_x ?? null } : {}),
            ...(patch.label_z !== undefined ? { label_z: updated.label_z ?? null } : {}),
            ...(patch.floor !== undefined ? { floor: updated.floor || "" } : {}),
          };
        });
      } else {
        setDraft(null);
      }
      invalidate();
    },
    onError: (exc) => fail(exc, "更新地点失败"),
  });

  const deleteMut = useMutation({
    mutationFn: (id: number) => deleteTarkovMapPlace(slug, id),
    onSuccess: () => {
      setDraft(null);
      setSelectedId(null);
      invalidate();
    },
    onError: (exc) => fail(exc, "删除地点失败"),
  });

  const seedPreviewQuery = useQuery({
    queryKey: ["guides-tarkov-map-places-seed-preview"],
    queryFn: fetchTarkovMapPlaceSeedPreview,
    enabled: isAdmin && seedOpen,
    staleTime: 0,
    retry: 1,
  });

  const seedMut = useMutation({
    mutationFn: (item: TarkovMapPlaceSeedPreviewItem) =>
      seedTarkovMapPlaces(item.map_key, {
        snapshot_version: item.snapshot_version,
        confirm: true,
      }),
    onSuccess: (result) => {
      message.success(`已导入 ${result.map_key} 地名快照（${result.inserted_count} 条）`);
      void queryClient.invalidateQueries({ queryKey: ["guides-tarkov-map-places-seed-preview"] });
      invalidate();
    },
    onError: (exc) => fail(exc, "快照导入失败"),
  });

  const seedRows = useMemo(() => {
    const items = [...(seedPreviewQuery.data?.items || [])];
    items.sort((a, b) => {
      const aCur = a.map_key === mapKey ? 0 : 1;
      const bCur = b.map_key === mapKey ? 0 : 1;
      if (aCur !== bCur) return aCur - bCur;
      if (a.is_empty !== b.is_empty) return a.is_empty ? -1 : 1;
      return a.map_key.localeCompare(b.map_key);
    });
    return items;
  }, [mapKey, seedPreviewQuery.data?.items]);

  const placeEdit = useMemo<TarkovMapPlaceEdit | undefined>(() => {
    if (!isAdmin || !editing) return undefined;
    return {
      mode,
      selectedId,
      onPoint: (pt) => {
        setSelectedId(null);
        setDraft({
          kind: "point",
          name: "",
          x: roundCoord(pt.x),
          z: roundCoord(pt.z),
          floor: pt.floor || floor,
        });
      },
      onBox: (box) => {
        setSelectedId(null);
        setDraft({
          kind: "box",
          name: "",
          x: roundCoord(box.x),
          z: roundCoord(box.z),
          x2: roundCoord(box.x2),
          z2: roundCoord(box.z2),
          floor: box.floor || floor,
        });
      },
      onSelect: (id) => {
        const row = places.find((item) => item.id === id);
        if (!row) return;
        setSelectedId(id);
        setDraft({
          kind: row.kind === "box" ? "box" : "point",
          id: row.id,
          name: row.name,
          x: roundCoord(row.x),
          z: roundCoord(row.z),
          x2: row.x2 != null ? roundCoord(row.x2) : undefined,
          z2: row.z2 != null ? roundCoord(row.z2) : undefined,
          label_x: row.label_x ?? null,
          label_z: row.label_z ?? null,
          floor: row.floor || "",
        });
      },
      onMove: (id, at) => {
        const row = places.find((item) => item.id === id);
        if (!row) return;
        patchMut.mutate({
          id,
          patch: placeLabelMovePatch(row, at),
          keepDraft: true,
        });
      },
    };
  }, [editing, floor, isAdmin, mode, patchMut, places, selectedId]);

  const saveDraft = () => {
    if (!draft) return;
    const name = normalizePlaceName(draft.name);
    if (!name) {
      message.error("请填写地点名称");
      return;
    }
    if (draft.kind === "box") {
      if (
        draft.x2 == null ||
        draft.z2 == null ||
        Math.abs(draft.x2 - draft.x) < 0.5 ||
        Math.abs(draft.z2 - draft.z) < 0.5
      ) {
        message.error("区域框的对角坐标间距须不小于 0.5");
        return;
      }
    }
    if (draft.id) {
      const patch: TarkovMapPlacePatch = {
        name,
        floor: draft.floor || "",
        x: draft.x,
        z: draft.z,
        ...(draft.kind === "box"
          ? {
              x2: draft.x2 ?? null,
              z2: draft.z2 ?? null,
            }
          : {}),
      };
      patchMut.mutate({ id: draft.id, patch });
      return;
    }
    createMut.mutate({ ...draft, name });
  };

  const resetBoxLabelCenter = () => {
    if (!draft?.id || draft.kind !== "box") return;
    patchMut.mutate({
      id: draft.id,
      patch: { label_x: null, label_z: null },
      keepDraft: true,
    });
  };

  const stopEditing = (on: boolean) => {
    setEditing(on);
    setDraft(null);
    setSelectedId(null);
    setMode("select");
    onEditingChange?.(on);
  };

  if (!isAdmin) {
    return {
      isAdmin,
      editing: false,
      setEditing: () => {},
      bar: null,
      modal: null,
      placeEdit: undefined,
    };
  }

  const busy = createMut.isPending || patchMut.isPending || deleteMut.isPending;
  const hasCustomLabelOffset =
    draft?.kind === "box" && (draft.label_x != null || draft.label_z != null);

  const bar = (
    <div className={styles.bar}>
      <button
        type="button"
        className={`${styles.pageBtn} ${editing ? styles.on : ""}`}
        onClick={() => stopEditing(!editing)}
      >
        {editing ? "完成地点" : "编辑地点"}
      </button>
      {editing ? (
        <div className={styles.tools}>
          {(
            [
              ["select", "选择"],
              ["point", "点"],
              ["box", "框"],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              className={`${styles.chip} ${mode === value ? styles.on : ""}`}
              onClick={() => setMode(value)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={styles.chip}
            title="查看内置地名快照，按版本确认导入空图"
            onClick={() => setSeedOpen(true)}
          >
            快照导入
          </button>
        </div>
      ) : null}
    </div>
  );

  const modal = (
    <>
      <Modal
        title={draft?.id ? "编辑地点" : draft?.kind === "box" ? "新区域" : "新地点"}
        open={Boolean(draft)}
        onCancel={() => setDraft(null)}
        onOk={saveDraft}
        confirmLoading={busy}
        okText="保存"
        destroyOnClose
      >
        <Input.TextArea
          // oxlint-disable-next-line jsx-a11y/no-autofocus -- 弹窗由用户新建/编辑地点打开，首要字段直接可输入
          autoFocus
          maxLength={64}
          rows={3}
          placeholder={"社区叫法，可换行居中，如\n真别墅"}
          value={draft?.name || ""}
          onChange={(event) =>
            setDraft((prev) => (prev ? { ...prev, name: event.target.value } : prev))
          }
        />
        <p className={`${styles.hint} ${styles.modalExtra}`}>回车换行，保存后各行都居中。</p>

        <div className={styles.fieldRow}>
          <span className={styles.fieldLabel}>所属楼层</span>
          <Select
            className={styles.fieldControl}
            value={draft?.floor || ""}
            options={floorOptions}
            onChange={(value) => setDraft((prev) => (prev ? { ...prev, floor: value } : prev))}
          />
        </div>

        {draft ? (
          <div className={styles.coordGrid}>
            <label className={styles.coordCell}>
              <span>X</span>
              <InputNumber
                size="small"
                step={1}
                value={draft.x}
                onChange={(val) =>
                  setDraft((prev) => (prev && typeof val === "number" ? { ...prev, x: val } : prev))
                }
              />
            </label>
            <label className={styles.coordCell}>
              <span>Z</span>
              <InputNumber
                size="small"
                step={1}
                value={draft.z}
                onChange={(val) =>
                  setDraft((prev) => (prev && typeof val === "number" ? { ...prev, z: val } : prev))
                }
              />
            </label>
            {draft.kind === "box" ? (
              <>
                <label className={styles.coordCell}>
                  <span>X2</span>
                  <InputNumber
                    size="small"
                    step={1}
                    value={draft.x2}
                    onChange={(val) =>
                      setDraft((prev) =>
                        prev && typeof val === "number" ? { ...prev, x2: val } : prev,
                      )
                    }
                  />
                </label>
                <label className={styles.coordCell}>
                  <span>Z2</span>
                  <InputNumber
                    size="small"
                    step={1}
                    value={draft.z2}
                    onChange={(val) =>
                      setDraft((prev) =>
                        prev && typeof val === "number" ? { ...prev, z2: val } : prev,
                      )
                    }
                  />
                </label>
              </>
            ) : null}
          </div>
        ) : null}

        {draft?.id ? (
          <div className={`${styles.modalActions} ${styles.modalExtra}`}>
            {hasCustomLabelOffset ? (
              <Button size="small" loading={patchMut.isPending} onClick={resetBoxLabelCenter}>
                重置文字回框中心
              </Button>
            ) : null}
            <Popconfirm
              title="删除这个地点？"
              okText="删除"
              okButtonProps={{ danger: true }}
              onConfirm={() => deleteMut.mutate(draft.id!)}
            >
              <Button danger size="small">
                删除
              </Button>
            </Popconfirm>
          </div>
        ) : null}
      </Modal>

      <Modal
        title="地名快照预览与空图导入"
        open={seedOpen}
        onCancel={() => setSeedOpen(false)}
        footer={null}
        width={620}
        destroyOnClose
      >
        <p className={styles.hint}>
          仅当目标地图在数据库中尚无任何地名时才允许显式导入内置快照，已有数据的地图会自动受保护拒绝覆盖。
        </p>
        {seedPreviewQuery.isLoading ? (
          <div className={styles.seedStatus}>
            <Spin />
          </div>
        ) : seedPreviewQuery.isError ? (
          <p className={styles.hint}>{apiError(seedPreviewQuery.error, "加载快照预览失败")}</p>
        ) : (
          <div className={styles.seedList}>
            {seedRows.map((item) => {
              const isCurrent = item.map_key === mapKey;
              return (
                <div
                  key={item.map_key}
                  className={`${styles.seedRow} ${isCurrent ? styles.seedRowCurrent : ""}`}
                >
                  <div className={styles.seedInfo}>
                    <div className={styles.seedHead}>
                      <strong>{item.map_key}</strong>
                      {isCurrent ? <Tag color="gold">当前图</Tag> : null}
                      {item.impact === "empty_eligible" ? (
                        <Tag color="green">空图可导入</Tag>
                      ) : (
                        <Tag>已有 {item.existing_row_count} 条（受保护）</Tag>
                      )}
                    </div>
                    <span className={styles.hint}>
                      快照 {item.snapshot_row_count} 条 · 版本 {item.snapshot_version.slice(0, 12)}
                    </span>
                  </div>
                  {item.impact === "empty_eligible" ? (
                    <Popconfirm
                      title={`确认向 ${item.map_key} 导入 ${item.snapshot_row_count} 条快照地名？`}
                      okText="确认导入"
                      cancelText="取消"
                      disabled={seedMut.isPending}
                      onConfirm={() => seedMut.mutate(item)}
                    >
                      <Button
                        size="small"
                        type="primary"
                        loading={seedMut.isPending && seedMut.variables?.map_key === item.map_key}
                        disabled={seedMut.isPending && seedMut.variables?.map_key !== item.map_key}
                      >
                        导入快照
                      </Button>
                    </Popconfirm>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Modal>
    </>
  );

  return { isAdmin, editing, setEditing: stopEditing, bar, modal, placeEdit };
}
