import { PixelAssetIcon } from "./PixelAssetIcon";
import { resolveUnitSpriteAsset } from "../engine/assetLoader";
import { DamageRows } from "./FleetRail";
import { Glyph, EquipmentMark, TraitMark } from "./BridgeIcons";
import { RichStatText } from "./RichStatText";
import { SkillDescription } from "./SkillDescription";
import s from "./Bridge.module.css";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Button, Progress, Tooltip, Segmented, Space, Tag } from "antd";
import { FastForwardOutlined } from "@ant-design/icons";
import { getEquipmentDisplayName } from "@/features/autochess/data/equipment";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "@/features/autochess/data/traits";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  playAutochessSfx,
  prefersReducedMotion,
  preloadUnitAnimAssets,
} from "@/features/autochess/engine/assetLoader";
import {
  DEATH_BUFFER_SEC,
  pickHoveredBattleUnit,
  renderBattleFrame,
} from "@/features/autochess/engine/battleRenderer";
import {
  ARENA_LOGICAL_HEIGHT,
  ARENA_LOGICAL_WIDTH,
  getUnitFootLogicalPx,
} from "@/features/autochess/engine/boardProjection";
import {
  DT,
  MAX_DURATION_SEC,
  type CombatRenderSnapshot,
  type CombatSimulation,
  type CombatUnitRuntime,
  type TeamSpecialGaugeState,
} from "@/features/autochess/engine/combat";
import { statInfo, statValue } from "../model/statInfo";
import { computeAttackSpeed } from "@/features/autochess/engine/formulas";
import type {
  BattleResult,
  FriendDisplayStrategy,
  RoundNodeKind,
} from "@/features/autochess/engine/types";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

type FleetStatus = Pick<
  CombatUnitRuntime,
  | "uid"
  | "name"
  | "unitId"
  | "side"
  | "alive"
  | "hp"
  | "maxHp"
  | "role"
  | "spriteKey"
  | "damageDealt"
  | "kills"
>;
function StatusLine({
  rows,
  enemy,
  strategy,
}: {
  rows: FleetStatus[];
  enemy: boolean;
  strategy: FriendDisplayStrategy;
}) {
  const alive = rows.filter((r) => r.alive).length;
  return (
    <div className={s.battleLine} data-enemy={enemy}>
      <div>
        <strong>{enemy ? "敌方" : "我方"}</strong>　{alive} / {rows.length} 存活
      </div>
      <div>
        {rows.map((u) => (
          <Tooltip
            key={u.uid}
            title={`${u.name} · ${u.alive ? Math.ceil(u.hp) + " / " + Math.round(u.maxHp) : "已阵亡"} · 击败 ${u.kills}`}
          >
            <span data-alive={u.alive}>
              <PixelAssetIcon
                url={
                  resolveUnitSpriteAsset({
                    unitId: u.unitId,
                    role: u.role,
                    spriteKey: u.spriteKey,
                    strategy,
                  }).url
                }
                size={56}
                isUnitSprite
                alt={u.name}
              />
              <i>
                <span style={{ width: `${Math.max(0, Math.min(1, u.hp / u.maxHp)) * 100}%` }} />
              </i>
            </span>
          </Tooltip>
        ))}
      </div>
    </div>
  );
}
interface BattleCanvasProps {
  simulation: CombatSimulation;
  opponentName: string;
  opponentSource: "pvp" | "pve";
  roundNum?: number;
  roundKind?: RoundNodeKind;
  friendDisplayStrategy?: FriendDisplayStrategy;
  onFinish: (result: BattleResult) => void;
}

