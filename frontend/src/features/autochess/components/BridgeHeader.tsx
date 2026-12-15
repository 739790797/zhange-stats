import { useContext } from "react";
import { BridgeNavigation } from "../model/bridgeNavigation";
import { Button, Popconfirm, Popover, Segmented, Tooltip } from "antd";
import { MenuOutlined } from "@ant-design/icons";
import { Link } from "react-router-dom";
import { BrandLogo } from "@/shared/ui/BrandLogo";
import { getCurrentMapNode, getMapNodeLabel } from "../engine/mapGenerator";
import {
  describePowerMatchup,
  getEffectiveMaxPopulation,
  isPrepManagementPhase,
} from "../engine/runManager";
import type { evaluateTeamCombatPower } from "../engine/runManager";
import type { FriendDisplayStrategy, RunState } from "../engine/types";
import type { AutochessWorkspaceTab } from "../model/codexModel";
import { Glyph } from "./BridgeIcons";
import s from "./Bridge.module.css";

interface HeaderProps {
  run: RunState | null;
  power: ReturnType<typeof evaluateTeamCombatPower> | null;
  tab: AutochessWorkspaceTab;
  strategy: FriendDisplayStrategy;
  finishing: boolean;
  onTab: (tab: AutochessWorkspaceTab) => void;
  onStrategy: (v: FriendDisplayStrategy) => void;
  onOpenMap?: () => void;
  onRules: () => void;
  onRanking: () => void;
  onReset: () => void;
  onFinish: () => void;
}
function FlightStatus({
  run,
  power,
  onOpenMap,
}: {
  run: RunState;
  power: HeaderProps["power"];
  onOpenMap?: () => void;
}) {
  const opponent = run.roundLock?.opponent.powerRating ?? 0;
  const match = power && opponent > 0 ? describePowerMatchup(power.total, opponent) : null;
  const interest = Math.min(
    run.rules.interestCap,
    Math.floor(run.gold / Math.max(1, run.rules.interestStep)),
  );
  const currentNode = getCurrentMapNode(run.currentMap);
  const nodeKind = currentNode?.kind ?? "battle_pvp";
  const nodeLabel = getMapNodeLabel(nodeKind, run.act);
  const actMax = run.currentMap?.maxDepth ?? 10;
  return (
    <div className={s.metrics}>
      <div className={s.round} data-boss={nodeKind === "boss"}>
        <Glyph id={nodeKind} size={21} />
        <div>
          <b>
            {run.isEndless ? `无尽 Act ${run.act}` : `Act ${run.act}`}　步 {run.stepInMap}
            <small> / {actMax}</small>
          </b>
          <small>
            {nodeLabel} · 战 {run.battlesFought}
            {!run.runId && " · 离线"}
          </small>
        </div>
        {onOpenMap && (
          <Tooltip title="查看当前章节路线图">
            <Button
              size="small"
              type="text"
              aria-label="查看路线图"
              icon={<Glyph id="map" size={16} color="#56d9f4" />}
              onClick={onOpenMap}
            />
          </Tooltip>
        )}
      </div>
      {(run.winStreak >= 2 || run.lossStreak >= 2) && (
        <div className={s.streak}>
          <Glyph id="burn" color={run.winStreak >= 2 ? "#ff9861" : "#8ad9ff"} />
          {run.winStreak >= 2 ? `${run.winStreak} 连胜` : `${run.lossStreak} 连败`}
        </div>
      )}
      <div className={s.hp}>
        <div>
          <Glyph id="maxHp" color="#ff687d" /> <b>{run.hp}</b>
          <small> / {run.rules.maxHp}</small>
        </div>
        <i>
          <span style={{ width: `${Math.max(0, run.hp / run.rules.maxHp) * 100}%` }} />
        </i>
      </div>
      <Tooltip
        trigger={["hover", "focus", "click"]}
        title={`当前金币 ${run.gold} · 每 ${run.rules.interestStep} 金提供 1 金利息，上限 ${run.rules.interestCap} 金`}
      >
        <button
          type="button"
          className={`${s.cash} ${s.infoTrigger}`}
          aria-label={`金币 ${run.gold}，预计利息 ${interest}，查看详情`}
        >
          <Glyph id="gold" size={22} />
          <span className={s.metricLabel}>
            <b>{run.gold}</b>
            <small>利息 +{interest}</small>
          </span>
        </button>
      </Tooltip>
      <div>
        <Glyph id="population" size={21} color="#56d9f4" />
        <div>
          <b>
            {run.board.length}
            <small> / {getEffectiveMaxPopulation(run)}</small>
          </b>
          <small>人口 · Lv.{run.level}</small>
        </div>
      </div>
      {power && (
        <Tooltip
          trigger={["hover", "focus", "click"]}
          title={
            <div>
              阵容战力 {power.total} · 入场估战 {run.entryPower}
              <br />
              有效生命值 {power.totalEhp} · 有效造成伤害 {power.totalEdps}
              <br />
              棋子 {power.breakdown.units} · 装备 {power.breakdown.equipment} · 羁绊{" "}
              {power.breakdown.traits} · 场外 {power.breakdown.itemsAndContext}
              <br />
              站位系数 ×{power.formationFactor.toFixed(2)}
              {match && (
                <div>
                  对手战力 {opponent} · 我方占比 {match.ratioPct}%
                </div>
              )}
            </div>
          }
        >
          <button
            type="button"
            className={s.infoTrigger}
            aria-label={`战力 ${power.total}，查看战力拆解`}
          >
            <Glyph id="ad" size={21} color="#ffc65c" />
            <span className={s.metricLabel}>
              <b>
                {power.total}
                {match && <small> vs {opponent}</small>}
              </b>
              <small>战力{match && ` · ${match.label}`}</small>
            </span>
          </button>
        </Tooltip>
      )}
    </div>
  );
}
export function BridgeHeader({
  run,
  power,
  tab,
  strategy,
  onTab,
  onOpenMap,
  onRules,
  onRanking,
  onStrategy,
  onReset,
  onFinish,
  finishing,
}: HeaderProps) {
  const site = useContext(BridgeNavigation);
  return (
    <header className={s.header}>
      <div className={s.brand}>
        <Tooltip title="主站菜单">
          <Button
            type="text"
            aria-label="打开主站菜单"
            onClick={site?.openSiteMenu}
            icon={<MenuOutlined />}
          />
        </Tooltip>
        <BrandLogo size={34} color="#ffc65c" />
        <h1>战鸽自走棋</h1>
      </div>
      <nav aria-label="工作区切换">
        {(["play", "codex"] as const).map((key) => (
          <Button
            type="text"
            aria-pressed={tab === key}
            key={key}
            onClick={() => onTab(key)}
            icon={<Glyph id={key} size={18} />}
          >
            {key === "play" ? "对局" : "图鉴"}
          </Button>
        ))}
      </nav>
      {run && tab === "play" ? (
        <FlightStatus run={run} power={power} onOpenMap={onOpenMap} />
      ) : (
        <div className={s.spacer}>
          {run && (
            <Button type="text" onClick={() => onTab("play")}>
              返回对局　Act {run.act}·步 {run.stepInMap}
            </Button>
          )}
        </div>
      )}
      <div className={s.tools}>
        {run?.isEndless && tab === "play" && isPrepManagementPhase(run.phase) && (
          <Popconfirm title="撤离并结算本局？" onConfirm={onFinish}>
            <Button danger loading={finishing}>
              撤离结算
            </Button>
          </Popconfirm>
        )}
        <Tooltip title="排行榜">
          <Button
            type="text"
            aria-label="排行榜"
            icon={<Glyph id="ranking" size={20} />}
            onClick={onRanking}
          />
        </Tooltip>
        <Tooltip title="规则">
          <Button
            type="text"
            aria-label="规则"
            icon={<Glyph id="rules" size={19} />}
            onClick={onRules}
          />
        </Tooltip>
        <Popover
          trigger="click"
          placement="bottomRight"
          title="对局设置"
          content={
            <div className={s.settings}>
              <span>群友棋子形象</span>
              <Segmented
                value={strategy}
                onChange={onStrategy}
                options={[
                  { value: "pixel_hero", label: "专属形象" },
                  { value: "pixel_mannequin", label: "通用白模" },
                ]}
              />
              <Link to={site?.homeHref ?? "/"}>
                <Glyph id="home" /> 返回主站
              </Link>
              {run && tab === "play" && (
                <Popconfirm
                  title="放弃当前对局并重新开始？"
                  okText="重新开始"
                  cancelText="继续本局"
                  onConfirm={onReset}
                >
                  <Button danger disabled={finishing}>
                    新开一局
                  </Button>
                </Popconfirm>
              )}
            </div>
          }
        >
          <Button
            type="text"
            aria-label="对局设置"
            title="对局设置"
            icon={<Glyph id="settings" size={20} />}
          />
        </Popover>
      </div>
    </header>
  );
}

