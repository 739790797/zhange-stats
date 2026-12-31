import { describe, expect, it } from "vitest";
import {
  allPresentLootLooseKindsOn,
  anyPresentLootLooseKindOn,
  buildLootLooseCategoryIndex,
  buildLootLooseFilterTree,
  buildLootLooseSeasonDocIndex,
  isLootLooseKindOn,
  isLootLooseSeasonDocKind,
  LOOT_LOOSE_ELECTRONIC_KEYS_KIND,
  LOOT_LOOSE_MECHANICAL_KEYS_KIND,
  LOOT_LOOSE_OTHER_KIND,
  LOOT_LOOSE_SEASON_DOCS_KIND,
  lootItemFromChip,
  lootLooseBroadCategoryFromItem,
  lootLooseFilterParentOn,
  lootLooseKindFromItem,
  lootLooseKindLabel,
  lootLooseKindsOfRow,
  lootLooseKindsPresent,
  lootLooseMarkerIconUrl,
  lootLooseMarkerVisual,
  lootLooseRowVisible,
  lootLooseSeasonDocKind,
  prioritizeLootLooseItems,
  tarkovLootLooseTooltipHtml,
  tarkovLooseLootKindIconUrl,
  withLootLooseKindFlags,
} from "./tarkovMapLootLoose";

const VALUABLES = "5b47574386f77428ca22b2f1";
const MECHANICAL_KEYS = LOOT_LOOSE_MECHANICAL_KEYS_KIND;
const ELECTRONIC_KEYS = LOOT_LOOSE_ELECTRONIC_KEYS_KIND;
const KEYS_ROOT = "5b47574386f77428ca22b342";
const DOC_FINANCE_ID = "6a31807f17005505b70d5827";
const DOC_PROJECT_ID = "6a3181f178450ec91c0ea1aa";
const DOC_STAFF_ID = "6a3182b72fd891345e047eef";
const DOC_FINANCE_KIND = lootLooseSeasonDocKind(DOC_FINANCE_ID);
const DOC_PROJECT_KIND = lootLooseSeasonDocKind(DOC_PROJECT_ID);
const DOC_STAFF_KIND = lootLooseSeasonDocKind(DOC_STAFF_ID);

