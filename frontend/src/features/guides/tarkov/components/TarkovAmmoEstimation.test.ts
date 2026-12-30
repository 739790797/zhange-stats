// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import type { TarkovAmmoItem, TarkovBossGearSlot } from "@/features/guides/tarkov/api/guidesApi";
import { TarkovAmmoWikiTable } from "@/features/guides/tarkov/components/TarkovAmmoWikiTable";
import { TarkovBossEquipment } from "@/features/guides/tarkov/components/TarkovBossEquipment";
import { ARMOR_EFFECT_ESTIMATED_TITLE } from "@/features/guides/tarkov/model/tarkovAmmoArmorEffect";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(() => {
  if (!window.matchMedia) {
    window.matchMedia = (query: string) =>
      ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }) as MediaQueryList;
  }
});

describe("RF-093 unified armor effect estimation labels", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("uses 对护甲效果（估） in both normal and compact TarkovAmmoWikiTable and shows — for unknown stats", () => {
    const ammoRows: TarkovAmmoItem[] = [
      {
        id: "ammo-known",
        name: "Known",
        short_name: "KN",
        caliber: "Caliber545x39",
        damage: 45,
        penetration: 40,
        armor_damage: 38,
        unknown_fields: [],
      } as unknown as TarkovAmmoItem,
      {
        id: "ammo-unknown",
        name: "Unknown",
        short_name: "UN",
        caliber: "Caliber545x39",
        damage: 45,
        penetration: 0,
        armor_damage: 0,
        unknown_fields: ["penetration"],
      } as unknown as TarkovAmmoItem,
    ];

    for (const compact of [false, true]) {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      act(() => {
        root.render(
          createElement(
            MemoryRouter,
            null,
            createElement(TarkovAmmoWikiTable, { data: ammoRows, compact }),
          ),
        );
      });
      expect(container.textContent).toContain(ARMOR_EFFECT_ESTIMATED_TITLE);
      const unavailable = container.querySelector(
        `[aria-label="${ARMOR_EFFECT_ESTIMATED_TITLE}：缺少数据无法估算"]`,
      );
      expect(unavailable).not.toBeNull();
      act(() => root.unmount());
      container.remove();
    }
  });

  it("uses 对护甲效果（估） aria-label in TarkovBossEquipment and omits strips for unknown stats", () => {
    const slots: TarkovBossGearSlot[] = [
      {
        key: "gun",
        label: "主武器",
        items: [
          {
            item_id: "gun-1",
            name: "AK-74N",
            short_name: "AK-74N",
            icon_link: "",
            count: 1,
            types: ["gun"],
            contains: [
              {
                item_id: "ammo-ok",
                kind: "ammo",
                name: "5.45 BP",
                short_name: "BP",
                icon_link: "",
                count: 1,
                types: ["ammo"],
                damage: 48,
                penetration: 45,
                armor_damage: 41,
              },
              {
                item_id: "ammo-unk",
                kind: "ammo",
                name: "5.45 Unknown",
                short_name: "UN",
                icon_link: "",
                count: 1,
                types: ["ammo"],
                damage: 48,
                penetration: null,
                armor_damage: 41,
              },
            ],
          },
        ],
      },
    ];

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(TarkovBossEquipment, { slots })));
    });

    expect(
      container.querySelector(`[aria-label="${ARMOR_EFFECT_ESTIMATED_TITLE}"]`),
    ).not.toBeNull();
    expect(
      container.querySelector(`[aria-label="${ARMOR_EFFECT_ESTIMATED_TITLE}：缺少数据无法估算"]`),
    ).not.toBeNull();
    act(() => root.unmount());
  });
});
