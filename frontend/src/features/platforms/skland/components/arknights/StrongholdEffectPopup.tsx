import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type MutableRefObject,
  type PropsWithChildren,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { VersionBadge } from "./StrongholdBattleUI";
import arkStyles from "./Arknights.module.css";
import styles from "./StrongholdEffectPopup.module.css";

type Activation = "hover" | "focus" | "touch";
const EffectGroup = createContext<MutableRefObject<(() => void) | null> | null>(null);
const margin = 8;
const gap = 12;

export function EffectPopupGroup({ children }: PropsWithChildren) {
  const active = useRef<(() => void) | null>(null);
  return <EffectGroup.Provider value={active}>{children}</EffectGroup.Provider>;
}

type Anchor = Pick<DOMRect, "left" | "right" | "top" | "bottom">;

function positionPopup(element: HTMLDivElement, anchor: Anchor, roomy: boolean) {
  const width = document.documentElement.clientWidth || window.innerWidth;
  const height = document.documentElement.clientHeight || window.innerHeight;
  if (anchor.bottom < 0 || anchor.top > height || anchor.right < 0 || anchor.left > width) {
    return false;
  }
  element.style.setProperty("--effect-available-width", `${width - 2 * margin}px`);
  const boxWidth = element.offsetWidth;
  const right = anchor.right + gap;
  const left = anchor.left - gap - boxWidth;
  const bottom = anchor.bottom + gap;
  const below = height - bottom - margin;
  const above = anchor.top - gap - margin;
  const rightFits = right + boxWidth <= width - margin;
  const leftFits = left >= margin;
  const borderHeight = element.offsetHeight - element.clientHeight;
  const naturalHeight = element.scrollHeight + borderHeight;
  const alignBelow = below >= Math.min(above, naturalHeight);
  const side = rightFits || leftFits;
  const besideHeight = alignBelow ? below : above;
  const float = roomy && !side && besideHeight < Math.min(naturalHeight, 240);
  const maxHeight = Math.max(0, side || float ? height - 2 * margin : besideHeight);
  const boxHeight = Math.min(naturalHeight, maxHeight);
  const x = rightFits
    ? right
    : leftFits
      ? left
      : Math.max(margin, Math.min(anchor.left, width - boxWidth - margin));
  const y =
    side || float
      ? Math.max(margin, Math.min(anchor.top, height - boxHeight - margin))
      : alignBelow
        ? bottom
        : anchor.top - gap - boxHeight;
  element.style.maxHeight = `${maxHeight}px`;
  element.style.transform = `translate(${x}px, ${y}px)`;
  return true;
}

export function EffectContent({
  icon,
  name,
  eyebrow,
  description,
  children,
}: PropsWithChildren<{
  icon: ReactNode;
  name: string;
  eyebrow?: ReactNode;
  description: string;
}>) {
  return (
    <>
      <div className={styles.heading}>
        <span className={styles.icon} aria-hidden="true">
          {icon}
        </span>
        <div>
          {eyebrow ? <small>{eyebrow}</small> : null}
          <strong>{name}</strong>
        </div>
      </div>
      <p className={styles.description}>{description}</p>
      {children}
    </>
  );
}

export function EffectCaption({ children }: PropsWithChildren) {
  return <p className={styles.caption}>{children}</p>;
}

