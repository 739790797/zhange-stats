import { describe, expect, it } from "vitest";
import type {
  StrongholdChangelogBondRosterMember,
  StrongholdChangelogCard,
  StrongholdChangelogEntry,
  StrongholdChangelogOperatorPhase,
  StrongholdChangelogSections,
} from "@/features/platforms/skland/api/strongholdApi";
import {
  groupBondRoster,
  groupChangelogEntry,
  groupOperatorBonds,
  hasBondRosterLevelChange,
  operatorFieldRows,
} from "./strongholdChangelogModel";

function card(item_id: string, kind: StrongholdChangelogCard["kind"]): StrongholdChangelogCard {
  return { kind, item_id, name: item_id };
}

function entry(sections: Partial<StrongholdChangelogSections>): StrongholdChangelogEntry {
  return {
    id: "season:v2:semantic:0",
    version_id: "v2",
    version_label: "规程",
    effective_at: null,
    collected_at: null,
    changes: [],
    sections: { strategy: [], bond: [], item: [], operator: [], other: [], ...sections },
  };
}

describe("groupChangelogEntry", () => {
  it("keeps all five section anchors and orders added, changed and removed cards", () => {
    const groups = groupChangelogEntry(
      entry({
        item: [card("改", "modified"), card("移", "removed"), card("增", "added")],
      }),
    );
    expect(groups.map(({ label, count }) => [label, count])).toEqual([
      ["策略", 0],
      ["盟约", 0],
      ["道具", 3],
      ["干员", 0],
      ["其他", 0],
    ]);
    expect(
      groups[2].kinds.map(({ id, label, lists }) => [id, label, lists[0].cards[0].name]),
    ).toEqual([
      ["item-added", "新增", "增"],
      ["item-modified", "调整", "改"],
      ["item-removed", "移除", "移"],
    ]);
  });

  it("groups substitute changes in the other section without shop-level batches", () => {
    const groups = groupChangelogEntry(
      entry({
        other: [
          {
            ...card("替补配置:真理", "modified"),
            fields: [{ label: "替补预设技能", before: "旧技能", after: "新技能" }],
          },
        ],
      }),
    );
    const other = groups[4];
    expect(other.label).toBe("其他");
    expect(
      other.kinds.map(({ label, lists }) => [label, lists[0].heading, lists[0].cards[0].name]),
    ).toEqual([["调整", null, "替补配置:真理"]]);
  });

  it("orders operator cards by status then by shop level and assigns stable heading anchors", () => {
    const operator = (level: number, kind: StrongholdChangelogCard["kind"]) => ({
      ...card(`${level}-${kind}`, kind),
      shop_level: level,
      char_id: `char_${level}_${kind}`,
      phases: [],
    });
    const groups = groupChangelogEntry(
      entry({
        operator: [
          operator(6, "added"),
          operator(2, "modified"),
          operator(2, "removed"),
          operator(2, "added"),
        ],
      }),
    );
    const { kinds } = groups[3];
    expect(kinds.map(({ id, label }) => [id, label])).toEqual([
      ["operator-added", "新增"],
      ["operator-modified", "调整"],
      ["operator-removed", "移除"],
    ]);
    const lists = kinds.flatMap((group) => group.lists);
    expect(lists.map(({ id, heading, shopLevel }) => [id, heading, shopLevel])).toEqual([
      ["operator-added-level-2", "级商店", 2],
      ["operator-added-level-6", "级商店", 6],
      ["operator-modified-level-2", "级商店", 2],
      ["operator-removed-level-2", "级商店", 2],
    ]);
    expect(lists.flatMap(({ cards }) => cards.map(({ kind }) => kind))).toEqual([
      "added",
      "added",
      "modified",
      "removed",
    ]);
  });

  it("shows verifiable legacy changes and suppresses legacy slot, trait and membership diffs", () => {
    const value: StrongholdChangelogEntry = {
      ...entry({}),
      sections: null,
      changes: [
        {
          ...card("策略甲", "modified"),
          category: "strategy",
          fields: [{ field: "initial_hp", before: 20, after: 21 }],
        },
        {
          ...card("奥术", "modified"),
          category: "bond",
          fields: [{ field: "members", before: ["甲"], after: ["乙"] }],
        },
        {
          ...card("铸铁", "modified"),
          category: "operator",
          fields: [{ field: "character", before: "真理", after: "铸铁" }],
        },
        { ...card("作战能力", "removed"), category: "trait", fields: [] },
      ],
    };
    const [strategy, bond, item, operator, other] = groupChangelogEntry(value);
    expect(strategy.kinds[0].lists[0].cards[0].fields).toEqual([
      { label: "初始生命值", before: 20, after: 21 },
    ]);
    expect(
      [bond, item, operator, other].map((group) => [group.historicalGap, group.count]),
    ).toEqual([
      [true, 0],
      [true, 0],
      [true, 0],
      [true, 0],
    ]);
  });
});

