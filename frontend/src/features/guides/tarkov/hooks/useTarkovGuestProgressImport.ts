/** 访客登录后问一次：本浏览器未登录时记下的塔科夫进度要不要并进账号。 */

import { useEffect, useRef, useSyncExternalStore } from "react";
import { message, Modal } from "antd";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  fetchTarkovCollectionLayout,
  fetchTarkovTaskDonesFor,
  mergeTarkovKeyOwns,
  saveTarkovCollectionLayout,
} from "@/features/guides/tarkov/api/guidesApi";
import type { CollectionLayout } from "@/features/guides/tarkov/model/tarkovCollection";
import { apiError } from "@/shared/api/apiError";
import {
  TARKOV_GAME_MODES,
  type TarkovGameMode,
} from "@/features/guides/tarkov/model/tarkovGameMode";
import {
  browserLocalStorage,
  getTarkovProgressSession,
  subscribeTarkovProgressSession,
  TARKOV_GUEST_PROGRESS_KEY,
  TARKOV_PROGRESS_OWNER_KEY,
  TARKOV_PROGRESS_SESSION_KEY,
  tarkovProgressOwnerOf,
  type TarkovProgressSession,
  readTarkovGuestProgress,
} from "@/features/guides/tarkov/model/tarkovProgressOwner";

/** 同一张确认框只认打开时的暂存。每个领域确认后留下未完成的部分，重试不再提交已确认项。 */
function guestImport(storage: Storage, session: TarkovProgressSession) {
  let version: string | null;
  try {
    version = storage.getItem(TARKOV_GUEST_PROGRESS_KEY);
  } catch {
    return null;
  }
  const stash = readTarkovGuestProgress(storage);
  if (!stash) return null;
  let cancelled = false;
  function isCurrent() {
    try {
      return (
        !cancelled &&
        session.isCurrent() &&
        storage.getItem(TARKOV_PROGRESS_SESSION_KEY) === session.sharedGeneration &&
        storage.getItem(TARKOV_PROGRESS_OWNER_KEY) === tarkovProgressOwnerOf(session.userId) &&
        storage.getItem(TARKOV_GUEST_PROGRESS_KEY) === version
      );
    } catch {
      return false;
    }
  }
  function discard() {
    if (!isCurrent()) return false;
    storage.removeItem(TARKOV_GUEST_PROGRESS_KEY);
    version = null;
    return isCurrent();
  }
  function checkpoint(pending: Record<string, string | undefined>) {
    if (!isCurrent()) return false;
    const next = JSON.stringify(pending);
    if (next === "{}") return discard();
    if (next !== version) {
      storage.setItem(TARKOV_GUEST_PROGRESS_KEY, next);
      version = next;
    }
    return isCurrent();
  }
  function write(key: string, data: object) {
    if (!isCurrent()) return false;
    const raw = JSON.stringify(data);
    storage.setItem(key, raw);
    if (!isCurrent()) return false;
    if (storage.getItem(key) !== raw) throw new Error("本机进度未能保存");
    return true;
  }
  return {
    storage,
    session,
    stash,
    isCurrent,
    checkpoint,
    discard,
    write,
    cancel: () => {
      cancelled = true;
    },
  };
}

type GuestImport = NonNullable<ReturnType<typeof guestImport>>;