interface LaunchProps {
  run: RunState;
  matching: boolean;
  matchWaitSec?: number | null;
  lockError?: string | null;
  onRetry: () => void;
  onStart: () => void;
  onLeaveShopNode?: () => void;
}
export function LaunchControl({
  run,
  matching,
  matchWaitSec,
  lockError,
  onRetry,
  onStart,
  onLeaveShopNode,
}: LaunchProps) {
  if (run.phase === "shop_node") {
    return (
      <div className={s.launch}>
        <small>可购买左两排道具或调整阵容，离店结算 +2 XP</small>
        <Button
          type="primary"
          disabled={Boolean(run.pendingRecruit)}
          onClick={onLeaveShopNode}
          icon={<Glyph id="map" size={20} />}
        >
          离开商店 · 选择下一房间
        </Button>
      </div>
    );
  }
  if (run.phase === "campfire") {
    return (
      <div className={s.launch}>
        <small>请在右侧营火选择休息、探索或招募</small>
        <Button type="primary" disabled icon={<Glyph id="campfire" size={20} />}>
          营火休整中
        </Button>
      </div>
    );
  }
  const waiting = !run.roundLock;
  const retry = waiting && lockError;
  return (
    <div className={s.launch}>
      {retry ? (
        <div role="alert">
          <Tooltip title={lockError}>
            <span>获取失败，可继续备战</span>
          </Tooltip>
          <Button size="small" onClick={onRetry}>
            重试获取对手
          </Button>
        </div>
      ) : (
        <small>
          {matching
            ? matchWaitSec
              ? `请求排队中，约 ${matchWaitSec} 秒后自动确认开战…`
              : "正在确认出战阵容"
            : waiting
              ? matchWaitSec
                ? `请求排队中，约 ${matchWaitSec} 秒后自动获取对手…`
                : "正在获取对手…"
              : run.board.length === 0
                ? "请先将棋子部署到我方阵地"
                : run.board.length < getEffectiveMaxPopulation(run)
                  ? `还有 ${getEffectiveMaxPopulation(run) - run.board.length} 个空位可部署`
                  : "阵容已就绪"}
        </small>
      )}
      <Button
        type="primary"
        loading={matching || Boolean(waiting && !retry && run.phase === "prep")}
        disabled={run.phase !== "prep" || !run.board.length || waiting}
        onClick={onStart}
        icon={<Glyph id="play" size={22} />}
      >
        开始第 {run.battlesFought} 场战斗
      </Button>
    </div>
  );
}
