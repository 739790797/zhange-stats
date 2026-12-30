// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  RAID_PREP_OBJ_DONE_STORAGE,
  importGuestRaidPrepObjectiveDone,
  parseRaidPrepObjectiveDone,
  parseRaidPrepObjectiveDoneStore,
  raidPrepObjectiveDoneLegacyScopes,
  raidPrepObjectiveDoneScope,
  readRaidPrepObjectiveDone,
  readRaidPrepObjectiveDoneWithLegacy,
  writeRaidPrepObjectiveDone,
} from "./tarkovRaidPrepObjectiveDone";

const mapOf = (entries: Array<[string, string[]]>) =>
  new Map(entries.map(([k, v]) => [k, new Set(v)]));

describe("tarkovRaidPrepObjectiveDone legacy migration (RF-056)", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("adopts legacy solo and room scopes once without deleting legacy keys", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "solo:customs": { t1: ["o1"] },
        "room:room-abc": { t2: ["o2"] },
      }),
    );

    const scope = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    const legacy = raidPrepObjectiveDoneLegacyScopes("customs", "room-abc");

    const first = readRaidPrepObjectiveDoneWithLegacy(scope, legacy);
    expect(first.get("t1")).toEqual(new Set(["o1"]));
    expect(first.get("t2")).toEqual(new Set(["o2"]));

    // Legacy keys are preserved for unmigrated guests / other accounts / other maps.
    expect(readRaidPrepObjectiveDone("solo:customs").get("t1")).toEqual(new Set(["o1"]));
    expect(readRaidPrepObjectiveDone("room:room-abc").get("t2")).toEqual(new Set(["o2"]));

    // User unchecks t1:o1 and saves modern scope.
    writeRaidPrepObjectiveDone(scope, mapOf([["t2", ["o2"]]]));

    // Remount reading with legacy must NOT resurrect t1:o1!
    const afterUncheck = readRaidPrepObjectiveDoneWithLegacy(scope, legacy);
    expect(afterUncheck.has("t1")).toBe(false);
    expect(afterUncheck.get("t2")).toEqual(new Set(["o2"]));
  });

  it("does not resurrect legacy items after clearing all objectives in modern scope", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "solo:customs": { t1: ["o1"] },
      }),
    );
    const scope = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    const legacy = raidPrepObjectiveDoneLegacyScopes("customs");

    expect(readRaidPrepObjectiveDoneWithLegacy(scope, legacy).get("t1")).toEqual(new Set(["o1"]));

    // Clear all objectives in modern scope.
    writeRaidPrepObjectiveDone(scope, new Map());

    const afterClear = readRaidPrepObjectiveDoneWithLegacy(scope, legacy);
    expect(afterClear.size).toBe(0);
  });

  it("isolates migration status across accounts and game modes", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "solo:customs": { t1: ["o1"] },
      }),
    );
    const pvpUser7 = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    const pveUser7 = raidPrepObjectiveDoneScope("customs", "pve", 7);
    const pvpUser8 = raidPrepObjectiveDoneScope("customs", "pvp", 8);
    const pvpGuest = raidPrepObjectiveDoneScope("customs", "pvp", null);
    const legacy = raidPrepObjectiveDoneLegacyScopes("customs");

    // User 7 PVP adopts and clears.
    expect(readRaidPrepObjectiveDoneWithLegacy(pvpUser7, legacy).get("t1")).toEqual(
      new Set(["o1"]),
    );
    writeRaidPrepObjectiveDone(pvpUser7, new Map());
    expect(readRaidPrepObjectiveDoneWithLegacy(pvpUser7, legacy).size).toBe(0);

    // User 7 PVE, User 8 PVP, and guest PVP still adopt legacy once independently.
    expect(readRaidPrepObjectiveDoneWithLegacy(pveUser7, legacy).get("t1")).toEqual(
      new Set(["o1"]),
    );
    expect(readRaidPrepObjectiveDoneWithLegacy(pvpUser8, legacy).get("t1")).toEqual(
      new Set(["o1"]),
    );
    expect(readRaidPrepObjectiveDoneWithLegacy(pvpGuest, legacy).get("t1")).toEqual(
      new Set(["o1"]),
    );
  });

  it("tracks multi-map legacy room scopes independently without re-importing migrated ones", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "room:room-1": { t1: ["o1"] },
        "solo:customs": { t2: ["o2"] },
        "solo:woods": { t3: ["o3"] },
      }),
    );

    const customsScope = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    const woodsScope = raidPrepObjectiveDoneScope("woods", "pvp", 7);

    expect(
      readRaidPrepObjectiveDoneWithLegacy(
        customsScope,
        raidPrepObjectiveDoneLegacyScopes("customs", "room-1"),
      ),
    ).toEqual(
      mapOf([
        ["t1", ["o1"]],
        ["t2", ["o2"]],
      ]),
    );
    writeRaidPrepObjectiveDone(customsScope, new Map());

    // Woods still gets room-1 + solo:woods once.
    expect(
      readRaidPrepObjectiveDoneWithLegacy(
        woodsScope,
        raidPrepObjectiveDoneLegacyScopes("woods", "room-1"),
      ),
    ).toEqual(
      mapOf([
        ["t1", ["o1"]],
        ["t3", ["o3"]],
      ]),
    );
    // Customs does not resurrect room-1 or solo:customs.
    expect(
      readRaidPrepObjectiveDoneWithLegacy(
        customsScope,
        raidPrepObjectiveDoneLegacyScopes("customs", "room-1"),
      ).size,
    ).toBe(0);
  });

  it("adopts a newly-encountered legacy room scope even after solo was already migrated", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "solo:customs": { t1: ["o1"] },
        "room:room-new": { t2: ["o2"] },
      }),
    );
    const scope = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    readRaidPrepObjectiveDoneWithLegacy(scope, raidPrepObjectiveDoneLegacyScopes("customs"));
    writeRaidPrepObjectiveDone(scope, new Map());

    const withNewRoom = readRaidPrepObjectiveDoneWithLegacy(
      scope,
      raidPrepObjectiveDoneLegacyScopes("customs", "room-new"),
    );
    expect(withNewRoom.has("t1")).toBe(false);
    expect(withNewRoom.get("t2")).toEqual(new Set(["o2"]));
  });

  it("keeps parseRaidPrepObjectiveDone, parseRaidPrepObjectiveDoneStore, and guest import compatible", () => {
    localStorage.setItem(
      RAID_PREP_OBJ_DONE_STORAGE,
      JSON.stringify({
        "solo:customs": { t1: ["o1"] },
      }),
    );
    const scope = raidPrepObjectiveDoneScope("customs", "pvp", 7);
    readRaidPrepObjectiveDoneWithLegacy(scope, ["solo:customs"]);

    const store = parseRaidPrepObjectiveDoneStore(localStorage.getItem(RAID_PREP_OBJ_DONE_STORAGE));
    // parseRaidPrepObjectiveDone must ignore internal metadata fields even if passed directly.
    expect(
      parseRaidPrepObjectiveDone(store[scope] as unknown as Record<string, string[]>).get("t1"),
    ).toEqual(new Set(["o1"]));
    expect(
      parseRaidPrepObjectiveDone(store[scope] as unknown as Record<string, string[]>).has(
        "__legacyMigrated__",
      ),
    ).toBe(false);

    // Guest import must not copy another user's scope or break on metadata.
    importGuestRaidPrepObjectiveDone(
      JSON.stringify({
        "user:guest:pvp:customs": { t9: ["o9"] },
        "user:99:pvp:customs": { t8: ["o8"] },
        __legacyMigrated__: { "user:guest:pvp:customs": ["solo:customs"] },
      }),
      7,
    );
    const afterGuest = readRaidPrepObjectiveDone(scope);
    expect(afterGuest.get("t1")).toEqual(new Set(["o1"]));
    expect(afterGuest.get("t9")).toEqual(new Set(["o9"]));
    expect(afterGuest.has("t8")).toBe(false);
  });
});
