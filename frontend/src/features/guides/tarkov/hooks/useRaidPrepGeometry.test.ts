// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TarkovGameModeContext } from "../providers/tarkovGameModeContext";
import { useRaidPrepGeometry } from "./useRaidPrepGeometry";

const load = vi.hoisted(() => vi.fn());
vi.mock("../api/guidesApi", () => ({ fetchTarkovRaidPrep: load }));

const prep = ["guides-tarkov-raid-prep", "pvp", "customs"];
const map = ["guides-tarkov-map", "pvp", "customs"];
let client: QueryClient;
let root: ReturnType<typeof createRoot>;
let geometry: ReturnType<typeof useRaidPrepGeometry>;

function Probe({ ids }: { ids: string[] }) {
  geometry = useRaidPrepGeometry("customs", ids);
  return null;
}

function response(x: number, synced_at: string | null = "a", id = "one") {
  return {
    map_slug: "customs",
    synced_at,
    items: [{ id, objectives: [{ zones: [{ map_slug: "customs", x, z: 2 }] }] }],
  };
}
function pending() {
  let finish!: (value: ReturnType<typeof response>) => void;
  const promise = new Promise<ReturnType<typeof response>>((resolve) => {
    finish = resolve;
  });
  load.mockReturnValueOnce(promise);
  return finish;
}
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5);
  });
}
async function show(ids: string[], mode: "pvp" | "pve" = "pvp") {
  await act(async () =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          TarkovGameModeContext.Provider,
          { value: { mode, setMode: () => {} } },
          h(Probe, { ids }),
        ),
      ),
    ),
  );
  await flush();
}
async function replace(key: string[], version: string | null) {
  await act(async () => {
    client.setQueryData(key, { synced_at: version });
  });
  await flush();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } });
  root = createRoot(document.createElement("div"));
  client.setQueryData(prep, { synced_at: "a" });
  client.setQueryData(map, { synced_at: "m" });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  load.mockReset();
});

it.each([
  { source: "任务目录", key: prep, taskVersion: "b" },
  { source: "地图详情", key: map, taskVersion: "a" },
])("$source 更新时同一个 ID 使用新坐标，同版本选择只补缺失任务", async ({ key, taskVersion }) => {
  load
    .mockResolvedValueOnce(response(1))
    .mockResolvedValueOnce(response(5, taskVersion))
    .mockResolvedValueOnce(response(7, taskVersion, "two"));
  await show(["one"]);
  expect(geometry.items).toEqual(response(1).items);
  await replace(key, "b");
  expect(geometry.items).toEqual(response(5).items);
  await replace(key, "b");
  await show(["one", "two", "one"]);
  expect(geometry.items).toEqual([...response(5).items, ...response(7, taskVersion, "two").items]);
  await show(["one"]);
  await show(["two", "one"]);
  expect(load.mock.calls.map(([opts]) => opts.ids)).toEqual([["one"], ["one"], ["two"]]);
});

it("批量补点在换代后才返回时不得覆盖新坐标或写回旧缓存", async () => {
  const late = pending();
  load.mockResolvedValueOnce(response(8, "b"));
  await show(["one"]);
  await replace(prep, "b");
  await act(async () => late(response(1)));
  await flush();
  expect(geometry.items).toEqual(response(8).items);
  pending();
  await replace(prep, "a");
  expect(geometry.items).toEqual([]);
});

it.each(["version", "mode", "unmount"])(
  "单项定位过期后不写缓存也不返回旧点位 · %s",
  async (change) => {
    const late = pending();
    await show([]);
    const locate = geometry.ensure("one");
    if (change === "version") await replace(map, "new");
    else if (change === "mode") await show([], "pve");
    else await act(async () => root.render(null));
    late(response(2));
    expect(await locate).toBeUndefined();
    await show([]);
    expect(geometry.byId).toEqual({});
  },
);

it("模式切换时请求绑定发起模式，切回后可用同版本的既有点位", async () => {
  load.mockResolvedValueOnce(response(2)).mockResolvedValueOnce(response(7));
  await show(["one"]);
  await show([], "pve");
  await act(async () => {
    await geometry.ensure("one");
  });
  await flush();
  expect(geometry.byId.one).toEqual(response(7).items[0]);
  await show(["one"]);
  expect(geometry.items).toEqual(response(2).items);
  expect(load.mock.calls.map(([opts]) => opts.gameMode)).toEqual(["pvp", "pve"]);
});

it("目录版本不符的单项结果不能作为当前任务，下一次定位可恢复", async () => {
  load.mockResolvedValueOnce(response(0, "old")).mockResolvedValueOnce(response(5));
  await show([]);
  expect(await geometry.ensure("one")).toBeUndefined();
  expect(await geometry.ensure("one")).toEqual(response(5).items[0]);
});

it("没有同步时间的旧响应在再次收到目录后也能更新", async () => {
  client.setQueryData(prep, { synced_at: null });
  load.mockResolvedValueOnce(response(1, null)).mockResolvedValueOnce(response(9, null));
  await show(["one"]);
  await replace(prep, null);
  expect(geometry.items).toEqual(response(9, null).items);
});

it("任务栏改看其他地图不重拉当前地图的点位", async () => {
  load.mockResolvedValueOnce(response(3));
  await show(["one"]);
  await replace(["guides-tarkov-raid-prep", "pvp", "woods"], "c");
  expect(geometry.items).toEqual(response(3).items);
  expect(load).toHaveBeenCalledTimes(1);
});

it("换代后旧定位回调即使在组件重绘前也不能取走旧缓存", async () => {
  load.mockResolvedValueOnce(response(1)).mockResolvedValueOnce(response(2, "b"));
  await show(["one"]);
  const lookup = geometry.ensure;
  await act(async () => {
    client.setQueryData(prep, { synced_at: "b" });
    expect(await lookup("one")).toBeUndefined();
  });
  await flush();
  expect(geometry.items).toEqual(response(2).items);
});
