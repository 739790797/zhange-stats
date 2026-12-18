import { BridgeHeader, LaunchControl } from "../components/BridgeHeader";
import { FleetRail } from "../components/FleetRail";
import { CrewDetail } from "../components/CrewDetail";
import { Glyph } from "../components/BridgeIcons";
import { RichStatText } from "../components/RichStatText";
import { statInfo } from "../model/statInfo";
import { Bench, Inventory } from "../components/Inventory";
import {
  computeEffectiveBoardUnitRange,
  previewGoods,
  previewItemTarget,
  previewUnitSell,
} from "../model/prepPreview";
import s from "../components/Bridge.module.css";
import type { ThemeConfig } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  App,
  Button,
  ConfigProvider,
  Drawer,
  Modal,
  Popconfirm,
  Space,
  Spin,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { CheckCircleOutlined, ReadOutlined, SyncOutlined } from "@ant-design/icons";
import { useAuthStore } from "@/features/auth/model/authStore";
import { useAutochessSession } from "../hooks/useAutochessSession";
import { BattleCanvas } from "@/features/autochess/components/BattleCanvas";
import { CodexPanel } from "@/features/autochess/components/codex/CodexPanel";
import { LeaderboardModal } from "@/features/autochess/components/LeaderboardModal";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { SkillDescription } from "@/features/autochess/components/SkillDescription";
import {
  PrepBoardGrid,
  type PrepUnitEffectKind,
} from "@/features/autochess/components/PrepBoardGrid";
import { ShopPanel } from "@/features/autochess/components/ShopPanel";
import { type AutochessDragPayload } from "@/features/autochess/model/dragPayload";
import { PostBattleRewardHubModal } from "@/features/autochess/components/PostBattleRewardHubModal";
import { MapRouteOverlay } from "@/features/autochess/components/MapRouteOverlay";
import { calculateScoreBreakdown } from "@/features/autochess/data/economy";
import {
  findEquipmentRecipe,
  getEquipmentDef,
  getEquipmentDisplayName,
  isComponentEquipment,
  isSignatureEquipment,
  parseEquipmentToken,
} from "@/features/autochess/data/equipment";
import { getRogueItemDef } from "@/features/autochess/data/items";
import {
  COST_COLORS,
  MAIN_FACTION_IDS,
  ROLE_META,
  TRAIT_MAP,
  getActiveTraitTier,
} from "@/features/autochess/data/traits";
import { formatUnitDisplayName, getUnitDef, isMihoyoUnit } from "@/features/autochess/data/units";
import {
  playAutochessSfx,
  prefersReducedMotion,
  preloadAutochessAssets,
  preloadUnitAnimAssets,
  readFriendDisplayStrategy,
  resolveEquipmentIconAsset,
  resolveRogueItemIconAsset,
  resolveRoleIconAsset,
  resolveTraitIconAsset,
  resolveUnitSpriteAsset,
  writeFriendDisplayStrategy,
} from "@/features/autochess/engine/assetLoader";
import {
  computeBoardTraitCounts,
  createEmptyTraitCounts,
} from "@/features/autochess/engine/combat";
import { getCurrentMapNode } from "@/features/autochess/engine/mapGenerator";
import {
  MIHOYO_SHARD_REFUND,
  MIHOYO_UNIT_PITY_GOLD,
  MIHOYO_UNIT_SINGLE_COST,
  MIHOYO_UNIT_TEN_COST,
  MIHOYO_WEAPON_PITY_GOLD,
  MIHOYO_WEAPON_SINGLE_COST,
  MIHOYO_WEAPON_TEN_COST,
  activateConsumableItem,
  applyItemToUnit,
  applyMihoyoShard,
  buyShopEquipment,
  buyShopNodeItem,
  buyShopUnit,
  buyXp,
  cancelBlockedRecruit,
  cancelForgeChoice,
  chooseCampfireAction,
  chooseForgeEquipment,
  chooseTargetedRecruit,
  canChooseRecruit,
  isRecruitBlocked,
  clickRewardEntry,
  closeActiveRewardEntry,
  closeAllFreeMarketPositions,
  closeFreeMarketPosition,
  combatContext,
  combineBagComponents,
  enterEndlessMode,
  enterMapNode,
  equipItemToUnit,
  evaluateTeamCombatPower,
  getActiveItemIds,
  getEffectiveMaxPopulation,
  isPrepManagementPhase,
  leaveShopNode,
  markRunFinished,
  mergeMihoyoUnits,
  moveBoardUnit,
  moveBoardUnitToBench,
  openFreeMarketPosition,
  pickCampfireOption,
  pickRewardOption,
  placeBenchUnitOnBoard,
  pullMihoyoGacha,
  refreshShop,
  resolveRoundAfterBattle,
  sellMihoyoShard,
  sellUnit,
  setMihoyoVersionAnswer,
  skipAllRewards,
  skipCampfirePicker,
  toggleShopLock,
  unequipItemFromUnit,
} from "@/features/autochess/engine/runManager";
import type {
  BattleResult,
  BoardUnitInstance,
  FriendDisplayStrategy,
  MapNodeKind,
  RoundNodeKind,
  RunState,
  StockId,
  StockLeverage,
  StockPositionSide,
  TraitId,
} from "@/features/autochess/engine/types";
import {
  type AutochessWorkspaceTab,
  type CodexSection,
  parseAutochessTab,
  parseCodexSection,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

const { Text } = Typography;

function mapNodeToBattleCanvasKind(kind: MapNodeKind, act: number): RoundNodeKind {
  if (kind === "battle_warmup") return "pve_warmup";
  if (kind === "battle_elite") return "pve_elite";
  if (kind === "boss") {
    if (act <= 1) return "pve_mini_boss";
    if (act === 2) return "pve_mid_boss";
    if (act === 3) return "pve_final_boss";
    return "endless_boss";
  }
  return act >= 4 ? "endless_pvp" : "pvp";
}

const bridgeTheme: ThemeConfig = {
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: "#56d9f4",
    colorBgContainer: "#142238",
    colorBgElevated: "#14243b",
    colorText: "#edf4ff",
    colorTextSecondary: "#acc0d7",
    colorTextDisabled: "#8da4c0",
    colorBorder: "#304962",
    colorError: "#ff687d",
    colorLink: "#56d9f4",
    borderRadius: 5,
    fontFamily: "var(--zhange-font-display)",
  },
  components: {
    Button: {
      primaryColor: "#081929",
      primaryShadow: "none",
      defaultBg: "#1a304a",
      defaultBorderColor: "#36526b",
    },
    Modal: { contentBg: "#0e1c30", headerBg: "transparent" },
    Tooltip: { colorBgSpotlight: "#172c43", colorTextLightSolid: "#edf4ff" },
  },
};
export default function AutochessPage() {
  const owner = useAuthStore((s) => s.user?.id);
  return owner ? (
    <ConfigProvider theme={bridgeTheme}>
      <App component={false}>
        <GameSession key={owner} owner={owner} />
      </App>
    </ConfigProvider>
  ) : null;
}

