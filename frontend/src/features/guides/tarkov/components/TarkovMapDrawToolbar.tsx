import { useContext, useEffect, useRef, useState } from "react";
import { mapFullscreenEnabled } from "@/features/guides/tarkov/model/tarkovMapFullscreen";
import { TarkovMapFullscreenRootContext } from "@/features/guides/tarkov/components/mapViewer/tarkovMapFullscreenContext";
import {
  TARKOV_BOARD_BRUSH_COLORS,
  type TarkovMapDrawMode,
} from "@/features/guides/tarkov/model/tarkovRaidRooms";
import styles from "./TarkovRaidPrepPanel.module.css";

export type DrawToolIconName =
  | "pan"
  | "pen"
  | "pin"
  | "line"
  | "text"
  | "erase"
  | "undo"
  | "clear"
  | "sidebars"
  | "fullscreen"
  | "fullscreenExit";

export function DrawToolIcon({ name }: { name: DrawToolIconName }) {
  const stroke = {
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.4,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      {name === "pan" ? (
        <path
          {...stroke}
          d="M8 2v12M2 8h12M8 2 6.2 3.8M8 2l1.8 1.8M8 14l-1.8-1.8M8 14l1.8-1.8M2 8l1.8-1.8M2 8l1.8 1.8M14 8l-1.8-1.8M14 8l-1.8 1.8"
        />
      ) : null}
      {name === "pen" ? <path {...stroke} d="M10.6 2.2 13.8 5.4 5.6 13.6 2.2 14l.4-3.4Z" /> : null}
      {name === "pin" ? (
        <>
          <path
            {...stroke}
            d="M8 14.2s-4.1-4.3-4.1-7.1a4.1 4.1 0 1 1 8.2 0c0 2.8-4.1 7.1-4.1 7.1Z"
          />
          <circle {...stroke} cx="8" cy="7.1" r="1.2" />
        </>
      ) : null}
      {name === "line" ? <path {...stroke} d="M3 13 13 3" /> : null}
      {name === "text" ? <path {...stroke} d="M3 3.2h10M8 3.2v9.6M5.6 12.8h4.8" /> : null}
      {name === "erase" ? (
        <path
          {...stroke}
          d="M6.2 13.2h7M3.4 10.1 9.2 4.3a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L7.2 13.3H3.3l.1-3.2Z"
        />
      ) : null}
      {name === "undo" ? <path {...stroke} d="M3.2 6.4V3.2h3.2M3.5 6.2A5 5 0 1 1 4.9 12" /> : null}
      {name === "clear" ? (
        <path {...stroke} d="M3.2 4.2h9.6M6.2 4.2V2.8h3.6v1.4M4.4 4.2l.6 9h5.9l.6-9" />
      ) : null}
      {name === "sidebars" ? (
        <path fill="currentColor" stroke="none" d="M2.6 3h2.6v10H2.6zM10.8 3H13.4v10h-2.6z" />
      ) : null}
      {name === "fullscreen" ? (
        <path {...stroke} d="M3 6.2V3h3.2M13 6.2V3h-3.2M3 9.8V13h3.2M13 9.8V13h-3.2" />
      ) : null}
      {name === "fullscreenExit" ? (
        <path {...stroke} d="M6.2 3v3.2H3M9.8 3v3.2H13M6.2 13v-3.2H3M9.8 13v-3.2H13" />
      ) : null}
    </svg>
  );
}

export function RaidMapFullscreenButton() {
  const { fullscreen, toggle } = useContext(TarkovMapFullscreenRootContext);
  if (!mapFullscreenEnabled()) return null;
  return (
    <button
      type="button"
      className={styles.dockIcon}
      aria-pressed={fullscreen}
      aria-label={fullscreen ? "退出全屏" : "全屏"}
      title={fullscreen ? "退出全屏" : "全屏"}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        toggle();
      }}
    >
      <DrawToolIcon name={fullscreen ? "fullscreenExit" : "fullscreen"} />
    </button>
  );
}

const BRUSH_COLOR_LABELS: Record<string, string> = {
  "#f59e0b": "琥珀金",
  "#ef4444": "警示红",
  "#22c55e": "战术绿",
  "#38bdf8": "冰蓝",
  "#e879f9": "亮紫",
  "#f8fafc": "纯白",
};

const TOOL_ITEMS: readonly (readonly [TarkovMapDrawMode, string, string])[] = [
  ["pan", "拖拽", "拖拽移动地图"],
  ["pen", "画笔", "按住拖拽涂鸦，右键或空格拖地图"],
  ["pin", "钉点", "单击钉点，拖拽移动、双击加备注，右键拖地图"],
  ["line", "直线", "点两点连成直线（带虚线预览），右键拖地图"],
  ["text", "文字", "单击输入文字，拖拽移动、双击编辑，右键拖地图"],
  ["erase", "橡皮", "点一下擦掉记号，右键拖地图"],
];

