// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TarkovAmmoItem } from "@/features/guides/tarkov/api/guidesApi";
import { TarkovAmmoScatterChart } from "./TarkovAmmoScatterChart";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeAmmo(overrides: Partial<TarkovAmmoItem> = {}): TarkovAmmoItem {
  return {
    id: "ammo-1",
    name: "5.45x39mm BP gs",
    short_name: "BP",
    caliber: "Caliber545x39",
    caliber_label: "5.45x39mm",
    damage: 48,
    penetration: 45,
    armor_damage: 41,
    frag_chance: 0.16,
    initial_speed: 890,
    ricochet_chance: 0.3,
    tracer: false,
    tracer_color: "",
    projectile_count: 1,
    accuracy_modifier: 0,
    recoil_modifier: 0,
    light_bleed_modifier: 0,
    heavy_bleed_modifier: 0,
    flea_banned: false,
    ...overrides,
  } as TarkovAmmoItem;
}

describe("TarkovAmmoScatterChart", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("renders scatter circles, shows armor-effect tooltip on hover, and fires click callback", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onAmmoClick = vi.fn();
    const onHoverAmmo = vi.fn();
    const ammoA = makeAmmo({ id: "a", name: "<script>BP</script>", penetration: 35, damage: 60 });
    const ammoB = makeAmmo({ id: "b", name: "PS", penetration: 28, damage: 50 });

    act(() => {
      root.render(
        createElement(TarkovAmmoScatterChart, {
          data: [ammoA, ammoB],
          axisMax: { x: 70, y: 120 },
          height: 400,
          onAmmoClick,
          onHoverAmmo,
        }),
      );
    });

    const svg = container.querySelector("svg");
    expect(svg).not.toBeNull();
    const circles = container.querySelectorAll("circle");
    expect(circles.length).toBe(2);

    const firstCircle = circles[0]!;
    const cx = Number(firstCircle.getAttribute("cx"));
    const cy = Number(firstCircle.getAttribute("cy"));
    const wrap = svg!.parentElement as HTMLDivElement;
    wrap.getBoundingClientRect = () =>
      ({
        left: 0,
        top: 0,
        right: 720,
        bottom: 400,
        width: 720,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;

    act(() => {
      svg!.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: cx, clientY: cy }));
    });
    const tooltip = container.querySelector('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    // React JSX escapes HTML safely without innerHTML
    expect(tooltip!.textContent).toContain("<script>BP</script>");
    expect(tooltip!.querySelector("script")).toBeNull();
    expect(onHoverAmmo).toHaveBeenCalledWith(ammoA);

    act(() => {
      svg!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: cx, clientY: cy }));
    });
    expect(onAmmoClick).toHaveBeenCalledTimes(1);
    expect(onAmmoClick).toHaveBeenCalledWith(ammoA);

    // Debounces duplicate click within 400ms
    act(() => {
      svg!.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: cx, clientY: cy }));
    });
    expect(onAmmoClick).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
  });

  it("excludes ammo with unknown penetration or damage from scatter points while keeping real zero", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const unknownPen = makeAmmo({
      id: "unk-pen",
      penetration: 0,
      damage: 50,
      unknown_fields: ["penetration"],
    } as Partial<TarkovAmmoItem>);
    const unknownDmg = makeAmmo({
      id: "unk-dmg",
      penetration: 30,
      damage: 0,
      unknown_fields: ["damage"],
    } as Partial<TarkovAmmoItem>);
    const realZero = makeAmmo({
      id: "real-zero",
      penetration: 0,
      damage: 0,
      armor_damage: 0,
      unknown_fields: [],
    } as Partial<TarkovAmmoItem>);

    act(() => {
      root.render(
        createElement(TarkovAmmoScatterChart, {
          data: [unknownPen, unknownDmg, realZero],
          axisMax: { x: 70, y: 120 },
          height: 400,
        }),
      );
    });

    const circles = container.querySelectorAll("circle");
    expect(circles.length).toBe(1);

    act(() => {
      root.unmount();
    });
  });
});
