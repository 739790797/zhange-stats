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
  sharedOperatorBonds,
} from "./strongholdChangelogModel";

function card(item_id: string, kind: StrongholdChangelogCard["kind"]): StrongholdChangelogCard {
  return { kind, item_id, name: item_id };
}

function entry(sections: Partial<StrongholdChangelogSections>): StrongholdChangelogEntry {
  return {
    id: "season:v2:semantic:0",
    version_id: "v2",
    version_label: "规程",
    collected_at: null,
    changes: [],
    sections: { strategy: [], bond: [], item: [], operator: [], ...sections },
  };
}

describe("groupChangelogEntry", () => {
  it("keeps all four section anchors and orders added, removed and changed cards", () => {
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
    ]);
    expect(groups[2].lists[0].cards.map(({ name }) => name)).toEqual(["增", "移", "改"]);
  });

  it("orders operator cards by shop level then by status and assigns stable heading anchors", () => {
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
    const { lists } = groups[3];
    expect(lists.map(({ id, heading }) => [id, heading])).toEqual([
      ["operator-level-2", "2 级商店"],
      ["operator-level-6", "6 级商店"],
    ]);
    expect(lists[0].cards.map(({ kind }) => kind)).toEqual(["added", "removed", "modified"]);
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
    const [strategy, bond, item, operator] = groupChangelogEntry(value);
    expect(strategy.lists[0].cards[0].fields).toEqual([
      { label: "初始生命值", before: 20, after: 21 },
    ]);
    expect([bond, item, operator].map((group) => [group.historicalGap, group.count])).toEqual([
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
    ];
    const rows = groupBondRoster(roster);
    expect(rows.map(({ level }) => level)).toEqual([2, 4]);
    expect(rows[0].members).toEqual([roster[1], roster[2]]);
    expect(rows[1].members).toEqual([roster[0]]);
  });
});

describe("sharedOperatorBonds", () => {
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
    expect(
      sharedOperatorBonds([phase("normal", [...bonds]), phase("elite", [...bonds].reverse())]),
    ).toEqual(bonds);
    expect(sharedOperatorBonds([phase("both", [...bonds])])).toEqual(bonds);
  });

  it("keeps phase-specific changes even when the bond IDs match", () => {
    const bond = { id: "quick", name: "迅捷" };
    expect(
      sharedOperatorBonds([
        phase("normal", [{ ...bond, kind: "retained" }]),
        phase("elite", [{ ...bond, kind: "added" }]),
      ]),
    ).toBeNull();
  });
});
