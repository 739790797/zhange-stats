/** 名单按成员集合比较，穿梭框展示顺序不构成编辑。 */
export function authorSaveAction(
  saved: string[] | undefined,
  draft: string[] | null,
  ready: boolean,
): "save" | "clear" | null {
  if (!ready || !saved || !draft) return null;
  const previous = new Set(saved);
  if (draft.length === previous.size && draft.every((id) => previous.has(id))) return null;
  return draft.length ? "save" : "clear";
}
