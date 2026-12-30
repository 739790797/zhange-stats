import type { ArticleComment } from "@/features/articles/api/articlesApi";

/** Keep the API's chronological order within each level, independent of parent arrival order. */
export function commentThreads(items: readonly ArticleComment[]) {
  const roots: ArticleComment[] = [];
  const replies = new Map<number, ArticleComment[]>();
  for (const item of items) {
    if (item.parent_id == null) {
      roots.push(item);
    } else {
      const bucket = replies.get(item.parent_id);
      if (bucket) bucket.push(item);
      else replies.set(item.parent_id, [item]);
    }
  }
  return roots.flatMap((root) => [root, ...(replies.get(root.id) ?? [])]);
}
