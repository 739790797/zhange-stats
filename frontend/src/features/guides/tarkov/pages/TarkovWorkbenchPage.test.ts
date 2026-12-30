// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { client } from "@/shared/api/http";
import type {
  TarkovWorkbenchAllowed,
  TarkovWorkbenchCalculate,
  TarkovWorkbenchCommunityBuild,
  TarkovWorkbenchCommunityBuilds,
  TarkovWorkbenchGun,
  TarkovWorkbenchGunsmithSolve,
  TarkovWorkbenchGunsmithTasks,
  TarkovWorkbenchPair,
} from "../api/guidesApi";
import { TARKOV_WORKBENCH_PATH } from "../model/tarkovHomeNav";
import TarkovWorkbenchPage from "./TarkovWorkbenchPage";
import sample from "./tarkovWorkbench.fixture.json";

// 与 backend/tests/test_tarkov_workbench_flow.py 共用 HTTP 样本。
// 只替换页面外壳和通用控件，保留路由、查询、编辑、社区列、枪匠面板和属性面板。
vi.mock("../components/TarkovItemsPageShell", () => ({
  TarkovItemsPageShell: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../components/workbench/TarkovWorkbenchGunPickerModal", () => ({
  TarkovWorkbenchGunPickerModal: ({
    open,
    onPick,
  }: {
    open: boolean;
    onPick: (id: string) => void;
  }) => (open ? h("button", { onClick: () => onPick("gun2") }, "选择另一把枪") : null),
}));
vi.mock("../components/workbench/TarkovWorkbenchGunsmithModal", () => ({
  TarkovWorkbenchGunsmithModal: () => null,
}));

const message = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));
type ButtonProps = {
  children: ReactNode;
  onClick: () => void;
  loading?: boolean;
  disabled?: boolean;
};
type Column = {
  key: string;
  render?: (value: unknown, row: TarkovWorkbenchCommunityBuild) => ReactNode;
};
vi.mock("antd", () => ({
  message,
  Button: ({ children, onClick, loading, disabled }: ButtonProps) =>
    h("button", { onClick, disabled: loading || disabled }, children),
  Modal: ({ open, children, footer }: { open: boolean; children: ReactNode; footer: ReactNode }) =>
    open ? h("section", { role: "dialog" }, children, footer) : null,
  Table: ({
    columns,
    dataSource,
  }: {
    columns: Column[];
    dataSource: TarkovWorkbenchCommunityBuild[];
  }) =>
    dataSource.map((row) =>
      h(
        "article",
        { key: row.id },
        columns.map((col) => h("div", { key: col.key }, col.render?.(null, row))),
      ),
    ),
  Select: ({
    value,
    options,
    onChange,
  }: {
    value: string;
    options: { value: string; label: string }[];
    onChange: (id: string) => void;
  }) =>
    h(
      "select",
      { value, onChange: (e: React.ChangeEvent<HTMLSelectElement>) => onChange(e.target.value) },
      options.map((o) => h("option", { key: o.value, value: o.value }, o.label)),
    ),
  Spin: () => null,
  Tooltip: () => null,
  Input: () => null,
  InputNumber: () => null,
  Slider: () => null,
  Alert: ({ message, action }: { message: string; action?: ReactNode }) =>
    h("div", null, h("p", null, message), action),
  Space: ({ children }: { children?: ReactNode }) => h("div", null, children),
}));

const { gun, allowed, tasks, solutions, community, calc } = sample;
const base = "/guides/tarkov/workbench/";
const originalAdapter = client.defaults.adapter;
const calculate = vi.fn<(body: unknown) => Promise<TarkovWorkbenchCalculate>>();
type LegacyChecklist = Omit<
  NonNullable<TarkovWorkbenchGunsmithSolve["checklist"]>,
  "verification_status"
