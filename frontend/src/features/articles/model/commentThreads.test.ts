import { expect, it } from "vitest";
import { commentThreads } from "./commentThreads";

it("keeps root and reply order even when replies arrive before their parents", () => {
  const row = (id: number, parent_id: number | null = null) => ({
    id,
    parent_id,
    body: "body",
    author: { display_name: "甲" },
    created_at: "2026-12-01",
  });
  const comments = [row(5, 2), row(1), row(3, 1), row(2), row(4, 2), row(6, 99)];
  expect(commentThreads(comments).map((c) => c.id)).toEqual([1, 3, 2, 5, 4]);
});
