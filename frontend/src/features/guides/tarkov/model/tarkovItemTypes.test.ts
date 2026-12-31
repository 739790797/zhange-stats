import { describe, expect, it } from "vitest";
import {
  allItemPages,
  catalogPageForBrowse,
  catalogPresetSlug,
  findHandbookChild,
  handbookCategoryFromIds,
  handbookHrefFromCategoryId,
  itemBrowseKind,
  itemHrefFromTypes,
  itemHrefFromTypesOrHandbook,
  itemListingHref,
  itemPageBySlug,
  itemSlugFromHandbookIds,
  itemTypeHrefFromTypes,
  itemTypeLabelFromTypes,
  mergeLegacyItemRedirectHref,
  resolveLegacyItemsHubRedirect,
  TARKOV_ITEM_LEAVES,
} from "./tarkovItemTypes";

describe("itemPageBySlug", () => {
  it("resolves handbook roots and top-nav leaves", () => {
    expect(itemPageBySlug("gear")?.panel).toBe("catalog");
    expect(itemPageBySlug("ammo")?.panel).toBe("ammo");
    expect(itemPageBySlug("guns")?.panel).toBe("guns");
    expect(itemPageBySlug("headsets")?.label).toBe("耳机");
    expect(itemPageBySlug("pistol-grips")?.types).toContain("pistolGrip");
    expect(itemPageBySlug("suppressors")?.types).toContain("suppressor");
    expect(itemPageBySlug("headsets")?.types).toContain("headphones");
    expect(itemPageBySlug("ammo-packs")?.types).toContain("ammoBox");
    expect(itemPageBySlug("melee")?.types).toContain("melee");
    expect(itemPageBySlug("ammo-packs")?.categoryIds).toContain("5b47574386f77428ca22b33c");
    expect(itemPageBySlug("melee")?.categoryIds).toContain("5b5f7a0886f77409407a7f96");
    expect(itemPageBySlug("battle-pass")?.label).toBe("赛季文件");
    expect(itemPageBySlug("battle-pass")?.categoryIds).toContain("6a35427afc3f27b15905a876");
    expect(itemPageBySlug("battle-pass")?.types).toContain("poster");
    expect(itemPageBySlug("helmets")?.types).toEqual(["helmet"]);
    expect(itemPageBySlug("helmets")?.categoryIds).toContain("5b47574386f77428ca22b330");
    const mods = itemPageBySlug("weapon-mods");
    expect(mods?.children.map((c) => c.label)).toEqual(["装备配件", "功能模块", "基础部件"]);
    expect(mods?.children[0]?.children?.map((c) => c.label)).toContain("手枪式握把");
    expect(mods?.categoryIds).toContain("5b5f731a86f774093e6cb4f9");
    expect(itemPageBySlug("pistol-grips")?.categoryIds).toContain("5b5f761f86f774094242f1a1");
  });

  it("maps gun aliases", () => {
    expect(itemPageBySlug("weapons")?.slug).toBe("guns");
  });
});

describe("itemHrefFromTypes", () => {
  it("picks ammo/guns/keys then falls back to barter", () => {
    expect(itemHrefFromTypes("a1", ["ammo"])).toBe("/guides/tarkov/items/ammo/a1");
    expect(itemHrefFromTypes("p1", ["ammoBox"])).toBe("/guides/tarkov/items/ammo-packs/p1");
    expect(itemHrefFromTypes("m1", ["melee"])).toBe("/guides/tarkov/items/melee/m1");
    expect(itemHrefFromTypes("g1", ["gun"])).toBe("/guides/tarkov/items/guns/g1");
    expect(itemHrefFromTypes("r1", ["preset", "rig"])).toBe("/guides/tarkov/items/rigs/r1");
    expect(itemHrefFromTypes("k1", ["keys"])).toBe("/guides/tarkov/items/keys/k1");
    expect(itemHrefFromTypes("s1", ["suppressor"])).toBe("/guides/tarkov/items/suppressors/s1");
    expect(itemHrefFromTypes("h1", ["headphones"])).toBe("/guides/tarkov/items/headsets/h1");
    expect(itemHrefFromTypes("p-default", ["preset"])).toBe("/guides/tarkov/items/guns/p-default");
  });

  it("reads a category label and listing href from item types", () => {
    expect(itemTypeLabelFromTypes(["suppressor"])).toBe("消音器");
    expect(itemTypeHrefFromTypes(["suppressor"])).toBe(itemListingHref("suppressors"));
    expect(itemTypeHrefFromTypes(["suppressor"])).toBe(
      "/guides/tarkov/items/weapon-mods?child=5b5f731a86f774093e6cb4f9",
    );
    expect(itemTypeHrefFromTypes(["rig"])).toBe(
      "/guides/tarkov/items/gear?child=5b5f6f8786f77447ed563642",
    );
  });
});