describe("groupBondRoster", () => {
  it("keeps unchanged and removed operators in one row per shop level", () => {
    const roster: StrongholdChangelogBondRosterMember[] = [
      { operator_id: "c", char_id: "c", name: "瑰盐", phase: "both", shop_level: 4 },
      {
        operator_id: "a",
        char_id: "a",
        name: "真理",
        phase: "both",
        shop_level: 2,
        added_phase: "both",
      },
      {
        operator_id: "b",
        char_id: "b",
        name: "铸铁",
        phase: "both",
        shop_level: 2,
        removed_phase: "both",
      },
      {
        operator_id: "d",
        char_id: "d",
        name: "泥岩",
        phase: "both",
        shop_level: 2,
        previous_shop_level: 1,
      },
    ];
    const rows = groupBondRoster(roster);
    expect(rows.map(({ level }) => level)).toEqual([2, 4]);
    expect(rows[0].members).toEqual([roster[1], roster[2], roster[3]]);
    expect(rows[1].members).toEqual([roster[0]]);
    expect(hasBondRosterLevelChange(rows[0].members[2])).toBe(true);
  });
});

describe("groupOperatorBonds", () => {
  function phase(
    phase: StrongholdChangelogOperatorPhase["phase"],
    bonds: StrongholdChangelogOperatorPhase["bonds"],
  ): StrongholdChangelogOperatorPhase {
    return { phase, bonds, fields: [], traits_before: [], traits_after: [], traits_changed: false };
  }

  it("merges matching names and change markers regardless of order", () => {
    const bonds = [
      { id: "arcane", name: "奥术", kind: "retained" },
      { id: "quick", name: "迅捷", kind: "added" },
    ] as const;
    const shared = bonds.map((bond) => ({ bond, phase: "both" }));
    expect(
      groupOperatorBonds([phase("normal", [...bonds]), phase("elite", [...bonds].reverse())]),
    ).toEqual(shared);
    expect(groupOperatorBonds([phase("both", [...bonds])])).toEqual(shared);
  });

  it("keeps phase-specific changes even when the bond IDs match", () => {
    const bond = { id: "quick", name: "迅捷" };
    expect(
      groupOperatorBonds([
        phase("normal", [{ ...bond, kind: "retained" }]),
        phase("elite", [{ ...bond, kind: "added" }]),
      ]),
    ).toEqual([
      { bond: { ...bond, kind: "retained" }, phase: "normal" },
      { bond: { ...bond, kind: "added" }, phase: "elite" },
    ]);
  });
});

describe("operatorFieldRows", () => {
  it("keeps unchanged fields, shows previous values only for changes, and retains removed fields", () => {
    const rows = operatorFieldRows(
      { 干员等级: 60, 技能等级: 7, 模组等级: 0 },
      [
        { label: "技能等级", before: 5, after: 7 },
        { label: "预设模组", before: "原模组", after: null },
      ],
      "modified",
    );
    expect(rows).toEqual([
      { label: "干员等级", value: 60 },
      { label: "技能等级", value: 7, previous: 5 },
      { label: "模组等级", value: 0 },
      { label: "预设模组", value: null, previous: "原模组" },
    ]);
  });

  it("shows the current value for new profiles and for old logs with only changes", () => {
    const fields = [{ label: "干员等级", before: null, after: 60 }];
    expect(operatorFieldRows({ 干员等级: 60 }, fields, "added")).toEqual([
      { label: "干员等级", value: 60 },
    ]);
    expect(operatorFieldRows(null, fields, "modified")).toEqual([
      { label: "干员等级", value: 60, previous: null },
    ]);
  });
});