export function BattleCanvas({
  simulation,
  opponentName,
  opponentSource,
  roundNum,
  roundKind,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  onFinish,
}: BattleCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const speedRef = useRef<number>(1);
  const finishedSentRef = useRef(false);
  const seenVfxIdsRef = useRef<Set<number>>(new Set());
  const frenzySfxPlayedRef = useRef(false);
  const outcomeSfxPlayedRef = useRef(false);
  const prevPositionsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const movingUidsRef = useRef<Set<string>>(new Set());
  const latestSnapRef = useRef<CombatRenderSnapshot | null>(null);
  const hoverLogicalPtRef = useRef<{ x: number; y: number } | null>(null);
  const hoveredUidRef = useRef<string | null>(null);

  const [speed, setSpeed] = useState<number>(1);
  const [hoveredUnit, setHoveredUnit] = useState<CombatUnitRuntime | null>(null);
  const [hud, setHud] = useState<{
    ally: FleetStatus[];
    enemy: FleetStatus[];
    timeSec: number;
    frenzy: boolean;
    highlights: readonly string[];
    allyGauge: TeamSpecialGaugeState | null;
    enemyGauge: TeamSpecialGaugeState | null;
  }>({
    ally: [],
    enemy: [],
    timeSec: 0,
    frenzy: false,
    highlights: [],
    allyGauge: null,
    enemyGauge: null,
  });

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    finishedSentRef.current = false;
    seenVfxIdsRef.current.clear();
    frenzySfxPlayedRef.current = false;
    outcomeSfxPlayedRef.current = false;
    prevPositionsRef.current.clear();
    movingUidsRef.current.clear();
    latestSnapRef.current = null;
    hoverLogicalPtRef.current = null;
    hoveredUidRef.current = null;
    setHoveredUnit(null);

    const initialSnapForPreload = simulation.getRenderSnapshot();
    void preloadUnitAnimAssets(
      initialSnapForPreload.units.map((u) => ({
        unitId: u.unitId,
        role: u.role,
        spriteKey: u.spriteKey,
        avatarUrl: u.avatarUrl,
        strategy: friendDisplayStrategy,
      })),
    );

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = ARENA_LOGICAL_WIDTH * dpr;
    canvas.height = ARENA_LOGICAL_HEIGHT * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;

    const reducedMotion = prefersReducedMotion();
    let rafId = 0;
    let lastTs = performance.now();
    let acc = 0;
    let postFinishElapsedSec = 0;
    let lastHudUpdate = 0;
    let lastPositionTick = -1;

    const syncSnapshotSignals = (snap: CombatRenderSnapshot) => {
      for (const ev of snap.vfxEvents) {
        if (!seenVfxIdsRef.current.has(ev.id)) {
          seenVfxIdsRef.current.add(ev.id);
          if (ev.sfxKey) playAutochessSfx(ev.sfxKey);
        }
      }
      if (snap.frenzy && !frenzySfxPlayedRef.current) {
        frenzySfxPlayedRef.current = true;
        playAutochessSfx("battle_frenzy");
      }
      if (snap.finished && !outcomeSfxPlayedRef.current) {
        outcomeSfxPlayedRef.current = true;
        playAutochessSfx(snap.winner === "ally" ? "battle_victory" : "battle_defeat");
      }

      if (snap.tick !== lastPositionTick) {
        lastPositionTick = snap.tick;
        const nextMoving = new Set<string>();
        for (const u of snap.units) {
          const prev = prevPositionsRef.current.get(u.uid);
          if (prev && Math.hypot(u.x - prev.x, u.y - prev.y) > 0.008) {
            nextMoving.add(u.uid);
          }
          prevPositionsRef.current.set(u.uid, { x: u.x, y: u.y });
        }
        movingUidsRef.current = nextMoving;
      }
    };

    const emitFinishIfDone = () => {
      if (simulation.isFinished() && !finishedSentRef.current) {
        finishedSentRef.current = true;
        const result = simulation.getResult();
        if (result) onFinish(result);
      }
    };

    const resolveHoverFromSnap = (snap: CombatRenderSnapshot): CombatUnitRuntime | null => {
      const pt = hoverLogicalPtRef.current;
      if (!pt) return null;
      return pickHoveredBattleUnit(snap, pt.x, pt.y);
    };

    const loop = (now: number) => {
      const elapsedSec = Math.min(0.1, Math.max(0, (now - lastTs) / 1000));
      lastTs = now;
      const simDelta = elapsedSec * speedRef.current;

      if (!simulation.isFinished()) {
        acc += simDelta;
        let steps = 0;
        while (acc >= DT && !simulation.isFinished() && steps < 12) {
          simulation.step();
          syncSnapshotSignals(simulation.getRenderSnapshot());
          acc -= DT;
          steps += 1;
        }
      } else {
        postFinishElapsedSec += simDelta;
      }

      const snap = simulation.getRenderSnapshot();
      latestSnapRef.current = snap;
      syncSnapshotSignals(snap);

      const activeHover = resolveHoverFromSnap(snap);
      hoveredUidRef.current = activeHover?.uid ?? null;

      renderBattleFrame(ctx, {
        snap,
        friendDisplayStrategy,
        opponentName,
        opponentSource,
        roundNum,
        roundKind,
        postFinishElapsedSec,
        renderTimeOffsetSec: snap.finished ? 0 : acc,
        movingUids: movingUidsRef.current,
        hoveredUnitUid: hoveredUidRef.current,
        reducedMotion,
      });

      if (now - lastHudUpdate > 120 || snap.finished) {
        lastHudUpdate = now;
        setHoveredUnit(activeHover ? { ...activeHover } : null);
        const damage = snap.units.map(
          ({ name, uid, side, unitId, role, spriteKey, alive, hp, maxHp, damageDealt, kills }) => ({
            name,
            uid,
            side,
            unitId,
            role,
            spriteKey,
            alive,
            hp,
            maxHp,
            damageDealt,
            kills,
          }),
        );
        setHud({
          ally: damage.filter((t) => t.side === "ally"),
          enemy: damage.filter((t) => t.side === "enemy"),
          timeSec: snap.timeSec,
          frenzy: snap.frenzy,
          highlights: snap.highlights.slice(-3),
          allyGauge: snap.allyGauge,
          enemyGauge: snap.enemyGauge,
        });
      }

      if (snap.finished) {
        if (reducedMotion || postFinishElapsedSec >= DEATH_BUFFER_SEC) {
          emitFinishIfDone();
          return;
        }
      }
      rafId = window.requestAnimationFrame(loop);
    };

    const initialSnap = simulation.getRenderSnapshot();
    latestSnapRef.current = initialSnap;
    syncSnapshotSignals(initialSnap);
    renderBattleFrame(ctx, {
      snap: initialSnap,
      friendDisplayStrategy,
      opponentName,
      opponentSource,
      roundNum,
      roundKind,
      postFinishElapsedSec: 0,
      renderTimeOffsetSec: 0,
      movingUids: movingUidsRef.current,
      hoveredUnitUid: hoveredUidRef.current,
      reducedMotion,
    });

    if (simulation.isFinished()) {
      emitFinishIfDone();
    } else {
      rafId = window.requestAnimationFrame(loop);
    }

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [
    simulation,
    friendDisplayStrategy,
    opponentName,
    opponentSource,
    roundNum,
    roundKind,
    onFinish,
  ]);

  const handleCanvasMouseMove = (e: MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    const snap = latestSnapRef.current;
    if (!canvas || !snap) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const lx = ((e.clientX - rect.left) / rect.width) * ARENA_LOGICAL_WIDTH;
    const ly = ((e.clientY - rect.top) / rect.height) * ARENA_LOGICAL_HEIGHT;
    hoverLogicalPtRef.current = { x: lx, y: ly };
    const hit = pickHoveredBattleUnit(snap, lx, ly);
    hoveredUidRef.current = hit?.uid ?? null;
    setHoveredUnit(hit ? { ...hit } : null);
  };

  const handleCanvasMouseLeave = () => {
    hoverLogicalPtRef.current = null;
    hoveredUidRef.current = null;
    setHoveredUnit(null);
  };

  const handleSkip = () => {
    if (finishedSentRef.current) return;
    const result = simulation.runToEnd();
    finishedSentRef.current = true;
    const ctx = canvasRef.current?.getContext("2d");
    const snap = simulation.getRenderSnapshot();
    latestSnapRef.current = snap;
    if (!outcomeSfxPlayedRef.current) {
      outcomeSfxPlayedRef.current = true;
      playAutochessSfx(snap.winner === "ally" ? "battle_victory" : "battle_defeat");
    }
    if (ctx) {
      renderBattleFrame(ctx, {
        snap,
        friendDisplayStrategy,
        opponentName,
        opponentSource,
        roundNum,
        roundKind,
        postFinishElapsedSec: DEATH_BUFFER_SEC,
        renderTimeOffsetSec: 0,
        movingUids: movingUidsRef.current,
        hoveredUnitUid: hoveredUidRef.current,
        reducedMotion: true,
      });
    }
    onFinish(result);
  };

  const hoverOnLeftSide = hoveredUnit
    ? getUnitFootLogicalPx(hoveredUnit.x, hoveredUnit.y).x < ARENA_LOGICAL_WIDTH / 2
    : false;

  return (
    <>
      {" "}
      <div className={s.stage}>
        <div className={styles.battleCanvasWrap}>
          <div className={styles.battleHudBar}>
            <Space size={8} wrap>
              <Tag color={opponentSource === "pvp" ? "blue" : "gold"}>
                {opponentSource === "pvp" ? "群友镜像 PVP" : "PVE 试炼 / 兜底"}
              </Tag>
              <span className={styles.opponentTitle}>对手：{opponentName}</span>
              <Tag color={hud.frenzy ? "red" : "default"}>
                {hud.frenzy ? <Glyph id="frenzy" /> : null} {hud.timeSec.toFixed(1)}s /{" "}
                {MAX_DURATION_SEC}s{hud.frenzy ? " · 狂暴模式" : ""}
              </Tag>
              <span className={styles.battleInspectHint}>悬浮棋子可查看详情与装备</span>
            </Space>
            <Space size={8}>
              <Segmented
                size="small"
                value={speed}
                onChange={(v) => setSpeed(Number(v))}
                options={[
                  { label: "1x", value: 1 },
                  { label: "2x", value: 2 },
                  { label: "4x", value: 4 },
                ]}
              />
              <Button
                size="small"
                type="primary"
                aria-label="跳过战斗"
                icon={<FastForwardOutlined />}
                onClick={handleSkip}
              >
                跳过战斗
              </Button>
            </Space>
          </div>
          <div className={styles.battleStageViewport} aria-label="交战棋盘">
            <canvas
              ref={canvasRef}
              className={styles.battleCanvas}
              onMouseMove={handleCanvasMouseMove}
              onMouseLeave={handleCanvasMouseLeave}
            />
            {hoveredUnit && (
              <div
                className={[
                  styles.battleHoverCard,
                  hoverOnLeftSide ? styles.battleHoverCardRight : styles.battleHoverCardLeft,
                ].join(" ")}
              >
                <div className={styles.battleHoverHeader}>
                  <span
                    className={styles.battleHoverCostDot}
                    style={{ backgroundColor: COST_COLORS[hoveredUnit.cost] }}
                  />
                  <strong className={styles.battleHoverName}>
                    {hoveredUnit.name} {"★".repeat(hoveredUnit.star)}
                    {hoveredUnit.constellation > 0 ? `+${hoveredUnit.constellation}` : ""}
                  </strong>
                  <span className={styles.battleHoverSideTag}>
                    {hoveredUnit.side === "ally" ? "我方" : "敌方"} ·{" "}
                    {ROLE_META[hoveredUnit.role].label}
                  </span>
                </div>
                <div className={styles.battleHoverTraits}>
                  {Array.from(hoveredUnit.factions).map((fid) => (
                    <span
                      key={fid}
                      className={styles.battleHoverTraitChip}
                      style={{ borderColor: TRAIT_MAP[fid]?.color ?? "#64748b" }}
                    >
                      <TraitMark id={fid} />
                      {TRAIT_MAP[fid]?.name ?? fid}
                    </span>
                  ))}
                  {hoveredUnit.isMihoyoVersionAnswer && (
                    <span
                      className={styles.battleHoverTraitChip}
                      style={{ borderColor: "#f472b6" }}
                    >
                      版本答案
                      {hoveredUnit.mihoyoXiaoStacks > 0
                        ? ` 孝×${hoveredUnit.mihoyoXiaoStacks}`
                        : ""}
                    </span>
                  )}
                </div>
                <div className={styles.battleHoverStats}>
                  <span>
                    <Glyph id="maxHp" color={statInfo.maxHp[1]} />{" "}
                    <span style={{ color: statInfo.maxHp[1] }}>生命值</span>{" "}
                    <b>
                      {Math.round(hoveredUnit.hp)}/{Math.round(hoveredUnit.maxHp)}
                      {hoveredUnit.shield > 0 ? ` (+${Math.round(hoveredUnit.shield)})` : ""}
                    </b>
                  </span>
                  <span>
                    <Glyph id="maxMana" color={statInfo.maxMana[1]} />{" "}
                    <span style={{ color: statInfo.maxMana[1] }}>法力值</span>{" "}
                    <b>
                      {Math.floor(hoveredUnit.mana)}/{Math.round(hoveredUnit.maxMana)}
                    </b>
                  </span>
                  <span>
                    <Glyph id="ad" color={statInfo.ad[1]} />{" "}
                    <span style={{ color: statInfo.ad[1] }}>{statInfo.ad[0]}</span>{" "}
                    <b>{Math.round(hoveredUnit.ad)}</b>
                  </span>
                  <span>
                    <Glyph id="ap" color={statInfo.ap[1]} />{" "}
                    <span style={{ color: statInfo.ap[1] }}>{statInfo.ap[0]}</span>{" "}
                    <b>{Math.round(hoveredUnit.ap)}</b>
                  </span>
                  <span>
                    <Glyph id="armor" color={statInfo.armor[1]} />{" "}
                    <span style={{ color: statInfo.armor[1] }}>{statInfo.armor[0]}</span>{" "}
                    <b>{Math.round(hoveredUnit.armor)}</b>
                  </span>
                  <span>
                    <Glyph id="mr" color={statInfo.mr[1]} />{" "}
                    <span style={{ color: statInfo.mr[1] }}>{statInfo.mr[0]}</span>{" "}
                    <b>{Math.round(hoveredUnit.mr)}</b>
                  </span>
                  <span>
                    <Glyph id="attackSpeed" color={statInfo.attackSpeed[1]} />{" "}
                    <span style={{ color: statInfo.attackSpeed[1] }}>
                      {statInfo.attackSpeed[0]}
                    </span>{" "}
                    <b>
                      {(
                        computeAttackSpeed(
                          hoveredUnit.baseAttackSpeed,
                          hoveredUnit.bonusAttackSpeedPct,
                        ) * (hud.frenzy ? 2 : 1)
                      ).toFixed(2)}
                      /s
                    </b>
                  </span>
                  <span>
                    <Glyph id="range" color={statInfo.range[1]} />{" "}
                    <span style={{ color: statInfo.range[1] }}>{statInfo.range[0]}</span>{" "}
                    <b>{Number(hoveredUnit.range.toFixed(2))} 格</b>
                  </span>
                  <span>
                    <Glyph id="lifesteal" color={statInfo.lifesteal[1]} />{" "}
                    <span style={{ color: statInfo.lifesteal[1] }}>{statInfo.lifesteal[0]}</span>{" "}
                    <b>{statValue("lifesteal", hoveredUnit.lifesteal)}</b>
                  </span>
                  <span>
                    <Glyph id="omnivamp" color={statInfo.omnivamp[1]} />{" "}
                    <span style={{ color: statInfo.omnivamp[1] }}>{statInfo.omnivamp[0]}</span>{" "}
                    <b>{statValue("omnivamp", hoveredUnit.omnivamp)}</b>
                  </span>
                  <span>
                    <Glyph id="report" color={statInfo.damageDealtPct[1]} />{" "}
                    <span style={{ color: statInfo.damageDealtPct[1] }}>已造成伤害</span>{" "}
                    <b>{Math.round(hoveredUnit.damageDealt)}</b>
                  </span>
                </div>
                <div className={styles.battleHoverSkillRow}>
                  <div className={styles.battleHoverSkillIcon} aria-hidden="true">
                    <Glyph id={hoveredUnit.skill.kind} size={18} color="#72e1ff" />
                  </div>
                  <div className={styles.battleHoverSkill}>
                    <strong>{hoveredUnit.skill.name}</strong>
                    <div>
                      <SkillDescription skill={hoveredUnit.skill} activeStar={hoveredUnit.star} />
                    </div>
                  </div>
                </div>
                {hoveredUnit.equipmentIds.length > 0 && (
                  <div className={styles.battleHoverEquipList}>
                    {hoveredUnit.equipmentIds.map((eqToken, idx) => {
                      return (
                        <span key={`${eqToken}-${idx}`} className={styles.battleHoverEquipChip}>
                          <EquipmentMark token={eqToken} size={24} />
                          {getEquipmentDisplayName(eqToken)}
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
      <aside className={s.live} aria-label="实时伤害">
        <h2>
          <Glyph id="report" />
          实时伤害
        </h2>
        {(["ally", "enemy"] as const).map((side) => (
          <section key={side}>
            <h3>
              {side === "ally" ? "我方" : "敌方"}{" "}
              <b>{Math.round(hud[side].reduce((sum, u) => sum + u.damageDealt, 0))}</b>
            </h3>
            <DamageRows rows={hud[side]} enemy={side === "enemy"} />
          </section>
        ))}
      </aside>
      <section className={s.events}>
        <h2>
          <Glyph id="intel" />
          战斗动态<small>{hud.timeSec.toFixed(1)} s</small>
        </h2>
        <div className={s.battleFleets}>
          <StatusLine rows={hud.ally} enemy={false} strategy={friendDisplayStrategy} />
          <StatusLine rows={hud.enemy} enemy strategy={friendDisplayStrategy} />
        </div>
        {(hud.allyGauge?.wolActive ||
          hud.enemyGauge?.wolActive ||
          hud.allyGauge?.rhodesBurstActive ||
          hud.enemyGauge?.rhodesBurstActive ||
          (hud.allyGauge && hud.allyGauge.agentTier >= 2) ||
          (hud.allyGauge && hud.allyGauge.mihoyoTier >= 4) ||
          (hud.allyGauge && hud.allyGauge.tarkovTier >= 2) ||
          (hud.allyGauge && hud.allyGauge.freeMarketTier >= 2)) && (
          <div className={styles.specialGaugeBar}>
            {hud.allyGauge?.wolActive && (
              <div className={styles.gaugeChip}>
                <span className={styles.gaugeLabelWol}>
                  我方极限技{" "}
                  {hud.allyGauge.wolTier >= 8 ? "III" : hud.allyGauge.wolTier >= 4 ? "II" : "I"}
                </span>
                <div className={styles.gaugeProgressWrap}>
                  <Progress
                    percent={Math.min(100, Math.round(hud.allyGauge.wolGauge))}
                    size="small"
                    showInfo={false}
                    strokeColor={hud.allyGauge.wolUsed ? "#94a3b8" : "#eab308"}
                    trailColor="rgba(148,163,184,0.22)"
                  />
                </div>
                <span className={styles.gaugeValue}>
                  {hud.allyGauge.wolUsed ? "已释放" : `${Math.floor(hud.allyGauge.wolGauge)}/100`}
                </span>
              </div>
            )}
            {hud.enemyGauge?.wolActive && (
              <div className={styles.gaugeChip}>
                <span className={styles.gaugeLabelEnemy}>敌方极限技</span>
                <div className={styles.gaugeProgressWrap}>
                  <Progress
                    percent={Math.min(100, Math.round(hud.enemyGauge.wolGauge))}
                    size="small"
                    showInfo={false}
                    strokeColor={hud.enemyGauge.wolUsed ? "#94a3b8" : "#fb7185"}
                    trailColor="rgba(148,163,184,0.22)"
                  />
                </div>
                <span className={styles.gaugeValue}>
                  {hud.enemyGauge.wolUsed ? "已释放" : `${Math.floor(hud.enemyGauge.wolGauge)}/100`}
                </span>
              </div>
            )}
            {hud.allyGauge?.rhodesBurstActive && (
              <Tag color="cyan">
                我方源石充能：{hud.allyGauge.rhodesCastProgress}/
                {hud.allyGauge.rhodesBurstThreshold}
                （已爆发 {hud.allyGauge.rhodesBurstCount} 次）
              </Tag>
            )}
            {hud.allyGauge && hud.allyGauge.agentTier >= 2 && (
              <Tag color="orange">特工场外支援：每 {hud.allyGauge.agentIntervalSec}s 触发</Tag>
            )}
            {hud.allyGauge && hud.allyGauge.mihoyoTier >= 4 && (
              <Tag color="magenta">
                版本答案：{hud.allyGauge.mihoyoAnswerName ?? "未指定"} · 孝×
                {hud.allyGauge.mihoyoXiaoStacks}/20
                {hud.allyGauge.mihoyoTier >= 6 ? "（溅射普攻）" : ""}
              </Tag>
            )}
            {hud.allyGauge && hud.allyGauge.tarkovTier >= 2 && (
              <Tag color="lime">塔科夫战利品箱 ×{hud.allyGauge.tarkovLootCount}</Tag>
            )}
            {hud.allyGauge && hud.allyGauge.freeMarketTier >= 2 && (
              <Tag color="green">
                自由市场({hud.allyGauge.freeMarketTier})
                {hud.allyGauge.freeMarketBadges.length > 0 ? (
                  <>
                    ：<RichStatText text={hud.allyGauge.freeMarketBadges.join(" · ")} />
                  </>
                ) : (
                  "：开市交易中"
                )}
              </Tag>
            )}
          </div>
        )}
        {hud.highlights.length > 0 && (
          <div className={styles.highlightStrip}>
            {hud.highlights.map((line, i) => (
              <span key={`${line}-${i}`} className={styles.highlightChip}>
                <RichStatText text={line} />
              </span>
            ))}
          </div>
        )}
        {hud.highlights.length === 0 && <small>交战中 · 悬浮棋子查看实时属性和装备</small>}
      </section>
    </>
  );
}
