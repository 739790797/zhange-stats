import { describe, expect, it } from "vitest";
import type { MoyuGameItem } from "@/features/moyu/api/moyuApi";
import {
  DEFAULT_MOYU_FILTERS,
  filterAndSortMoyuGames,
  formatMoyuSaveSize,
  formatMoyuSyncTime,
  languageTagColor,
} from "./moyuFilter";

const SAMPLE_GAMES: MoyuGameItem[] = [
  {
    id: "adarkroom",
    repo_id: "moyu-adarkroom",
    repo_branch: "main",
    name: "小黑屋",
    english_name: "A Dark Room",
    tagline: "极简生存",
    description: "白底黑字生火",
    category: "文字冒险",
    tags: ["白底黑字", "生存"],
    language_status: "官方中文",
    stealth_score: 10,
    save_hint: "localStorage",
    license_label: "MPL-2.0",
    source_url: "https://github.com/doublespeakgames/adarkroom",
    homepage_url: null,
    play_url: "/api/moyu/play/adarkroom/index.html?lang=zh_cn",
    entry_path: "index.html",
    featured: true,
    badge_glyph: "火",
    accent_color: "#262626",
    logo_url: "/api/moyu/play/adarkroom/favicon.ico?v=111111111111",
    logo_pixelated: true,
    logo_surface: "dark",
    warning: null,
    synced: true,
    commit: "111111111111",
    updated_at: "2026-12-20T04:40:00Z",
    has_save: false,
    save_bytes: 0,
  },
  {
    id: "paperclips",
    repo_id: "moyu-paperclips",
    repo_branch: "main",
    name: "通用回形针",
    english_name: "Universal Paperclips",
    tagline: "宇宙回形针",
    description: "AI 制造回形针",
    category: "科幻增量",
    tags: ["AI", "短平快"],
    language_status: "英文原版",
    stealth_score: 10,
    save_hint: "localStorage",
    license_label: "社区汉化镜像",
    source_url: "https://github.com/zhang-astronaut/paperclips-zh",
    homepage_url: null,
    play_url: "/api/moyu/play/paperclips/index.html",
    entry_path: "index.html",
    featured: false,
    badge_glyph: "针",
    accent_color: "#595959",
    logo_url: null,
    logo_pixelated: false,
    logo_surface: "light",
    warning: null,
    synced: false,
    commit: null,
    updated_at: null,
    has_save: false,
    save_bytes: 0,
  },
  {
    id: "evolve",
    repo_id: "moyu-evolve",
    repo_branch: "main",
    name: "进化",
    english_name: "Evolve Idle",
    tagline: "单细胞到星际文明",
    description: "深度进化挂机",
    category: "放置建造",
    tags: ["文明", "挂机"],
    language_status: "社区汉化",
    stealth_score: 9,
    save_hint: "localStorage",
    license_label: "MPL-2.0",
    source_url: "https://github.com/g8hh/evolve",
    homepage_url: null,
    play_url: "/api/moyu/play/evolve/index.html",
    entry_path: "index.html",
    featured: true,
    badge_glyph: "演",
    accent_color: "#389e0d",
    logo_url: "/api/moyu/play/evolve/evolved.ico?v=222222222222",
    logo_pixelated: false,
    logo_surface: "light",
    warning: null,
    synced: true,
    commit: "222222222222",
    updated_at: "2026-12-21T04:40:00Z",
    has_save: false,
    save_bytes: 0,
  },
];

describe("moyuFilter", () => {
  it("filters by category, language, tag, search keyword, and synced flag", () => {
    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, {
        ...DEFAULT_MOYU_FILTERS,
        category: "科幻增量",
      }).map((g) => g.id),
    ).toEqual(["paperclips"]);

    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, {
        ...DEFAULT_MOYU_FILTERS,
        language: "社区汉化",
      }).map((g) => g.id),
    ).toEqual(["evolve"]);

    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, {
        ...DEFAULT_MOYU_FILTERS,
        tag: "白底黑字",
      }).map((g) => g.id),
    ).toEqual(["adarkroom"]);

    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, {
        ...DEFAULT_MOYU_FILTERS,
        search: "dark room",
      }).map((g) => g.id),
    ).toEqual(["adarkroom"]);

    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, {
        ...DEFAULT_MOYU_FILTERS,
        onlySynced: true,
      }).map((g) => g.id),
    ).toEqual(["adarkroom", "evolve"]);
  });

  it("sorts by featured, stealth score, and recent sync time", () => {
    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, { ...DEFAULT_MOYU_FILTERS, sort: "stealth" }).map(
        (g) => g.id,
      ),
    ).toEqual(["adarkroom", "paperclips", "evolve"]);

    expect(
      filterAndSortMoyuGames(SAMPLE_GAMES, { ...DEFAULT_MOYU_FILTERS, sort: "recent" }).map(
        (g) => g.id,
      ),
    ).toEqual(["evolve", "adarkroom", "paperclips"]);
  });

  it("formats sync timestamps and language badge colors", () => {
    expect(formatMoyuSyncTime(null)).toBe("尚未同步");
    expect(formatMoyuSyncTime(null, "暂无存档")).toBe("暂无存档");
    expect(formatMoyuSyncTime("not-a-date")).toBe("尚未同步");
    expect(formatMoyuSyncTime("2026-12-21T04:40:00Z")).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    expect(languageTagColor("官方中文")).toBe("green");
    expect(languageTagColor("社区汉化")).toBe("blue");
    expect(languageTagColor("英文原版")).toBe("orange");
    expect(formatMoyuSaveSize(0)).toBe("0 B");
    expect(formatMoyuSaveSize(512)).toBe("512 B");
    expect(formatMoyuSaveSize(2048)).toBe("2.0 KB");
    expect(formatMoyuSaveSize(2 * 1024 * 1024)).toBe("2.00 MB");
  });
});
