import type { DamageType } from "../engine/types";
import { damageInfo, statInfo, type StatId } from "./statInfo";

export type RichStatGlyphId = StatId | DamageType;

interface StatTermSpec {
  readonly term: string;
  readonly glyph: RichStatGlyphId;
  readonly color: string;
}

/** Canonical full Chinese stat & damage terms (sorted longest-first for greedy tokenization). */
const STAT_TERM_SPECS: readonly StatTermSpec[] = [
  { term: "治疗与护盾强度", glyph: "healShieldPower", color: statInfo.healShieldPower[1] },
  { term: "固定护甲穿透", glyph: "armorPenFlat", color: statInfo.armorPenFlat[1] },
  { term: "固定法术穿透", glyph: "magicPenFlat", color: statInfo.magicPenFlat[1] },
  { term: "最大生命值", glyph: "maxHp", color: statInfo.maxHp[1] },
  { term: "初始法力值", glyph: "startMana", color: statInfo.startMana[1] },
  { term: "最大法力值", glyph: "maxMana", color: statInfo.maxMana[1] },
  { term: "魔法抗性", glyph: "mr", color: statInfo.mr[1] },
  { term: "护甲穿透", glyph: "armorPenPct", color: statInfo.armorPenPct[1] },
  { term: "法术穿透", glyph: "magicPenPct", color: statInfo.magicPenPct[1] },
  { term: "法术强度", glyph: "ap", color: statInfo.ap[1] },
  { term: "攻击速度", glyph: "attackSpeed", color: statInfo.attackSpeed[1] },
  { term: "攻击范围", glyph: "range", color: statInfo.range[1] },
  { term: "移动速度", glyph: "moveSpeed", color: statInfo.moveSpeed[1] },
  { term: "暴击伤害", glyph: "critDamage", color: statInfo.critDamage[1] },
  { term: "生命偷取", glyph: "lifesteal", color: statInfo.lifesteal[1] },
  { term: "全能吸血", glyph: "omnivamp", color: statInfo.omnivamp[1] },
  { term: "攻击回蓝", glyph: "manaPerAttack", color: statInfo.manaPerAttack[1] },
  { term: "受击回蓝", glyph: "manaOnHit", color: statInfo.manaOnHit[1] },
  { term: "造成伤害", glyph: "damageDealtPct", color: statInfo.damageDealtPct[1] },
  { term: "受到伤害", glyph: "damageTakenPct", color: statInfo.damageTakenPct[1] },
  { term: "物理伤害", glyph: "physical", color: damageInfo.physical[1] },
  { term: "魔法伤害", glyph: "magic", color: damageInfo.magic[1] },
  { term: "真实伤害", glyph: "true", color: damageInfo.true[1] },
  { term: "生命值", glyph: "maxHp", color: statInfo.maxHp[1] },
  { term: "法力值", glyph: "maxMana", color: statInfo.maxMana[1] },
  { term: "护盾值", glyph: "shield", color: statInfo.shield[1] },
  { term: "攻击力", glyph: "ad", color: statInfo.ad[1] },
  { term: "暴击率", glyph: "critChance", color: statInfo.critChance[1] },
  { term: "护甲", glyph: "armor", color: statInfo.armor[1] },
  { term: "韧性", glyph: "tenacity", color: statInfo.tenacity[1] },
] as const;

const STAT_SPEC_MAP: ReadonlyMap<string, StatTermSpec> = new Map(
  STAT_TERM_SPECS.map((spec) => [spec.term, spec]),
);

const STAT_TERM_RE = new RegExp(STAT_TERM_SPECS.map((spec) => spec.term).join("|"), "g");

/** Proper nouns / compound terms that must stay plain text and never get partially tokenized. */
const PROTECTED_PHRASES = [
  "生命健康指数",
  "破产清算债券",
  "钢铁烈阳护盾",
  "飓风破甲弩",
  "治疗无人机",
  "治疗蜂窝",
  "生命保险",
  "保险撤离",
] as const;

/**
 * Matches an immediately preceding signed/percentage/range/multiplier numeric value
 * (e.g. `50% `, `+45 `, `-8% `, `±1.0% `, `250 - 420 `, `1.8× `, `24 点 `) without
 * capturing binary operators (`A + 0.85 B`), duration units (`6 秒`), or identifiers (`Lv.6`).
 */
const NUMERIC_PREFIX_RE =
  /(?<![A-Za-z0-9._-])((?:[±+-](?=\d))?\d+(?:\.\d+)?%?(?:\s*(?:[-~～/])\s*(?:[±+-](?=\d))?\d+(?:\.\d+)?%?)*\s*(?:[%倍×x点]\s*)*)$/;

export type RichStatToken =
  | { kind: "text"; text: string }
  | {
      kind: "stat";
      prefix: string;
      term: string;
      glyph: RichStatGlyphId;
      color: string;
    };

function findProtectedSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  for (const phrase of PROTECTED_PHRASES) {
    let from = 0;
    while (from < text.length) {
      const idx = text.indexOf(phrase, from);
      if (idx === -1) break;
      spans.push([idx, idx + phrase.length]);
      from = idx + phrase.length;
    }
  }
  return spans;
}

export function tokenizeRichStatText(text: string): RichStatToken[] {
  if (!text) return [];
  const protectedSpans = findProtectedSpans(text);
  const tokens: RichStatToken[] = [];
  let cursor = 0;

  STAT_TERM_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = STAT_TERM_RE.exec(text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (protectedSpans.some(([ps, pe]) => start < pe && end > ps)) {
      continue;
    }

    const spec = STAT_SPEC_MAP.get(match[0]);
    if (!spec) continue;

    const between = text.slice(cursor, start);
    const numMatch = between.match(NUMERIC_PREFIX_RE);
    const rawPrefix = numMatch?.[1] ?? "";
    const leadEnd = start - rawPrefix.length;

    if (leadEnd > cursor) {
      tokens.push({ kind: "text", text: text.slice(cursor, leadEnd) });
    }

    const prefix = rawPrefix.trimEnd();
    tokens.push({
      kind: "stat",
      prefix,
      term: spec.term,
      glyph: spec.glyph,
      color: spec.color,
    });
    cursor = end;
  }

  if (cursor < text.length) {
    tokens.push({ kind: "text", text: text.slice(cursor) });
  }
  return tokens;
}
