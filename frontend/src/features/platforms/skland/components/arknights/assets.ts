import { PROFESSION_CLASS_FILE } from "./constants";

type GameImageKind = "avatar" | "enemy" | "portrait" | "skill";
const GAME_ASSETS = "/api/skland/arknights/assets";

function assetFileSrc(kind: GameImageKind, file: string): string {
  return `${GAME_ASSETS}/${kind}/${encodeURIComponent(file)}.png`;
}

export function gameImageSrc(kind: GameImageKind, id?: string | null): string | null {
  if (!id) return null;
  const file = kind === "skill" ? `skill_icon_${id}` : id;
  return assetFileSrc(kind, file);
}

export function portraitSources(charId?: string | null, phase?: number | null): string[] {
  if (!charId) return [];
  const stages = phase === 2 ? [2, 1] : [1];
  return stages.map((stage) => assetFileSrc("portrait", `${charId}_${stage}`));
}

export function eliteIconSrc(phase: number) {
  const p = Math.max(0, Math.min(2, phase | 0));
  return `/arknights/elite_${p}.png`;
}

export function professionIconSrc(profession: string) {
  const file = Object.prototype.hasOwnProperty.call(PROFESSION_CLASS_FILE, profession)
    ? PROFESSION_CLASS_FILE[profession]
    : "class_caster.png";
  return `/arknights/${file}`;
}
