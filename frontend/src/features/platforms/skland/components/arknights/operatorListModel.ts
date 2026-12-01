import type { components } from "@/shared/api/generated/schema";

export type ReleaseOperator = components["schemas"]["ArknightsReleaseOperatorOut"];
export type OperatorProgress = components["schemas"]["ArknightsOperatorProgressOut"];
export type OperatorOwnership = components["schemas"]["ArknightsOperatorOwnershipOut"];

export const OPERATOR_PROFESSIONS = [
  ["PIONEER", "先锋"],
  ["WARRIOR", "近卫"],
  ["TANK", "重装"],
  ["SNIPER", "狙击"],
  ["CASTER", "术师"],
  ["MEDIC", "医疗"],
  ["SUPPORT", "辅助"],
  ["SPECIAL", "特种"],
] as const;

export const OPERATOR_POSITIONS = [
  ["MELEE", "近战位"],
  ["RANGED", "远程位"],
] as const;

type Position = (typeof OPERATOR_POSITIONS)[number][0];
export type OperatorSort = "releasedAt" | "rarity" | "name";

export interface OperatorListFilters {
  search: string;
  professions: string[];
  rarities: number[];
  positions: Position[];
  sort: OperatorSort;
  descending: boolean;
  page: number;
  pageSize: number;
}

export const DEFAULT_OPERATOR_FILTERS: OperatorListFilters = {
  search: "",
  professions: [],
  rarities: [],
  positions: [],
  sort: "releasedAt",
  descending: true,
  page: 1,
  pageSize: 50,
};

const operatorNames = new Intl.Collator("zh-Hans-CN", { numeric: true });

function normalize(text: string) {
  return text.normalize("NFKC").toLowerCase();
}

function matches<Value>(selection: readonly Value[], value: Value | null | undefined) {
  return selection.length === 0 || (value != null && selection.includes(value));
}

export function progressFor(
  operator: ReleaseOperator,
  owned: OperatorOwnership["owned"] | undefined,
) {
  const id = operator.char_id;
  return id && owned && Object.prototype.hasOwnProperty.call(owned, id) ? owned[id] : undefined;
}

export function getOperatorPage(
  operators: readonly ReleaseOperator[],
  filters: OperatorListFilters,
) {
  const terms = normalize(filters.search).trim().split(/\s+/u).filter(Boolean);
  const direction = filters.descending ? -1 : 1;
  const rows = operators
    .filter((operator) => {
      const { reference } = operator;
      if (
        !matches(filters.professions, operator.profession) ||
        !matches(filters.rarities, operator.rarity) ||
        !matches(filters.positions, reference?.position)
      ) {
        return false;
      }
      if (terms.length === 0) return true;
      const keywords = normalize(
        [operator.name, reference?.appellation, reference?.code, operator.char_id, reference?.trait]
          .filter(Boolean)
          .join("\n"),
      );
      return terms.every((term) => keywords.includes(term));
    })
    .sort((a, b) => {
      const byName = () => operatorNames.compare(a.name, b.name);
      if (filters.sort === "name") return direction * byName();
      if (filters.sort === "rarity") {
        if (a.rarity == null || b.rarity == null) {
          return Number(a.rarity == null) - Number(b.rarity == null) || byName();
        }
        return direction * (a.rarity - b.rarity) || byName();
      }
      return direction * (Date.parse(a.released_at) - Date.parse(b.released_at)) || byName();
    });
  const total = rows.length;
  const page = Math.max(1, Math.min(filters.page, Math.ceil(total / filters.pageSize)));
  const start = (page - 1) * filters.pageSize;
  return { total, page, rows: rows.slice(start, start + filters.pageSize) };
}