export type TarkovMapDrawToolbarProps = {
  tool: TarkovMapDrawMode;
  onToolChange: (mode: TarkovMapDrawMode) => void;
  brushColor: string;
  defaultColor: string;
  onBrushColorChange: (color: string) => void;
  colorHint?: string;
  onUndo: () => void;
  canUndo?: boolean;
  canClear?: boolean;
  onClear?: () => void;
  clearTitle?: string;
  sidebarsOpen?: boolean;
  onToggleSidebars?: () => void;
  ariaLabel?: string;
};

export function TarkovMapDrawToolbar({
  tool,
  onToolChange,
  brushColor,
  defaultColor,
  onBrushColorChange,
  colorHint = "选择画笔颜色",
  onUndo,
  canUndo = true,
  canClear = false,
  onClear,
  clearTitle = "清掉这张图上的全部记号",
  sidebarsOpen,
  onToggleSidebars,
  ariaLabel = "地图标注",
}: TarkovMapDrawToolbarProps) {
  const [colorOpen, setColorOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const colorBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeColor = brushColor || defaultColor || "#c8932a";

  useEffect(() => {
    if (!colorOpen) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (pickerRef.current?.contains(event.target as Node)) return;
      setColorOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setColorOpen(false);
      colorBtnRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [colorOpen]);

  return (
    <div className={styles.drawDock} role="toolbar" aria-label={ariaLabel}>
      {TOOL_ITEMS.map(([mode, label, hint]) => (
        <button
          key={mode}
          type="button"
          title={hint}
          aria-label={label}
          aria-pressed={tool === mode}
          className={`${styles.dockIcon} ${tool === mode ? styles.dockIconOn : ""}`}
          onClick={() => onToolChange(mode)}
        >
          <DrawToolIcon name={mode} />
        </button>
      ))}
      <div className={styles.colorPickerWrap} ref={pickerRef}>
        <button
          ref={colorBtnRef}
          type="button"
          className={`${styles.dockIcon} ${colorOpen ? styles.dockIconOn : ""}`}
          title={colorHint}
          aria-label="画笔颜色"
          aria-expanded={colorOpen}
          onClick={() => setColorOpen((open) => !open)}
        >
          <span className={styles.colorSwatchDot} style={{ backgroundColor: activeColor }} />
        </button>
        {colorOpen ? (
          <div className={styles.colorPopover} role="group" aria-label="常用画笔颜色">
            {TARKOV_BOARD_BRUSH_COLORS.filter(Boolean).map((hex) => {
              const selected = activeColor.toLowerCase() === hex.toLowerCase();
              const label = BRUSH_COLOR_LABELS[hex] || hex;
              return (
                <button
                  key={hex}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={selected}
                  className={`${styles.colorChip} ${selected ? styles.colorChipOn : ""}`}
                  style={{ backgroundColor: hex }}
                  onClick={() => {
                    onBrushColorChange(hex);
                    setColorOpen(false);
                  }}
                />
              );
            })}
            {brushColor &&
            defaultColor &&
            brushColor.toLowerCase() !== defaultColor.toLowerCase() ? (
              <button
                type="button"
                className={styles.colorResetBtn}
                title="恢复默认颜色"
                onClick={() => {
                  onBrushColorChange("");
                  setColorOpen(false);
                }}
              >
                默认
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <span className={styles.dockDivider} aria-hidden="true" />
      <button
        type="button"
        className={styles.dockIcon}
        disabled={!canUndo}
        title="撤销上一笔 (Ctrl+Z)"
        aria-label="撤销"
        onClick={onUndo}
      >
        <DrawToolIcon name="undo" />
      </button>
      {canClear && onClear ? (
        <button
          type="button"
          className={styles.dockIcon}
          title={clearTitle}
          aria-label="清板"
          onClick={onClear}
        >
          <DrawToolIcon name="clear" />
        </button>
      ) : null}
      {onToggleSidebars ? (
        <>
          <span className={styles.dockDivider} aria-hidden="true" />
          <button
            type="button"
            className={styles.dockIcon}
            aria-pressed={sidebarsOpen}
            aria-label={sidebarsOpen ? "收起侧边栏" : "展开侧边栏"}
            title={sidebarsOpen ? "收起侧边栏" : "展开侧边栏"}
            onClick={onToggleSidebars}
          >
            <DrawToolIcon name="sidebars" />
          </button>
        </>
      ) : null}
      <RaidMapFullscreenButton />
    </div>
  );
}
