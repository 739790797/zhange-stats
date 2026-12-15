import { describe, expect, it, vi } from "vitest";
import { EQUIPMENT_DEFINITIONS } from "@/features/autochess/data/equipment";
import { STOCK_DEFINITIONS } from "@/features/autochess/data/freeMarket";
import { ROGUE_ITEM_DEFINITIONS } from "@/features/autochess/data/items";
import {
  buildPveOpponentForNode,
  buildPveOpponentForRound,
} from "@/features/autochess/data/pveWaves";
import { ALL_TRAIT_IDS, ROLE_META } from "@/features/autochess/data/traits";
import { UNIT_DEFINITIONS } from "@/features/autochess/data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  getAllManifestAssetKeys,
  getArenaBaseAssetUrl,
  getAssetUrlByKey,
  getManifestAssetEntry,
  getTileAssetUrl,
  getVfxAssetSpec,
  playAutochessSfx,
  preloadAutochessAssets,
  preloadUnitAnimAssets,
  resolveEquipmentDotSpec,
  resolveEquipmentIconAsset,
  resolveMerchantSpriteAsset,
  resolveRogueItemIconAsset,
  resolveRoleIconAsset,
  resolveStockIconAsset,
  resolveTraitIconAsset,
  resolveUnitAnimAsset,
  resolveUnitSpriteAsset,
  subscribeAutochessSfx,
} from "@/features/autochess/engine/assetLoader";
import type { RoleId } from "@/features/autochess/engine/types";

