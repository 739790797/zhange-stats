import type {
  StrongholdChangelogBondRosterMember,
  StrongholdChangelogChange,
  StrongholdChangelogDetail,
  StrongholdChangelogEntry,
  StrongholdChangelogOperator,
  StrongholdChangelogOperatorPhase,
  StrongholdChangelogSections,
} from "@/features/platforms/skland/api/strongholdApi";

const categories = [
  ["strategy", "策略"],
  ["bond", "盟约"],
  ["item", "道具"],
  ["operator", "干员"],
  ["other", "其他"],
] as const;

export const changeKindLabels = { added: "新增", removed: "移除", modified: "调整" };
const changeKinds = ["added", "modified", "removed"] as const;
export const phaseLabels = { normal: "普通", elite: "精锐", both: "普通 / 精锐" };

export type ChangelogCategory = (typeof categories)[number][0];
export type ChangelogCard = NonNullable<StrongholdChangelogSections[ChangelogCategory]>[number];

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
  return changes.flatMap((change): StrongholdChangelogSections["bond"] => {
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
        description: change.description,
        fields,
      },
    ];
  });
}

function sortCards(cards: ChangelogCard[]) {
  return [...cards].sort((left, right) => left.name.localeCompare(right.name, "zh-CN"));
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

function changeKindGroups(category: ChangelogCategory, cards: ChangelogCard[]) {
  return changeKinds.flatMap((kind) => {
    const matching = cards.filter((card) => card.kind === kind);
    if (!matching.length) return [];
    const id = `${category}-${kind}`;
    const operators = matching.filter(
      (card): card is StrongholdChangelogOperator => "shop_level" in card,
    );
    const lists: {
      id: string;
      heading: string | null;
      shopLevel: number | null;
      cards: ChangelogCard[];
    }[] =
      category === "operator"
        ? groupByShopLevel(operators).map(([level, rows]) => ({
            id: `${id}-level-${level}`,
            heading: "级商店",
            shopLevel: level,
            cards: sortCards(rows),
          }))
        : [{ id, heading: null, shopLevel: null, cards: sortCards(matching) }];
    return [{ id, label: changeKindLabels[kind], lists }];
  });
}

export function groupBondRoster(members: StrongholdChangelogBondRosterMember[]) {
  return groupByShopLevel(members).map(([level, rows]) => ({
    level,
    members: rows.sort((left, right) => {
      const leftMoved = hasBondRosterLevelChange(left);
      const rightMoved = hasBondRosterLevelChange(right);
      return Number(leftMoved) - Number(rightMoved) || left.name.localeCompare(right.name, "zh-CN");
    }),
  }));
}

export function hasBondRosterLevelChange(member: StrongholdChangelogBondRosterMember) {
  return member.previous_shop_level != null && member.previous_shop_level !== member.shop_level;
}

type OperatorPhase = StrongholdChangelogOperatorPhase["phase"];
type OperatorBond = StrongholdChangelogOperatorPhase["bonds"][number];

export function groupOperatorBonds(phases: StrongholdChangelogOperatorPhase[]) {
  const byBondAndChange = new Map<string, { bond: OperatorBond; phase: OperatorPhase }>();
  for (const { phase, bonds } of phases) {
    for (const bond of bonds) {
      const key = `${bond.id}:${bond.kind}`;
      const previous = byBondAndChange.get(key);
      byBondAndChange.set(key, {
        bond,
        phase: previous && previous.phase !== phase ? "both" : phase,
      });
    }
  }
  return [...byBondAndChange.values()];
}

type DetailValue = StrongholdChangelogDetail["after"];

export function formatChangelogValue(value: DetailValue): string {
  if (value === null) return "无";
  if (Array.isArray(value)) return value.length ? value.join("、") : "无";
  if (typeof value === "boolean") return value ? "是" : "否";
  return String(value);
}

export function operatorFieldRows(
  current: Record<string, DetailValue> | null | undefined,
  fields: StrongholdChangelogDetail[] | undefined,
  kind: ChangelogCard["kind"],
) {
  const rows = new Map<string, { value: DetailValue; previous?: DetailValue }>();
  for (const [label, value] of Object.entries(current ?? {})) rows.set(label, { value });
  for (const { label, before, after } of fields ?? []) {
    rows.set(label, { value: after, previous: kind === "modified" ? before : undefined });
  }
  return [...rows].map(([label, row]) => ({ label, ...row }));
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
      kinds: changeKindGroups(category, cards),
    };
  });
}