/** 任务账与步骤并回本机，随后由账号同步上传。钥匙直接并进账号，阵营与收集格只补本机还没有的模式。 */
async function importTarkovGuestProgress(
  batch: GuestImport,
  userId: number,
  queryClient: QueryClient,
) {
  const { storage, session, stash, isCurrent, checkpoint, write } = batch;
  if (!isCurrent()) return;
  const modes = [...TARKOV_GAME_MODES];
  const [keys, tasks, prep, factions, layouts] = await Promise.all([
    import("@/features/guides/tarkov/model/tarkovKeyPacks"),
    import("@/features/guides/tarkov/model/tarkovTaskTree"),
    import("@/features/guides/tarkov/model/tarkovRaidPrep"),
    import("@/features/guides/tarkov/model/tarkovPmcFaction"),
    import("@/features/guides/tarkov/model/tarkovCollection"),
  ]);
  if (!isCurrent()) return;
  // 读不到任一模式的边界时不做任何写入，保留整份暂存。
  const skip = new Set<TarkovGameMode>();
  await Promise.all(
    modes.map(async (mode) => {
      if (!isCurrent()) return;
      const data = await fetchTarkovTaskDonesFor(mode);
      if (!isCurrent()) return;
      if (!Number.isInteger(data.reset_epoch) || data.reset_epoch < 0)
        throw new Error("未能确认账号的任务重置记录");
      if (data.reset_epoch > 0) skip.add(mode);
    }),
  );
  if (!isCurrent()) return;
  const key = keys.TARKOV_KEY_PACKS_STORAGE_KEY;
  const ids = keys.parseOwnedState(stash[key]);
  let missingKeys: string[] = [];
  if (ids.length) {
    const data = await mergeTarkovKeyOwns(ids);
    if (!isCurrent()) return;
    if (!Array.isArray(data.item_ids)) throw new Error("未能确认账号的钥匙记录");
    keys.applyTarkovKeyOwnsCache(queryClient, session, data.item_ids);
    if (!isCurrent()) return;
    // 目录外或数量超过上限的钥匙可能没有并入，不能凭 HTTP 成功删掉它们。
    const owned = new Set(data.item_ids);
    missingKeys = ids.filter((id) => !owned.has(id));
    // 只有钥匙已收到账号确认。其余本机账要等全部写入完成后一起交给重挂的同步流程。
    // 中途失败即使退出清理了本机账，也能从暂存恢复。
    if (
      !checkpoint({ ...stash, [key]: missingKeys.length ? JSON.stringify(missingKeys) : undefined })
    )
      return;
  }

  const taskKey = tasks.TARKOV_TASK_DONES_STORAGE_KEY;
  if (stash[taskKey]) {
    const current = tasks.parseTaskDonesStateRaw(storage.getItem(taskKey));
    for (const mode of modes) {
      // 等钥匙合并时，另一页也可能刚刚清空过任务。
      if (
        (current.questServerEpoch?.[mode] ?? 0) > 0 ||
        (tasks.loadTabQuestEpoch(mode) ?? 0) > 0 ||
        current.questProfileResetPending?.[mode]
      )
        skip.add(mode);
    }
    const merged = tasks.mergeGuestTaskProgress(
      current,
      tasks.parseTaskDonesStateRaw(stash[taskKey]),
      skip,
    );
    if (skip.size < modes.length && !write(taskKey, merged)) return;
  }
  const prepKey = prep.RAID_PREP_OBJ_DONE_STORAGE;
  if (stash[prepKey]) {
    const merged = prep.mergeGuestRaidPrepObjectiveDone(
      prep.parseRaidPrepObjectiveDoneStore(storage.getItem(prepKey)),
      prep.parseRaidPrepObjectiveDoneStore(stash[prepKey]),
      userId,
    );
    if (!write(prepKey, merged)) return;
  }
  const factionKey = factions.TARKOV_PMC_FACTION_STORAGE_KEY;
  if (stash[factionKey]) {
    const guest = factions.parseTarkovPmcFactionMap(stash[factionKey]);
    for (const mode of modes) {
      const faction = guest[mode];
      if (!faction || factions.parseTarkovPmcFactionMap(storage.getItem(factionKey))[mode])
        continue;
      if (!isCurrent()) return;
      factions.persistTarkovPmcFaction(mode, faction);
      if (!isCurrent()) return;
      if (factions.parseTarkovPmcFactionMap(storage.getItem(factionKey))[mode] !== faction)
        throw new Error("本机阵营未能保存");
    }
  }
  const v2 = layouts.TARKOV_COLLECTION_LAYOUT_STORAGE_KEY;
  const v3 = layouts.TARKOV_COLLECTION_LAYOUT_V3_STORAGE_KEY;
  const skippedCollectionModes: TarkovGameMode[] = [];
  const failedCollectionModes: TarkovGameMode[] = [];
  const legacyCollectionModes: TarkovGameMode[] = [];
  const pendingCollectionLayouts: Partial<Record<TarkovGameMode, CollectionLayout>> = {};
  for (const mode of modes) {
    const layout = layouts.collectionLayoutFromStorage(stash[v2], stash[v3], mode);
    if (!layout?.placements.length) continue;
    const current = layouts.collectionLayoutFromStorage(
      storage.getItem(v2),
      storage.getItem(v3),
      mode,
    );
    if (current?.placements.length) {
      skippedCollectionModes.push(mode);
      continue;
    }
    if (!isCurrent()) return;
    try {
      const cloudData = await fetchTarkovCollectionLayout(mode);
      if (!isCurrent()) return;
      const baseline = layouts.collectionBaseline(cloudData);
      if (baseline.saved) {
        skippedCollectionModes.push(mode);
        continue;
      }
      if (baseline.legacyItemIds?.length) {
        try {
          const draftStore = layouts.collectionDraftStore(userId, mode);
          if (isCurrent()) draftStore.replace(null, { base: baseline, layout });
        } catch {
          /* 保留暂存，避免覆盖已有草稿或丢失访客布局。 */
        }
        pendingCollectionLayouts[mode] = layout;
        legacyCollectionModes.push(mode);
        continue;
      }
      if (baseline.revision === undefined) {
        throw new Error("缺少收集布局版本");
      }
      const savedData = await saveTarkovCollectionLayout(
        { ...layouts.layoutToApi(layout), expected_revision: baseline.revision },
        mode,
      );
      if (!isCurrent()) return;
      const confirmed = layouts.collectionBaseline(savedData);
      if (
        !confirmed.saved ||
        confirmed.revision !== baseline.revision + 1 ||
        !layouts.sameCollectionLayout(confirmed.layout, layout)
      ) {
        throw new Error("收集布局未获云端确认");
      }
      queryClient.setQueryData(layouts.collectionLayoutQueryKey(mode, session), savedData);
      if (!isCurrent()) return;
      const wroteLocal = layouts.saveCollectionLayout(mode, confirmed.layout);
      if (wroteLocal && isCurrent()) {
        layouts.applyTarkovCollectionOwnsCache(
          queryClient,
          mode,
          layouts.collectedIdsFromLayout(confirmed.layout),
        );
      }
    } catch {
      if (!isCurrent()) return;
      pendingCollectionLayouts[mode] = layout;
      failedCollectionModes.push(mode);
    }
  }
  const pendingStash: Record<string, string | undefined> = {};
  if (missingKeys.length) pendingStash[key] = JSON.stringify(missingKeys);
  if (Object.keys(pendingCollectionLayouts).length) {
    pendingStash[v2] = JSON.stringify({ v: 2, ...pendingCollectionLayouts });
  }
  if (Object.keys(pendingStash).length) {
    if (!checkpoint(pendingStash)) return;
  } else if (!batch.discard()) return;
  return {
    missingKeys,
    skippedTaskModes: modes.filter((mode) => skip.has(mode)),
    skippedCollectionModes,
    failedCollectionModes,
    legacyCollectionModes,
  };
}