export function EffectPopup({
  className,
  label,
  children,
  content,
  version,
  onOpenChange,
  anchoredPanel,
}: PropsWithChildren<{
  className: string;
  label: string;
  content: ReactNode;
  version?: string;
  onOpenChange?: (open: boolean) => void;
  anchoredPanel?: string;
}>) {
  const group = useContext(EffectGroup);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const cursor = useRef<Anchor>();
  const frame = useRef(0);
  const [mode, setMode] = useState<Activation | null>(null);
  const isOpen = mode !== null;

  const close = useCallback(() => {
    if (group?.current === close) group.current = null;
    setMode(null);
  }, [group]);

  const open = (next: Activation) => {
    const active = group?.current;
    if (active !== close) active?.();
    if (group) group.current = close;
    setMode(next);
  };
  const rememberCursor = ({ clientX, clientY }: Pick<PointerEvent, "clientX" | "clientY">) => {
    cursor.current = { left: clientX, right: clientX, top: clientY, bottom: clientY };
  };

  const position = useCallback(() => {
    const followCursor = mode === "hover" && !anchoredPanel;
    const anchor = followCursor ? cursor.current : trigger.current?.getBoundingClientRect();
    if (anchor && popup.current && !positionPopup(popup.current, anchor, !followCursor)) close();
  }, [anchoredPanel, close, mode]);
  const schedulePosition = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      position();
    });
  }, [position]);

  useEffect(
    () => () => {
      if (group?.current === close) group.current = null;
    },
    [close, group],
  );

  useLayoutEffect(() => {
    if (!mode || !popup.current || !trigger.current) return;
    position();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedulePosition);
    observer?.observe(popup.current);
    observer?.observe(trigger.current);
    const scroll = (event: Event) => {
      if (event.target === popup.current) return;
      if (mode === "focus") schedulePosition();
      else close();
    };
    window.addEventListener("resize", schedulePosition);
    window.addEventListener("scroll", scroll, true);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", schedulePosition);
      window.removeEventListener("scroll", scroll, true);
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [mode, close, position, schedulePosition]);

  useLayoutEffect(() => {
    if (!isOpen || !onOpenChange) return;
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [isOpen, onOpenChange]);

  useEffect(() => {
    if (!mode) return;
    const outside = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !trigger.current?.contains(event.target) &&
        !popup.current?.contains(event.target)
      )
        close();
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.key !== "Escape" && event.key !== "Tab")) return;
      const inside = popup.current?.contains(document.activeElement);
      if (event.key === "Escape") event.preventDefault();
      else if (!inside) return;
      // Restore the trigger so Tab uses its native order instead of the body portal's order.
      if (inside) trigger.current?.focus({ preventScroll: true });
      close();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", keydown, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("keydown", keydown, true);
    };
  }, [mode, close]);

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className={className}
        aria-label={label}
        aria-expanded={isOpen}
        aria-controls={mode ? id : undefined}
        aria-describedby={mode === "focus" ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse") return;
          rememberCursor(event);
          open("hover");
        }}
        onPointerMove={(event) => {
          if (event.pointerType !== "mouse" || mode !== "hover" || anchoredPanel) return;
          rememberCursor(event);
          schedulePosition();
        }}
        onPointerDown={(event) => {
          if (event.pointerType === "mouse" && mode === "focus") {
            rememberCursor(event);
            open("hover");
          }
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse" && mode === "hover") close();
        }}
        onPointerUp={(event) => {
          if (event.pointerType !== "touch" && event.pointerType !== "pen") return;
          if (mode === "touch") close();
          else open("touch");
        }}
        onFocus={(event) => {
          if (event.currentTarget.matches(":focus-visible")) open("focus");
        }}
        onBlur={(event) => {
          if (mode === "focus" && !popup.current?.contains(event.relatedTarget)) close();
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            open("focus");
            return;
          }
          const panel = popup.current;
          if (!panel || panel.scrollHeight <= panel.clientHeight) return;
          const distances: Partial<Record<string, number>> = {
            ArrowDown: 40,
            ArrowUp: -40,
            PageDown: panel.clientHeight,
            PageUp: -panel.clientHeight,
          };
          const distance = distances[event.key];
          if (distance === undefined) return;
          event.preventDefault();
          panel.scrollTop += distance;
        }}
      >
        {children}
      </button>
      {mode &&
        createPortal(
          <div
            ref={popup}
            className={`${arkStyles.portalTheme} ${styles.popup}${anchoredPanel ? ` ${anchoredPanel}` : ""}`}
            data-stronghold-effect={mode}
            tabIndex={-1}
            onBlur={(event) => {
              if (
                mode === "focus" &&
                event.relatedTarget !== trigger.current &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                close();
            }}
          >
            <div className={styles.surface} id={id} role="tooltip">
              <div className={styles.content} data-standalone={version === undefined || undefined}>
                {content}
              </div>
              {version !== undefined && (
                <div className={styles.version}>
                  <VersionBadge label={version} />
                </div>
              )}
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
