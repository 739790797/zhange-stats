import type {
  StrongholdChangelogBondRosterMember,
  StrongholdChangelogCard,
  StrongholdChangelogChange,
  StrongholdChangelogEntry,
  StrongholdChangelogOperatorPhase,
  StrongholdChangelogSections,
} from "@/features/platforms/skland/api/strongholdApi";

const categories = [
  ["strategy", "策略"],
  ["bond", "盟约"],
  ["item", "道具"],
  ["operator", "干员"],
] as const;

export const changeKindLabels = { added: "新增", removed: "移除", modified: "调整" };
const kindOrder = { added: 0, removed: 1, modified: 2 };

export type ChangelogCategory = (typeof categories)[number][0];
export type ChangelogCard = StrongholdChangelogSections[ChangelogCategory][number];

const legacyLabels = {
  name: "名称",
  description: "效果说明",
  initial_hp: "初始生命值",
  activation_rule: "激活条件",
  activation_count: "激活人数",
} as const;
const activationLabels: Record<string, string> = {
  at_least: "至少指定人数",
  at_most: "至多指定人数",
  golden: "达到指定精锐人数",
};

function legacyValue(field: string, value: StrongholdChangelogChange["fields"][number]["before"]) {
  return field === "activation_rule" && typeof value === "string"
    ? (activationLabels[value] ?? value)
    : value;
}

function safeLegacyCards(changes: StrongholdChangelogChange[], category: "strategy" | "bond") {
  return changes.flatMap((change): StrongholdChangelogCard[] => {
    if (change.category !== category) return [];
    const fields = change.fields.flatMap(({ field, before, after }) =>
      field in legacyLabels
        ? [
            {
              label: legacyLabels[field as keyof typeof legacyLabels],
              before: legacyValue(field, before),
              after: legacyValue(field, after),
            },
          ]
        : [],
    );
    if (!fields.length && change.kind === "modified") return [];
    return [
      {
        item_id: change.item_id,
        name: change.name,
        kind: change.kind,
        icon_url: change.icon_url,
        fields,
      },
    ];
  });
}

function sortCards(cards: ChangelogCard[]) {
  return [...cards].sort(
    (left, right) =>
      kindOrder[left.kind] - kindOrder[right.kind] || left.name.localeCompare(right.name, "zh-CN"),
  );
}

function groupByShopLevel<T extends { shop_level: number }>(rows: T[]) {
  const levels = new Map<number, T[]>();
  for (const row of rows) {
    const group = levels.get(row.shop_level) ?? [];
    group.push(row);
    levels.set(row.shop_level, group);
  }
  return [...levels.entries()].sort(([left], [right]) => left - right);
}

function shopLevelGroups(cards: ChangelogCard[]) {
  return groupByShopLevel(cards.filter((card) => "shop_level" in card)).map(([level, rows]) => ({
    id: `operator-level-${level}`,
    heading: `${level} 级商店`,
    cards: sortCards(rows),
  }));
}

export function groupBondRoster(members: StrongholdChangelogBondRosterMember[]) {
  return groupByShopLevel(members).map(([level, rows]) => ({
    level,
    members: rows.sort((left, right) => left.name.localeCompare(right.name, "zh-CN")),
  }));
}

export function sharedOperatorBonds(phases: StrongholdChangelogOperatorPhase[]) {
  const [first, second] = phases;
  if (phases.length === 1 && first.phase === "both") return first.bonds;
  if (phases.length !== 2 || first.bonds.length !== second.bonds.length) return null;
  const secondKinds = new Map(second.bonds.map(({ id, kind }) => [id, kind]));
  return first.bonds.every(({ id, kind }) => secondKinds.get(id) === kind) ? first.bonds : null;
}

export function groupChangelogEntry(entry: StrongholdChangelogEntry) {
  return categories.map(([category, label]) => {
    const legacy = !entry.sections;
    const cards =
      entry.sections?.[category] ??
      (category === "strategy" || category === "bond"
        ? safeLegacyCards(entry.changes, category)
        : []);
    const historicalGap = legacy && (category !== "strategy" || !cards.length);
    return {
      category,
      label,
      count: cards.length,
      historicalGap,
      lists:
        category === "operator"
          ? shopLevelGroups(cards)
          : [{ id: category, heading: null, cards: sortCards(cards) }],
    };
  });
}
