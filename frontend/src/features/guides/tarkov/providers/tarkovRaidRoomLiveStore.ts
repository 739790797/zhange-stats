import { create } from "zustand";
import { raidPrepMapsEquivalent } from "@/features/guides/tarkov/model/tarkovRaidPrep";
import {
  draftIsFresh,
  dropPlayerFixesNotIn,
  playerFixMatchesRoomMap,
  pruneStalePlayerFixes,
  upsertPlayerFix,
  type RaidRoomDraftStroke,
  type RaidRoomPlayerFix,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";

type RaidRoomLiveState = {
  roomId: string;
  drafts: RaidRoomDraftStroke[];
  fixes: RaidRoomPlayerFix[];
  bind: (roomId: string) => void;
  setDraft: (draft: RaidRoomDraftStroke | null, userId: number) => void;
  clearDrafts: () => void;
  dropDraftsOnMap: (mapId: string) => void;
  dropDraftUser: (userId: number) => void;
  dropDraftsNotIn: (onlineIds: ReadonlySet<number>) => void;
  pruneDrafts: (now?: number, ttlMs?: number) => void;
  upsertFix: (fix: RaidRoomPlayerFix) => void;
  dropFixesNotIn: (onlineIds: ReadonlySet<number>) => void;
  dropFixUser: (userId: number) => void;
  clearFixes: () => void;
  filterMap: (mapId: string) => void;
  pruneFixes: () => void;
};

export const useRaidRoomLiveStore = create<RaidRoomLiveState>((set) => ({
  roomId: "",
  drafts: [],
  fixes: [],
  bind: (roomId) =>
    set((current) => (current.roomId === roomId ? current : { roomId, drafts: [], fixes: [] })),
  setDraft: (draft, userId) =>
    set((current) => {
      const rest = current.drafts.filter((row) => row.userId !== userId);
      if (!draft || !draft.points.length) return { drafts: rest };
      return {
        drafts: [...rest, { ...draft, updatedAt: draft.updatedAt ?? Date.now() }],
      };
    }),
  clearDrafts: () => set((current) => (current.drafts.length ? { drafts: [] } : current)),
  dropDraftsOnMap: (mapId) =>
    set((current) => ({
      drafts: current.drafts.filter(
        (row) => Boolean(row.mapId) && !raidPrepMapsEquivalent(row.mapId || "", mapId),
      ),
    })),
  dropDraftUser: (userId) =>
    set((current) => {
      const next = current.drafts.filter((row) => row.userId !== userId);
      return next.length === current.drafts.length ? current : { drafts: next };
    }),
  dropDraftsNotIn: (onlineIds) =>
    set((current) => {
      const next = current.drafts.filter((row) => row.userId != null && onlineIds.has(row.userId));
      return next.length === current.drafts.length ? current : { drafts: next };
    }),
  pruneDrafts: (now, ttlMs) =>
    set((current) => {
      const stamp = now ?? Date.now();
      const next = current.drafts.filter((row) => draftIsFresh(row.updatedAt, stamp, ttlMs));
      return next.length === current.drafts.length ? current : { drafts: next };
    }),
  upsertFix: (fix) => set((current) => ({ fixes: upsertPlayerFix(current.fixes, fix) })),
  dropFixesNotIn: (onlineIds) =>
    set((current) => ({
      fixes: dropPlayerFixesNotIn(current.fixes, onlineIds),
    })),
  dropFixUser: (userId) =>
    set((current) => ({
      fixes: current.fixes.filter((row) => row.userId !== userId),
    })),
  clearFixes: () => set((current) => (current.fixes.length ? { fixes: [] } : current)),
  filterMap: (mapId) =>
    set((current) => ({
      fixes: current.fixes.filter((row) => playerFixMatchesRoomMap(row.mapId, mapId)),
    })),
  pruneFixes: () =>
    set((current) => {
      const next = pruneStalePlayerFixes(current.fixes);
      return next.length === current.fixes.length ? current : { fixes: next };
    }),
}));
