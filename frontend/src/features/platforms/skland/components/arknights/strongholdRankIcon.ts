const ranks = import.meta.glob<string>("../../assets/stronghold/outer_img_chess_level_*.png", {
  eager: true,
  import: "default",
  query: "?url",
});

export function strongholdRankIcon(level: number | null | undefined) {
  return level == null
    ? undefined
    : ranks[`../../assets/stronghold/outer_img_chess_level_${level}.png`];
}
