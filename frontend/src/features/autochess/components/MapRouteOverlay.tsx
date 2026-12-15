import { Alert, Button, Modal, Space, Tag, Tooltip, Typography } from "antd";
import { Glyph } from "./BridgeIcons";
import {
  getCurrentMapNode,
  getMapNodeLabel,
  getSelectableNextNodeIds,
  isShortcutEdge,
} from "../engine/mapGenerator";
import type { ActMapState, MapNode, MapNodeKind } from "../engine/types";
import s from "./Bridge.module.css";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

const { Text } = Typography;

interface MapRouteOverlayProps {
  open: boolean;
  map: ActMapState;
  mode: "choice" | "preview";
  act: number;
  isEndless?: boolean;
  onSelectNode?: (nodeId: string) => void;
  onClose?: () => void;
}

const NODE_STYLE_META: Readonly<Record<MapNodeKind, { short: string; color: string; bg: string }>> =
  {
    battle_warmup: { short: "热身", color: "#38bdf8", bg: "rgba(14, 116, 144, 0.42)" },
    battle_pvp: { short: "对战", color: "#56d9f4", bg: "rgba(30, 58, 95, 0.56)" },
    battle_elite: { short: "精英", color: "#c084fc", bg: "rgba(88, 28, 135, 0.48)" },
    shop: { short: "商店", color: "#fbbf24", bg: "rgba(120, 53, 15, 0.5)" },
    campfire: { short: "营火", color: "#fb923c", bg: "rgba(154, 52, 18, 0.48)" },
    boss: { short: "BOSS", color: "#f43f5e", bg: "rgba(136, 19, 55, 0.62)" },
  };

function nodePosPct(node: MapNode, maxDepth: number): { x: number; y: number } {
  const x = ((node.depth - 0.5) / maxDepth) * 100;
  const y = node.lane === 0 ? 22 : node.lane === 1 ? 50 : 78;
  return { x, y };
}

