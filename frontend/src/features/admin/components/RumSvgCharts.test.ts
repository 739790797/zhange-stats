// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { RumP50P95Bar, RumTrendDualChart } from "./RumSvgCharts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TOKEN = {
  colorPrimary: "#1677ff",
  colorWarning: "#faad14",
  colorTextSecondary: "#666666",
  colorBorderSecondary: "#eeeeee",
  colorBgElevated: "#ffffff",
  colorText: "#111111",
};

describe("RumSvgCharts", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("RumTrendDualChart splits null gaps into separate paths and shows hover tooltip", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    const data = [
      { t: 1000, count: 5, api_count: 3, img_count: 2, api_p95: 120, img_p95: 80 },
      { t: 2000, count: 8, api_count: 5, img_count: 3, api_p95: 200, img_p95: null },
      { t: 3000, count: 0, api_count: 0, img_count: 0, api_p95: null, img_p95: null },
      { t: 4000, count: 4, api_count: 4, img_count: 0, api_p95: 150, img_p95: 90 },
    ];

    act(() => {
      root.render(
        createElement(RumTrendDualChart, {
          data,
          xMin: 1000,
          xMax: 4000,
          height: 280,
          formatTick: (ms: number) => `t=${ms}`,
          token: TOKEN,
        }),
      );
    });

    const svg = container.querySelector("svg")!;
    expect(svg).not.toBeNull();
    // 4 bars
    expect(svg.querySelectorAll("rect").length).toBe(4);
    // api_p95 has one 2-point run (t=1000..2000) -> 1 path, and one isolated point (t=4000) -> 1 circle
    expect(svg.querySelectorAll("path").length).toBe(1);
    // Isolated points: api_p95(t=4000), img_p95(t=1000), img_p95(t=4000)
    expect(svg.querySelectorAll("circle").length).toBe(3);

    const wrap = svg.parentElement as HTMLDivElement;
    wrap.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 760,
        bottom: 280,
        width: 760,
        height: 280,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    act(() => {
      svg.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: 60, clientY: 120 }));
    });
    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    expect(tooltip!.textContent).toContain("t=1000");
    expect(tooltip!.textContent).toContain("接口次数：3");

    act(() => {
      root.unmount();
    });
  });

  it("RumP50P95Bar groups p50/p95 bars by label", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        createElement(RumP50P95Bar, {
          data: [
            { label: "/api/steam/overview", metric: "p50", ms: 40 },
            { label: "/api/steam/overview", metric: "p95", ms: 180 },
            { label: "/api/tarkov/tasks", metric: "p50", ms: 90 },
            { label: "/api/tarkov/tasks", metric: "p95", ms: 320 },
          ],
          height: 200,
          token: TOKEN,
        }),
      );
    });

    const svg = container.querySelector("svg")!;
    expect(svg).not.toBeNull();
    expect(svg.textContent).toContain("/api/steam/overview");
    expect(svg.textContent).toContain("/api/tarkov/tasks");
    // 2 rows × (1 hover hit rect + 2 metric bars) = 6 rects
    expect(svg.querySelectorAll("rect").length).toBe(6);

    act(() => {
      root.unmount();
    });
  });

  it("RumTrendDualChart handles single point, omitted xMax, and non-finite metrics safely", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        createElement(RumTrendDualChart, {
          data: [
            {
              t: 5000,
              count: Number.NaN,
              api_count: 2,
              img_count: 1,
              api_p95: Number.POSITIVE_INFINITY,
              img_p95: 75,
            },
          ],
          xMin: 5000,
          height: 240,
          formatTick: (ms: number) => `t=${ms}`,
          token: TOKEN,
        }),
      );
    });

    const svg = container.querySelector("svg")!;
    expect(svg).not.toBeNull();
    // Single-point span produces 1 deduplicated X tick label instead of 4 overlapping identical ticks
    const tickTexts = Array.from(svg.querySelectorAll("text")).filter(
      (el) => el.textContent === "t=5000",
    );
    expect(tickTexts.length).toBe(1);
    // No NaN / Infinity leaks into SVG attributes
    expect(svg.innerHTML).not.toContain("NaN");
    expect(svg.innerHTML).not.toContain("Infinity");

    act(() => {
      root.unmount();
    });
  });
});