/** onImported 之后调用方应重挂塔科夫子树，让账号同步按并集重新水合并上传。 */
export function useTarkovGuestProgressImport(
  userId: number | null | undefined,
  onImported: () => void,
): void {
  const queryClient = useQueryClient();
  const session = useSyncExternalStore(subscribeTarkovProgressSession, getTarkovProgressSession);
  const onImportedRef = useRef(onImported);
  onImportedRef.current = onImported;

  useEffect(() => {
    const storage = browserLocalStorage();
    if (!userId || !storage || userId !== session.userId || !session.isCurrent()) return;
    const batch = guestImport(storage, session);
    if (!batch || !batch.isCurrent()) return;
    let modal: { destroy: () => void } | null = null;
    let submitted = false;
    void import("@/features/guides/tarkov/model/tarkovGuestProgress")
      .then(({ summarizeTarkovGuestProgress, tarkovGuestProgressParts }) => {
        if (!batch.isCurrent()) return;
        const parts = tarkovGuestProgressParts(summarizeTarkovGuestProgress(batch.stash));
        if (!parts.length) {
          batch.discard();
          return;
        }
        modal = Modal.confirm({
          title: "导入本浏览器未登录时的进度？",
          content: `未登录时在这台设备上记下了${parts.join("、")}。导入会并进当前账号；不导入就丢掉这份本机记录。`,
          okText: "导入",
          cancelText: "不导入",
          onOk: async () => {
            if (submitted || !batch.isCurrent()) return;
            submitted = true;
            try {
              const run = () => importTarkovGuestProgress(batch, userId, queryClient);
              // 两页都看到了同一份暂存时，排在后面的确认要先核对前一页留下的版本。
              const result = navigator.locks
                ? await navigator.locks.request(TARKOV_GUEST_PROGRESS_KEY, run)
                : await run();
              if (!result || !batch.isCurrent()) return;
              const {
                skippedTaskModes,
                missingKeys,
                skippedCollectionModes,
                failedCollectionModes,
                legacyCollectionModes,
              } = result;
              const modeNames = (list: TarkovGameMode[]) =>
                list.map((m) => (m === "pve" ? "PvE" : "正式")).join("、");
              const warnings: string[] = [];
              if (missingKeys.length) {
                warnings.push(`${missingKeys.length} 把钥匙未确认，已保留在本机`);
              }
              if (failedCollectionModes.length) {
                warnings.push(
                  `${modeNames(failedCollectionModes)}模式收集布局未获云端确认，已保留在本机暂存`,
                );
              }
              if (legacyCollectionModes.length) {
                warnings.push(
                  `${modeNames(legacyCollectionModes)}模式账号存在历史收集勾选，需手动确认后保存，已保留暂存与草稿`,
                );
              }
              if (warnings.length) {
                message.error(`${warnings.join("；")}，下次打开塔科夫页面可重试`);
              } else {
                const notes: string[] = [];
                if (skippedTaskModes.length) {
                  notes.push(
                    `账号${modeNames(skippedTaskModes)}模式清空 / 转生过，那部分任务没有并入，请用「同步日志」从清空之后重放`,
                  );
                }
                if (skippedCollectionModes.length) {
                  notes.push(`${modeNames(skippedCollectionModes)}模式已有收集布局，未覆盖`);
                }
                if (notes.length) {
                  message.success(`已导入未登录时的进度。${notes.join("；")}。`, 6);
                } else {
                  message.success("已导入未登录时的进度");
                }
              }
              if (batch.isCurrent()) onImportedRef.current();
            } catch (error: unknown) {
              if (batch.isCurrent())
                message.error(apiError(error, "导入失败，下次打开塔科夫页面会再问"));
            }
          },
          onCancel: () => {
            if (submitted) return;
            submitted = true;
            try {
              batch.discard();
            } catch {
              if (batch.isCurrent()) message.error("暂存未能删除，下次打开塔科夫页面会再问");
            }
          },
        });
      })
      .catch(() => {
        /* 分包没拿到：暂存原样留着，下次打开塔科夫页面再问。 */
      });
    return () => {
      batch.cancel();
      modal?.destroy();
    };
  }, [queryClient, userId, session]);
}
