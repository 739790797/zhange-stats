import { describe, expect, it } from "vitest";
import { COMPONENT_IDS, EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import { TRAIT_DEFINITIONS } from "@/features/autochess/data/traits";
import { UNIT_DEFINITIONS, getUnitDef } from "@/features/autochess/data/units";
import {
  computeUnitPreviewStats,
  filterCodexEquipment,
  filterCodexItems,
  filterCodexTraits,
  filterCodexUnits,
  findCraftOptionsForComponent,
  formatEquipmentEffectBadge,
  formatStatModifierChips,
  getEmblemsForTrait,
  getSoulsForTrait,
  getUnitsForTrait,
  parseAutochessTab,
  parseCodexSection,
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

  it("exposes all 62 units (60 standard + 2 Agent hidden) and filters cleanly", () => {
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

  it("provides symmetric 7-component crafting recipes and filters all 48 equipment", () => {
    expect(EQUIPMENT_DEFINITIONS).toHaveLength(48);
    expect(filterCodexEquipment({})).toHaveLength(48);
    expect(filterCodexEquipment({ category: "component" })).toHaveLength(7);
    expect(filterCodexEquipment({ category: "completed" })).toHaveLength(21);
    expect(filterCodexEquipment({ category: "emblem_crown" })).toHaveLength(9);
    expect(filterCodexEquipment({ category: "special" })).toHaveLength(4);
    expect(filterCodexEquipment({ category: "signature" })).toHaveLength(7);

    for (const compId of COMPONENT_IDS) {
      const options = findCraftOptionsForComponent(compId);
      expect(options).toHaveLength(COMPONENT_IDS.length);
    }

    const spatulaCrafts = findCraftOptionsForComponent("spatula").map((opt) => opt.result.id);
    expect(spatulaCrafts).toContain("tactician_crown");
    expect(spatulaCrafts).not.toContain("free_market_emblem");
    expect(spatulaCrafts).not.toContain("mihoyo_emblem");

    expect(formatStatModifierChips({ ad: 45, damageDealtPct: 0.1 })).toEqual([
      "+45 攻击力",
      "+10% 造成伤害",
    ]);
    expect(
      formatEquipmentEffectBadge({ kind: "start_shield", shieldPctMaxHp: 0.25, durationSec: 12 }),
    ).toContain("25%");
  });

  it("filters all 34 roguelike items by trigger, rarity, soul status, and search", () => {
    expect(ROGUE_ITEM_DEFINITIONS).toHaveLength(34);
    expect(filterCodexItems({})).toHaveLength(34);
    expect(filterCodexItems({ soulsOnly: true })).toHaveLength(8);
    expect(filterCodexItems({ trigger: "consumable" })).toHaveLength(8);
    expect(filterCodexItems({ rarity: "legendary" }).length).toBeGreaterThanOrEqual(6);
    expect(filterCodexItems({ search: "特训营" }).map((i) => i.id)).toEqual([
      "rookie_training_camp",
    ]);
  });
});
