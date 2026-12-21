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

it("labels same-day effect cards with bottom versions, avatar chips, and no range totals", () => {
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
  expect(cards[0].lastElementChild?.textContent).toContain("2026年11月30日 12:05");
  expect(
    cards[0].querySelector('img[src="/api/skland/arknights/assets/avatar/char_second.png"]'),
  ).not.toBeNull();
  expect(cards[0].querySelector('[data-change="added"]')?.textContent).toContain("乙干员");
  expect(cards[0].querySelector('[data-change="removed"]')?.textContent).toContain("甲干员");
  expect(popup.textContent).toContain("… 另有 2 个较早版本");
  expect(popup.textContent).not.toContain("检索范围合计");
});

it("marks a catalog gap without presenting a battle fallback as a verified revision", () => {
  const popup = openEffect({ versions: [], older_count: 0, reference: false, has_gap: true });
  expect(popup.textContent).toContain("该范围内暂无可确认的版本资料");
  expect(popup.textContent).toContain("V3_1");
  expect(popup.textContent).not.toContain("最近的战报描述");
});

it("renders multiple version badges at the bottom of a single merged effect card", () => {
  const merged: StrongholdDiaryEffectVersion = {
    ...older,
    version_id: "V3_2",
    resource_revision: { day: "2026-12-02", observed: false },
    revision_at: "2026-12-02T12:00:00+08:00",
    revisions: [
      {
        version_id: "V3_2",
        resource_revision: { day: "2026-12-02", observed: false },
        revision_at: "2026-12-02T12:00:00+08:00",
      },
      {
        version_id: "V3_1",
        resource_revision: { day: "2026-11-08", observed: false },
        revision_at: "2026-11-08T16:00:00+08:00",
      },
    ],
  };
  const popup = openEffect({
    versions: [merged],
    older_count: 0,
    reference: false,
    has_gap: false,
  });
  const cards = [...popup.querySelectorAll('section[aria-label^="版本"]')];
  expect(cards).toHaveLength(1);
  expect(cards[0].lastElementChild?.textContent).toContain("2026年12月2日");
  expect(cards[0].lastElementChild?.textContent).toContain("2026年11月8日");
});

it("renders operator base info with icons for profession, branch fallback, bond, and traits", () => {
  const opHistory: StrongholdDiaryEffectHistory = {
    versions: [
      {
        version_id: "V3_2",
        resource_revision: { day: "2026-12-02", observed: false },
        revision_at: "2026-12-02T12:00:00+08:00",
        name: "华法琳",
        partial: false,
        profession: "MEDIC",
        branch_id: "physician",
        branch_name: "医师",
        tier: 4,
        bonds: [
          {
            bond_id: "docShip",
            name: "聚合",
            icon_url: "https://web.hycdn.cn/arknights/game/assets/auto_chess/bond_icon/docShip.png",
          },
        ],
        normal_traits: [
          {
            id: "t1",
            name: "持续叠加",
            description: "普通说明",
            icon_url: "https://web.hycdn.cn/arknights/game/assets/auto_chess/garrison_icon/g1.png",
          },
        ],
        elite_traits: [
          {
            id: "t2",
            name: "持续叠加",
            description: "精锐说明",
            icon_url: "https://web.hycdn.cn/arknights/game/assets/auto_chess/garrison_icon/g2.png",
          },
        ],
      },
    ],
    older_count: 0,
    reference: false,
    has_gap: false,
  };
  act(() =>
    root.render(
      createElement(
        StrongholdDiaryEffectPopup,
        {
          className: "fixture",
          label: "华法琳",
          kind: "operator",
          effect: { char_id: "char_171_bldsk", name: "华法琳", effect_history: opHistory },
          fallbackName: "华法琳",
          fallbackVersion: "V3_2",
        },
        "华法琳",
      ),
    ),
  );
  const event = new MouseEvent("pointerover", { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: "mouse" });
  act(() => host.querySelector("button")!.dispatchEvent(event));
  const popup = document.querySelector('[role="tooltip"]')!;
  expect(popup.textContent).toContain("医疗");
  expect(popup.textContent).toContain("医师");
  expect(popup.textContent).toContain("4 阶");
  expect(popup.textContent).toContain("聚合");
  expect(popup.textContent).toContain("普通特质");
  expect(popup.textContent).toContain("精锐特质");
  expect(popup.textContent).not.toContain("检索范围合计");
  expect(
    popup.querySelectorAll('img[src="/arknights/class_medic.png"]').length,
  ).toBeGreaterThanOrEqual(2);
  expect(popup.querySelector('img[src$="bond_icon/docShip.png"]')).not.toBeNull();
  expect(popup.querySelector('img[src$="garrison_icon/g1.png"]')).not.toBeNull();
});