describe("assetLoader manifest coverage and resolution rules", () => {
  it("resolves every manifest key via Vite glob URL mapping", () => {
    const keys = getAllManifestAssetKeys();
    expect(keys.length).toBeGreaterThanOrEqual(99);

    for (const key of keys) {
      const entry = getManifestAssetEntry(key);
      expect(entry, `Missing entry for ${key}`).toBeDefined();
      const url = getAssetUrlByKey(key);
      expect(url, `Missing static bundle URL for ${key} (${entry?.path})`).toBeTruthy();
    }

    expect(getArenaBaseAssetUrl()).toBeTruthy();
    expect(getTileAssetUrl("tile_ally")).toBeTruthy();
    expect(getTileAssetUrl("tile_neutral")).toBeTruthy();
    expect(getTileAssetUrl("tile_enemy")).toBeTruthy();
    expect(getTileAssetUrl("tile_highlight")).toBeTruthy();

    for (const key of keys) {
      if (!key.startsWith("vfx:")) continue;
      const vfxId = key.slice("vfx:".length) as Parameters<typeof getVfxAssetSpec>[0];
      const spec = getVfxAssetSpec(vfxId);
      expect(spec, `Missing VFX spec for ${vfxId}`).not.toBeNull();
      expect(spec?.url).toBeTruthy();
      expect(spec!.frames).toBeGreaterThanOrEqual(1);
      expect(spec!.frameWidth).toBeGreaterThan(0);
      expect(["ground", "world", "overlay"]).toContain(spec!.vfxLayer);
      expect(spec!.anchorHeight).toBeGreaterThanOrEqual(0);
      expect(spec!.depthOffset).toBeGreaterThanOrEqual(0);
    }

    expect(getVfxAssetSpec("vfx_atk_slash")?.flipWithDirection).toBe(true);
    expect(getVfxAssetSpec("vfx_slash_red")?.flipWithDirection).toBe(true);
    expect(getVfxAssetSpec("vfx_proj_bullet")?.isProjectile).toBe(true);
    expect(getVfxAssetSpec("vfx_ally_heal")?.anchorHeight).toBe(0);
  });

  it("resolves distinct fictional sprites for all friends, with optional mannequin fallback", () => {
    expect(DEFAULT_FRIEND_DISPLAY_STRATEGY).toBe("pixel_hero");
    const friendUnits = UNIT_DEFINITIONS.filter((u) => u.isFriendUnit);
    expect(friendUnits.length).toBe(21);

    for (const friend of friendUnits) {
      const hero = resolveUnitSpriteAsset({ unitId: friend.id });
      expect(hero.assetKey).toBe(`unit:${friend.id}`);
      expect(hero.usesAvatarUrl).toBe(false);
      expect(hero.isPlaceholder).toBe(false);
      expect(hero.url).toBeTruthy();
      expect([hero.width, hero.height, hero.anchorY]).toEqual([108, 108, 0.9]);
      const mannequin = resolveUnitSpriteAsset({ unitId: friend.id, strategy: "pixel_mannequin" });
      expect(mannequin.assetKey).toBe("unit:unit_placeholder_unknown");
      expect(mannequin.isPlaceholder).toBe(true);
      expect(mannequin.usesAvatarUrl).toBe(false);
      expect(mannequin.url).toBeTruthy();

      const customAvatar = resolveUnitSpriteAsset({
        unitId: friend.id,
        strategy: "avatar",
        avatarUrl: "https://example.com/avatar.png",
      });
      expect(customAvatar.usesAvatarUrl).toBe(true);
      expect(customAvatar.url).toBe("https://example.com/avatar.png");

      const avatarNoUrl = resolveUnitSpriteAsset({
        unitId: friend.id,
        strategy: "avatar",
      });
      if (!friend.avatarUrl) {
        expect(avatarNoUrl.assetKey).toBe(hero.assetKey);
      }
    }
  });

  it("resolves all non-friend standard/special units and PVE milestone waves with non-empty URLs", () => {
    const nonFriendUnits = UNIT_DEFINITIONS.filter((u) => !u.isFriendUnit);
    expect(nonFriendUnits.length).toBeGreaterThanOrEqual(41);

    for (const u of nonFriendUnits) {
      const sprite = resolveUnitSpriteAsset({ unitId: u.id });
      expect(getManifestAssetEntry(sprite.assetKey)).toBeDefined();
      expect(sprite.isPlaceholder, `Unit ${u.id} fell back to placeholder`).toBe(false);
      expect(sprite.url, `Unit ${u.id} failed to resolve sprite URL`).toBeTruthy();
    }

    for (const round of [1, 5, 10, 15, 20, 25]) {
      const opp = buildPveOpponentForRound(round, 100 + round);
      for (const mob of opp.board) {
        const sprite = resolveUnitSpriteAsset({
          unitId: mob.unitId,
          role: mob.customRole,
          spriteKey: mob.spriteKey,
        });
        expect(sprite.url, `PVE R${round} mob ${mob.uid} missing URL`).toBeTruthy();
        expect(sprite.isPlaceholder, `PVE R${round} mob ${mob.uid} fell back to placeholder`).toBe(
          false,
        );
        if (!mob.spriteKey?.startsWith("pve_")) {
          expect(sprite.assetKey).toBe(`unit:pigeon_mob_${mob.customRole}`);
        }
      }
    }

    for (const [act, nodeKind] of [
      [1, "battle_warmup"],
      [2, "battle_elite"],
      [3, "battle_elite"],
      [4, "battle_elite"],
    ] as const) {
      const opp = buildPveOpponentForNode({
        act,
        stepInMap: 1,
        totalSteps: 5,
        battlesFought: act * 3,
        nodeKind,
        seed: 42 + act,
      });
      for (const mob of opp.board) {
        const sprite = resolveUnitSpriteAsset({
          unitId: mob.unitId,
          role: mob.customRole,
          spriteKey: mob.spriteKey,
        });
        expect(sprite.url, `Act ${act} ${nodeKind} mob ${mob.uid} missing URL`).toBeTruthy();
        expect(sprite.isPlaceholder).toBe(false);
      }
    }

    const r10 = buildPveOpponentForRound(10, 10);
    const r10Boss = r10.board.find((u) => u.uid === "r10_boss")!;
    expect(
      resolveUnitSpriteAsset({
        unitId: r10Boss.unitId,
        role: r10Boss.customRole,
        spriteKey: r10Boss.spriteKey,
      }).assetKey,
    ).toBe("pve:pve_r10_boss");
  });

  it("resolves all 20 traits, 6 roles, 6 stocks, all equipment, and all rogue items", () => {
    for (const traitId of ALL_TRAIT_IDS) {
      const icon = resolveTraitIconAsset(traitId);
      expect(getManifestAssetEntry(icon.assetKey)).toBeDefined();
      expect(icon.url, `Trait ${traitId} missing icon URL`).toBeTruthy();
    }

    for (const roleId of Object.keys(ROLE_META) as RoleId[]) {
      const icon = resolveRoleIconAsset(roleId);
      expect(getManifestAssetEntry(icon.assetKey)).toBeDefined();
      expect(icon.url, `Role ${roleId} missing icon URL`).toBeTruthy();
    }

    for (const stock of STOCK_DEFINITIONS) {
      const icon = resolveStockIconAsset(stock.id);
      expect(getManifestAssetEntry(icon.assetKey)).toBeDefined();
      expect(icon.url, `Stock ${stock.id} missing icon URL`).toBeTruthy();
    }

    for (const eq of EQUIPMENT_DEFINITIONS) {
      const icon = resolveEquipmentIconAsset(eq.id);
      expect(getManifestAssetEntry(icon.assetKey)).toBeDefined();
      expect(icon.url, `Equipment ${eq.id} missing icon URL`).toBeTruthy();
      if (icon.secondaryAssetKey) {
        expect(getManifestAssetEntry(icon.secondaryAssetKey)).toBeDefined();
      }
      if (eq.kind === "signature") {
        expect(icon.secondaryUrl).toBeTruthy();
      }
    }

    const upgradedSig = resolveEquipmentIconAsset("sig_kaibao+3");
    expect(upgradedSig.badgeText).toBe("+3");
    expect(upgradedSig.url).toBeTruthy();

    expect(resolveEquipmentDotSpec("sig_kaibao+3").isSignature).toBe(true);
    expect(resolveEquipmentDotSpec("sig_kaibao+3").color).toBe("#ec4899");
    expect(resolveEquipmentDotSpec("deathblade").color).toBe("#38bdf8");
    expect(resolveEquipmentDotSpec("tactician_crown").isCrownOrEmblem).toBe(true);

    for (const item of ROGUE_ITEM_DEFINITIONS) {
      const icon = resolveRogueItemIconAsset(item.id);
      expect(getManifestAssetEntry(icon.assetKey)).toBeDefined();
      expect(icon.url, `Rogue item ${item.id} missing icon URL`).toBeTruthy();
      if (icon.secondaryAssetKey) {
        expect(getManifestAssetEntry(icon.secondaryAssetKey)).toBeDefined();
        expect(icon.secondaryUrl).toBeTruthy();
      }
    }
  });

  it("uses a unique, dedicated artwork for every item, equipment, role and trait", () => {
    const icons = [
      ...ALL_TRAIT_IDS.map((id) => [resolveTraitIconAsset(id), `trait:${id}`] as const),
      ...Object.keys(ROLE_META).map(
        (id) => [resolveRoleIconAsset(id as RoleId), `trait:role_${id}`] as const,
      ),
      ...EQUIPMENT_DEFINITIONS.map(
        ({ id }) => [resolveEquipmentIconAsset(id), `equipment:${id}`] as const,
      ),
      ...ROGUE_ITEM_DEFINITIONS.map(
        ({ id }) => [resolveRogueItemIconAsset(id), `item:${id}`] as const,
      ),
    ];
    for (const [icon, key] of icons) {
      expect(icon.assetKey).toBe(key);
      const size = key.startsWith("trait:") ? 32 : 64;
      expect(getManifestAssetEntry(key)).toMatchObject({
        width: size,
        height: size,
        frames: 1,
        status: "approved",
      });
    }
    expect(new Set(icons.map(([icon]) => icon.url)).size).toBe(icons.length);
  });

  it("keeps the faction overlay and rank on both forms of the dedicated 夜隙 sprite", () => {
    const base = resolveEquipmentIconAsset("sig_fangkuairen");
    expect(base).toMatchObject({
      assetKey: "equipment:sig_fangkuairen",
      isSignature: true,
      badgeText: "专",
      secondaryAssetKey: "trait:mihoyo",
    });
    expect(base.url).toBeTruthy();
    expect(base.url).not.toBe(resolveEquipmentIconAsset("sword").url);
    const upgraded = resolveEquipmentIconAsset("sig_fangkuairen+6");
    expect(upgraded).toEqual({ ...base, badgeText: "+6" });
    expect(resolveEquipmentDotSpec("sig_fangkuairen+6").label).toBe("专武·夜隙+6");
  });

  it("resolves the dedicated merchant NPC pixel sprite asset", () => {
    const merchant = resolveMerchantSpriteAsset();
    expect(merchant.assetKey).toBe("npc:merchant");
    expect(merchant.url).toBeTruthy();
    expect(merchant.isPlaceholder).toBe(false);
    expect(merchant.width).toBe(128);
    expect(merchant.height).toBe(128);
  });

  it("resolves multi-frame unit animation strips while keeping static 108x108 unit icons intact", () => {
    const expectedAnimated: Array<{
      id: string;
      archetype?: string;
      anchorMode: string;
      castMotion?: string;
      hoverBobPx: number;
      hasMuzzle: boolean;
      frames?: number;
      width?: number;
      clips?: readonly string[];
    }> = [
      {
        id: "uesugi_apprentice",
        anchorMode: "ground",
        hoverBobPx: 0,
        hasMuzzle: false,
      },
      {
        id: "gongan_rookie",
        archetype: "shield",
        anchorMode: "ground",
        castMotion: "none",
        hoverBobPx: 0,
        hasMuzzle: false,
      },
      {
        id: "tarkov_scav",
        archetype: "rapid_volley",
        anchorMode: "ground",
        castMotion: "recoil",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "wol_blm_novice",
        archetype: "mage",
        anchorMode: "ground",
        castMotion: "channel",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "fangkuairen",
        archetype: "assassin",
        anchorMode: "ground",
        castMotion: "lunge",
        hoverBobPx: 0,
        hasMuzzle: false,
      },
      {
        id: "shd_drone",
        archetype: "hover_drone",
        anchorMode: "hover",
        castMotion: "recoil",
        hoverBobPx: 4,
        hasMuzzle: true,
      },
      {
        id: "tarkov_lab_god",
        archetype: "melee",
        anchorMode: "ground",
        castMotion: "lunge",
        hoverBobPx: 0,
        hasMuzzle: false,
      },
      {
        id: "market_tycoon",
        archetype: "shield",
        anchorMode: "ground",
        castMotion: "none",
        hoverBobPx: 0,
        hasMuzzle: false,
      },
      {
        id: "wulaoban",
        archetype: "ranged",
        anchorMode: "ground",
        castMotion: "recoil",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "kk",
        archetype: "rapid_volley",
        anchorMode: "ground",
        castMotion: "recoil",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "boom",
        archetype: "mage",
        anchorMode: "ground",
        castMotion: "channel",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "juzhang",
        archetype: "healer",
        anchorMode: "ground",
        castMotion: "channel",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "tangzijie",
        archetype: "healer",
        anchorMode: "ground",
        castMotion: "channel",
        hoverBobPx: 0,
        hasMuzzle: true,
      },
      {
        id: "shd_hunter",
        archetype: "healer",
        anchorMode: "hover",
        castMotion: "channel",
        hoverBobPx: 4,
        hasMuzzle: false,
      },
      {
        id: "mecha_turret",
        archetype: "turret",
        anchorMode: "turret",
        castMotion: "recoil",
        hoverBobPx: 0,
        hasMuzzle: true,
        frames: 12,
        width: 1728,
        clips: ["idle", "attack", "cast", "hit"],
      },
    ];

    for (const spec of expectedAnimated) {
      const anim = resolveUnitAnimAsset({ unitId: spec.id });
      expect(anim, `Missing unit_anim for ${spec.id}`).not.toBeNull();
      expect(anim!.assetKey).toBe(`unit_anim:${spec.id}`);
      expect(anim!.url).toBeTruthy();
      expect(anim!.width).toBe(spec.width ?? 2304);
      expect(anim!.height).toBe(128);
      expect(anim!.frames).toBe(spec.frames ?? 16);
      expect(anim!.frameWidth).toBe(144);
      expect(anim!.frameHeight).toBe(128);
      expect(anim!.refBoxSize).toBe(108);
      expect(Object.keys(anim!.clips)).toEqual(
        spec.clips ?? ["idle", "move", "attack", "cast", "hit"],
      );
      expect(anim!.anchorMode).toBe(spec.anchorMode);
      expect(anim!.hoverBobPx).toBe(spec.hoverBobPx);
      if (spec.archetype) expect(anim!.archetype).toBe(spec.archetype);
      if (spec.castMotion) expect(anim!.castMotion).toBe(spec.castMotion);
      if (spec.hasMuzzle) {
        expect(anim!.muzzleAnchor).toHaveLength(2);
      } else {
        expect(anim!.muzzleAnchor).toBeUndefined();
      }

      // Static unit asset must keep 108x108 contract for shop cards, HUD, and tests
      const staticSprite = resolveUnitSpriteAsset({ unitId: spec.id });
      expect(staticSprite.assetKey).toBe(`unit:${spec.id}`);
      expect(staticSprite.width).toBe(108);
      expect(staticSprite.height).toBe(108);
    }

    const anim = resolveUnitAnimAsset({ unitId: "uesugi_apprentice" })!;
    expect(anim.anchorMode).toBe("ground");
    expect(anim.hoverBobPx).toBe(0);

    // Every roster unit (62) + mecha_turret (63 total) resolves multi-frame unit_anim + 108x108 static sprite
    const allAnimIds = [...UNIT_DEFINITIONS.map((u) => u.id), "mecha_turret"];
    expect(allAnimIds).toHaveLength(63);
    for (const unitId of allAnimIds) {
      const resolved = resolveUnitAnimAsset({ unitId });
      expect(resolved, `Missing unit_anim for ${unitId}`).not.toBeNull();
      expect(resolved!.assetKey).toBe(`unit_anim:${unitId}`);
      expect(resolved!.url).toBeTruthy();
      expect(resolved!.frameWidth).toBe(144);
      expect(resolved!.frameHeight).toBe(128);
      expect(resolved!.height).toBe(128);
      expect(resolved!.width).toBe(resolved!.frames * 144);
      expect(resolved!.refBoxSize).toBe(108);
      expect(["ground", "hover", "turret"]).toContain(resolved!.anchorMode);
      expect(resolved!.clips.idle).toBeDefined();
      expect(resolved!.clips.attack).toBeDefined();
      expect(resolved!.clips.cast).toBeDefined();
      expect(resolved!.clips.hit).toBeDefined();
      if (unitId === "mecha_turret") {
        expect(resolved!.frames).toBe(12);
        expect(resolved!.width).toBe(1728);
      } else {
        expect(resolved!.frames).toBe(16);
        expect(resolved!.width).toBe(2304);
        expect(resolved!.clips.move).toBeDefined();
      }
      const staticIcon = resolveUnitSpriteAsset({ unitId });
      expect(staticIcon.width).toBe(108);
      expect(staticIcon.height).toBe(108);
    }

    // Unknown units without unit_anim return null cleanly
    expect(resolveUnitAnimAsset({ unitId: "nonexistent_unit_id" })).toBeNull();

    // Friend strategies mannequin/avatar must suppress sprite anim fallback
    for (const friendId of ["uesugi_apprentice", "wulaoban", "tangzijie"] as const) {
      expect(
        resolveUnitAnimAsset({
          unitId: friendId,
          isFriendUnit: true,
          strategy: "pixel_mannequin",
        }),
      ).toBeNull();
      expect(
        resolveUnitAnimAsset({
          unitId: friendId,
          isFriendUnit: true,
          avatarUrl: "https://example.com/a.png",
          strategy: "avatar",
        }),
      ).toBeNull();
    }
  });

  it("defers unit_anim strip loading until preloadUnitAnimAssets targets specific fighters", async () => {
    const requestedSrcs: string[] = [];
    vi.stubGlobal(
      "Image",
      class MockPreloadImage {
        complete = true;
        naturalWidth = 108;
        decoding = "async";
        private _src = "";
        addEventListener = vi.fn();
        removeEventListener = vi.fn();
        get src() {
          return this._src;
        }
        set src(value: string) {
          this._src = value;
          requestedSrcs.push(value);
        }
      },
    );
    try {
      await preloadAutochessAssets();
      const samuraiUrl = resolveUnitAnimAsset({ unitId: "uesugi_apprentice" })!.url!;
      const droneUrl = resolveUnitAnimAsset({ unitId: "shd_drone" })!.url!;
      const hunterUrl = resolveUnitAnimAsset({ unitId: "shd_hunter" })!.url!;
      const turretUrl = resolveUnitAnimAsset({ unitId: "mecha_turret" })!.url!;
      expect(requestedSrcs.length).toBeGreaterThan(20);
      expect(requestedSrcs).not.toContain(samuraiUrl);
      expect(requestedSrcs).not.toContain(droneUrl);
      expect(requestedSrcs).not.toContain(hunterUrl);
      expect(requestedSrcs).not.toContain(turretUrl);

      requestedSrcs.length = 0;
      await preloadUnitAnimAssets([
        "uesugi_apprentice",
        "shd_drone",
        "shd_hunter",
        "mecha_turret",
        "nonexistent_unit_id",
      ]);
      expect(requestedSrcs).toEqual([samuraiUrl, droneUrl, hunterUrl, turretUrl]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("dispatches SFX hooks safely and supports unsubscribe", () => {
    const goodListener = vi.fn();
    const throwingListener = vi.fn(() => {
      throw new Error("audio blocked");
    });

    const unsubBad = subscribeAutochessSfx(throwingListener);
    const unsubGood = subscribeAutochessSfx(goodListener);

    expect(() => playAutochessSfx("crit_hit")).not.toThrow();
    expect(goodListener).toHaveBeenCalledWith("crit_hit");

    unsubBad();
    unsubGood();
    goodListener.mockClear();

    playAutochessSfx("unit_star_up");
    expect(goodListener).not.toHaveBeenCalled();
  });
});