> & { verification_status?: string };
type LegacySolveReply = Omit<TarkovWorkbenchGunsmithSolve, "ammo_substituted" | "checklist"> & {
  ammo_substituted?: boolean;
  checklist?: LegacyChecklist | null;
};
const solve = vi.fn<(body: unknown) => Promise<LegacySolveReply>>();
const requests: string[] = [];
const unexpected: string[] = [];
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queries: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  host = document.createElement("div");
  root = createRoot(host);
  queries = new QueryClient({
    defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } },
  });
  client.defaults.adapter = async (config) => {
    const url = config.url ?? "";
    const body = config.data ? JSON.parse(config.data) : null;
    const route = config.method + " " + url;
    requests.push(route);
    let data: unknown;
    if (route === "get " + base + "guns/gun1") data = gun satisfies TarkovWorkbenchGun;
    else if (route === "get " + base + "guns/gun2")
      data = { ...gun, id: "gun2", name: "另一把枪" } satisfies TarkovWorkbenchGun;
    else if (route === "get " + base + "gunsmith-tasks")
      data = tasks satisfies TarkovWorkbenchGunsmithTasks;
    else if (route === "get " + base + "community-builds" && config.params.gun_id === gun.id)
      data = community satisfies TarkovWorkbenchCommunityBuilds;
    else if (route === "post " + base + "slots/allowed-items") {
      data = {
        slots: Object.fromEntries(
          Object.entries(allowed.slots).filter(([id]) => body.slot_ids.includes(id)),
        ),
      } satisfies TarkovWorkbenchAllowed;
    } else if (route === "post " + base + "calculate") data = await calculate(body);
    else if (route === "post " + base + "gunsmith-solve") data = await solve(body);
    if (!data) {
      unexpected.push(route);
      throw new Error(route);
    }
    return { config, status: 200, statusText: "OK", headers: {}, data: structuredClone(data) };
  };
});

afterEach(() => {
  act(() => root.unmount());
  queries.clear();
  client.defaults.adapter = originalAdapter;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  requests.length = 0;
  expect(unexpected.splice(0)).toEqual([]);
});

async function advance(action: () => void = () => {}) {
  await act(async () => {
    action();
    await vi.advanceTimersByTimeAsync(1);
  });
}

async function open(objective?: keyof typeof solutions) {
  const href = TARKOV_WORKBENCH_PATH + (objective ? "?task=gs&obj=" + objective : "/gun1");
  await advance(() =>
    root.render(
      h(
        QueryClientProvider,
        { client: queries },
        h(
          MemoryRouter,
          { initialEntries: [href] },
          h(
            Routes,
            null,
            h(Route, { path: TARKOV_WORKBENCH_PATH + "/:gunId?", element: h(TarkovWorkbenchPage) }),
          ),
        ),
      ),
    ),
  );
  // 任务入口先定位枪，再加载枪和槽位列表。推进受控的 Query 通知直至页面可操作。
  for (let i = 0; i < 10 && !requests.includes("post " + base + "slots/allowed-items"); i++)
    await advance();
  await advance();
  expect(requests).toContain("get " + base + "guns/gun1");
  expect(requests).toContain("post " + base + "slots/allowed-items");
  expect(host.querySelector("h2")?.textContent).toBe(gun.name);
  expectState("factory");
}

function button(label: string, scope: ParentNode = host) {
  const found = [...scope.querySelectorAll("button")].find(
    (b) => b.title === label || b.textContent === label,
  );
  if (!found) throw new Error("未找到按钮 " + label);
  return found;
}
async function click(label: string, scope?: ParentNode) {
  const target = button(label, scope);
  expect(target.disabled).toBe(false);
  await advance(() => target.click());
}

function expectState(state: keyof typeof calc | "factory") {
  const titles = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="配件示意图"] button')]
    .map((b) => b.title)
    .sort();
  const expected = {
    factory: ["Pistol Grip · 握把甲", "Rail · 导轨", "Stock · 枪托"],
    unloaded: ["Pistol Grip · 握把甲", "Rail · 导轨", "Stock"],
    unloadedAlt: ["Pistol Grip · 握把甲", "Rail · 导轨", "Stock"],
    replaced: ["Pistol Grip · 握把乙", "Stock"],
    imported: ["Pistol Grip · 握把乙", "Stock"],
    clear: ["Pistol Grip", "Stock"],
    clearAlt: ["Pistol Grip", "Stock"],
  };
  expect(titles).toEqual(expected[state]);
  const stats = (state === "factory" ? gun : calc[state]).stats;
  const pane = host.querySelector('[aria-label="属性"]')!;
  const stat = (label: string) =>
    [...pane.querySelectorAll("span")].find((el) => el.textContent === label)?.nextElementSibling
      ?.textContent;
  expect(stat("人机")).toBe(String(stats.ergonomics));
  expect(stat("垂直后坐")).toBe(String(stats.recoil_vertical));
  expect(stat("水平后坐")).toBe(String(stats.recoil_horizontal));
  expect(stat("重量")).toBe(stats.weight + " kg");
  expect(stat("膛口初速")).toBe(stats.muzzle_velocity + " m/s");
  expect(pane.querySelector("select")?.value).toBe(stats.ammo_id);
  expect(pane.textContent).not.toContain("冲突件已标红");
}