describe("handbookCategoryFromIds", () => {
  it("prefers the handbook child over the parent root", () => {
    expect(
      handbookCategoryFromIds(["5b47574386f77428ca22b33e", "5b47574386f77428ca22b2ef"]),
    ).toEqual({
      id: "5b47574386f77428ca22b2ef",
      label: "电子产品",
      order: 13_004,
    });
  });

  it("prefers weapon-mod leaves over the three parent groups", () => {
    expect(
      handbookCategoryFromIds([
        "5b5f71a686f77447ed5636ab",
        "5b5f71b386f774093f2ecf11",
        "5b5f724186f77447ed5636ad",
        "5b5f731a86f774093e6cb4f9",
      ]),
    ).toMatchObject({
      id: "5b5f731a86f774093e6cb4f9",
      label: "消音器",
    });
  });

  it("falls back to the root and ignores unknown ids", () => {
    expect(handbookCategoryFromIds(["5b47574386f77428ca22b342"])).toEqual({
      id: "5b47574386f77428ca22b342",
      label: "钥匙",
      order: 6_000,
    });
    expect(handbookCategoryFromIds(["missing", ""])).toBeNull();
    expect(handbookCategoryFromIds([])).toBeNull();
  });
});

describe("handbookHrefFromCategoryId", () => {
  it("skips generic Item nodes and maps handbook roots", () => {
    expect(handbookHrefFromCategoryId("54009119af1c881c07000029")).toBeNull();
    expect(handbookHrefFromCategoryId("5b47574386f77428ca22b342")).toBe(
      "/guides/tarkov/items/keys",
    );
    expect(handbookHrefFromCategoryId("5b47574386f77428ca22b33c")).toBe(
      "/guides/tarkov/items/ammo?child=5b47574386f77428ca22b33c",
    );
    expect(handbookHrefFromCategoryId("5b5f7a0886f77409407a7f96")).toBe(
      "/guides/tarkov/items/guns?child=5b5f7a0886f77409407a7f96",
    );
  });

  it("maps weapon-mod leaves to dedicated pages or the mods catalog", () => {
    expect(handbookHrefFromCategoryId("5b5f731a86f774093e6cb4f9")).toBe(
      "/guides/tarkov/items/weapon-mods?child=5b5f731a86f774093e6cb4f9",
    );
    expect(handbookHrefFromCategoryId("5b5f754a86f774094242f19b")).toBe(
      "/guides/tarkov/items/weapon-mods?child=5b5f754a86f774094242f19b",
    );
  });
});

describe("itemListingHref / catalog columns follow the selected child", () => {
  it("sends leaf listings to the handbook parent with child=", () => {
    expect(itemListingHref("rigs")).toBe(
      "/guides/tarkov/items/gear?child=5b5f6f8786f77447ed563642",
    );
    expect(itemListingHref("helmets")).toBe(
      "/guides/tarkov/items/gear?child=5b47574386f77428ca22b330",
    );
    expect(itemListingHref("ammo-packs")).toBe(
      "/guides/tarkov/items/ammo?child=5b47574386f77428ca22b33c",
    );
    expect(itemListingHref("gear")).toBe("/guides/tarkov/items/gear");
  });

  it("switches ammo packs and melee to the catalog panel", () => {
    const ammo = itemPageBySlug("ammo");
    const guns = itemPageBySlug("guns");
    expect(ammo && guns).toBeTruthy();
    if (!ammo || !guns) return;
    const packs = findHandbookChild(ammo.children, "5b47574386f77428ca22b33c");
    const melee = findHandbookChild(guns.children, "5b5f7a0886f77409407a7f96");
    expect(itemBrowseKind(ammo, null)).toBe("ammo");
    expect(itemBrowseKind(ammo, packs || null)).toBe("catalog");
    expect(catalogPageForBrowse(ammo, packs || null).slug).toBe("ammo-packs");
    expect(itemBrowseKind(guns, null)).toBe("guns");
    expect(itemBrowseKind(guns, melee || null)).toBe("catalog");
  });

  it("uses the rig column preset when 战术胸挂 is selected on gear", () => {
    const gear = itemPageBySlug("gear");
    expect(gear).toBeTruthy();
    if (!gear) return;
    const rigs = findHandbookChild(gear.children, "5b5f6f8786f77447ed563642");
    expect(catalogPresetSlug(gear, null)).toBe("gear");
    expect(catalogPresetSlug(gear, rigs || null)).toBe("rigs");
  });

  it("lists gear children head-to-toe then carry", () => {
    expect(itemPageBySlug("gear")?.children.map((child) => child.label)).toEqual([
      "头部装备",
      "眼部装备",
      "面部装备",
      "战术胸挂",
      "防弹衣",
      "耳机",
      "背包",
      "容器",
      "安全箱",
      "装备组件",
    ]);
  });
});

