// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { TarkovTaskDetail } from "@/features/guides/tarkov/api/guidesApi";
import { TarkovTaskObjectivesRewards } from "./TarkovTaskObjectivesRewards";

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function buildDetail(): TarkovTaskDetail {
  return {
    id: "task-abc",
    name: "测试任务",
    experience: 0,
    faction_name: "Any",
    kappa_required: false,
    lightkeeper_required: false,
    line_hint: "",
    map_id: "customs",
    map_name: "海关",
    map_slug: "customs",
    min_player_level: 1,
    min_trader_level: 1,
    normalized_name: "test-task",
    prestige_cycle: 0,
    restartable: false,
    objectives: [
      {
        id: "obj-pin",
        type: "visit",
        description: "检查海关目标",
        maps: [
          { id: "woods", slug: "woods", name: "森林" },
          { id: "customs", slug: "customs", name: "海关" },
        ],
        zones: [{ id: "z1", map_slug: "customs", x: 1, z: 2 }],
      },
      {
        id: "obj-plain",
        type: "extract",
        description: "撤离",
        maps: [],
      },
    ],
    needed_keys: [
      {
        map: { id: "customs", slug: "customs", name: "海关" },
        keys: [{ id: "key-1", name: "宿舍钥匙" }],
      },
    ],
  } as TarkovTaskDetail;
}

describe("TarkovTaskObjectivesRewards map links", () => {
  it("attaches task and objective context to objective map and pin links", () => {
    act(() => {
      root.render(
        h(
          MemoryRouter,
          null,
          h(TarkovTaskObjectivesRewards, {
            detail: buildDetail(),
          }),
        ),
      );
    });

    const links = [...container.querySelectorAll("a")];
    const woodsLink = links.find((a) => a.textContent === "森林");
    const customsLinks = links.filter((a) => a.textContent === "海关");
    const pinLink = links.find((a) => a.textContent?.includes("互动地图可查看标点"));

    expect(woodsLink?.getAttribute("href")).toBe(
      "/guides/tarkov/maps/woods?task=task-abc&obj=obj-pin",
    );
    expect(customsLinks[0]?.getAttribute("href")).toBe(
      "/guides/tarkov/maps/customs?task=task-abc&obj=obj-pin",
    );
    // 标点链接优先落在真正有标点的地图（customs），而不是 maps[0]（woods）
    expect(pinLink?.getAttribute("href")).toBe(
      "/guides/tarkov/maps/customs?task=task-abc&obj=obj-pin",
    );
    // 所需钥匙区域的地图链接只带 task 上下文，不绑定单个 obj
    expect(customsLinks[1]?.getAttribute("href")).toBe("/guides/tarkov/maps/customs?task=task-abc");
  });
});
