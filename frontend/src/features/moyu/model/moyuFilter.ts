import type { MoyuGameItem } from "@/features/moyu/api/moyuApi";

export type MoyuSortKey = "featured" | "stealth" | "recent";

export interface MoyuFilterState {
  category: string;
  language: string;
  tag: string;
  search: string;
  onlySynced: boolean;
  sort: MoyuSortKey;
}

export const DEFAULT_MOYU_FILTERS: MoyuFilterState = {
  category: "all",
  language: "all",
  tag: "",
  search: "",
  onlySynced: false,
  sort: "featured",
};

export const MOYU_LANGUAGE_OPTIONS = ["官方中文", "社区汉化", "英文原版"] as const;

export function filterAndSortMoyuGames(
  games: readonly MoyuGameItem[],
  filters: MoyuFilterState,
): MoyuGameItem[] {
  const keyword = filters.search.trim().toLowerCase();

  const filtered = games.filter((game) => {
    if (filters.category !== "all" && game.category !== filters.category) return false;
    if (filters.language !== "all" && game.language_status !== filters.language) return false;
    if (filters.tag && !game.tags.includes(filters.tag)) return false;
    if (filters.onlySynced && !game.synced) return false;
    if (keyword) {
      const haystack = [
        game.name,
        game.english_name,
        game.tagline,
        game.description,
        game.category,
        ...game.tags,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });

  return [...filtered].sort((a, b) => {
    if (filters.sort === "stealth") {
      if (b.stealth_score !== a.stealth_score) return b.stealth_score - a.stealth_score;
      return Number(b.featured) - Number(a.featured);
    }
    if (filters.sort === "recent") {
      const ta = a.updated_at ? Date.parse(a.updated_at) : 0;
      const tb = b.updated_at ? Date.parse(b.updated_at) : 0;
      if (tb !== ta) return tb - ta;
      return Number(b.synced) - Number(a.synced);
    }
    if (Number(b.featured) !== Number(a.featured)) return Number(b.featured) - Number(a.featured);
    if (Number(b.synced) !== Number(a.synced)) return Number(b.synced) - Number(a.synced);
    return b.stealth_score - a.stealth_score;
  });
}

export function formatMoyuSyncTime(iso?: string | null, emptyText = "尚未同步"): string {
  if (!iso) return emptyText;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return emptyText;
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatMoyuSaveSize(bytes?: number | null): string {
  const n = Number(bytes || 0);
  if (n <= 0) return "0 B";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function languageTagColor(status: string): string {
  if (status === "官方中文") return "green";
  if (status === "社区汉化") return "blue";
  if (status === "英文原版") return "orange";
  return "default";
}
