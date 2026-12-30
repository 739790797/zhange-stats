// @vitest-environment jsdom
import { act, createElement as h, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TarkovRaidWorkspace } from "./TarkovRaidWorkspace";

let viewportWidth = 390;
const mqListeners = new Set<(event: MediaQueryListEvent) => void>();

function installMatchMedia(initialWidth: number) {
  viewportWidth = initialWidth;
  mqListeners.clear();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      get matches() {
        return query.includes("min-width: 981px") ? viewportWidth >= 981 : false;
      },
      onchange: null,
      addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        mqListeners.add(listener);
      },
      removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
        mqListeners.delete(listener);
      },
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => true,
    }),
  });
}

function resizeViewport(width: number) {
  viewportWidth = width;
  act(() => {
    for (const listener of mqListeners) {
      listener({ matches: width >= 981, media: "(min-width: 981px)" } as MediaQueryListEvent);
    }
  });
}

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
  initialDockOpen = false,
  showDock = true,
  sidebarsOpen: initialSidebars = true,
}: {
  initialDockOpen?: boolean;
  showDock?: boolean;
  sidebarsOpen?: boolean;
}) {
  const [dockOpen, setDockOpen] = useState(initialDockOpen);
  const [sidebarsOpen, setSidebarsOpen] = useState(initialSidebars);
  const [filter, setFilter] = useState("");
  return h(
    TarkovRaidWorkspace,
    {
      dockOpen,
      sidebarsOpen,
      showDock,
      onToggleDock: () => setDockOpen((open) => !open),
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

function getToggle() {
  return container.querySelector<HTMLButtonElement>('button[aria-controls="tarkov-raid-dock"]');
}

function getStage() {
  return container.querySelector<HTMLElement>("[data-dock]")!;
}

describe("TarkovRaidWorkspace dock inert and focus management", () => {
  it.each([980, 768, 390, 360])(
    "marks collapsed dock inert and aria-hidden at narrow width %ipx",
    (width) => {
      installMatchMedia(width);
      act(() => {
        root.render(h(WorkspaceHarness, { initialDockOpen: false }));
      });
      const dock = getDock();
      const toggle = getToggle()!;
      expect(getStage().getAttribute("data-dock")).toBe("closed");
      expect(dock.hasAttribute("inert")).toBe(true);
      expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(true);
      expect(dock.getAttribute("aria-hidden")).toBe("true");
      expect(dock.getAttribute("data-inert")).toBe("true");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    },
  );

  it("keeps dock interactive at 981px desktop boundary even when dockOpen is false", () => {
    installMatchMedia(981);
    act(() => {
      root.render(h(WorkspaceHarness, { initialDockOpen: false }));
    });
    const dock = getDock();
    expect(getStage().getAttribute("data-dock")).toBe("open");
    expect(dock.hasAttribute("inert")).toBe(false);
    expect((dock as HTMLElement & { inert?: boolean }).inert).toBe(false);
    expect(dock.getAttribute("aria-hidden")).toBe("false");
    expect(getToggle()).toBeNull();
  });

  it("restores focus to toggle button when closing via toggle or Escape while preserving map and dock state", () => {
    installMatchMedia(390);
    act(() => {
      root.render(h(WorkspaceHarness, { initialDockOpen: false }));
    });

    const toggle = getToggle()!;
    const dock = getDock();
    const scrollBox = container.querySelector<HTMLElement>('[data-testid="dock-scroll"]')!;
    const search = container.querySelector<HTMLInputElement>('[data-testid="dock-search"]')!;
    const summaryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="dock-summary-btn"]',
    )!;

    // Open dock
    act(() => toggle.click());
    expect(dock.hasAttribute("inert")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    // Mutate input and scroll position inside dock
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(search, "customs");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    scrollBox.scrollTop = 140;

    // Focus inside dock and close via Escape
    act(() => summaryBtn.focus());
    expect(document.activeElement).toBe(summaryBtn);
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(getStage().getAttribute("data-dock")).toBe("closed");
    expect(dock.hasAttribute("inert")).toBe(true);
    expect(dock.getAttribute("aria-hidden")).toBe("true");
    expect(document.activeElement).toBe(toggle);
    expect(search.value).toBe("customs");
    expect(scrollBox.scrollTop).toBe(140);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);

    // Reopen, focus inside dock, close via toggle button
    act(() => toggle.click());
    act(() => summaryBtn.focus());
    act(() => toggle.click());
    expect(dock.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(toggle);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);
  });

  it("ignores Escape when a modal is open", () => {
    installMatchMedia(390);
    act(() => {
      root.render(h(WorkspaceHarness, { initialDockOpen: true }));
    });
    const modal = document.createElement("div");
    modal.className = "ant-modal-wrap";
    document.body.appendChild(modal);
    try {
      act(() => {
        document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      });
      expect(getStage().getAttribute("data-dock")).toBe("open");
    } finally {
      modal.remove();
    }
  });

  it("collapses dock and restores focus on 981 -> 980 resize without unmounting the map", () => {
    installMatchMedia(981);
    act(() => {
      root.render(h(WorkspaceHarness, { initialDockOpen: false }));
    });
    const summaryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="dock-summary-btn"]',
    )!;
    act(() => summaryBtn.focus());
    expect(document.activeElement).toBe(summaryBtn);

    resizeViewport(980);
    const dock = getDock();
    const toggle = getToggle()!;
    expect(getStage().getAttribute("data-dock")).toBe("closed");
    expect(dock.hasAttribute("inert")).toBe(true);
    expect(document.activeElement).toBe(toggle);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);
  });

  it("blurs focus out of dock and hides narrow edge toggle when sidebarsOpen turns false", () => {
    installMatchMedia(981);
    act(() => {
      root.render(h(WorkspaceHarness, { initialDockOpen: true }));
    });
    const summaryBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="dock-summary-btn"]',
    )!;
    const sidebarBtn = container.querySelector<HTMLButtonElement>(
      '[data-testid="toggle-sidebars"]',
    )!;
    act(() => summaryBtn.focus());
    act(() => sidebarBtn.click());

    const dock = getDock();
    expect(getStage().getAttribute("data-dock")).toBe("closed");
    expect(dock.hasAttribute("inert")).toBe(true);
    expect(dock.getAttribute("aria-hidden")).toBe("true");
    expect(dock.contains(document.activeElement)).toBe(false);
    expect(mapMountCount).toBe(1);
    expect(mapUnmountCount).toBe(0);

    // Narrow viewport with sidebarsOpen=false hides ineffective dockEdge toggle
    resizeViewport(390);
    expect(getToggle()).toBeNull();
  });

  it("does not mount dock when showDock is false (room picking mode)", () => {
    installMatchMedia(390);
    act(() => {
      root.render(h(WorkspaceHarness, { showDock: false }));
    });
    expect(container.querySelector("#tarkov-raid-dock")).toBeNull();
    expect(getToggle()).toBeNull();
    expect(mapMountCount).toBe(1);
  });
});