export function MapRouteOverlay({
  open,
  map,
  mode,
  act,
  isEndless = false,
  onSelectNode,
  onClose,
}: MapRouteOverlayProps) {
  const current = getCurrentMapNode(map);
  const { selectableIds, pursuerIntercept } = getSelectableNextNodeIds(map);
  const selectableSet = new Set(selectableIds);
  const visitedSet = new Set(map.visitedNodeIds);
  const nodeById = new Map(map.nodes.map((n) => [n.id, n]));

  const engulfedWidthPct =
    map.pursuerDepth > 0 ? Math.min(92, (map.pursuerDepth / map.maxDepth) * 100) : 0;
  const pursuerLineLeftPct = map.pursuerDepth > 0 ? engulfedWidthPct : 3.5;

  return (
    <Modal
      className={s.consoleModal}
      open={open}
      destroyOnClose
      closable={mode === "preview"}
      onCancel={mode === "preview" ? onClose : undefined}
      width={1020}
      footer={
        mode === "preview" ? (
          <Button type="primary" onClick={onClose}>
            关闭路线图
          </Button>
        ) : null
      }
      title={
        <div className={styles.rewardHubHeaderRow}>
          <Space size={8} wrap>
            <Glyph id="map" color="#56d9f4" size={20} />
            <span>
              {isEndless ? `无尽 Act ${act}` : `Act ${act}`} · 路线抉择图（第 {current?.depth ?? 1}/
              {map.maxDepth} 步）
            </span>
          </Space>
          <Space size={6} wrap>
            <Tag color={mode === "choice" ? "cyan" : "default"} style={{ margin: 0 }}>
              {mode === "choice" ? "请选择下一房间" : "路线预览"}
            </Tag>
            <Tag color="red" style={{ margin: 0 }}>
              <Glyph id="pursuer" /> 追兵防线：步 ≤ {map.pursuerDepth}
            </Tag>
          </Space>
        </div>
      }
    >
      <div className={styles.mapModalShell}>
        {pursuerIntercept && (
          <Alert
            type="warning"
            showIcon
            message="追兵防线已逼近：常规邻接路线已被追兵吞没，系统已保留最靠前的 Boss 突围通道。"
          />
        )}

        <div className={styles.mapLegendBar}>
          <span>
            <Glyph id="battle_pvp" color="#56d9f4" /> 对战节点
          </span>
          <span>
            <Glyph id="battle_elite" color="#c084fc" /> 精英节点
          </span>
          <span>
            <Glyph id="shop" color="#fbbf24" /> 神秘商店
          </span>
          <span>
            <Glyph id="campfire" color="#fb923c" /> 营火休整
          </span>
          <span>
            <Glyph id="boss" color="#f43f5e" /> 关底 Boss
          </span>
          <span className={styles.mapLegendShortcut}>
            <Glyph id="shortcut" color="#ffc65c" /> 金色虚线：提前直冲 Boss 近路
          </span>
          <span className={styles.mapLegendPursuer}>
            <Glyph id="pursuer" color="#ff687d" /> 红色虚线：追兵回合压力线
          </span>
        </div>

        <div className={styles.mapViewport} aria-label={`Act ${act} 路线图`}>
          {engulfedWidthPct > 0 && (
            <div
              className={styles.mapEngulfedZone}
              style={{ width: `${engulfedWidthPct}%` }}
              aria-hidden="true"
            />
          )}

          <div
            className={styles.mapPursuerLine}
            style={{ left: `${pursuerLineLeftPct}%` }}
            aria-hidden="true"
          >
            <span>{map.pursuerDepth > 0 ? `追兵 · 步 ${map.pursuerDepth}` : "追兵警戒"}</span>
          </div>

          <div className={styles.mapDepthTrack} aria-hidden="true">
            {Array.from({ length: map.maxDepth }, (_, idx) => (
              <span key={idx + 1}>{idx + 1 === map.maxDepth ? "BOSS" : `步 ${idx + 1}`}</span>
            ))}
          </div>

          <svg
            className={styles.mapEdgeSvg}
            viewBox="0 0 1000 320"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {map.nodes.flatMap((from) =>
              from.nextIds.map((nextId) => {
                const to = nodeById.get(nextId);
                if (!to) return null;
                const p1 = nodePosPct(from, map.maxDepth);
                const p2 = nodePosPct(to, map.maxDepth);
                const shortcut = isShortcutEdge(from, to);
                const isVisitedEdge = visitedSet.has(from.id) && visitedSet.has(to.id);
                const isAvailableEdge =
                  mode === "choice" && from.id === map.currentNodeId && selectableSet.has(to.id);
                const isEngulfedEdge = from.depth <= map.pursuerDepth && !isVisitedEdge;

                const stroke = isAvailableEdge
                  ? shortcut
                    ? "#ffd470"
                    : "#56d9f4"
                  : isVisitedEdge
                    ? "#38bdf8"
                    : shortcut
                      ? "#ffc65c"
                      : isEngulfedEdge
                        ? "rgba(248, 113, 113, 0.28)"
                        : "#3a5774";

                return (
                  <line
                    key={`${from.id}->${to.id}`}
                    x1={p1.x * 10}
                    y1={p1.y * 3.2}
                    x2={p2.x * 10}
                    y2={p2.y * 3.2}
                    stroke={stroke}
                    strokeWidth={isAvailableEdge ? 4 : isVisitedEdge ? 3.2 : shortcut ? 2.6 : 2}
                    strokeDasharray={shortcut ? "9 6" : undefined}
                    opacity={
                      isEngulfedEdge ? 0.55 : isAvailableEdge ? 1 : isVisitedEdge ? 0.9 : 0.72
                    }
                  />
                );
              }),
            )}
          </svg>

          {map.nodes.map((node) => {
            const pos = nodePosPct(node, map.maxDepth);
            const meta = NODE_STYLE_META[node.kind];
            const isCurrent = node.id === map.currentNodeId;
            const isVisited = visitedSet.has(node.id);
            const isSelectable = mode === "choice" && selectableSet.has(node.id);
            const isEngulfed = node.depth <= map.pursuerDepth && !isVisited;
            const isBossShortcut = current ? isShortcutEdge(current, node) : false;
            const label = getMapNodeLabel(node.kind, act);

            const tip = (
              <div className={s.tip}>
                <strong>
                  第 {node.depth} 步 · {label}
                </strong>
                <div>
                  {isCurrent
                    ? "当前所在房间"
                    : isSelectable
                      ? isBossShortcut
                        ? "点击直接跳过中间步数挑战关底 Boss！"
                        : "点击前往该房间"
                      : isVisited
                        ? "已完成探索"
                        : isEngulfed
                          ? "已被追兵防线吞没"
                          : "后续可选路线节点"}
                </div>
              </div>
            );

            return (
              <Tooltip key={node.id} title={tip} mouseEnterDelay={0.08}>
                <button
                  type="button"
                  disabled={!isSelectable}
                  aria-label={`${isSelectable ? "前往 " : ""}第${node.depth}步 ${label}${isBossShortcut ? " 直冲Boss近路" : ""}`}
                  data-node-kind={node.kind}
                  data-current={isCurrent}
                  data-visited={isVisited}
                  data-selectable={isSelectable}
                  data-engulfed={isEngulfed}
                  data-shortcut={isBossShortcut}
                  className={[
                    styles.mapNodeBtn,
                    node.kind === "boss" ? styles.mapBossNodeBtn : "",
                    isCurrent ? styles.mapNodeCurrent : "",
                    isSelectable ? styles.mapNodeSelectable : "",
                    isVisited && !isCurrent ? styles.mapNodeVisited : "",
                    isEngulfed ? styles.mapNodeEngulfed : "",
                  ]
                    .filter(Boolean)
                    .join(" ")}
                  style={{
                    left: `${pos.x}%`,
                    top: `${pos.y}%`,
                    borderColor: isSelectable || isCurrent ? meta.color : undefined,
                    background: meta.bg,
                  }}
                  onClick={() => isSelectable && onSelectNode?.(node.id)}
                >
                  <Glyph
                    id={node.kind}
                    color={isEngulfed ? "#94a3b8" : meta.color}
                    size={node.kind === "boss" ? 22 : 16}
                  />
                  <span>{meta.short}</span>
                </button>
              </Tooltip>
            );
          })}
        </div>

        <Text type="secondary" style={{ fontSize: 12 }}>
          {mode === "choice"
            ? "地图共 3 个大章（每章 10 步），后半程可选择金色虚线提前直冲 Boss；追兵线会慢速推进并在第 2 步之后压迫后排网格。"
            : "路线图仅作实时侦察预览；完成当前节点战斗/事件后将在此选择下一房间。"}
        </Text>
      </div>
    </Modal>
  );
}
