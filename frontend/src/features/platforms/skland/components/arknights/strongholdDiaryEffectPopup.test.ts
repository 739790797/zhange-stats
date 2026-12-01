/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  StrongholdDiaryEffectHistory,
  StrongholdDiaryEffectVersion,
} from "@/features/platforms/skland/api/strongholdApi";
import { StrongholdDiaryEffectPopup } from "./StrongholdDiaryEffectPopup";

const older: StrongholdDiaryEffectVersion = {
  version_id: "V3_1",
  resource_revision: { day: "2026-11-30", observed: false },
  revision_at: "2026-11-30T08:00:00+08:00",
  name: "示例盟约",
  description: "效果说明",
  partial: false,
  operators: [{ id: "first", char_id: "char_first", name: "甲干员" }],
};
const current: StrongholdDiaryEffectVersion = {
  ...older,
  resource_revision: { day: "2026-11-30", observed: true },
  revision_at: "2026-11-30T12:05:00+08:00",
  operators: [{ id: "second", char_id: "char_second", name: "乙干员" }],
  added_operators: [{ id: "second", char_id: "char_second", name: "乙干员" }],
  removed_operators: older.operators ?? [],
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function openEffect(effect_history: StrongholdDiaryEffectHistory) {
  act(() =>
    root.render(
      createElement(
        StrongholdDiaryEffectPopup,
        {
          className: "fixture",
          label: "示例盟约",
          kind: "bond",
          effect: { effect_history, description: "最近的战报描述" },
          fallbackName: "示例盟约",
          fallbackVersion: "V3_1",
          totals: "12 局激活",
        },
        "示例盟约",
      ),
    ),
  );
  const event = new MouseEvent("pointerover", { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => host.querySelector("button")!.dispatchEvent(event));
  return document.querySelector('[role="tooltip"]')!;
}

it("labels same-day effect cards and shows the roster changes and the range total", () => {
  const popup = openEffect({
    versions: [current, older],
    older_count: 2,
    reference: false,
    has_gap: false,
  });
  const cards = [...popup.querySelectorAll('section[aria-label^="版本"]')];
  expect(cards.map((card) => card.ariaLabel)).toEqual([
    "版本 收录于 2026年11月30日 12:05",
    "版本 2026年11月30日 08:00",
  ]);
  expect(cards[0].textContent).toContain("加入 乙干员");
  expect(cards[0].textContent).toContain("移出 甲干员");
  expect(popup.textContent).toContain("… 另有 2 个较早版本");
  expect(popup.textContent?.match(/12 局激活/g)).toHaveLength(1);
});

it("marks a catalog gap without presenting a battle fallback as a verified revision", () => {
  const popup = openEffect({ versions: [], older_count: 0, reference: false, has_gap: true });
  expect(popup.textContent).toContain("该范围内暂无可确认的版本资料");
  expect(popup.textContent).toContain("V3_1");
  expect(popup.textContent).not.toContain("最近的战报描述");
});
