/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ArknightsReleaseCatalog } from "./ArknightsReleaseCatalog";
import type { ReleaseOperator } from "./operatorListModel";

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
  acquisition_method: "公开招募",
  upcoming: false,
};
const matchedRelease = {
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
  queries.setQueryData(["skland", "arknights", "operator-releases"], matchedRelease);
});

afterEach(() => {
  act(() => root.unmount());
  queries.clear();
  host.remove();
  vi.unstubAllGlobals();
});

function openCatalog(listView: boolean) {
  const entry = "/skland?tab=arknights&pane=compare" + (listView ? "&view=list" : "");
  act(() => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queries },
        createElement(
          MemoryRouter,
          { initialEntries: [entry] },
          createElement(ArknightsReleaseCatalog),
        ),
      ),
    );
  });
}

describe("明日方舟干员公开资料库", () => {
  it.each([false, true])("按版本和检索列表均不展示个人获得状态 (list=%s)", (listView) => {
    openCatalog(listView);
    expect(host.querySelector(listView ? 'table[aria-label="干员检索结果"]' : "h3")).toBeTruthy();
    expect(host.textContent).toContain("阿米娅");
    expect(host.textContent).not.toContain("绑定森空岛");
    expect(host.querySelector('button[aria-label*="查看练度"]')).toBeNull();
    expect(
      queries.getQueryCache().findAll({ queryKey: ["arknights-operator-ownership"] }),
    ).toHaveLength(0);
  });
});