describe("tarkov map loot loose kinds", () => {
  it("uses handbookCategories[0] like tarkov.dev and supports root-first fallback", () => {
    expect(
      lootLooseKindFromItem({
        handbook_ids: [MECHANICAL_KEYS, KEYS_ROOT],
      }),
    ).toBe(MECHANICAL_KEYS);
    expect(
      lootLooseKindFromItem({
        handbook_ids: [KEYS_ROOT, MECHANICAL_KEYS],
      }),
    ).toBe(MECHANICAL_KEYS);
    expect(lootLooseKindLabel(MECHANICAL_KEYS)).toBe("机械钥匙");
    expect(lootLooseKindLabel(VALUABLES)).toBe("贵重物品");
  });

  it("falls back to other when handbook is missing", () => {
    expect(lootLooseKindFromItem({ handbook_ids: [] })).toBe(LOOT_LOOSE_OTHER_KIND);
    expect(lootLooseKindLabel("unknown")).toBe("其他");
  });

  it("lists a pile on every item category it contains", () => {
    expect(
      lootLooseKindsOfRow({
        items: [{ handbook_ids: [VALUABLES] }, { handbook_ids: [MECHANICAL_KEYS] }],
      }).sort(),
    ).toEqual([MECHANICAL_KEYS, VALUABLES].sort());
  });

  it("orders present kinds like the tarkov.dev legend", () => {
    expect(
      lootLooseKindsPresent([
        { items: [{ handbook_ids: [MECHANICAL_KEYS] }] },
        { items: [{ handbook_ids: [VALUABLES] }] },
      ]),
    ).toEqual([VALUABLES, MECHANICAL_KEYS]);
  });

  it("shows a mixed pile if any of its categories is on", () => {
    const row = {
      items: [{ handbook_ids: [VALUABLES] }, { handbook_ids: [MECHANICAL_KEYS] }],
    };
    expect(lootLooseRowVisible(row, { [VALUABLES]: true })).toBe(true);
    expect(lootLooseRowVisible(row, { [MECHANICAL_KEYS]: false })).toBe(false);
  });

  it("uses tarkov.dev handbook category icons", () => {
    expect(tarkovLooseLootKindIconUrl(VALUABLES)).toBe(
      "https://assets.tarkov.dev/handbook-category-5b47574386f77428ca22b2f1-icon.webp",
    );
    expect(tarkovLooseLootKindIconUrl(MECHANICAL_KEYS)).toBe(
      "https://assets.tarkov.dev/handbook-category-5c518ec986f7743b68682ce2-icon.webp",
    );
    expect(tarkovLooseLootKindIconUrl(LOOT_LOOSE_OTHER_KIND)).toBe(
      "https://assets.tarkov.dev/handbook-category-5b47574386f77428ca22b2f4-icon.webp",
    );
    expect(tarkovLooseLootKindIconUrl("unknown")).toBe("/tarkov/map-icons/loose_loot.png");
  });

  it("uses transparent item art for single-item spawns, category icon for single-category piles, and always loose_loot.png for mixed piles", () => {
    const singleFuel = lootLooseMarkerVisual({
      items: [
        {
          id: "544fb62a4bdc2dfb738b4568",
          icon_link: "https://assets.tarkov.dev/fuel-icon.webp",
          handbook_ids: [VALUABLES],
        },
      ],
    });
    expect(singleFuel).toEqual({
      iconUrl: "https://assets.tarkov.dev/fuel-base-image.webp",
      fallbackIconUrls: [
        "https://assets.tarkov.dev/handbook-category-5b47574386f77428ca22b2f1-icon.webp",
        "/tarkov/map-icons/loose_loot.png",
      ],
      isItemArt: true,
    });

    const singleSeasonDoc = lootLooseMarkerVisual({
      items: [
        {
          id: "6a31807f17005505b70d5827",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
      ],
    });
    expect(singleSeasonDoc).toEqual({
      iconUrl: "https://assets.tarkov.dev/6a31807f17005505b70d5827-base-image.webp",
      fallbackIconUrls: [
        "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
        "/tarkov/map-icons/loose_loot.png",
      ],
      isItemArt: true,
    });

    // 纯多份不同赛季文件点位仍使用「赛季文件」大类图标（不退化成 loose_loot.png）
    expect(
      lootLooseMarkerVisual({
        items: [
          {
            id: DOC_FINANCE_ID,
            name: "财务文件（第 1 赛季）",
            handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
          },
          {
            id: DOC_PROJECT_ID,
            name: "项目文件（第 1 赛季）",
            handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
          },
        ],
      }),
    ).toEqual({
      iconUrl: "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
      fallbackIconUrls: ["/tarkov/map-icons/loose_loot.png"],
      isItemArt: false,
    });

    // 多件同类保持分类图标；多件跨类一律使用通用混刷图标 loose_loot.png
    expect(
      lootLooseMarkerVisual({
        items: [{ handbook_ids: [VALUABLES] }, { handbook_ids: [VALUABLES] }],
      }),
    ).toEqual({
      iconUrl: "https://assets.tarkov.dev/handbook-category-5b47574386f77428ca22b2f1-icon.webp",
      fallbackIconUrls: ["/tarkov/map-icons/loose_loot.png"],
      isItemArt: false,
    });
    expect(
      lootLooseMarkerIconUrl({
        items: [
          { id: DOC_FINANCE_ID, handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND] },
          { id: "poster-1", handbook_ids: [LOOT_LOOSE_OTHER_KIND] },
        ],
      }),
    ).toBe("/tarkov/map-icons/loose_loot.png");
  });

  it("merges 3rd-level map keys back into flat mechanical/electronic keys and splits season docs per item", () => {
    const MAP_KEY_CUSTOMS = "6ae9afa6101e42b73806ad5b";
    const MAP_KEY_LAB = "6ae9b4b1101e42b73806ad5d";
    const ELEC_KEY_LAB = "6ae9b5f7d6396f84c10e307c";
    const DOC_S2_ID = "6b0000000000000000000002";

    const index = buildLootLooseCategoryIndex([
      {
        id: LOOT_LOOSE_SEASON_DOCS_KIND,
        name: "赛季文件",
        parent_id: "",
        normalized_name: "battle-pass-documents",
        icon_link: "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
      },
      { id: MAP_KEY_CUSTOMS, name: "[!] 海关", parent_id: MECHANICAL_KEYS },
      { id: MAP_KEY_LAB, name: "实验室 [!]", parent_id: MECHANICAL_KEYS },
      { id: ELEC_KEY_LAB, name: "实验室 [!]", parent_id: ELECTRONIC_KEYS },
      { id: MECHANICAL_KEYS, name: "机械钥匙", parent_id: KEYS_ROOT },
      { id: ELECTRONIC_KEYS, name: "电子钥匙", parent_id: KEYS_ROOT },
      { id: KEYS_ROOT, name: "钥匙", parent_id: "" },
    ]);

    // 3 级地图钥匙统一归并回机械/电子钥匙（无论带不带 categoryIndex）
    expect(lootLooseKindFromItem({ handbook_ids: [MAP_KEY_CUSTOMS] }, index)).toBe(MECHANICAL_KEYS);
    expect(lootLooseKindFromItem({ handbook_ids: [ELEC_KEY_LAB] }, index)).toBe(ELECTRONIC_KEYS);
    expect(lootLooseKindFromItem({ handbook_ids: [MAP_KEY_CUSTOMS, MECHANICAL_KEYS] })).toBe(
      MECHANICAL_KEYS,
    );

    // 赛季文件按具体物品拆分为 doc:<itemId>，缺 id 时回退大类 ID
    expect(
      lootLooseKindFromItem(
        {
          id: DOC_FINANCE_ID,
          name: "财务文件（第 1 赛季）",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
        index,
      ),
    ).toBe(DOC_FINANCE_KIND);
    expect(isLootLooseSeasonDocKind(DOC_FINANCE_KIND)).toBe(true);
    expect(DOC_FINANCE_KIND.length).toBeLessThanOrEqual(64);
    expect(lootLooseKindFromItem({ handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND] }, index)).toBe(
      LOOT_LOOSE_SEASON_DOCS_KIND,
    );
    expect(
      lootLooseBroadCategoryFromItem(
        { id: DOC_FINANCE_ID, handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND] },
        index,
      ),
    ).toBe(LOOT_LOOSE_SEASON_DOCS_KIND);

    // 纯多把不同地图的机械钥匙仍按「机械钥匙」大类展示标点图标
    expect(
      lootLooseMarkerIconUrl(
        {
          items: [
            { id: "k1", handbook_ids: [MAP_KEY_CUSTOMS] },
            { id: "k2", handbook_ids: [MAP_KEY_LAB] },
          ],
        },
        index,
      ),
    ).toBe("https://assets.tarkov.dev/handbook-category-5c518ec986f7743b68682ce2-icon.webp");

    const rows = [
      { items: [{ id: "k1", handbook_ids: [MAP_KEY_CUSTOMS] }] },
      { items: [{ id: "k2", handbook_ids: [MAP_KEY_LAB] }] },
      { items: [{ id: "k3", handbook_ids: [MECHANICAL_KEYS] }] },
      { items: [{ id: "k4", handbook_ids: [ELEC_KEY_LAB] }] },
      {
        items: [
          {
            id: DOC_S2_ID,
            name: "情报档案（第 2 赛季）",
            handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
          },
          {
            id: DOC_PROJECT_ID,
            name: "项目文件（第 1 赛季）",
            handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
          },
          {
            id: DOC_FINANCE_ID,
            name: "财务文件（第 1 赛季）",
            handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
          },
        ],
      },
    ];
    const seasonDocs = buildLootLooseSeasonDocIndex(rows, index);
    const kinds = lootLooseKindsPresent(rows, index);
    const tree = buildLootLooseFilterTree(kinds, index, seasonDocs);

    // 赛季文件为置顶可折叠分组；机械钥匙与电子钥匙为普通单层 leaf
    expect(
      tree.map((n) => (n.type === "leaf" ? `${n.type}:${n.kind}` : `${n.type}:${n.groupId}`)),
    ).toEqual([
      `group:${LOOT_LOOSE_SEASON_DOCS_KIND}`,
      `leaf:${ELECTRONIC_KEYS}`,
      `leaf:${MECHANICAL_KEYS}`,
    ]);
    const docGroup = tree[0];
    expect(docGroup?.type).toBe("group");
    if (docGroup?.type === "group") {
      expect(docGroup.label).toBe("赛季文件");
      expect(docGroup.iconUrl).toBe(
        "https://assets.tarkov.dev/handbook-category-6a35427afc3f27b15905a876-icon.webp",
      );
      // 第 1 赛季在前（按中文名稳定排序），第 2 赛季自动追加在后
      expect(docGroup.children.map((c) => c.kind)).toEqual([
        DOC_FINANCE_KIND,
        DOC_PROJECT_KIND,
        lootLooseSeasonDocKind(DOC_S2_ID),
      ]);
      expect(docGroup.children[0]).toEqual({
        kind: DOC_FINANCE_KIND,
        label: "财务文件（第 1 赛季）",
        iconUrl: `https://assets.tarkov.dev/${DOC_FINANCE_ID}-base-image.webp`,
        fallbackIconUrls: [
          `https://assets.tarkov.dev/${DOC_FINANCE_ID}-icon.webp`,
          "/tarkov/map-icons/loose_loot.png",
        ],
        isItemArt: true,
      });
    }

    // 单勾「财务文件（第 1 赛季）」时：同时刷财务文件+项目文件+海报的混刷点可见，图标仍为 loose_loot.png，气泡仅置顶财务文件
    const mixedRow = {
      items: [
        { id: "poster-1", name: "海报", handbook_ids: [LOOT_LOOSE_OTHER_KIND] },
        {
          id: DOC_PROJECT_ID,
          name: "项目文件（第 1 赛季）",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
        {
          id: DOC_FINANCE_ID,
          name: "财务文件（第 1 赛季）",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
      ],
    };
    const onlyFinanceFlags = {
      [DOC_FINANCE_KIND]: true,
      [DOC_PROJECT_KIND]: false,
      [LOOT_LOOSE_OTHER_KIND]: false,
    };
    expect(lootLooseRowVisible(mixedRow, onlyFinanceFlags, index)).toBe(true);
    expect(
      lootLooseRowVisible(
        {
          items: [
            {
              id: DOC_PROJECT_ID,
              name: "项目文件（第 1 赛季）",
              handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
            },
          ],
        },
        onlyFinanceFlags,
        index,
      ),
    ).toBe(false);
    expect(lootLooseMarkerIconUrl(mixedRow, index)).toBe("/tarkov/map-icons/loose_loot.png");
    expect(prioritizeLootLooseItems(mixedRow.items, onlyFinanceFlags, index)[0]?.id).toBe(
      DOC_FINANCE_ID,
    );
  });

  it("stays compatible with legacy season-doc and 3rd-level map key preferences", () => {
    const MAP_KEY_CUSTOMS = "6ae9afa6101e42b73806ad5b";
    const index = buildLootLooseCategoryIndex([
      { id: MAP_KEY_CUSTOMS, name: "海关", parent_id: MECHANICAL_KEYS },
      { id: MECHANICAL_KEYS, name: "机械钥匙", parent_id: KEYS_ROOT },
      { id: ELECTRONIC_KEYS, name: "电子钥匙", parent_id: KEYS_ROOT },
    ]);
    const present = [
      DOC_FINANCE_KIND,
      DOC_PROJECT_KIND,
      DOC_STAFF_KIND,
      MECHANICAL_KEYS,
      VALUABLES,
    ];

    // 旧偏好只存了赛季文件大类 ID=true：自动视为启用当前图全部赛季文件
    const legacySeasonFlags = { [LOOT_LOOSE_SEASON_DOCS_KIND]: true };
    expect(isLootLooseKindOn(legacySeasonFlags, DOC_FINANCE_KIND, index)).toBe(true);
    expect(isLootLooseKindOn(legacySeasonFlags, DOC_PROJECT_KIND, index)).toBe(true);
    expect(anyPresentLootLooseKindOn(legacySeasonFlags, present, index)).toBe(true);
    expect(
      allPresentLootLooseKindsOn(
        legacySeasonFlags,
        [DOC_FINANCE_KIND, DOC_PROJECT_KIND, DOC_STAFF_KIND],
        index,
      ),
    ).toBe(true);
    expect(
      lootLooseFilterParentOn(true, [DOC_FINANCE_KIND, DOC_PROJECT_KIND], legacySeasonFlags, index),
    ).toBe(true);

    // 展开取消其中 1 份文件时，平滑迁移为具体 doc:<id> 键并移除旧大类键，不冗余写入 false
    const afterUncheckProject = withLootLooseKindFlags(
      legacySeasonFlags,
      [DOC_PROJECT_KIND],
      false,
      { layerWasOn: true, presentKinds: present, categoryIndex: index },
    );
    expect(afterUncheckProject[LOOT_LOOSE_SEASON_DOCS_KIND]).toBeUndefined();
    expect(afterUncheckProject[DOC_FINANCE_KIND]).toBe(true);
    expect(afterUncheckProject[DOC_PROJECT_KIND]).toBeUndefined();
    expect(isLootLooseKindOn(afterUncheckProject, DOC_PROJECT_KIND, index)).toBe(false);
    expect(afterUncheckProject[DOC_STAFF_KIND]).toBe(true);
    expect(Object.values(afterUncheckProject).every((v) => v === true)).toBe(true);

    // 图层关闭态下单勾 1 份文件：不连带复活旧大类键或其余散落物，且不写入冗余 false 键
    const fromOff = withLootLooseKindFlags(
      { [LOOT_LOOSE_SEASON_DOCS_KIND]: true, [VALUABLES]: true },
      [DOC_FINANCE_KIND],
      true,
      { layerWasOn: false, presentKinds: present, categoryIndex: index },
    );
    expect(fromOff).toEqual({ [DOC_FINANCE_KIND]: true });
    expect(isLootLooseKindOn(fromOff, DOC_PROJECT_KIND, index)).toBe(false);
    expect(isLootLooseKindOn(fromOff, VALUABLES, index)).toBe(false);

    // 旧偏好残留 3 级地图钥匙 ID：机械钥匙正常生效，且取消时自动清理残留旧键与冗余 false
    const legacyKeyFlags = { [MAP_KEY_CUSTOMS]: true };
    expect(isLootLooseKindOn(legacyKeyFlags, MECHANICAL_KEYS, index)).toBe(true);
    expect(isLootLooseKindOn(legacyKeyFlags, ELECTRONIC_KEYS, index)).toBe(false);
    const afterKeyOff = withLootLooseKindFlags(legacyKeyFlags, [MECHANICAL_KEYS], false, {
      layerWasOn: true,
      presentKinds: present,
      categoryIndex: index,
    });
    expect(afterKeyOff).toEqual({});
    expect(isLootLooseKindOn(afterKeyOff, MECHANICAL_KEYS, index)).toBe(false);

    // 显式关闭机械钥匙优先级高于遗留 3 级钥匙 ID
    expect(
      isLootLooseKindOn(
        { [MAP_KEY_CUSTOMS]: true, [MECHANICAL_KEYS]: false },
        MECHANICAL_KEYS,
        index,
      ),
    ).toBe(false);
  });
});

describe("tarkov loot loose tooltip html", () => {
  const classes = {
    tip: "lootTip",
    icon: "lootIcon",
    item: "lootItem",
    card: "lootCard",
    single: "lootSingle",
    section: "lootSection",
    sectionTitle: "lootSectionTitle",
    sectionGrid: "lootSectionGrid",
    matchedItem: "lootMatched",
  };

  it("renders single-item spawns directly as [transparent image + full name] without secondary hover", () => {
    const html = tarkovLootLooseTooltipHtml(
      [
        {
          id: "6a31807f17005505b70d5827",
          name: "财务文件（第 1 赛季）",
          short_name: "财务文件",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
      ],
      classes,
    );
    expect(html).toContain('data-loot-single="1"');
    expect(html).toContain("https://assets.tarkov.dev/6a31807f17005505b70d5827-base-image.webp");
    expect(html).toContain(
      'data-fallback-src="https://assets.tarkov.dev/6a31807f17005505b70d5827-icon.webp"',
    );
    expect(html).toContain("财务文件（第 1 赛季）");
    expect(html).toContain('data-tarkov-loot-item="6a31807f17005505b70d5827"');
    expect(html).not.toContain('role="tooltip"');
  });

  it("renders multi-item piles with transparent base images and splits matched vs other mixed items by specific season doc", () => {
    const html = tarkovLootLooseTooltipHtml(
      [
        {
          id: "544fb62a4bdc2dfb738b4568",
          name: "野营燃料桶",
          icon_link: "https://assets.tarkov.dev/fuel-icon.webp",
          handbook_ids: [LOOT_LOOSE_OTHER_KIND],
          types: ["barter"],
        },
        {
          id: DOC_PROJECT_ID,
          name: "项目文件（第 1 赛季）",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
        {
          id: DOC_FINANCE_ID,
          name: "财务文件（第 1 赛季）",
          handbook_ids: [LOOT_LOOSE_SEASON_DOCS_KIND],
        },
      ],
      classes,
      {
        activeFlags: {
          [DOC_FINANCE_KIND]: true,
          [DOC_PROJECT_KIND]: false,
          [LOOT_LOOSE_OTHER_KIND]: false,
        },
      },
    );
    expect(html).toContain('data-loot-mixed="1"');
    expect(html).toContain("命中当前筛选（1）");
    expect(html).toContain("同点位其他混刷物品（2）");
    expect(html).toContain('data-loot-matched="1"');
    expect(html).toContain("https://assets.tarkov.dev/fuel-base-image.webp");
    expect(html).toContain('data-fallback-src="https://assets.tarkov.dev/fuel-icon.webp"');
    expect(html.indexOf("财务文件（第 1 赛季）")).toBeLessThan(
      html.indexOf("项目文件（第 1 赛季）"),
    );
    expect(html.indexOf("财务文件（第 1 赛季）")).toBeLessThan(html.indexOf("野营燃料桶"));
  });

  it("falls back to the generic loot icon when the pile is empty", () => {
    const html = tarkovLootLooseTooltipHtml([], classes);
    expect(html).toContain("/tarkov/map-icons/loose_loot.png");
    expect(html).toContain("散落物");
    expect(html).not.toContain("data-tarkov-loot-item=");
  });

  it("reads an item chip for map navigation", () => {
    expect(
      lootItemFromChip({
        getAttribute: (name) =>
          name === "data-tarkov-loot-item"
            ? "544fb62a4bdc2dfb738b4568"
            : name === "data-tarkov-loot-types"
              ? "barter,keys"
              : name === "data-tarkov-loot-handbook"
                ? "5b47574386f77428ca22b344"
                : null,
      }),
    ).toEqual({
      id: "544fb62a4bdc2dfb738b4568",
      types: ["barter", "keys"],
      handbookIds: ["5b47574386f77428ca22b344"],
    });
    expect(
      lootItemFromChip({
        getAttribute: () => "",
      }),
    ).toBeNull();
  });

  it("escapes single quotes in loot tooltip html via shared escapeHtml", () => {
    const html = tarkovLootLooseTooltipHtml([{ id: "i'1", name: "O'Neil's Key" }], classes);
    expect(html).toContain("O&#39;Neil&#39;s Key");
    expect(html).toContain('data-tarkov-loot-item="i&#39;1"');
  });

  it("escapes ampersands and quotes in data-loot-meta exactly once (no double escaping)", () => {
    const html = tarkovLootLooseTooltipHtml(
      [
        {
          id: "item-1",
          name: 'R&D "Alpha" Document',
          short_name: 'R&D "A"',
          count: 2,
        },
        {
          id: "item-2",
          name: "Other Item",
        },
      ],
      { ...classes, cardMeta: "lootMeta" },
    );
    expect(html).toContain('data-loot-meta="R&amp;D &quot;A&quot; · ×2"');
    expect(html).toContain('<span class="lootMeta">R&amp;D &quot;A&quot; · ×2</span>');
    expect(html).not.toContain("&amp;amp;");
    expect(html).not.toContain("&amp;quot;");
  });

  it("paginates giant loose-loot piles and defers card image loading", () => {
    const items = Array.from({ length: 40 }, (_, i) => ({
      id: `item-${i}`,
      name: `物品 ${i}`,
      icon_link: `https://assets.tarkov.dev/item-${i}-icon.webp`,
    }));
    const paged = tarkovLootLooseTooltipHtml(
      items,
      { ...classes, grid: "lootGrid", footer: "lootFooter", moreBtn: "lootMoreBtn" },
      { limit: 24 },
    );
    expect(paged).toContain('loading="lazy"');
    expect(paged).toContain('data-card-src="https://assets.tarkov.dev/item-0-base-image.webp"');
    expect(paged).toContain('data-tarkov-loot-more="next"');
    expect(paged).toContain('data-tarkov-loot-more="all"');
    expect(paged).toContain("已显示 24/40 件");
    expect(paged).not.toContain('data-tarkov-loot-item="item-30"');

    const full = tarkovLootLooseTooltipHtml(
      items,
      { ...classes, grid: "lootGrid", footer: "lootFooter", moreBtn: "lootMoreBtn" },
      { limit: 40 },
    );
    expect(full).toContain('data-tarkov-loot-item="item-39"');
    expect(full).not.toContain("data-tarkov-loot-more=");
  });
});