describe("TARKOV_ITEM_LEAVES", () => {
  it("covers gear leaves and weapon-mod subtypes", () => {
    const slugs = TARKOV_ITEM_LEAVES.map((p) => p.slug);
    expect(slugs).toEqual(
      expect.arrayContaining([
        "headsets",
        "helmets",
        "glasses",
        "armors",
        "rigs",
        "backpacks",
        "containers",
        "grenades",
        "ammo-packs",
        "melee",
        "pistol-grips",
        "suppressors",
      ]),
    );
  });

  it("always has a category or type filter", () => {
    for (const page of allItemPages()) {
      if (page.panel !== "catalog") continue;
      const cats = page.categoryIds.filter(Boolean);
      const types = page.types?.filter(Boolean) ?? [];
      expect(page.categoryIds.every(Boolean)).toBe(true);
      expect(cats.length + types.length).toBeGreaterThan(0);
    }
  });

  it("encodes dynamic fallback slugs in item listing hrefs", () => {
    expect(itemListingHref("foo/bar?x=1")).toBe("/guides/tarkov/items/foo%2Fbar%3Fx%3D1");
  });
});

describe("resolveLegacyItemsHubRedirect (RF-149)", () => {
  const parse = (href: string) => {
    expect(href.match(/\?/g)?.length ?? 0).toBeLessThanOrEqual(1);
    const [pathname, qs = ""] = href.split("?");
    return { pathname, params: new URLSearchParams(qs) };
  };

  it("redirects legacy leaf tab without double question mark and preserves Chinese & special chars", () => {
    const href = resolveLegacyItemsHubRedirect(
      new URLSearchParams({
        tab: "helmets",
        page: "2",
        q: "头盔 A+B&C=1#x",
      }),
    );
    const { pathname, params } = parse(href);
    expect(pathname).toBe("/guides/tarkov/items/gear");
    expect(params.get("tab")).toBeNull();
    expect(params.get("child")).toBe(itemPageBySlug("helmets")?.categoryIds[0] ?? null);
    expect(params.get("page")).toBe("2");
    expect(params.get("q")).toBe("头盔 A+B&C=1#x");
  });

  it("gives explicit child precedence over legacy leaf tab and deduplicates repeated child params", () => {
    const paramsIn = new URLSearchParams("tab=helmets&child=explicit-1&child=explicit-2&page=3");
    const { pathname, params } = parse(resolveLegacyItemsHubRedirect(paramsIn));
    expect(pathname).toBe("/guides/tarkov/items/gear");
    expect(params.getAll("child")).toEqual(["explicit-1"]);
    expect(params.get("page")).toBe("3");
  });

  it("handles empty tab and empty child cleanly", () => {
    const emptyTab = parse(resolveLegacyItemsHubRedirect(new URLSearchParams("tab=&page=2")));
    expect(emptyTab.pathname).toBe("/guides/tarkov/items/gear");
    expect(emptyTab.params.get("tab")).toBeNull();
    expect(emptyTab.params.get("page")).toBe("2");

    const emptyChild = parse(
      resolveLegacyItemsHubRedirect(new URLSearchParams("tab=helmets&child=")),
    );
    expect(emptyChild.params.get("child")).toBe(itemPageBySlug("helmets")?.categoryIds[0] ?? null);
  });

  it("supports direct mergeLegacyItemRedirectHref for parentSlug redirects", () => {
    const href = mergeLegacyItemRedirectHref(
      "/guides/tarkov/items/gear",
      new URLSearchParams("child=&tag=a&tag=b&q=护甲"),
      { derivedChildId: "derived-id" },
    );
    const { pathname, params } = parse(href);
    expect(pathname).toBe("/guides/tarkov/items/gear");
    expect(params.get("child")).toBe("derived-id");
    expect(params.getAll("tag")).toEqual(["a", "b"]);
    expect(params.get("q")).toBe("护甲");
  });
});

describe("itemHrefFromTypesOrHandbook", () => {
  it("resolves loose-loot item routes from handbook_ids when types are omitted", () => {
    expect(itemSlugFromHandbookIds(["5b47574386f77428ca22b33a"])).toBe("meds");
    expect(itemSlugFromHandbookIds(["5c518ec986f7743b68682ce2"])).toBe("keys");
    expect(itemSlugFromHandbookIds(["5b5f731a86f774093e6cb4f9"])).toBe("suppressors");
    expect(itemSlugFromHandbookIds(["5b47574386f77428ca22b335"])).toBe("provisions");
    expect(itemSlugFromHandbookIds(["6a35427afc3f27b15905a876"])).toBe("battle-pass");
    expect(itemHrefFromTypesOrHandbook("item-doc", [], ["6a35427afc3f27b15905a876"])).toBe(
      "/guides/tarkov/items/battle-pass/item-doc",
    );
    expect(itemHrefFromTypesOrHandbook("item-med", [], ["5b47574386f77428ca22b33a"])).toBe(
      "/guides/tarkov/items/meds/item-med",
    );
    expect(itemHrefFromTypesOrHandbook("item-key", ["keys"], ["5b47574386f77428ca22b344"])).toBe(
      "/guides/tarkov/items/keys/item-key",
    );
    expect(itemHrefFromTypesOrHandbook("item-unknown", [], [])).toBe(
      "/guides/tarkov/items/barter/item-unknown",
    );
  });
});