function GameSession({ owner }: { owner: number }) {
  const { message: antdMessage } = App.useApp();
  const archiveRef = useRef<HTMLDivElement>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = parseAutochessTab(searchParams.get("tab"));
  const codexSection = parseCodexSection(searchParams.get("section"));
  useEffect(() => {
    archiveRef.current?.scrollTo(0, 0);
  }, [codexSection]);
  const {
    run,
    setRun,
    initializing,
    loadError,
    reload,
    practice,
    startFresh,
    matching,
    matchWaitSec,
    lockError,
    retryOpponent,
    startBattle,
    activeBattle,
    finishing,
    serverScore,
    retrySettlement,
    settlementConflict,
    discardSettlement,
    saveError,
    saveQueued,
    retrySave,
  } = useAutochessSession(owner);
  const [selectedUnitUid, setSelectedUnitUid] = useState<string | null>(null);
  const [selectedBagIndex, setSelectedBagIndex] = useState<number | null>(null);
  const [selectedShardIndex, setSelectedShardIndex] = useState<number | null>(null);
  const [selectedItemUid, setSelectedItemUid] = useState<string | null>(null);
  const [dragPayload, setDragPayload] = useState<AutochessDragPayload | null>(null);
  const [hoveredTraitIds, setHoveredTraitIds] = useState<readonly TraitId[]>([]);

  const [leaderboardOpen, setLeaderboardOpen] = useState(false);
  const [rulesOpen, setRulesOpen] = useState(false);
  const [mapPreviewOpen, setMapPreviewOpen] = useState(false);
  const [systemPanel, setSystemPanel] = useState<"market" | "gacha" | null>(null);

  const [friendDisplayStrategy, setFriendDisplayStrategy] = useState<FriendDisplayStrategy>(() =>
    readFriendDisplayStrategy(),
  );
  const [unitHighlightEffects, setUnitHighlightEffects] = useState<
    Record<string, PrepUnitEffectKind>
  >({});
  const [bagForgedFlash, setBagForgedFlash] = useState(false);
  const [gachaGoldHighlight, setGachaGoldHighlight] = useState(false);
  const [liquidationAlertText, setLiquidationAlertText] = useState<string | null>(null);
  const [ceremonyBanner, setCeremonyBanner] = useState<{
    text: string;
    tone: "gold" | "constellation" | "forge" | "alert";
  } | null>(null);
  const [dragGhost, setDragGhost] = useState<{ x: number; y: number; tiltDeg: number } | null>(
    null,
  );

  const effectTimerRef = useRef<number | null>(null);
  const bagFlashTimerRef = useRef<number | null>(null);
  const gachaTimerRef = useRef<number | null>(null);
  const liqTimerRef = useRef<number | null>(null);
  const ceremonyTimerRef = useRef<number | null>(null);
  const dragLastXRef = useRef<number | null>(null);
  const dragStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const latestRunRef = useRef<RunState | null>(null);
  latestRunRef.current = run;

  const flashUnitEffects = useCallback(
    (effects: Record<string, PrepUnitEffectKind>, durationMs = 1500) => {
      if (Object.keys(effects).length === 0) return;
      if (effectTimerRef.current !== null) window.clearTimeout(effectTimerRef.current);
      setUnitHighlightEffects(effects);
      effectTimerRef.current = window.setTimeout(() => {
        setUnitHighlightEffects({});
      }, durationMs);
    },
    [],
  );

  const triggerBagForgeFlash = useCallback(() => {
    if (bagFlashTimerRef.current !== null) window.clearTimeout(bagFlashTimerRef.current);
    setBagForgedFlash(true);
    bagFlashTimerRef.current = window.setTimeout(() => setBagForgedFlash(false), 1100);
  }, []);

  const showCeremonyBanner = useCallback(
    (text: string, tone: "gold" | "constellation" | "forge" | "alert", durationMs = 2400) => {
      if (ceremonyTimerRef.current !== null) window.clearTimeout(ceremonyTimerRef.current);
      setCeremonyBanner({ text, tone });
      ceremonyTimerRef.current = window.setTimeout(() => setCeremonyBanner(null), durationMs);
    },
    [],
  );

  const triggerGachaGoldHighlight = useCallback(() => {
    if (gachaTimerRef.current !== null) window.clearTimeout(gachaTimerRef.current);
    setGachaGoldHighlight(true);
    gachaTimerRef.current = window.setTimeout(() => setGachaGoldHighlight(false), 2200);
  }, []);

  const triggerLiquidationAlert = useCallback((summaryText: string) => {
    if (liqTimerRef.current !== null) window.clearTimeout(liqTimerRef.current);
    setLiquidationAlertText(summaryText);
    liqTimerRef.current = window.setTimeout(() => setLiquidationAlertText(null), 5500);
  }, []);

  // Silent background asset preload + timer cleanup
  useEffect(() => {
    void preloadAutochessAssets();
    const onGlobalDragStart = (e: DragEvent) => {
      dragStartPosRef.current = { x: e.clientX, y: e.clientY };
      dragLastXRef.current = e.clientX;
    };
    window.addEventListener("dragstart", onGlobalDragStart, true);
    return () => {
      window.removeEventListener("dragstart", onGlobalDragStart, true);
      if (effectTimerRef.current !== null) window.clearTimeout(effectTimerRef.current);
      if (bagFlashTimerRef.current !== null) window.clearTimeout(bagFlashTimerRef.current);
      if (gachaTimerRef.current !== null) window.clearTimeout(gachaTimerRef.current);
      if (liqTimerRef.current !== null) window.clearTimeout(liqTimerRef.current);
      if (ceremonyTimerRef.current !== null) window.clearTimeout(ceremonyTimerRef.current);
    };
  }, []);

  // Floating drag overlay with horizontal velocity tilt (-8..+8 deg)
  useEffect(() => {
    if (!dragPayload) {
      setDragGhost(null);
      dragLastXRef.current = null;
      return;
    }
    if (dragStartPosRef.current) {
      setDragGhost({ x: dragStartPosRef.current.x, y: dragStartPosRef.current.y, tiltDeg: 0 });
    }
    const reduced = prefersReducedMotion();
    const onDragOver = (e: DragEvent) => {
      if (e.clientX === 0 && e.clientY === 0) return;
      const dx = dragLastXRef.current !== null ? e.clientX - dragLastXRef.current : 0;
      dragLastXRef.current = e.clientX;
      const tiltDeg = reduced ? 0 : Math.max(-8, Math.min(8, dx * 0.35));
      setDragGhost({ x: e.clientX, y: e.clientY, tiltDeg });
    };
    const clearDrag = () => {
      setDragGhost(null);
      dragLastXRef.current = null;
      dragStartPosRef.current = null;
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", clearDrag);
    window.addEventListener("dragend", clearDrag);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", clearDrag);
      window.removeEventListener("dragend", clearDrag);
    };
  }, [dragPayload]);

  const handleChangeFriendDisplayStrategy = (val: FriendDisplayStrategy) => {
    setFriendDisplayStrategy(val);
    writeFriendDisplayStrategy(val);
  };

  const handleTabChange = (nextTab: AutochessWorkspaceTab) => {
    setDragPayload(null);
    const next = new URLSearchParams(searchParams);
    if (nextTab === "play") {
      next.delete("tab");
      next.delete("section");
    } else {
      next.set("tab", "codex");
      if (!next.get("section")) {
        next.set("section", codexSection);
      }
    }
    setSearchParams(next, { replace: true });
  };

  const handleCodexSectionChange = (nextSection: CodexSection) => {
    const next = new URLSearchParams(searchParams);
    next.set("tab", "codex");
    next.set("section", nextSection);
    setSearchParams(next, { replace: true });
  };

  const startFreshRun = () => {
    setSelectedUnitUid(null);
    setSelectedBagIndex(null);
    setSelectedShardIndex(null);
    setSelectedItemUid(null);
    setDragPayload(null);
    setMapPreviewOpen(false);
    setSystemPanel(null);
    void startFresh();
  };

  useEffect(() => {
    if (run?.phase === "battle" || run?.phase === "map_choice") {
      setMapPreviewOpen(false);
      setSystemPanel(null);
    }
  }, [run?.phase]);

  const traitCounts = useMemo(
    () =>
      run ? computeBoardTraitCounts(run.board, getActiveItemIds(run)) : createEmptyTraitCounts(),
    [run],
  );

  const mihoyoTier = getActiveTraitTier("mihoyo", traitCounts.mihoyo);
  const mihoyoIntelActive = mihoyoTier >= 2;
  const freeMarketTier = getActiveTraitTier("free_market", traitCounts.free_market);
  const canPullMihoyo = mihoyoTier >= 2;
  const canTradeMarket = freeMarketTier >= 2 || (run?.freeMarket.positions.length ?? 0) > 0;
  const hasBoardMihoyo = useMemo(
    () => Boolean(run?.board.some((u) => isMihoyoUnit(u.unitId))),
    [run],
  );

  const effectiveScoutedOpponent = mihoyoIntelActive ? (run?.roundLock?.opponent ?? null) : null;

  const preloadBoard = run?.board;
  const preloadBench = run?.bench;
  const preloadOpponentBoard = run?.roundLock?.opponent.board;
  useEffect(() => {
    if (!preloadBoard && !preloadBench && !preloadOpponentBoard) return;
    const targets = [
      ...(preloadBoard ?? []).map((u) => u.unitId),
      ...(preloadBench ?? []).map((u) => u.unitId),
      ...(preloadOpponentBoard ?? []).map((u) => ({
        unitId: u.unitId,
        role: u.customRole,
        spriteKey: u.spriteKey,
        strategy: friendDisplayStrategy,
      })),
    ];
    void preloadUnitAnimAssets(targets);
  }, [preloadBoard, preloadBench, preloadOpponentBoard, friendDisplayStrategy]);

  const teamPowerEval = useMemo(() => {
    if (!run) return null;
    return evaluateTeamCombatPower({
      board: run.board,
      activeItemIds: getActiveItemIds(run),
      context: combatContext(run),
    });
  }, [run]);

  const applyRunResult = (res: { state: RunState; error?: string }, successMsg?: string) => {
    if (res.error) {
      antdMessage.warning(res.error);
      return;
    }
    setRun(res.state);
    if (successMsg) antdMessage.success(successMsg);
  };

  const detectAndCelebrateStarUp = (prevState: RunState, nextState: RunState): boolean => {
    const prevStarByUid = new Map<string, number>();
    for (const u of [...prevState.board, ...prevState.bench]) {
      prevStarByUid.set(u.uid, u.star);
    }
    const upgraded = [...nextState.board, ...nextState.bench].filter((u) => {
      const oldStar = prevStarByUid.get(u.uid);
      return oldStar !== undefined && u.star > oldStar;
    });
    if (upgraded.length === 0) return false;

    const effects: Record<string, PrepUnitEffectKind> = {};
    for (const u of upgraded) effects[u.uid] = "star_up";
    flashUnitEffects(effects);
    playAutochessSfx("unit_star_up");
    const first = upgraded[0];
    const name = getUnitDef(first.unitId)?.name ?? first.unitId;
    showCeremonyBanner(`升星成功：${name} 升至 ${"★".repeat(first.star)}！`, "gold");
    return true;
  };

  const handleApplyUnitItem = (ownedUid: string, targetUid: string) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const itemRecord = run.items.find((i) => i.uid === ownedUid && !i.consumed && !i.shattered);
    const itemDef = itemRecord ? getRogueItemDef(itemRecord.itemId) : undefined;
    const targetUnit = [...run.board, ...run.bench].find((u) => u.uid === targetUid);
    const targetName = targetUnit
      ? (getUnitDef(targetUnit.unitId)?.name ?? targetUnit.unitId)
      : "棋子";
    const res = applyItemToUnit(run, ownedUid, targetUid);
    setSelectedItemUid(null);
    let successMsg = !res.error && itemDef ? `已对棋子使用：${itemDef.name}` : undefined;
    if (!res.error) {
      const upgraded = detectAndCelebrateStarUp(run, res.state);
      if (itemDef?.consumableEffect?.kind === "apply_unit_buff") {
        flashUnitEffects({ [targetUid]: "forge" });
        playAutochessSfx("equip_combine");
        if (itemDef.id === "iron_discipline") {
          showCeremonyBanner(`铁血防线已绑定：${targetName}！`, "forge");
        }
      } else if (itemDef?.consumableEffect?.kind === "duplicate_unit") {
        if (!upgraded) {
          playAutochessSfx("equip_combine");
          showCeremonyBanner(`高级调度函：获得 1★ ${targetName} 复制体！`, "gold");
        }
        successMsg = `已复制 ${targetName}（1★ 至备战席，不占用卡池）`;
      }
    }
    applyRunResult(res, successMsg);
  };

  const handleCellClick = (col: number, row: number, occupant: BoardUnitInstance | undefined) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;

    // 1. If a Mihoyo constellation shard is selected and cell has a unit -> apply shard
    if (selectedShardIndex !== null && occupant) {
      const res = applyMihoyoShard(run, selectedShardIndex, occupant.uid);
      setSelectedShardIndex(null);
      if (!res.error && res.newConstellation !== undefined) {
        const displayName = formatUnitDisplayName(
          getUnitDef(occupant.unitId)?.name ?? occupant.unitId,
          res.newConstellation,
        );
        flashUnitEffects({ [occupant.uid]: "constellation" });
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`命座提升：${displayName}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined ? `命座提升至 +${res.newConstellation}！` : undefined,
      );
      return;
    }

    // 2. If an equipment item from bag is selected and cell has a unit -> equip / combine
    if (selectedBagIndex !== null && occupant) {
      const res = equipItemToUnit(run, selectedBagIndex, occupant.uid);
      setSelectedBagIndex(null);
      if (!res.error && res.combinedName) {
        flashUnitEffects({ [occupant.uid]: "forge" });
        playAutochessSfx("equip_combine");
        showCeremonyBanner(`锻造合成：${res.combinedName}！`, "forge");
      }
      applyRunResult(res, res.combinedName ? `合成/升命装备：${res.combinedName}！` : undefined);
      return;
    }

    // 2.5 If a unit-targeted consumable item is selected -> apply or cancel on empty tile
    if (selectedItemUid !== null) {
      if (occupant) {
        handleApplyUnitItem(selectedItemUid, occupant.uid);
      } else {
        setSelectedItemUid(null);
      }
      return;
    }

    // 3. If a unit (board or bench) is selected -> move or swap
    if (selectedUnitUid) {
      if (occupant && occupant.uid === selectedUnitUid) {
        setSelectedUnitUid(null);
        return;
      }
      const isFromBench = run.bench.some((u) => u.uid === selectedUnitUid);
      const res = isFromBench
        ? placeBenchUnitOnBoard(run, selectedUnitUid, col, row)
        : moveBoardUnit(run, selectedUnitUid, col, row);
      if (!res.error) {
        setSelectedUnitUid(null);
      }
      applyRunResult(res);
      return;
    }

    // 4. Otherwise select the unit on this cell
    if (occupant) {
      setSelectedUnitUid(occupant.uid);
    }
  };

  const handleDropOnCell = (
    col: number,
    row: number,
    occupant: BoardUnitInstance | undefined,
    payload: AutochessDragPayload,
  ) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;

    if (payload.kind === "shard") {
      if (!occupant) return;
      const res = applyMihoyoShard(run, payload.shardIndex, occupant.uid);
      setSelectedShardIndex(null);
      if (!res.error && res.newConstellation !== undefined) {
        const displayName = formatUnitDisplayName(
          getUnitDef(occupant.unitId)?.name ?? occupant.unitId,
          res.newConstellation,
        );
        flashUnitEffects({ [occupant.uid]: "constellation" });
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`命座提升：${displayName}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined ? `命座提升至 +${res.newConstellation}！` : undefined,
      );
      return;
    }

    if (payload.kind === "equip") {
      if (!occupant) return;
      const res = equipItemToUnit(run, payload.bagIndex, occupant.uid);
      setSelectedBagIndex(null);
      if (!res.error && res.combinedName) {
        flashUnitEffects({ [occupant.uid]: "forge" });
        playAutochessSfx("equip_combine");
        showCeremonyBanner(`锻造合成：${res.combinedName}！`, "forge");
      }
      applyRunResult(res, res.combinedName ? `合成/升命装备：${res.combinedName}！` : undefined);
      return;
    }

    if (payload.kind === "item") {
      if (!occupant) return;
      handleApplyUnitItem(payload.ownedUid, occupant.uid);
      return;
    }

    // Unit drag: identical Mihoyo unit -> merge constellation (+1..+6)
    if (
      occupant &&
      occupant.uid !== payload.uid &&
      occupant.unitId === payload.unitId &&
      isMihoyoUnit(occupant.unitId)
    ) {
      const res = mergeMihoyoUnits(run, payload.uid, occupant.uid);
      if (!res.error) setSelectedUnitUid(occupant.uid);
      if (!res.error && res.newConstellation !== undefined) {
        const displayName = formatUnitDisplayName(
          getUnitDef(occupant.unitId)?.name ?? occupant.unitId,
          res.newConstellation,
        );
        flashUnitEffects({ [occupant.uid]: "constellation" });
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`命座突破：${displayName}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined
          ? `命座合并成功：${formatUnitDisplayName(getUnitDef(occupant.unitId)?.name ?? occupant.unitId, res.newConstellation)}！`
          : undefined,
      );
      return;
    }

    if (payload.kind === "board_unit") {
      applyRunResult(moveBoardUnit(run, payload.uid, col, row));
    } else {
      applyRunResult(placeBenchUnitOnBoard(run, payload.uid, col, row));
    }
    setSelectedUnitUid(null);
  };

  const handleBenchUnitClick = (uid: string) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    if (selectedShardIndex !== null) {
      const res = applyMihoyoShard(run, selectedShardIndex, uid);
      setSelectedShardIndex(null);
      if (!res.error && res.newConstellation !== undefined) {
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`备战席命座提升至 +${res.newConstellation}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined ? `命座提升至 +${res.newConstellation}！` : undefined,
      );
      return;
    }
    if (selectedBagIndex !== null) {
      const res = equipItemToUnit(run, selectedBagIndex, uid);
      setSelectedBagIndex(null);
      if (!res.error && res.combinedName) {
        playAutochessSfx("equip_combine");
        showCeremonyBanner(`锻造合成：${res.combinedName}！`, "forge");
      }
      applyRunResult(res, res.combinedName ? `合成/升命装备：${res.combinedName}！` : undefined);
      return;
    }
    if (selectedItemUid !== null) {
      handleApplyUnitItem(selectedItemUid, uid);
      return;
    }
    setSelectedUnitUid((prev) => (prev === uid ? null : uid));
  };

  const handleSellUnit = (uid: string) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const previewInfo = previewUnitSell(run, uid);
    const res = sellUnit(run, uid);
    if (!res.error) {
      if (selectedUnitUid === uid) setSelectedUnitUid(null);
      setDragPayload(null);
    }
    const gearSuffix =
      previewInfo && previewInfo.equipmentIds.length > 0
        ? `，已自动卸下 ${previewInfo.equipmentIds.length} 件装备退回背包`
        : "";
    applyRunResult(
      res,
      previewInfo
        ? `出售 ${previewInfo.displayName} ${"★".repeat(previewInfo.star)} +${previewInfo.sellGold} 金${gearSuffix}`
        : undefined,
    );
  };

  const handleDropOnBenchSlot = (
    targetBenchUnit: { uid: string; unitId: string } | undefined,
    payload: AutochessDragPayload,
  ) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;

    if (payload.kind === "shard") {
      if (!targetBenchUnit) return;
      const res = applyMihoyoShard(run, payload.shardIndex, targetBenchUnit.uid);
      setSelectedShardIndex(null);
      if (!res.error && res.newConstellation !== undefined) {
        const displayName = formatUnitDisplayName(
          getUnitDef(targetBenchUnit.unitId)?.name ?? targetBenchUnit.unitId,
          res.newConstellation,
        );
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`备战席命座提升：${displayName}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined ? `命座提升至 +${res.newConstellation}！` : undefined,
      );
      return;
    }

    if (payload.kind === "equip") {
      if (!targetBenchUnit) return;
      const res = equipItemToUnit(run, payload.bagIndex, targetBenchUnit.uid);
      setSelectedBagIndex(null);
      if (!res.error && res.combinedName) {
        playAutochessSfx("equip_combine");
        showCeremonyBanner(`锻造合成：${res.combinedName}！`, "forge");
      }
      applyRunResult(res, res.combinedName ? `合成/升命装备：${res.combinedName}！` : undefined);
      return;
    }

    if (payload.kind === "item") {
      if (!targetBenchUnit) return;
      handleApplyUnitItem(payload.ownedUid, targetBenchUnit.uid);
      return;
    }

    if (
      targetBenchUnit &&
      targetBenchUnit.uid !== payload.uid &&
      targetBenchUnit.unitId === payload.unitId &&
      isMihoyoUnit(targetBenchUnit.unitId)
    ) {
      const res = mergeMihoyoUnits(run, payload.uid, targetBenchUnit.uid);
      if (!res.error && res.newConstellation !== undefined) {
        const displayName = formatUnitDisplayName(
          getUnitDef(targetBenchUnit.unitId)?.name ?? targetBenchUnit.unitId,
          res.newConstellation,
        );
        playAutochessSfx("unit_merge_constellation");
        showCeremonyBanner(`备战席命座突破：${displayName}！`, "constellation");
      }
      applyRunResult(
        res,
        res.newConstellation !== undefined
          ? `命座合并成功：${formatUnitDisplayName(getUnitDef(targetBenchUnit.unitId)?.name ?? targetBenchUnit.unitId, res.newConstellation)}！`
          : undefined,
      );
      return;
    }

    if (payload.kind === "board_unit" && !targetBenchUnit) {
      setSelectedUnitUid(null);
      applyRunResult(moveBoardUnitToBench(run, payload.uid));
    }
  };

  const handleBagItemClick = (idx: number) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    setSelectedShardIndex(null);
    setSelectedItemUid(null);

    // If a unit is already selected, equip directly onto that unit
    if (selectedUnitUid) {
      const res = equipItemToUnit(run, idx, selectedUnitUid);
      setSelectedBagIndex(null);
      if (!res.error && res.combinedName) {
        flashUnitEffects({ [selectedUnitUid]: "forge" });
        playAutochessSfx("equip_combine");
        showCeremonyBanner(`锻造合成：${res.combinedName}！`, "forge");
      }
      applyRunResult(res, res.combinedName ? `合成/升命装备：${res.combinedName}！` : undefined);
      return;
    }

    // If another bag item is selected and they can combine (component recipe OR identical signature weapons)
    if (selectedBagIndex !== null && selectedBagIndex !== idx) {
      const a = run.equipmentBag[selectedBagIndex];
      const b = run.equipmentBag[idx];
      const sameSig =
        isSignatureEquipment(a) &&
        isSignatureEquipment(b) &&
        parseEquipmentToken(a).baseId === parseEquipmentToken(b).baseId;
      const hasRecipe =
        isComponentEquipment(a) && isComponentEquipment(b) && findEquipmentRecipe(a, b);
      if (sameSig || hasRecipe) {
        const res = combineBagComponents(run, selectedBagIndex, idx);
        setSelectedBagIndex(null);
        if (!res.error && res.combinedName) {
          triggerBagForgeFlash();
          playAutochessSfx("equip_combine");
          showCeremonyBanner(`背包锻造：${res.combinedName}！`, "forge");
        }
        applyRunResult(
          res,
          res.combinedName
            ? `${sameSig ? "专武合命" : "合成大件"}：${res.combinedName}！`
            : undefined,
        );
        return;
      }
    }

    setSelectedBagIndex((prev) => (prev === idx ? null : idx));
  };

  const handleDropBagOnBag = (sourceIdx: number, targetIdx: number) => {
    if (!run || !isPrepManagementPhase(run.phase) || sourceIdx === targetIdx) return;
    const res = combineBagComponents(run, sourceIdx, targetIdx);
    setSelectedBagIndex(null);
    if (!res.error && res.combinedName) {
      triggerBagForgeFlash();
      playAutochessSfx("equip_combine");
      showCeremonyBanner(`背包锻造：${res.combinedName}！`, "forge");
    }
    applyRunResult(res, res.combinedName ? `合成/升命：${res.combinedName}！` : undefined);
  };

  const handleQuickMergeSelectedMihoyo = (targetUid: string) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const target = run.board.find((u) => u.uid === targetUid);
    if (!target || !isMihoyoUnit(target.unitId)) return;
    const duplicate =
      run.bench.find((u) => u.unitId === target.unitId && u.uid !== targetUid) ??
      run.board.find((u) => u.unitId === target.unitId && u.uid !== targetUid);
    if (!duplicate) {
      antdMessage.warning("没有可合并的同名米卫兵棋子");
      return;
    }
    const res = mergeMihoyoUnits(run, duplicate.uid, targetUid);
    if (!res.error && res.newConstellation !== undefined) {
      const displayName = formatUnitDisplayName(
        getUnitDef(target.unitId)?.name ?? target.unitId,
        res.newConstellation,
      );
      flashUnitEffects({ [targetUid]: "constellation" });
      playAutochessSfx("unit_merge_constellation");
      showCeremonyBanner(`命座突破：${displayName}！`, "constellation");
    }
    applyRunResult(
      res,
      res.newConstellation !== undefined
        ? `命座合并成功：${formatUnitDisplayName(getUnitDef(target.unitId)?.name ?? target.unitId, res.newConstellation)}！`
        : undefined,
    );
  };

  const handlePullMihoyo = (banner: "unit" | "weapon", count: 1 | 10) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const res = pullMihoyoGacha(run, banner, count);
    if (res.error) {
      antdMessage.warning(res.error);
      return;
    }
    setRun(res.state);
    if (res.hits.length > 0) {
      triggerGachaGoldHighlight();
      playAutochessSfx("gacha_gold");
      showCeremonyBanner(
        `卡池出货！${res.hits.slice(0, 3).join("、")}${res.hits.length > 3 ? ` 等 ${res.hits.length} 件` : ""}`,
        "gold",
      );
      antdMessage.success(res.summary);
    } else {
      antdMessage.info(res.summary);
    }
  };

  const handleOpenStock = (
    stockId: StockId,
    side: StockPositionSide,
    leverage: StockLeverage,
    margin: number,
  ) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const res = openFreeMarketPosition(run, stockId, side, leverage, margin);
    applyRunResult(
      res,
      res.position
        ? `已开仓：${side === "long" ? "做多" : "做空"} ${leverage}x（保证金 ${margin}金，市值 ${margin * leverage}g）`
        : undefined,
    );
  };

  const handleCloseStock = (positionUid: string) => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const res = closeFreeMarketPosition(run, positionUid);
    applyRunResult(
      res,
      res.returnedGold !== undefined
        ? `平仓成功：返还 ${res.returnedGold} 金（盈亏 ${(res.pnl ?? 0) >= 0 ? "+" : ""}${res.pnl ?? 0} 金）`
        : undefined,
    );
  };

  const handleCloseAllStocks = () => {
    if (!run || !isPrepManagementPhase(run.phase)) return;
    const res = closeAllFreeMarketPositions(run);
    applyRunResult(
      res,
      res.closedCount !== undefined
        ? `已一键平仓 ${res.closedCount} 笔，共返还 ${res.returnedGold ?? 0} 金`
        : undefined,
    );
  };

  const handleStartBattle = async () => {
    setSelectedUnitUid(null);
    setSelectedBagIndex(null);
    setSelectedShardIndex(null);
    setSelectedItemUid(null);
    setDragPayload(null);
    setHoveredTraitIds([]);
    await startBattle();
  };

  const handleBattleFinished = useCallback(
    (result: BattleResult) => {
      const currentRun = latestRunRef.current;
      if (!activeBattle || !currentRun) return;
      const opponent = activeBattle.opponent;
      if (currentRun.phase !== "battle") return;
      latestRunRef.current = null;
      const { state: next, summary } = resolveRoundAfterBattle(currentRun, result, opponent);
      setRun(next);

      const growthEffects: Record<string, PrepUnitEffectKind> = {};
      for (const u of next.board) {
        const prevUnit = currentRun.board.find((pu) => pu.uid === u.uid);
        if ((u.growthStacks ?? 0) > (prevUnit?.growthStacks ?? 0)) {
          growthEffects[u.uid] = "growth";
        }
      }
      if (Object.keys(growthEffects).length > 0) {
        flashUnitEffects(growthEffects, 2000);
      }

      if (summary.freeMarketLiquidatedCount > 0) {
        playAutochessSfx("market_liquidation");
        triggerLiquidationAlert(summary.freeMarketSummary);
        showCeremonyBanner(`自由市场强制平仓：${summary.freeMarketSummary}`, "alert", 3500);
      }

      const extras: string[] = [];
      if (summary.milestoneGold > 0) extras.push(`节点奖 +${summary.milestoneGold}`);
      if (summary.winBonusGold > 0) extras.push(`红包奖 +${summary.winBonusGold}`);
      if (summary.mihoyoWinGold > 0) extras.push(`+6命座收益 +${summary.mihoyoWinGold}`);
      if (summary.tarkovGold > 0) extras.push(`塔科夫箱 +${summary.tarkovGold}`);
      if (summary.tarkovComponentGranted) extras.push("塔科夫撤离获 1 散件");
      if (summary.growthGold > 0) extras.push(`养成打金 +${summary.growthGold}`);
      if (summary.gachaBonusGold > 0) extras.push(`欧皇奖 +${summary.gachaBonusGold}`);
      if (summary.gachaFreeRefreshes > 0) extras.push(`免费刷新×${summary.gachaFreeRefreshes}`);
      if (summary.freeMarketSummary) extras.push(summary.freeMarketSummary);
      if (summary.freeMarketInsured) extras.push("保险触发：免除本次自由市场下跌（已碎裂）");
      if (summary.steelNerveRevived) {
        extras.push(`大心脏护符碎裂复活：玩家生命值恢复至 ${summary.steelNerveHeal}`);
        showCeremonyBanner(
          `大心脏护符碎裂生效：恢复至 ${summary.steelNerveHeal} 生命值！`,
          "gold",
          3000,
        );
      }
      const extraStr = extras.length > 0 ? `，${extras.join("、")}` : "";

      const banner =
        result.winner === "ally"
          ? `胜利！+${summary.totalGoldGained} 金（利息 ${summary.interestGold}、连胜 ${summary.streakGold}${extraStr}）`
          : result.winner === "draw"
            ? `平局（90 秒判平，不扣血、连胜/连败不变）+${summary.totalGoldGained} 金${extraStr}`
            : `战败 ${summary.hpDelta} 血，+${summary.totalGoldGained} 金${extraStr}${summary.retryingR20 ? "（Boss 战败存活，留在当前节点可调整阵容重战）" : ""}`;
      if (result.winner === "ally") antdMessage.success(banner);
      else if (result.winner === "draw") antdMessage.info(banner);
      else antdMessage.warning(banner);
    },
    [
      activeBattle,
      antdMessage,
      flashUnitEffects,
      showCeremonyBanner,
      setRun,
      triggerLiquidationAlert,
    ],
  );

  const handleFinishNow = () => {
    if (run) setRun(markRunFinished(run));
  };

  const maxPop = run ? getEffectiveMaxPopulation(run) : 0;
  const scoreBreakdown = run
    ? calculateScoreBreakdown({
        cleared: run.cleared,
        roundReached: run.round,
        hpRemaining: run.hp,
        act: run.act,
      })
    : null;
  const selectedBoardUnit = run ? run.board.find((u) => u.uid === selectedUnitUid) : undefined;
  const hasDuplicateMihoyoForSelected = Boolean(
    run &&
      selectedBoardUnit &&
      isMihoyoUnit(selectedBoardUnit.unitId) &&
      (run.bench.some((u) => u.unitId === selectedBoardUnit.unitId) ||
        run.board.some(
          (u) => u.unitId === selectedBoardUnit.unitId && u.uid !== selectedBoardUnit.uid,
        )),
  );
  const currentNode = run ? getCurrentMapNode(run.currentMap) : undefined;
  const nodeKind: MapNodeKind = currentNode?.kind ?? "battle_pvp";
  const roundKind = mapNodeToBattleCanvasKind(nodeKind, run?.act ?? 1);
  const ceremonyToneClass =
    ceremonyBanner?.tone === "gold"
      ? styles.ceremonyToneGold
      : ceremonyBanner?.tone === "constellation"
        ? styles.ceremonyToneConstellation
        : ceremonyBanner?.tone === "forge"
          ? styles.ceremonyToneForge
          : styles.ceremonyToneAlert;

  const clearSelection = useCallback(() => {
    setSelectedUnitUid(null);
    setSelectedBagIndex(null);
    setSelectedShardIndex(null);
    setSelectedItemUid(null);
    setDragPayload(null);
    setDragGhost(null);
  }, []);
  useEffect(() => {
    if (activeTab !== "play") return;
    const escape = (e: KeyboardEvent) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector(
          '.ant-modal-wrap:not([style*="display: none"]), .ant-drawer-open, .ant-popover:not(.ant-popover-hidden)',
        )
      )
        clearSelection();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [activeTab, clearSelection]);
  const bagIndex = dragPayload
    ? dragPayload.kind === "equip"
      ? dragPayload.bagIndex
      : null
    : selectedBagIndex;
  const shardIndex = dragPayload
    ? dragPayload.kind === "shard"
      ? dragPayload.shardIndex
      : null
    : selectedShardIndex;
  const activeItemUid = dragPayload
    ? dragPayload.kind === "item"
      ? dragPayload.ownedUid
      : null
    : selectedItemUid;
  const preview = useMemo(() => {
    if (!run) return { targets: new Map(), recipes: new Map() };
    const goods = previewGoods(run, bagIndex, shardIndex);
    if (bagIndex !== null || shardIndex !== null || !activeItemUid) return goods;
    return { targets: previewItemTarget(run, activeItemUid), recipes: goods.recipes };
  }, [run, bagIndex, shardIndex, activeItemUid]);
  const selected = selectedBoardUnit ?? run?.bench.find((u) => u.uid === selectedUnitUid);
  const answerUid = teamPowerEval?.versionAnswerUid ?? null;
  const canHoverPrepTraits = Boolean(
    run && activeTab === "play" && isPrepManagementPhase(run.phase) && !run.pendingRecruit,
  );
  useEffect(() => {
    if (!canHoverPrepTraits) {
      setHoveredTraitIds([]);
    }
  }, [canHoverPrepTraits]);
  const ownedUnitIds = useMemo(
    () => (run ? new Set([...run.board, ...run.bench].map((u) => u.unitId)) : new Set<string>()),
    [run],
  );
  const selectedEffectiveRange = useMemo(() => {
    if (!run || !selectedBoardUnit) return undefined;
    return computeEffectiveBoardUnitRange({
      unit: selectedBoardUnit,
      board: run.board,
      activeItemIds: getActiveItemIds(run),
      extraBuffs: run.nextBattleBuffs,
    }).effectiveRange;
  }, [run, selectedBoardUnit]);
  const gear = {
    preview,
    drag: dragPayload,
    onDrag: setDragPayload,
    strategy: friendDisplayStrategy,
    selectedUnit: selectedUnitUid,
    selectedItemUid,
  };
  return (
    <div className={s.bridge}>
      <BridgeHeader
        run={run}
        power={teamPowerEval}
        tab={activeTab}
        strategy={friendDisplayStrategy}
        finishing={finishing}
        onTab={handleTabChange}
        onOpenMap={run ? () => setMapPreviewOpen(true) : undefined}
        onRules={() => setRulesOpen(true)}
        onRanking={() => setLeaderboardOpen(true)}
        onStrategy={handleChangeFriendDisplayStrategy}
        onReset={startFreshRun}
        onFinish={handleFinishNow}
      />
      {activeTab === "codex" && (
        <div ref={archiveRef} className={s.codex}>
          <CodexPanel
            section={codexSection}
            onChangeSection={handleCodexSectionChange}
            friendDisplayStrategy={friendDisplayStrategy}
          />
        </div>
      )}
      <div
        className={s.grid}
        hidden={activeTab !== "play"}
        aria-hidden={activeTab !== "play"}
        {...(matching && activeTab === "play" ? { inert: "" } : {})}
      >
        {loadError ? (
          <div className={s.waiting}>
            <Glyph id="liquidation" size={34} />
            <span role="alert">{loadError}</span>
            <Button onClick={reload}>重试加载</Button>
            {practice && <Button onClick={practice}>单独离线试玩</Button>}
          </div>
        ) : initializing || !run ? (
          <div className={s.waiting}>
            <Spin size="large" />
            <span>正在准备战场…</span>
          </div>
        ) : (
          <>
            <FleetRail
              counts={traitCounts}
              run={run}
              strategy={friendDisplayStrategy}
              ownedUnitIds={ownedUnitIds}
              hoveredTraitIds={hoveredTraitIds}
              onHoverTraits={setHoveredTraitIds}
            >
              {selected && isPrepManagementPhase(run.phase) ? (
                <CrewDetail
                  key={selected.uid}
                  unit={selected}
                  deployed={!!selectedBoardUnit}
                  effectiveRange={selectedEffectiveRange}
                  strategy={friendDisplayStrategy}
                  canDesignate={!!selectedBoardUnit && mihoyoTier >= 4}
                  answer={mihoyoTier >= 4 && answerUid === selected.uid}
                  canMerge={hasDuplicateMihoyoForSelected}
                  onClose={clearSelection}
                  onSell={() => {
                    clearSelection();
                    handleSellUnit(selected.uid);
                  }}
                  onBench={() => {
                    clearSelection();
                    applyRunResult(moveBoardUnitToBench(run, selected.uid));
                  }}
                  onAnswer={() =>
                    applyRunResult(
                      setMihoyoVersionAnswer(run, selected.uid),
                      "已指定为「版本答案」！",
                    )
                  }
                  onMerge={() => handleQuickMergeSelectedMihoyo(selected.uid)}
                  onUnequip={(idx) => applyRunResult(unequipItemFromUnit(run, selected.uid, idx))}
                />
              ) : null}
            </FleetRail>
            {run.phase === "battle" && activeBattle ? (
              <BattleCanvas
                simulation={activeBattle.simulation}
                opponentName={activeBattle.opponent.opponentName}
                opponentSource={activeBattle.opponent.source}
                roundNum={run.battlesFought}
                roundKind={roundKind}
                friendDisplayStrategy={friendDisplayStrategy}
                onFinish={handleBattleFinished}
              />
            ) : (
              <>
                <div className={s.stage}>
                  {(saveError || saveQueued) &&
                    !loadError &&
                    isPrepManagementPhase(run.phase) &&
                    (saveError ? (
                      <Tooltip title={saveError}>
                        <Button
                          className={s.retrySave}
                          onClick={retrySave}
                          disabled={matching}
                          danger
                        >
                          存档未同步 · 重试
                        </Button>
                      </Tooltip>
                    ) : (
                      <Tooltip title="已在本机实时备份，正在排队等待服务端窗口自动同步">
                        <div
                          role="status"
                          aria-live="polite"
                          className={`${s.retrySave} ${s.retrySaveQueued}`}
                        >
                          <SyncOutlined spin />
                          <span>正在排队同步存档…</span>
                        </div>
                      </Tooltip>
                    ))}
                  {ceremonyBanner && isPrepManagementPhase(run.phase) && (
                    <div role="status" className={`${styles.ceremonyBanner} ${ceremonyToneClass}`}>
                      <Glyph
                        id={
                          ceremonyBanner.tone === "gold"
                            ? "star"
                            : ceremonyBanner.tone === "alert"
                              ? "liquidation"
                              : ceremonyBanner.tone === "forge"
                                ? "craft"
                                : "constellation"
                        }
                      />
                      {ceremonyBanner.text}
                    </div>
                  )}
                  <PrepBoardGrid
                    phase={run.phase}
                    gold={run.gold}
                    board={run.board}
                    selectedUnitUid={selectedUnitUid}
                    selectedBagIndex={bagIndex}
                    selectedShardIndex={shardIndex}
                    selectedItemUid={activeItemUid}
                    dragPayload={dragPayload}
                    activeItemIds={getActiveItemIds(run)}
                    extraBuffs={run.nextBattleBuffs}
                    targets={preview.targets}
                    populationFull={run.board.length >= maxPop}
                    friendDisplayStrategy={friendDisplayStrategy}
                    unitHighlightEffects={unitHighlightEffects}
                    mihoyoVersionAnswerUid={answerUid}
                    mihoyoIntelActive={mihoyoIntelActive}
                    scoutedOpponent={effectiveScoutedOpponent}
                    shopNodeOffers={run.shopNodeOffers}
                    campfireState={run.campfireState}
                    hoveredTraitIds={hoveredTraitIds}
                    onHoverTraits={setHoveredTraitIds}
                    canRecruitUnit={(unitId) => canChooseRecruit(run, unitId)}
                    onDragStartPayload={setDragPayload}
                    onDragEndPayload={() => setDragPayload(null)}
                    onCellClick={handleCellClick}
                    onDropOnCell={handleDropOnCell}
                    onBuyShopNodeItem={(slot) => applyRunResult(buyShopNodeItem(run, slot))}
                    onChooseCampfireAction={(action) => {
                      const res = chooseCampfireAction(run, action);
                      applyRunResult(
                        res,
                        action === "rest" ? "营火休息恢复生命值，结算 +2 XP" : undefined,
                      );
                    }}
                    onPickCampfireOption={(optionId) => {
                      const isRecruit = run.campfireState?.mode === "recruit_pick";
                      const res = pickCampfireOption(run, optionId);
                      if (!res.error && isRecruit) detectAndCelebrateStarUp(run, res.state);
                      applyRunResult(
                        res,
                        isRecruit
                          ? "已招募棋子并离开营火（+2 XP）"
                          : "已获取探索道具并离开营火（+2 XP）",
                      );
                    }}
                    onSkipCampfirePicker={() =>
                      applyRunResult(skipCampfirePicker(run), "已离开营火，结算 +2 XP")
                    }
                    arenaFooter={
                      isPrepManagementPhase(run.phase) &&
                      !run.pendingRecruit &&
                      (canPullMihoyo || canTradeMarket) ? (
                        <div
                          className={styles.arenaSystemsDock}
                          role="region"
                          aria-label="专属系统入口"
                        >
                          {canPullMihoyo && (
                            <Button
                              size="small"
                              aria-pressed={systemPanel === "gacha"}
                              icon={<Glyph id="banners" color="#e5a1ff" />}
                              onClick={() => setSystemPanel("gacha")}
                            >
                              双卡池
                            </Button>
                          )}
                          {canTradeMarket && (
                            <Button
                              size="small"
                              aria-pressed={systemPanel === "market"}
                              icon={
                                <Glyph
                                  id={freeMarketTier < 2 ? "frozen" : "market"}
                                  color={statInfo.maxHp[1]}
                                />
                              }
                              onClick={() => setSystemPanel("market")}
                            >
                              {freeMarketTier < 2 ? "持仓冻结" : "自由市场"}
                            </Button>
                          )}
                        </div>
                      ) : undefined
                    }
                  />
                </div>
                <Bench
                  {...gear}
                  run={run}
                  hoveredTraitIds={hoveredTraitIds}
                  onHoverTraits={setHoveredTraitIds}
                  onPick={handleBenchUnitClick}
                  onPlace={handleDropOnBenchSlot}
                />
                <ShopPanel
                  visible={activeTab === "play"}
                  counts={traitCounts}
                  ownedUnitIds={ownedUnitIds}
                  onHoverTraits={setHoveredTraitIds}
                  bag={
                    <Inventory
                      {...gear}
                      run={run}
                      bagIndex={selectedBagIndex}
                      shardIndex={selectedShardIndex}
                      flash={bagForgedFlash}
                      onPick={handleBagItemClick}
                      onCombine={handleDropBagOnBag}
                      onShard={(idx) => {
                        setSelectedUnitUid(null);
                        setSelectedBagIndex(null);
                        setSelectedItemUid(null);
                        setSelectedShardIndex((prev) => (prev === idx ? null : idx));
                      }}
                      onSell={(idx) => {
                        clearSelection();
                        const res = sellMihoyoShard(run, idx);
                        applyRunResult(
                          res,
                          res.goldGained ? `分解命座 +${res.goldGained} 金` : undefined,
                        );
                      }}
                      onUse={(uid, name) => {
                        clearSelection();
                        applyRunResult(
                          activateConsumableItem(run, uid),
                          name === "铁匠铺兑换券" ? undefined : `已使用：${name}`,
                        );
                      }}
                      onPickItem={(ownedUid) => {
                        setSelectedBagIndex(null);
                        setSelectedShardIndex(null);
                        if (selectedUnitUid) {
                          handleApplyUnitItem(ownedUid, selectedUnitUid);
                          return;
                        }
                        setSelectedItemUid((prev) => (prev === ownedUid ? null : ownedUid));
                      }}
                    />
                  }
                  launch={
                    <LaunchControl
                      run={run}
                      matching={matching}
                      matchWaitSec={matchWaitSec}
                      lockError={lockError}
                      onRetry={retryOpponent}
                      onStart={handleStartBattle}
                      onLeaveShopNode={() => {
                        clearSelection();
                        applyRunResult(leaveShopNode(run), "已离开神秘商店（+2 XP）");
                      }}
                    />
                  }
                  run={run}
                  disabled={!isPrepManagementPhase(run.phase)}
                  dragPayload={dragPayload}
                  mihoyoTier={mihoyoTier}
                  hasBoardMihoyo={hasBoardMihoyo}
                  freeMarketTier={freeMarketTier}
                  friendDisplayStrategy={friendDisplayStrategy}
                  gachaGoldHighlight={gachaGoldHighlight}
                  liquidationAlertText={liquidationAlertText}
                  onDragEndPayload={() => setDragPayload(null)}
                  onSellUnit={handleSellUnit}
                  onRefresh={() => applyRunResult(refreshShop(run))}
                  onToggleLock={() => setRun(toggleShopLock(run, "units"))}
                  onToggleEquipmentLock={() => setRun(toggleShopLock(run, "equipment"))}
                  systemPanel={systemPanel}
                  onSystemPanelChange={setSystemPanel}
                  onBuyXp={() => applyRunResult(buyXp(run))}
                  onBuyUnit={(slot) => {
                    const res = buyShopUnit(run, slot);
                    if (!res.error) detectAndCelebrateStarUp(run, res.state);
                    applyRunResult(res);
                  }}
                  onBuyEquipment={(slot) => {
                    const res = buyShopEquipment(run, slot);
                    if (!res.error && res.purchasedUnitId) {
                      detectAndCelebrateStarUp(run, res.state);
                    }
                    applyRunResult(
                      res,
                      res.purchasedUnitId
                        ? `已招募特工隐藏棋子：${getUnitDef(res.purchasedUnitId)?.name ?? res.purchasedUnitId}`
                        : undefined,
                    );
                  }}
                  onPullMihoyo={handlePullMihoyo}
                  onOpenStock={handleOpenStock}
                  onCloseStock={handleCloseStock}
                  onCloseAllStocks={handleCloseAllStocks}
                />
              </>
            )}
          </>
        )}
      </div>
      {run && !loadError && scoreBreakdown && (
        <>
          {/* Targeted Faction Recruit 3-choice Modal */}
          <Modal
            className={s.consoleModal}
            open={
              activeTab === "play" &&
              isPrepManagementPhase(run.phase) &&
              Boolean(run.pendingRecruit)
            }
            closable={false}
            footer={
              isRecruitBlocked(run) ? (
                <Space>
                  <span>当前没有可招募的棋子，请返回备战调整阵容。</span>
                  <Button type="primary" onClick={() => setRun(cancelBlockedRecruit(run))}>
                    取消招募并返回备战
                  </Button>
                </Space>
              ) : null
            }
            width={850}
            title={
              <Space>
                <Glyph id="units" color="#56d9f4" />
                <span>定向招募三选一 · {run.pendingRecruit?.factionLabel}</span>
              </Space>
            }
          >
            <div className={styles.rewardGrid}>
              {run.pendingRecruit?.optionUnitIds.map((unitId) => {
                const def = getUnitDef(unitId);
                if (!def) return null;
                const sprite = resolveUnitSpriteAsset({
                  unitId,
                  role: def.role,
                  isFriendUnit: def.isFriendUnit,
                  spriteKey: def.spriteKey,
                  avatarUrl: def.avatarUrl,
                  strategy: friendDisplayStrategy,
                });
                const roleIcon = resolveRoleIconAsset(def.role);
                return (
                  <button
                    type="button"
                    className={s.rewardCard}
                    key={unitId}
                    aria-label={`招募 ${def.name}`}
                    disabled={!canChooseRecruit(run, unitId)}
                    onClick={() => {
                      const res = chooseTargetedRecruit(run, unitId);
                      if (!res.error) detectAndCelebrateStarUp(run, res.state);
                      applyRunResult(res, `定向招募：${def.name}！`);
                    }}
                    style={{ borderTop: `3px solid ${COST_COLORS[def.cost]}` }}
                  >
                    <Space direction="vertical" size={6} style={{ width: "100%" }}>
                      <div className={styles.recruitCardHeader}>
                        <PixelAssetIcon
                          url={sprite.url}
                          alt={def.name}
                          size={88}
                          isUnitSprite
                          fallbackLabel={def.name.slice(0, 1)}
                          accentColor={COST_COLORS[def.cost]}
                        />
                        <Space direction="vertical" size={2} style={{ minWidth: 0 }}>
                          <Space size={4} wrap>
                            <Tag color={COST_COLORS[def.cost]}>{def.cost}费</Tag>
                            <Tag>
                              <span className={styles.inlineTagContent}>
                                <PixelAssetIcon
                                  url={roleIcon.url}
                                  alt={ROLE_META[def.role].label}
                                  size={14}
                                />
                                <span>{ROLE_META[def.role].label}</span>
                              </span>
                            </Tag>
                          </Space>
                          <strong>{def.name}</strong>
                        </Space>
                      </div>
                      <Space size={4} wrap>
                        {def.factions.map((fid) => (
                          <Tag key={fid} color={TRAIT_MAP[fid]?.color ?? "default"}>
                            {TRAIT_MAP[fid]?.name ?? fid}
                          </Tag>
                        ))}
                      </Space>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {def.skill.name}：<SkillDescription skill={def.skill} activeStar={1} />
                      </Text>
                    </Space>
                  </button>
                );
              })}
            </div>
          </Modal>

          {/* Forge Voucher 36-choice Completed Equipment Modal */}
          <Modal
            className={s.consoleModal}
            open={
              activeTab === "play" && isPrepManagementPhase(run.phase) && Boolean(run.pendingForge)
            }
            onCancel={() => setRun(cancelForgeChoice(run))}
            footer={
              <Button onClick={() => setRun(cancelForgeChoice(run))}>取消（退回兑换券）</Button>
            }
            width={920}
            title={
              <Space>
                <Glyph id="craft" color="#56d9f4" />
                <span>
                  铁匠铺兑换券 · 自选 1 件常规合成成装（
                  {run.pendingForge?.optionEquipmentIds.length ?? 0} 件）
                </span>
              </Space>
            }
          >
            <div className={styles.forgeGrid} aria-label="铁匠铺成装自选列表">
              {(run.pendingForge?.optionEquipmentIds ?? []).map((eqId) => {
                const eq = getEquipmentDef(eqId);
                if (!eq) return null;
                const eqIcon = resolveEquipmentIconAsset(eq.id);
                return (
                  <button
                    key={eq.id}
                    type="button"
                    className={styles.forgeOptionBtn}
                    aria-label={`锻造选择 ${eq.name}`}
                    onClick={() => {
                      const res = chooseForgeEquipment(run, eq.id);
                      if (!res.error) {
                        triggerBagForgeFlash();
                        playAutochessSfx("equip_combine");
                      }
                      applyRunResult(res, `已锻造并放入背包：${eq.name}`);
                    }}
                  >
                    <PixelAssetIcon
                      url={eqIcon.url}
                      secondaryUrl={eqIcon.secondaryUrl}
                      accentColor={eqIcon.accentColor}
                      alt={eq.name}
                      size={38}
                    />
                    <span className={styles.forgeOptionBody}>
                      <span className={styles.forgeOptionHead}>
                        <span className={styles.forgeOptionTitle}>{eq.name}</span>
                      </span>
                      <span className={styles.forgeOptionDesc}>
                        <RichStatText text={eq.description} />
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Modal>

          {/* StS2-style Post-Battle Reward Hub Modal */}
          <PostBattleRewardHubModal
            open={activeTab === "play" && run.phase === "reward" && Boolean(run.rewardHub)}
            run={run}
            rewardHub={run.rewardHub}
            friendDisplayStrategy={friendDisplayStrategy}
            onClickEntry={(entryId) => applyRunResult(clickRewardEntry(run, entryId))}
            onCloseEntry={() => setRun(closeActiveRewardEntry(run))}
            onPickOption={(optionId, entryId) => {
              const targetEntry = entryId
                ? run.rewardHub?.entries.find((e) => e.id === entryId)
                : run.rewardHub?.entries.find((e) => e.id === run.rewardHub?.activeEntryId);
              const isRecruit = targetEntry?.kind === "recruit_unit_choice";
              const res = pickRewardOption(run, optionId, entryId);
              if (!res.error && isRecruit) detectAndCelebrateStarUp(run, res.state);
              applyRunResult(res);
            }}
            onSkipAll={() => applyRunResult(skipAllRewards(run))}
          />

          {/* 3-Act × 10-Step Branching Map Route Choice & Preview Overlay */}
          <MapRouteOverlay
            open={activeTab === "play" && (run.phase === "map_choice" || mapPreviewOpen)}
            map={run.currentMap}
            mode={run.phase === "map_choice" ? "choice" : "preview"}
            act={run.act}
            isEndless={run.isEndless}
            onSelectNode={(nodeId) => {
              clearSelection();
              applyRunResult(enterMapNode(run, nodeId));
            }}
            onClose={() => setMapPreviewOpen(false)}
          />

          {/* Act 3 Boss Clear Choice Modal: Finish vs Enter Endless */}
          <Modal
            className={s.consoleModal}
            open={activeTab === "play" && run.phase === "endless_choice"}
            closable={false}
            footer={null}
            title={
              <Space>
                <CheckCircleOutlined style={{ color: "#22c55e" }} /> 恭喜通关主线 Act 3！
              </Space>
            }
          >
            <Space direction="vertical" size={14} style={{ width: "100%" }}>
              <Text>
                你已击败终极大 Boss（Act {run.act} · 累计 {run.totalSteps} 步），当前预计综合积分{" "}
                <strong>{scoreBreakdown.total}</strong>
                （通关奖励 {scoreBreakdown.clearedBonus} + 步数分 {scoreBreakdown.roundScore} +
                余血分 {scoreBreakdown.hpScore}）。
              </Text>
              <Text type="secondary">
                {run.runId ? "可现在落袋为安结算上榜" : "可现在结束离线试玩"}
                ，或保留已通关状态进入无尽模式（Act 4+，每章 10 步分支地图含无尽精英与无尽
                Boss）继续冲击更高步数分。
              </Text>
              <Space>
                <Button type="primary" loading={finishing} onClick={handleFinishNow}>
                  {run.runId ? "结束游戏并结算上榜" : "结束离线试玩"}
                </Button>
                <Button onClick={() => setRun(enterEndlessMode(run))}>进入无尽模式 (Act 4+)</Button>
              </Space>
            </Space>
          </Modal>

          {/* Game Over / Settlement Modal */}
          <Modal
            className={s.consoleModal}
            open={activeTab === "play" && run.phase === "game_over"}
            closable={false}
            footer={null}
            width={700}
            title={
              <>
                <Glyph id="score" color="#ffc65c" />　
                {run.cleared ? "荣耀结算 · 已通关" : "对局结束"}
              </>
            }
          >
            <Space direction="vertical" size={12} style={{ width: "100%" }}>
              <div>
                {!run.runId ? "离线积分" : serverScore === null ? "预计积分" : "综合积分"}：
                <strong className={s.finalScore}>{serverScore ?? scoreBreakdown.total}</strong> 分
                <div style={{ fontSize: 12, opacity: 0.75, marginTop: 4 }}>
                  <RichStatText
                    text={`通关奖励 ${scoreBreakdown.clearedBonus} + 推进步数分 ${scoreBreakdown.roundScore} (Act ${run.act} 步 ${run.stepInMap} · 累计 ${run.round} 步) + 剩余生命值分 ${scoreBreakdown.hpScore} (${run.hp} 生命值)`}
                  />
                </div>
              </div>
              <div className={s.lineup}>
                {run.board.map((u) => (
                  <Tooltip key={u.uid} title={getUnitDef(u.unitId)?.name}>
                    <span>
                      <PixelAssetIcon
                        size={54}
                        url={
                          resolveUnitSpriteAsset({
                            unitId: u.unitId,
                            strategy: friendDisplayStrategy,
                          }).url
                        }
                        alt={getUnitDef(u.unitId)?.name ?? u.unitId}
                        isUnitSprite
                      />
                      {"★".repeat(u.star)}
                    </span>
                  </Tooltip>
                ))}
              </div>
              <div>
                战绩：{run.totalWins} 胜 / {run.totalLosses} 负 / {run.totalDraws} 平
              </div>
              {settlementConflict && <div role="alert">结算未提交：{settlementConflict}</div>}
              <Space>
                {settlementConflict && (
                  <Popconfirm
                    title="放弃本机待结算记录？"
                    description="优先恢复服务器上的对局，没有进行中对局时会自动开局。"
                    okText="确认放弃"
                    cancelText="取消"
                    onConfirm={discardSettlement}
                  >
                    <Button type="primary">放弃本地结算并重新加载</Button>
                  </Popconfirm>
                )}
                {run.runId && serverScore === null && !settlementConflict && (
                  <Button loading={finishing} onClick={retrySettlement}>
                    {finishing ? "正在提交结算" : "重试提交结算"}
                  </Button>
                )}
                {!settlementConflict && (
                  <Button
                    type="primary"
                    disabled={Boolean(run.runId) && serverScore === null}
                    onClick={startFreshRun}
                  >
                    再来一局
                  </Button>
                )}
                <Button onClick={() => setLeaderboardOpen(true)}>查看排行榜</Button>
              </Space>
            </Space>
          </Modal>
        </>
      )}

      <LeaderboardModal
        open={leaderboardOpen}
        friendDisplayStrategy={friendDisplayStrategy}
        onClose={() => setLeaderboardOpen(false)}
      />

      <Drawer
        rootClassName={s.rules}
        title={
          <>
            <Glyph id="rules" color="#56d9f4" />
            　战鸽自走棋 · 核心规则
          </>
        }
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        width={460}
      >
        <Space direction="vertical" size={12}>
          <div>
            <strong>1. 12×5 战场与站位优先级</strong>
            <br />
            <Text type="secondary">
              左侧 5×5 为我方备战盘（Col 5 最靠前，坦克/战士推荐放前排，刺客推荐部署中排 Col 3
              防止开局被前排集火秒杀），中间 2×5 为中立缓冲区，开战后在 12×5 连续平面自由移动。超 60
              秒进入狂暴（
              <RichStatText text="造成伤害与攻击速度翻倍，治疗与护盾强度 -75%" />
              ），90 秒判平。
            </Text>
          </div>
          <div>
            <strong>2. 20 种羁绊 & 60 种标准棋子（全费用阶梯）</strong>
            <br />
            <Text type="secondary">
              • <strong>8 核心主阵营</strong>：公安兄弟 (3/5/7)、上杉家族 (2/4/6)、特工
              (2/4/6/8)、罗德岛 (2/4/6/8/10)、光之战士 (1/4/8)、塔科夫 (2/4/6/8)、自由市场
              (2/4/6)、米卫兵 (2/4/6/8，7 棋子需 1 转职/之魂解锁 8 羁绊)。
              <br />• <strong>8 常规职业 (2/4/6)</strong>
              ：铁卫、狂战、强袭、狙击、神射、秘术、影刃、支援。
              <br />• <strong>4 高阶特殊职业 (1/2/3，以 4~5 费为主)</strong>
              ：群主威压、通宵战神（含 3 费旅行者）、欧皇赌狗、机械飞升。
              <br />• 战后战利品、神秘商店与营火探索提供可叠加与独特强化道具，Boss
              战利品额外独占掉落「+1 阵营之魂」与阵营转职礼盒，助你平滑成型。
            </Text>
            <div className={styles.rulesTraitRow}>
              {MAIN_FACTION_IDS.map((fid) => {
                const tr = TRAIT_MAP[fid];
                const icon = resolveTraitIconAsset(fid);
                return (
                  <Tag key={fid} color={tr?.color ?? "default"} style={{ margin: 0 }}>
                    <span className={styles.inlineTagContent}>
                      <PixelAssetIcon
                        url={icon.url}
                        secondaryUrl={icon.secondaryUrl}
                        alt={tr?.name ?? fid}
                        size={16}
                        accentColor={tr?.color}
                      />
                      <span>{tr?.name ?? fid}</span>
                    </span>
                  </Tag>
                );
              })}
            </div>
          </div>
          <div>
            <strong>3. 米卫兵命座与双卡池系统</strong>
            <br />
            <Text type="secondary">
              • 保留 3 合 1 自动升星（1★→3★），同时米卫兵棋子与专属武器拥有独立 0~6 命（名称后标
              +1~+6），基础属性略低以平衡双成长上限。
              <br />• 激活【米卫兵(2)】后商店解锁「角色命座池 ({MIHOYO_UNIT_SINGLE_COST}金/
              {MIHOYO_UNIT_TEN_COST}金十连，{MIHOYO_UNIT_PITY_GOLD}金保底)」与「专武装备池 (
              {MIHOYO_WEAPON_SINGLE_COST}金/{MIHOYO_WEAPON_TEN_COST}金十连，
              {MIHOYO_WEAPON_PITY_GOLD}金保底)」，并提前洞悉下战敌方站位；【米卫兵(4)】可选定 1
              名「版本答案」叠「孝」；【米卫兵(6)】解锁 1 格 50% 溅射普攻；【米卫兵(8)】抽卡 100%
              必出货！每枚命座分解固定返还 {MIHOYO_SHARD_REFUND} 金。
              <br />• 相同米卫兵棋子或相同专武可直接拖拽合并 +1 命（专武仅限绑定棋子穿戴），+1~+6
              依次提供{" "}
              <RichStatText text="+10% 最大生命值、+20% 攻击力、+30% 攻击速度、+40% 攻击力、+50% 韧性" />
              、获胜时 +60% 经济收益。
            </Text>
          </div>
          <div>
            <strong>4. 自由市场属性股票与做空机制</strong>
            <br />
            <Text type="secondary">
              • 激活【自由市场(2)】后商店开放 6 支属性股票（
              <RichStatText text="最大生命值 / 护甲与魔法抗性 / 攻击力 / 法术强度 / 攻击速度 / 护甲穿透与法术穿透" />
              ），资金进入独立持仓账户（不吃现金利息），按实时市值给全体友军提供属性加成。战斗胜利按结算伤害上涨，战败按承受扣血下跌，受单次涨跌幅与股票价格上下限约束。
              <br />• 【自由市场(4)】解锁 2x / 3x 杠杆，同步放大全队属性与盈亏，净值跌破 10%
              保证金将强制平仓归零；【自由市场(6)】解锁做空（可叠加杠杆），借股卖出下跌获利，同时全体友军承担对应属性下降。
              <br />• 羁绊降至 &lt;2 时停盘冻结（停止涨跌与属性生效，但随时可按冻结价平仓变现）。
            </Text>
          </div>
          <div>
            <strong>5. 3 大地图路线、6 栏装备与无尽模式</strong>
            <br />
            <Text type="secondary">
              • <strong>3 章分支路线</strong>：主线共 Act 1~3（每章 10 步，常规路线含 8~9 场战斗与{" "}
              <strong>2~3 处精英试炼</strong>、1~2 处神秘商店与 0~2
              处营火），后半程开放金色虚线「提前直冲 Boss
              近路」；红色虚线为慢速推进的追兵防线（永不锁死）。
              <br />• <strong>战后 StS2 战利品 & 6 栏装备</strong>：移除底部道具商店并改为 6
              栏位装备商店（棋子栏与装备栏支持独立锁定；激活【特工(2)】后装备商店仅第 1
              格固定刷新特工专属装备或突击/治疗无人机，其余 5
              格仅刷新普通散件）；每次战斗结束触发堆栈式战利品清单（含道具三选一，胜场稀有度更高；8
              羁绊之魂 + 3 转职礼盒共 11 件羁绊道具仅在 Boss 战利品出现）。
              <br />• <strong>商店 & 营火节点</strong>：商店节点在右侧 5×5 左两排摆满 10 件道具（4
              普通 / 3 稀有 / 2 史诗 / 1 传说，离店 +2 XP
              且仅结算每回合养成成长，不计战斗金币）；营火节点支持休息回复生命值、探索普通道具三选一或招募棋子三选一。
              <br />• <strong>Boss 战败保护</strong>：各章 Boss
              战败若未阵亡将留在当前节点保留对手重战；击败 Act 3 终极鸽王后可结算上榜或进入无尽 Act
              4+。
            </Text>
          </div>
          <Button
            type="primary"
            block
            icon={<ReadOutlined />}
            onClick={() => {
              setRulesOpen(false);
              handleCodexSectionChange("mechanics");
            }}
          >
            在「百科图鉴」查看完整棋子、羁绊、配方与公式
          </Button>
        </Space>
      </Drawer>
      {activeTab === "play" && dragPayload && dragGhost && (
        <div
          className={styles.dragFloatingGhost}
          style={{
            left: dragGhost.x,
            top: dragGhost.y,
            transform: `translate(-50%, -50%) scale(1.08) rotate(${dragGhost.tiltDeg.toFixed(1)}deg)`,
          }}
        >
          {dragPayload.kind === "equip"
            ? (() => {
                const eqName = getEquipmentDisplayName(dragPayload.token);
                const eqIcon = resolveEquipmentIconAsset(dragPayload.token);
                return (
                  <>
                    <PixelAssetIcon
                      url={eqIcon.url}
                      secondaryUrl={eqIcon.secondaryUrl}
                      badgeText={eqIcon.badgeText}
                      accentColor={eqIcon.accentColor}
                      alt={eqName}
                      size={48}
                    />
                    <span className={styles.dragGhostMeta}>{eqName}</span>
                  </>
                );
              })()
            : dragPayload.kind === "item"
              ? (() => {
                  const itemDef = getRogueItemDef(dragPayload.itemId);
                  const itemIcon = resolveRogueItemIconAsset(dragPayload.itemId);
                  const itemName = itemDef?.name ?? dragPayload.itemId;
                  return (
                    <>
                      <PixelAssetIcon
                        url={itemIcon.url}
                        secondaryUrl={itemIcon.secondaryUrl}
                        alt={itemName}
                        size={44}
                      />
                      <span className={styles.dragGhostMeta}>{itemName}</span>
                    </>
                  );
                })()
              : (() => {
                  const def = getUnitDef(dragPayload.unitId);
                  const sprite = resolveUnitSpriteAsset({
                    unitId: dragPayload.unitId,
                    role: def?.role,
                    isFriendUnit: def?.isFriendUnit,
                    spriteKey: def?.spriteKey,
                    avatarUrl: def?.avatarUrl,
                    strategy: friendDisplayStrategy,
                  });
                  const isShard = dragPayload.kind === "shard";
                  const label = `${def?.name ?? dragPayload.unitId}${isShard ? "·命座" : ""}`;
                  return (
                    <>
                      <PixelAssetIcon
                        url={sprite.url}
                        alt={label}
                        size={isShard ? 30 : 64}
                        isUnitSprite
                        badgeText={isShard ? "命" : undefined}
                        accentColor={isShard ? "#ec4899" : def ? COST_COLORS[def.cost] : undefined}
                        fallbackLabel={(def?.name ?? dragPayload.unitId).slice(0, 1)}
                      />
                      <span className={styles.dragGhostMeta}>{label}</span>
                    </>
                  );
                })()}
        </div>
      )}
    </div>
  );
}
