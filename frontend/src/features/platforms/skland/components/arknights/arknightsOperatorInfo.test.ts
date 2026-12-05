/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "@/features/auth/api/types";
import { useAuthStore } from "@/features/auth/model/authStore";
import { arknightsOperatorOwnershipQueryKey } from "@/features/platforms/skland/api/sklandApi";
import { ArknightsTabPanel } from "./ArknightsTabPanel";
import type { OperatorOwnership, ReleaseOperator } from "./operatorListModel";

const may: ReleaseOperator = {
  char_id: "char_133_mm",
  name: "梅",
  avatar_url: null,
  profession: "SNIPER",
  profession_label: "狙击",
  rarity: 4,
  released_at: "2026-01-01T16:00:00+08:00",
  preview_theme: null,
  first_up_pool: null,
  acquisition_method: null,
  upcoming: false,
};

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let queries: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  queries = new QueryClient();
  queries.setQueryData(["skland", "arknights", "operator-releases"], {
    source_url: "https://prts.invalid/operators",
    client_version_source_url: "https://prts.invalid/versions",
    groups: [
      {
        key: "version-1",
        client_version: "3.0.00",
        client_version_released_on: "2026-01-01",
        client_version_activities: [],
        first_release_at: may.released_at,
        last_release_at: may.released_at,
        operators: [may, { ...may, char_id: "char_002_amiya", name: "阿米娅" }],
      },
    ],
  });
  queries.setQueryData<OperatorOwnership>([...arknightsOperatorOwnershipQueryKey, 17], {
    status: "ok",
    uid: "111",
    roles: [{ uid: "111", role_name: "测试博士", channel_name: "官服" }],
    owned: { char_133_mm: { level: 41 } },
  });
  queries.setQueryData<OperatorOwnership>([...arknightsOperatorOwnershipQueryKey, 18], {
    status: "unbound",
  });
});

afterEach(() => {
  act(() => root.unmount());
  useAuthStore.setState({ user: null });
  queries.clear();
  host.remove();
  vi.unstubAllGlobals();
});

async function openOperatorInfo(listView: boolean, userId = 17) {
  useAuthStore.setState({ user: { id: userId } as User });
  const entry = `/skland?tab=arknights&pane=compare${listView ? "&view=list" : ""}`;
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(ArknightsTabPanel, {
            bound: false,
            bindFallback: "bind",
            strongholdEnabled: false,
          }),
        ),
      ),
    );
  });
  await act(async () => {
    await vi.dynamicImportSettled();
  });
}

const mayTrigger = 'button[aria-label="梅，已获得，查看练度"]';

describe("明日方舟干员信息的获得状态", () => {
  it.each([false, true])("两种视图共用当前角色的获得状态 (list=%s)", async (listView) => {
    await openOperatorInfo(listView);
    expect(host.querySelector(listView ? 'table[aria-label="干员检索结果"]' : "h3")).toBeTruthy();
    expect(host.querySelector(mayTrigger)).toBeTruthy();
    expect(host.textContent).toContain("阿米娅");
    expect(host.querySelector('button[aria-label="阿米娅，已获得，查看练度"]')).toBeNull();
  });

  it("使用当前站点登录用户隔离客户端快照", async () => {
    await openOperatorInfo(true, 18);
    expect(host.querySelector('table[aria-label="干员检索结果"]')).toBeTruthy();
    expect(host.textContent).toContain("绑定森空岛后可查看");
    expect(host.querySelector(mayTrigger)).toBeNull();
  });
});
