// @vitest-environment jsdom
import { act, createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TarkovRaidWorkspace } from "./TarkovRaidWorkspace";

let mapMountCount = 0;
let mapUnmountCount = 0;

function PersistentMap() {
  useEffect(() => {
    mapMountCount += 1;
    return () => {
      mapUnmountCount += 1;
    };
  }, []);
  return h("div", { "data-testid": "persistent-map" }, "map");
}

function WorkspaceHarness({
  showDock = true,
  sidebarsOpen: initialSidebars = true,
}: {
  showDock?: boolean;
  sidebarsOpen?: boolean;
}) {
  const [sidebarsOpen, setSidebarsOpen] = useState(initialSidebars);
  const [filter, setFilter] = useState("");
  return h(
    TarkovRaidWorkspace,
    {
      sidebarsOpen,
      showDock,
      topActions: h(
        "button",
        {
          type: "button",
          "data-testid": "toggle-sidebars",
          onClick: () => setSidebarsOpen((open) => !open),
        },
        "侧栏",
      ),
      map: h(PersistentMap),
      dock: h(
        "div",
        { "data-testid": "dock-scroll" },
        h("input", {
          type: "text",
          "data-testid": "dock-search",
          value: filter,
          onChange: (event: Event) => setFilter((event.target as HTMLInputElement).value),
        }),
        h("button", { type: "button", "data-testid": "dock-summary-btn" }, "准备内容总结"),
      ),
    },
    null,
  );
}

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mapMountCount = 0;
  mapUnmountCount = 0;
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function getDock() {
  return container.querySelector<HTMLElement>("#tarkov-raid-dock")!;
}

function getStage() {
  return container.querySelector<HTMLElement>("[data-dock]")!;
}

describe("TarkovRaidWorkspace desktop dock inert and focus management", () => {
  it("keeps dock interactive when sidebarsOpen is true", () => {
    act(() => {
      root.render(h(WorkspaceHarness, { sidebarsOpen: true }));
    });
    const dock = getDock();
    expect(getStage().getAttribute("data-dock")).toBe("open");
    expect(dock.hasAttribute("inert")).toBe(false);
    expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(false);
    expect(dock.getAttribute("aria-hidden")).toBe("false");
    expect(dock.getAttribute("data-inert")).toBeNull();
  });

  it("blurs focus out of dock, marks inert, and preserves map and dock state when sidebarsOpen toggles", () => {
    act(() => {
      root.render(h(WorkspaceHarness, { sidebarsOpen: true }));
    });

    const dock = getDock();
    const scrollBox = container.querySelector<HTMLElement>('[data-testid="dock-scroll"]')!;
    const search = container.querySelector<HTMLInputElement>('[data-testid="dock-search"]')!;
    const summaryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="dock-summary-btn"]',
    )!;
    const sidebarBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="toggle-sidebars"]',
    )!;

    // Mutate input and scroll position inside dock
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "customs");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    scrollBox.scrollTop = 140;

    // Focus inside dock and collapse sidebars
    act(() => summaryBtn.focus());
    expect(document.activeElement).toBe(summaryBtn);
    act(() => sidebarBtn.click());

    expect(getStage().getAttribute("data-dock")).toBe("closed");
    expect(dock.hasAttribute("inert")).toBe(true);
    expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(true);
    expect(dock.getAttribute("aria-hidden")).toBe("true");
    expect(dock.getAttribute("data-inert")).toBe("true");
    expect(dock.contains(document.activeElement)).toBe(false);
    expect(search.value).toBe("customs");
    expect(scrollBox.scrollTop).toBe(140);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);

    // Reopen sidebars and verify dock becomes interactive again without remounting map
    act(() => sidebarBtn.click());
    expect(getStage().getAttribute("data-dock")).toBe("open");
    expect(dock.hasAttribute("inert")).toBe(false);
    expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(false);
    expect(dock.getAttribute("aria-hidden")).toBe("false");
    expect(search.value).toBe("customs");
    expect(scrollBox.scrollTop).toBe(140);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);
  });

  it("marks dock inert on initial render when sidebarsOpen starts false", () => {
    act(() => {
      root.render(h(WorkspaceHarness, { sidebarsOpen: false }));
    });
    const dock = getDock();
    expect(getStage().getAttribute("data-dock")).toBe("closed");
    expect(dock.hasAttribute("inert")).toBe(true);
    expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(true);
    expect(dock.getAttribute("aria-hidden")).toBe("true");
    expect(dock.getAttribute("data-inert")).toBe("true");
  });

  it("does not mount dock when showDock is false (room picking mode)", () => {
    act(() => {
      root.render(h(WorkspaceHarness, { showDock: false }));
    });
    expect(container.querySelector("#tarkov-raid-dock")).toBeNull();
    expect(mapMountCount).toBe(1);
  });
});
