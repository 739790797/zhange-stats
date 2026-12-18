import { describe, expect, it } from "vitest";
import { COMPONENT_IDS, EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { TRAIT_DEFINITIONS } from "@/features/autochess/data/traits";
import { UNIT_DEFINITIONS, getUnitDef } from "@/features/autochess/data/units";
import {
  GROWTH_KIND_META,
  computeUnitPreviewStats,
  filterCodexEquipment,
  filterCodexItems,
  filterCodexTraits,
  filterCodexUnits,
  findCraftOptionsForComponent,
  formatEquipmentEffectBadge,
  formatStatModifierChips,
  getEmblemsForTrait,
  getRogueItemKindSummary,
  getSoulsForTrait,
  getUnitsForTrait,
  parseAutochessTab,
  parseCodexSection,
  sortCodexUnits,
} from "@/features/autochess/model/codexModel";

describe("codexModel", () => {
  it("parses workspace tab and codex section safely", () => {
    expect(parseAutochessTab(null)).toBe("play");
    expect(parseAutochessTab("unknown")).toBe("play");
    expect(parseAutochessTab("codex")).toBe("codex");

    expect(parseCodexSection(null)).toBe("units");
    expect(parseCodexSection("invalid")).toBe("units");
    expect(parseCodexSection("traits")).toBe("traits");
    expect(parseCodexSection("equipment")).toBe("equipment");
    expect(parseCodexSection("items")).toBe("items");
    expect(parseCodexSection("mechanics")).toBe("mechanics");
  });

  it("exposes all 62 units (60 standard + 2 Agent hidden) and filters/sorts cleanly", () => {
    expect(UNIT_DEFINITIONS).toHaveLength(62);
    expect(filterCodexUnits({})).toHaveLength(62);
    expect(filterCodexUnits({ special: "hidden" })).toHaveLength(2);
    expect(filterCodexUnits({ special: "growth" })).toHaveLength(4);
    expect(filterCodexUnits({ special: "mihoyo" })).toHaveLength(7);
    expect(filterCodexUnits({ special: "friend" }).length).toBeGreaterThanOrEqual(20);
    expect(filterCodexUnits({ cost: 5, role: "support" }).map((u) => u.id)).toEqual(
      expect.arrayContaining(["juzhang", "tangzijie"]),
    );
    expect(filterCodexUnits({ search: "版本答案" }).some((u) => u.id === "mihoyo_archon")).toBe(
      true,
    );

    // Default sort: cost asc -> name asc, mixing hidden Agent units (shd_drone 2c, shd_hunter 5c)
    const defaultSorted = sortCodexUnits(UNIT_DEFINITIONS, null, "none", 1);
    const droneIdx = defaultSorted.findIndex((u) => u.id === "shd_drone");
    const hunterIdx = defaultSorted.findIndex((u) => u.id === "shd_hunter");
    expect(droneIdx).toBeGreaterThan(0);
    expect(hunterIdx).toBeGreaterThan(droneIdx);
    for (let i = 1; i < defaultSorted.length; i += 1) {
      expect(defaultSorted[i].cost).toBeGreaterThanOrEqual(defaultSorted[i - 1].cost);
    }

    // Sort by startMana / range / attackSpeed desc / asc and fallback to default when "none"
    const manaDesc = sortCodexUnits(UNIT_DEFINITIONS, "startMana", "desc", 1);
    for (let i = 1; i < manaDesc.length; i += 1) {
      expect(manaDesc[i].stats.startMana).toBeLessThanOrEqual(manaDesc[i - 1].stats.startMana);
    }
    const rangeDesc = sortCodexUnits(UNIT_DEFINITIONS, "range", "desc", 1);
    for (let i = 1; i < rangeDesc.length; i += 1) {
      expect(rangeDesc[i].stats.range).toBeLessThanOrEqual(rangeDesc[i - 1].stats.range);
    }
    const apDesc2Star = sortCodexUnits(UNIT_DEFINITIONS, "ap", "desc", 2);
    for (let i = 1; i < apDesc2Star.length; i += 1) {
      expect(computeUnitPreviewStats(apDesc2Star[i], 2).ap).toBeLessThanOrEqual(
        computeUnitPreviewStats(apDesc2Star[i - 1], 2).ap,
      );
    }
    const hpAsc2Star = sortCodexUnits(UNIT_DEFINITIONS, "maxHp", "asc", 2);
    for (let i = 1; i < hpAsc2Star.length; i += 1) {
      expect(computeUnitPreviewStats(hpAsc2Star[i], 2).maxHp).toBeGreaterThanOrEqual(
        computeUnitPreviewStats(hpAsc2Star[i - 1], 2).maxHp,
      );
    }
    expect(sortCodexUnits(UNIT_DEFINITIONS, "startMana", "none", 1).map((u) => u.id)).toEqual(
      defaultSorted.map((u) => u.id),
    );
  });

  it("scales unit stats accurately across stars and Mihoyo constellations", () => {
    const kaibao = getUnitDef("kaibao");
    expect(kaibao).toBeDefined();
    if (!kaibao) return;

    const s1 = computeUnitPreviewStats(kaibao, 1, 0);
    const s2 = computeUnitPreviewStats(kaibao, 2, 0);
    const s3 = computeUnitPreviewStats(kaibao, 3, 0);
    const c5 = computeUnitPreviewStats(kaibao, 2, 5);

    expect(s1.maxHp).toBe(kaibao.stats.maxHp);
    expect(s2.maxHp).toBe(Math.round(kaibao.stats.maxHp * 1.8));
    expect(s3.maxHp).toBe(Math.round(kaibao.stats.maxHp * 3.2));
    // +1: +10% HP, +2/+4: +60% AD, +3: +30% AS, +5: +50% tenacity
    expect(c5.maxHp).toBe(Math.round(s2.maxHp * 1.1));
    expect(c5.ad).toBe(Math.round(kaibao.stats.ad * 1.8 * 1.6));
    expect(c5.attackSpeed).toBeGreaterThan(s2.attackSpeed);
    expect(c5.tenacity).toBeCloseTo(0.5, 4);
  });

  it("maps all 20 traits with members, emblems, and trait souls", () => {
    expect(TRAIT_DEFINITIONS).toHaveLength(20);
    expect(filterCodexTraits({})).toHaveLength(20);
    expect(filterCodexTraits({ category: "faction" })).toHaveLength(8);
    expect(filterCodexTraits({ category: "class" })).toHaveLength(8);
    expect(filterCodexTraits({ category: "high" })).toHaveLength(4);

    const mihoyoUnits = getUnitsForTrait("mihoyo");
    expect(mihoyoUnits).toHaveLength(7);
    expect(getEmblemsForTrait("mihoyo").map((e) => e.id)).toEqual(["mihoyo_emblem"]);
    expect(getSoulsForTrait("mihoyo").map((s) => s.id)).toEqual(["soul_mihoyo"]);

    const agentUnits = getUnitsForTrait("agent");
    expect(agentUnits.length).toBeGreaterThanOrEqual(10); // 8 standard + 2 hidden
    expect(getEmblemsForTrait("agent").map((e) => e.id)).toEqual(
      expect.arrayContaining(["agent_emblem", "shd_watch_core"]),
    );
  });

  it("provides symmetric 8x8 completed + spatula crafting recipes and filters all 65 equipment", () => {
    expect(EQUIPMENT_DEFINITIONS).toHaveLength(65);
    expect(filterCodexEquipment({})).toHaveLength(65);
    expect(filterCodexEquipment({ category: "component" })).toHaveLength(9);
    expect(filterCodexEquipment({ category: "completed" })).toHaveLength(36);
    expect(filterCodexEquipment({ category: "emblem_crown" })).toHaveLength(9);
    expect(filterCodexEquipment({ category: "special" })).toHaveLength(4);
    expect(filterCodexEquipment({ category: "signature" })).toHaveLength(7);

    for (const compId of COMPONENT_IDS) {
      const options = findCraftOptionsForComponent(compId);
      expect(options).toHaveLength(COMPONENT_IDS.length);
    }

    const spatulaCrafts = findCraftOptionsForComponent("spatula").map((opt) => opt.result.id);
    expect(spatulaCrafts).toContain("tactician_crown");
    expect(spatulaCrafts).toContain("free_market_emblem");
    expect(spatulaCrafts).toContain("mihoyo_emblem");

    expect(formatStatModifierChips({ ad: 45, damageDealtPct: 0.1 })).toEqual([
      "+45 攻击力",
      "+10% 造成伤害",
    ]);
    expect(
      formatEquipmentEffectBadge({ kind: "start_shield", shieldPctMaxHp: 0.25, durationSec: 12 }),
    ).toContain("25%");
    expect(formatEquipmentEffectBadge({ kind: "thiefs_gloves" })).toContain("3 格");
  });

  it("filters all 42 roguelike items by trigger, rarity, uniqueness, soul status, and keeps growth descriptions up to date", () => {
    expect(ROGUE_ITEM_DEFINITIONS).toHaveLength(42);
    expect(filterCodexItems({})).toHaveLength(42);
    expect(filterCodexItems({ soulsOnly: true })).toHaveLength(8);
    expect(filterCodexItems({ trigger: "consumable" })).toHaveLength(10);
    expect(filterCodexItems({ rarity: "legendary" }).length).toBeGreaterThanOrEqual(7);

    const uniqueItems = filterCodexItems({ unique: "unique" });
    const stackableItems = filterCodexItems({ unique: "stackable" });
    expect(uniqueItems.length).toBeGreaterThan(15);
    expect(stackableItems.length).toBeGreaterThan(10);
    expect(uniqueItems.length + stackableItems.length).toBe(42);
    expect(uniqueItems.every((i) => i.unique)).toBe(true);
    expect(stackableItems.every((i) => !i.unique)).toBe(true);

    expect(filterCodexItems({ search: "特训营" }).map((i) => i.id)).toEqual([
      "rookie_training_camp",
    ]);
    expect(getRogueItemKindSummary(filterCodexItems({ search: "备用金" })[0])).toContain("独特");
    expect(getRogueItemKindSummary(filterCodexItems({ search: "耳机" })[0])).toContain("可叠加");
    for (const meta of Object.values(GROWTH_KIND_META)) {
      expect(meta.detail).not.toContain("萌新特训营");
    }
  });
});
