import type { UnitSkillSpec, UnitStar } from "@/features/autochess/engine/types";

export type StarTriple = readonly [number, number, number];

export type SkillTextPart =
  | { kind: "text"; text: string }
  | { kind: "scaled"; values: readonly string[] };

function starIndex(star: UnitStar): 0 | 1 | 2 {
  if (star === 3) return 2;
  if (star === 2) return 1;
  return 0;
}

function formatRatioPct(value: number): string {
  return `${Math.round(value * 100)}%`;
}

function formatNumberTrimmed(value: number): string {
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
}

/**
 * Resolves a unit's effective skill scalars (`ratio`, `flat`, `durationSec`) for a specific star tier
 * while preserving the multi-star arrays and template for UI rendering.
 */
export function resolveSkillSpecForStar(skill: UnitSkillSpec, star: UnitStar): UnitSkillSpec {
  const idx = starIndex(star);
  return {
    ...skill,
    ratio: skill.ratioByStar ? skill.ratioByStar[idx] : skill.ratio,
    flat: skill.flatByStar ? skill.flatByStar[idx] : skill.flat,
    durationSec: skill.durationByStar ? skill.durationByStar[idx] : skill.durationSec,
  };
}

function resolveTokenValues(
  token: string,
  skill: Pick<
    UnitSkillSpec,
    "ratio" | "ratioByStar" | "flat" | "flatByStar" | "durationSec" | "durationByStar"
  >,
): readonly string[] | null {
  if (token === "ratioPct") {
    if (skill.ratioByStar) return skill.ratioByStar.map(formatRatioPct);
    if (skill.ratio !== undefined) return [formatRatioPct(skill.ratio)];
    return null;
  }
  if (token === "flat") {
    if (skill.flatByStar) return skill.flatByStar.map(formatNumberTrimmed);
    if (skill.flat !== undefined) return [formatNumberTrimmed(skill.flat)];
    return null;
  }
  if (token === "duration") {
    if (skill.durationByStar) return skill.durationByStar.map(formatNumberTrimmed);
    if (skill.durationSec !== undefined) return [formatNumberTrimmed(skill.durationSec)];
    return null;
  }
  return null;
}

const TEMPLATE_TOKEN_RE = /\{\{(ratioPct|flat|duration)\}\}/g;

export function buildSkillTextParts(skill: UnitSkillSpec): SkillTextPart[] {
  if (!skill.summaryTemplate) {
    return [{ kind: "text", text: skill.summary }];
  }
  const template = skill.summaryTemplate;
  const parts: SkillTextPart[] = [];
  let cursor = 0;

  for (const match of template.matchAll(TEMPLATE_TOKEN_RE)) {
    const idx = match.index ?? 0;
    if (idx > cursor) {
      parts.push({ kind: "text", text: template.slice(cursor, idx) });
    }
    const token = match[1];
    const values = resolveTokenValues(token, skill);
    if (values && values.length > 0) {
      parts.push({ kind: "scaled", values });
    } else {
      parts.push({ kind: "text", text: match[0] });
    }
    cursor = idx + match[0].length;
  }
  if (cursor < template.length) {
    parts.push({ kind: "text", text: template.slice(cursor) });
  }
  return parts.length > 0 ? parts : [{ kind: "text", text: skill.summary }];
}

export function formatExpandedSkillSummary(skill: Omit<UnitSkillSpec, "summary">): string {
  const parts = buildSkillTextParts({ ...skill, summary: "" });
  return parts.map((p) => (p.kind === "text" ? p.text : p.values.join("/"))).join("");
}

export interface DefineUnitSkillInput extends Omit<UnitSkillSpec, "summary"> {
  summaryTemplate: string;
}

export function defineUnitSkill(spec: DefineUnitSkillInput): UnitSkillSpec {
  const ratio = spec.ratioByStar ? spec.ratioByStar[0] : spec.ratio;
  const flat = spec.flatByStar ? spec.flatByStar[0] : spec.flat;
  const durationSec = spec.durationByStar ? spec.durationByStar[0] : spec.durationSec;
  const normalized: Omit<UnitSkillSpec, "summary"> = {
    ...spec,
    ratio,
    flat,
    durationSec,
  };
  return {
    ...normalized,
    summary: formatExpandedSkillSummary(normalized),
  };
}

export const DEFAULT_FALLBACK_SKILL: UnitSkillSpec = defineUnitSkill({
  kind: "attack_mode",
  name: "攻击模式",
  summaryTemplate: "进入 5 秒攻击模式，攻击力与法术强度提高 {{ratioPct}}。",
  ratioByStar: [0.3, 0.38, 0.48],
  durationSec: 5,
});

export const MECHA_TURRET_SKILL: UnitSkillSpec = defineUnitSkill({
  kind: "rapid_volley",
  name: "炮台齐射",
  summaryTemplate: "发射高频追踪激光弹幕，造成 {{ratioPct}} 攻击力的物理伤害。",
  ratioByStar: [1.85, 2.4, 3.1],
});
