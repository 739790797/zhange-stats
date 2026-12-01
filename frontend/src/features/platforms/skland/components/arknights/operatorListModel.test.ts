import { describe, expect, it } from "vitest";
import {
  DEFAULT_OPERATOR_FILTERS,
  getOperatorPage,
  progressFor,
  type ReleaseOperator,
} from "./operatorListModel";

function operator(name: string, extra: Partial<ReleaseOperator> = {}): ReleaseOperator {
  return {
    char_id: null,
    name,
    avatar_url: null,
    profession: null,
    profession_label: null,
    rarity: null,
    released_at: "2026-01-01T16:00:00+08:00",
    preview_theme: null,
    first_up_pool: null,
    acquisition_method: null,
    upcoming: false,
    ...extra,
  };
}

const may = operator("梅", {
  char_id: "char_133_mm",
  profession: "SNIPER",
  rarity: 4,
  reference: { appellation: "May", code: "VC01", position: "RANGED", trait: "优先攻击空中单位" },
});
const amiya = operator("阿米娅", {
  char_id: "char_002_amiya",
  profession: "CASTER",
  rarity: 5,
  released_at: "2026-01-01T08:30:00Z",
  reference: { position: "RANGED" },
});
const future = operator("新干员", { released_at: "2026-02-02T16:00:00+08:00", upcoming: true });
const operators = [may, amiya, future];

describe("干员检索", () => {
  it("按实际时间排序，保留未开放记录，并对页码限幅", () => {
    const filters = { ...DEFAULT_OPERATOR_FILTERS, page: 2, pageSize: 1 };
    expect(getOperatorPage(operators, filters)).toEqual({ total: 3, page: 2, rows: [amiya] });
    expect(getOperatorPage(operators, { ...filters, page: 9 })).toEqual({
      total: 3,
      page: 3,
      rows: [may],
    });
    expect(getOperatorPage(operators, DEFAULT_OPERATOR_FILTERS).rows).toEqual([future, amiya, may]);
  });

  it("同组筛选取并集，跨组和搜索词取交集", () => {
    const filters = {
      ...DEFAULT_OPERATOR_FILTERS,
      professions: ["SNIPER", "CASTER"],
      rarities: [4],
      positions: ["RANGED"] as const,
    };
    expect(
      getOperatorPage(operators, {
        ...filters,
        positions: [...filters.positions],
        search: "ＭＡＹ vc01 空中单位",
      }).rows,
    ).toEqual([may]);
    expect(getOperatorPage(operators, { ...filters, positions: ["MELEE"] }).total).toBe(0);
  });

  it("升序稀有度仍把未知放在最后，获得状态使用明确的形态 ID", () => {
    expect(
      getOperatorPage(operators, { ...DEFAULT_OPERATOR_FILTERS, sort: "rarity", descending: false })
        .rows,
    ).toEqual([may, amiya, future]);
    const owned = { char_002_amiya: { level: 80 } };
    expect(progressFor(amiya, owned)).toEqual({ level: 80 });
    expect(
      progressFor(operator("阿米娅（近卫）", { char_id: "char_1001_amiya2" }), owned),
    ).toBeUndefined();
    expect(progressFor(future, owned)).toBeUndefined();
  });
});
