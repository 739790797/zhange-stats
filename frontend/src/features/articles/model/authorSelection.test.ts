import { describe, expect, it } from "vitest";
import { authorSaveAction } from "./authorSelection";

describe("酒馆作者名单保存", () => {
  it("未加载、请求失败或刷新期间不允许提交", () => {
    expect(authorSaveAction(undefined, [], true)).toBeNull();
    expect(authorSaveAction(["1"], [], false)).toBeNull();
    expect(authorSaveAction(["1"], ["2"], false)).toBeNull();
  });

  it("未编辑、空名单和仅顺序不同都不保存", () => {
    expect(authorSaveAction(["1"], null, true)).toBeNull();
    expect(authorSaveAction([], [], true)).toBeNull();
    expect(authorSaveAction(["1", "2"], ["2", "1"], true)).toBeNull();
  });

  it("首次添加和替换可直接保存，移除最后一位须确认", () => {
    expect(authorSaveAction([], ["1"], true)).toBe("save");
    expect(authorSaveAction(["1"], ["2"], true)).toBe("save");
    expect(authorSaveAction(["1"], [], true)).toBe("clear");
  });
});