function expectSent(pairs: TarkovWorkbenchPair[], ammo = "ammo1") {
  expect(calculate).toHaveBeenLastCalledWith({ gun_id: gun.id, pairs, ammo_id: ammo });
}

const rejected = { response: { status: 400, data: { detail: "配件不属于该槽位" } } };
const unloaded = gun.factory_pairs.slice(0, 2);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe("工作台装配与社区方案", () => {
  it("拦截冲突，卸下枪托再换握把时连同旧子槽一起移除，清空后恢复工厂树", async () => {
    await open();
    await click("Pistol Grip · 握把甲");
    await click("与已装配件冲突");
    expect(message.warning).toHaveBeenCalledWith("与已装配件冲突");
    expect(calculate).not.toHaveBeenCalled();
    expectState("factory");
    await click("握把甲");
    calculate.mockResolvedValueOnce(calc.unloaded);
    await click("Stock · 枪托");
    await click("卸下");
    expectSent(unloaded);
    expectState("unloaded");
    calculate.mockResolvedValueOnce(calc.replaced);
    await click("Pistol Grip · 握把甲");
    await click("握把乙");
    expectSent(solutions.grip.pairs);
    expectState("replaced");
    calculate.mockResolvedValueOnce(calc.clear);
    await click("清空配件");
    expectSent([]);
    expectState("clear");
    calculate.mockResolvedValueOnce(gun);
    await click("恢复预设");
    expectSent(gun.factory_pairs);
    expectState("factory");
  });

  it("乐观卸下失败能恢复原树，下一次仍能带上原有子槽重试", async () => {
    await open();
    const pending = deferred<TarkovWorkbenchCalculate>();
    calculate.mockReturnValueOnce(pending.promise);
    await click("Stock · 枪托");
    await click("卸下");
    expectSent(unloaded);
    expect(button("Stock").title).toBe("Stock");
    await advance(() => pending.reject(rejected));
    expect(message.error).toHaveBeenCalledWith("配件不属于该槽位");
    expectState("factory");
    calculate.mockResolvedValueOnce(calc.unloaded);
    await click("Stock · 枪托");
    await click("卸下");
    expectSent(unloaded);
    expectState("unloaded");
  });

  it("换件重算失败会恢复被移除的子槽，后续换弹仍提交完整的原树", async () => {
    await open();
    calculate.mockResolvedValueOnce(calc.unloaded);
    await click("Stock · 枪托");
    await click("卸下");
    const pending = deferred<TarkovWorkbenchCalculate>();
    calculate.mockReturnValueOnce(pending.promise);
    await click("Pistol Grip · 握把甲");
    await click("握把乙");
    expectSent(solutions.grip.pairs);
    expect(host.querySelector('[aria-label="配件示意图"]')?.textContent).not.toContain("导轨");
    await advance(() => pending.reject(rejected));
    expect(message.error).toHaveBeenCalledWith("配件不属于该槽位");
    expectState("unloaded");
    calculate.mockResolvedValueOnce(calc.unloadedAlt);
    await advance(() => {
      const ammo = host.querySelector("select")!;
      ammo.value = "ammo2";
      ammo.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expectSent(unloaded, "ammo2");
    expectState("unloadedAlt");
  });

  it("不可达方案禁用，部分导入失败保留原装配，重试后显示本地重算值和省略告警", async () => {
    await open();
    await click("社区方案");
    await advance();
    const [partial, orphan] = host.querySelectorAll("article");
    expect(button("加载", orphan).disabled).toBe(true);
    expect(partial.textContent).toContain("省略 1 件");
    expect(partial.textContent).toContain("99");
    calculate.mockRejectedValueOnce(rejected);
    await click("加载", partial);
    expectSent(solutions.grip.pairs, "ammo2");
    expect(message.error).toHaveBeenCalledWith("配件不属于该槽位");
    expect(message.warning).not.toHaveBeenCalled();
    expect(message.success).not.toHaveBeenCalled();
    expectState("factory");
    await click("社区方案");
    calculate.mockResolvedValueOnce(calc.imported);
    await click("加载", host.querySelector("article")!);
    expectSent(solutions.grip.pairs, "ammo2");
    expectState("imported");
    expect(message.warning).toHaveBeenCalledWith("已装入「轻装」，省略了 1 件本站没有的配件");
    calculate.mockResolvedValueOnce(calc.clearAlt);
    await click("清空配件");
    expectSent([], "ammo2");
    expectState("clearAlt");
    calculate.mockResolvedValueOnce(gun);
    await click("恢复预设");
    expectSent(gun.factory_pairs);
    expectState("factory");
  });
});

describe("枪匠目标、候选与最终提交", () => {
  it("任务入口选中指定目标，重算成功后才更新属性，耐久始终标为上交时核验", async () => {
    await open("grip");
    expect(host.textContent).toContain("× 必装 握把乙");
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockResolvedValueOnce(solutions.grip);
    calculate.mockReturnValueOnce(pending.promise);
    await click("求解");
    expect(solve).toHaveBeenCalledWith({ task_id: "gs", objective_id: "grip", ammo_id: "ammo1" });
    expectSent(solutions.grip.pairs);
    expectState("factory");
    expect(message.success).not.toHaveBeenCalled();
    await advance(() => pending.resolve(calc.replaced));
    expectState("replaced");
    expect(host.textContent).toContain("✓ 必装 握把乙");
    expect(host.textContent).toContain("· 耐久 ≥ 60%（上交时）");
    expect(message.success).toHaveBeenCalledWith("已满足枪匠要求");
  });

  it("重算 400 不报成功，保留原树并可再次求解", async () => {
    await open("grip");
    solve.mockResolvedValue(solutions.grip);
    calculate.mockRejectedValueOnce(rejected);
    await click("求解");
    expectSent(solutions.grip.pairs);
    expect(message.error).toHaveBeenCalledWith("配件不属于该槽位");
    expect(message.success).not.toHaveBeenCalled();
    expectState("factory");
    calculate.mockResolvedValueOnce(calc.replaced);
    await click("求解");
    expectState("replaced");
    expect(message.success).toHaveBeenCalledWith("已满足枪匠要求");
  });

  it("无候选的失败不清空，提示原因并恢复求解按钮", async () => {
    await open("grip");
    solve.mockResolvedValueOnce({
      ...solutions.grip,
      status: "infeasible",
      pairs: [],
      reason: "无法安装必装件 握把乙",
      stats: calc.clear.stats,
      checklist: {
        ok: false,
        recoil_sum: 300,
        missing_items: [{ id: "grip2", name: "握把乙" }],
        unmet_constraints: ["min_ergonomics"],
      },
    });
    await click("求解");
    expect(calculate).not.toHaveBeenCalled();
    expectState("factory");
    expect(message.warning).toHaveBeenCalledWith("无法安装必装件 握把乙");
    expect(message.success).not.toHaveBeenCalled();
    expect(button("求解").disabled).toBe(false);
  });

  it("合法空方案重算成功后才清空工厂树并提示达标", async () => {
    await open("bare");
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockResolvedValueOnce(solutions.bare);
    calculate.mockReturnValueOnce(pending.promise);
    await click("求解");
    expect(solve).toHaveBeenCalledWith({ task_id: "gs", objective_id: "bare", ammo_id: "ammo1" });
    expectSent([]);
    expectState("factory");
    expect(host.textContent).toContain("× 重量 ≤ 1");
    expect(message.success).not.toHaveBeenCalled();
    await advance(() => pending.resolve(calc.clear));
    expectState("clear");
    expect(host.textContent).toContain("✓ 重量 ≤ 1");
    expect(message.success).toHaveBeenCalledWith("已满足枪匠要求");
  });

  it("已空的装配仍按空方案给定弹药重算", async () => {
    await open("bare");
    calculate.mockResolvedValueOnce(calc.clear);
    await click("清空配件");
    expectState("clear");
    solve.mockResolvedValueOnce({
      ...solutions.bare,
      ammo_id: "ammo2",
      stats: calc.clearAlt.stats,
    });
    calculate.mockResolvedValueOnce(calc.clearAlt);
    await click("求解");
    expectSent([], "ammo2");
    expectState("clearAlt");
    expect(message.success).toHaveBeenCalledWith("已满足枪匠要求");
  });

  it("空方案重算失败保留原树、弹药和未达标提示", async () => {
    await open("bare");
    solve.mockResolvedValueOnce(solutions.bare);
    calculate.mockRejectedValueOnce(rejected);
    await click("求解");
    expectSent([]);
    expect(message.error).toHaveBeenCalledWith("配件不属于该槽位");
    expectState("factory");
    expect(host.textContent).toContain("× 重量 ≤ 1");
    expect(message.success).not.toHaveBeenCalled();
  });

  it.each([
    ["缺少配件字段", { pairs: undefined }],
    ["验收未通过", { checklist: { ...solutions.bare.checklist, ok: false } }],
    ["其他枪械", { weapon_id: "gun2" }],
    ["其他目标", { objective_id: "grip" }],
  ] as const)("%s时不能把响应当作清空指令", async (_, changes) => {
    await open("bare");
    solve.mockResolvedValueOnce({ ...solutions.bare, ...changes });
    await click("求解");
    expect(calculate).not.toHaveBeenCalled();
    expectState("factory");
    expect(message.success).not.toHaveBeenCalled();
  });

  it.each(["求解", "重算"])("空方案%s期间卸下枪托，不覆盖新编辑或提示旧结果", async (phase) => {
    await open("bare");
    const result = deferred<LegacySolveReply>();
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockReturnValueOnce(result.promise);
    await click("求解");
    if (phase === "重算") {
      calculate.mockReturnValueOnce(pending.promise);
      await advance(() => result.resolve(solutions.bare));
      expectSent([]);
    }
    calculate.mockResolvedValueOnce(calc.unloaded);
    await click("Stock · 枪托");
    await click("卸下");
    expectState("unloaded");
    await advance(() =>
      phase === "求解" ? result.resolve(solutions.bare) : pending.resolve(calc.clear),
    );
    expectSent(unloaded);
    expectState("unloaded");
    expect(message.success).not.toHaveBeenCalled();
  });

  it.each(["求解", "重算"])("空方案%s期间切枪，保留新枪的工厂树", async (phase) => {
    await open("bare");
    const result = deferred<LegacySolveReply>();
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockReturnValueOnce(result.promise);
    await click("求解");
    if (phase === "重算") {
      calculate.mockReturnValueOnce(pending.promise);
      await advance(() => result.resolve(solutions.bare));
      expectSent([]);
    }
    await click("换一把枪");
    await click("选择另一把枪");
    await advance();
    expect(host.querySelector("h2")?.textContent).toBe("另一把枪");
    await advance(() =>
      phase === "求解" ? result.resolve(solutions.bare) : pending.resolve(calc.clear),
    );
    if (phase === "求解") expect(calculate).not.toHaveBeenCalled();
    expectState("factory");
    expect(message.success).not.toHaveBeenCalled();
  });

  it("退出枪匠目标后不应用迟到的空方案重算", async () => {
    await open("bare");
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockResolvedValueOnce(solutions.bare);
    calculate.mockReturnValueOnce(pending.promise);
    await click("求解");
    expectSent([]);
    await click("退出");
    await advance(() => pending.resolve(calc.clear));
    expectState("factory");
    expect(message.success).not.toHaveBeenCalled();
  });

  // TK-FE-161 已修复：部分结果不自动覆盖，延迟求解/重算在上下文变化后失效。
  it("TK-FE-161：未达标的非空候选不自动覆盖装配，确认后才应用参考方案", async () => {
    await open("short");
    solve.mockResolvedValueOnce(solutions.short);
    calculate.mockResolvedValueOnce(calc.replaced);
    await click("求解");
    expect(calculate).not.toHaveBeenCalled();
    expectState("factory");
    expect(message.warning).toHaveBeenCalledWith("属性未达标");
    expect(message.success).not.toHaveBeenCalled();
    expect(host.textContent).toContain("应用参考方案");
    await click("应用参考方案");
    expectSent(solutions.short.pairs);
    expectState("replaced");
    expect(host.textContent).toContain("× 人机 ≥ 90");
    expect(message.success).not.toHaveBeenCalled();
  });

  it("TK-FE-161：求解晚于手动清空返回，旧候选不覆盖新编辑", async () => {
    await open("grip");
    const pending = deferred<LegacySolveReply>();
    solve.mockReturnValueOnce(pending.promise);
    await click("求解");
    expect(button("求解").disabled).toBe(true);
    calculate.mockResolvedValueOnce(calc.clear);
    await click("清空配件");
    expectSent([]);
    expectState("clear");
    await advance(() => pending.resolve(solutions.grip));
    expectSent([]);
    expectState("clear");
    expect(message.success).not.toHaveBeenCalled();
  });

  it("TK-FE-161：迟到重算不覆盖新槽树，也不提示旧目标已满足", async () => {
    await open("grip");
    const pending = deferred<TarkovWorkbenchCalculate>();
    solve.mockResolvedValueOnce(solutions.grip);
    calculate.mockReturnValueOnce(pending.promise);
    await click("求解");
    expectSent(solutions.grip.pairs);
    calculate.mockResolvedValueOnce(calc.unloaded);
    await click("Stock · 枪托");
    await click("卸下");
    expectSent(unloaded);
    expectState("unloaded");
    expect(message.success).not.toHaveBeenCalled();
    await advance(() => pending.resolve(calc.replaced));
    expectState("unloaded");
    expect(host.textContent).toContain("× 必装 握把乙");
    expect(message.success).not.toHaveBeenCalled();
  });

  it("RF-141：同枪切模式后，旧模式迟到的 calculate 成功与失败回滚均不覆盖新模式", async () => {
    const { TarkovGameModeContext } = await import("../providers/tarkovGameModeContext");
    const renderMode = (mode: "pvp" | "pve") =>
      h(
        TarkovGameModeContext.Provider,
        { value: { mode, setMode: () => undefined } },
        h(
          QueryClientProvider,
          { client: queries },
          h(
            MemoryRouter,
            { initialEntries: [TARKOV_WORKBENCH_PATH + "/gun1"] },
            h(
              Routes,
              null,
              h(Route, {
                path: TARKOV_WORKBENCH_PATH + "/:gunId?",
                element: h(TarkovWorkbenchPage),
              }),
            ),
          ),
        ),
      );
    await advance(() => root.render(renderMode("pvp")));
    for (let i = 0; i < 10 && !requests.includes("post " + base + "slots/allowed-items"); i++)
      await advance();
    await advance();
    expectState("factory");

    const pendingOk = deferred<TarkovWorkbenchCalculate>();
    calculate.mockReturnValueOnce(pendingOk.promise);
    await click("Stock · 枪托");
    await click("卸下");
    expectSent(unloaded);

    await advance(() => root.render(renderMode("pve")));
    for (let i = 0; i < 10; i++) await advance();
    await advance(() => pendingOk.resolve(calc.clear));
    await advance();
    expectState("factory");

    const pendingErr = deferred<TarkovWorkbenchCalculate>();
    calculate.mockReturnValueOnce(pendingErr.promise);
    await click("Stock · 枪托");
    await click("卸下");
    await advance(() => root.render(renderMode("pvp")));
    for (let i = 0; i < 10; i++) await advance();
    message.error.mockClear();
    await advance(() => pendingErr.reject(rejected));
    await advance();
    expectState("factory");
    expect(message.error).not.toHaveBeenCalled();
  });

  it("RF-081：存在未核验约束时不弹出完整达标成功提示", async () => {
    await open("grip");
    solve.mockResolvedValueOnce({
      ...solutions.grip,
      checklist: {
        ...solutions.grip.checklist,
        verification_status: "partial",
        unverified_constraints: ["min_durability"],
      } as TarkovWorkbenchGunsmithSolve["checklist"],
    });
    calculate.mockResolvedValueOnce(calc.replaced);
    await click("求解");
    expectState("replaced");
    expect(message.success).not.toHaveBeenCalled();
    expect(message.warning).toHaveBeenCalledWith("已满足可核验项，另有待上交核验条件");
  });
});
