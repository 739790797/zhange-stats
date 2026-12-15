import type { ResolvedUnitAnim, UnitAnimClipName } from "@/features/autochess/engine/assetLoader";
import type { AutochessVfxId, UnitSkillKind } from "@/features/autochess/engine/types";

export interface ClipDisplayMeta {
  label: string;
  vfxId?: AutochessVfxId;
}

const ARCHETYPE_BADGE_LABELS: Record<string, string> = {
  melee: "近战",
  shield: "举盾坦克",
  ranged: "远程射击",
  rapid_volley: "霰弹连射",
  mage: "施法奥爆",
  assassin: "影袭刺客",
  healer: "治疗辅助",
  hover_drone: "悬停无人机",
  turret: "重装炮台",
};

export function resolveUnitAnimBadgeLabel(anim: ResolvedUnitAnim): string | undefined {
  if (anim.anchorMode === "hover" && anim.archetype === "healer") {
    return "悬停治疗";
  }
  if (anim.anchorMode === "hover" && anim.archetype === "assassin") {
    return "悬停刺客";
  }
  return ARCHETYPE_BADGE_LABELS[anim.archetype ?? "melee"];
}

export function resolvePreviewClipMeta(
  anim: ResolvedUnitAnim,
  skillKind?: UnitSkillKind,
): Record<UnitAnimClipName, ClipDisplayMeta> {
  const arch = anim.archetype ?? "melee";
  const isRangedShooter =
    arch === "ranged" || arch === "rapid_volley" || arch === "hover_drone" || arch === "turret";
  const isMage = arch === "mage" || arch === "healer";
  const isShieldArch = arch === "shield";
  const isShieldCast = isShieldArch || skillKind === "fortify_shield";

  const moveLabel =
    anim.anchorMode === "hover"
      ? "悬停推进"
      : arch === "assassin"
        ? "疾影"
        : isShieldArch
          ? "顶盾推进"
          : isMage
            ? "走位"
            : "冲刺";

  const attackMeta: ClipDisplayMeta = isRangedShooter
    ? {
        label: arch === "hover_drone" ? "机枪扫射" : arch === "turret" ? "机炮连射" : "射击",
        vfxId: "vfx_proj_bullet",
      }
    : isMage
      ? { label: "法球", vfxId: "vfx_proj_arcane" }
      : isShieldArch
        ? { label: "盾卫重击", vfxId: "vfx_atk_slash" }
        : { label: "挥砍", vfxId: "vfx_atk_slash" };

  let castVfx: AutochessVfxId = "vfx_slash_red";
  if (isShieldCast) {
    castVfx = "vfx_fortify_shield";
  } else if (skillKind === "team_barrier" || skillKind === "team_heal_barrier") {
    castVfx = "vfx_team_barrier";
  } else if (skillKind === "arcane_blast" || arch === "mage") {
    castVfx = "vfx_arcane_blast";
  } else if (skillKind === "ally_heal" || arch === "healer") {
    castVfx = "vfx_ally_heal";
  } else if (skillKind === "rapid_volley" || skillKind === "snipe_shot" || isRangedShooter) {
    castVfx = "vfx_snipe_shot";
  } else if (skillKind === "blink_strike" || skillKind === "shadow_strike" || arch === "assassin") {
    castVfx = "vfx_shadow_strike";
  }

  return {
    idle: { label: "待机" },
    move: { label: moveLabel },
    attack: attackMeta,
    cast: { label: "技能", vfxId: castVfx },
    hit: { label: "受击" },
    death: { label: "阵亡" },
  };
}
