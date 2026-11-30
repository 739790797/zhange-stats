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

type Activation = "hover" | "focus" | "pinned";
type ActiveEffect = { mode: Activation; close: () => void };
const EffectGroup = createContext<MutableRefObject<ActiveEffect | null> | null>(null);
const margin = 8;
const gap = 12;

export function EffectPopupGroup({ children }: PropsWithChildren) {
  const active = useRef<ActiveEffect | null>(null);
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
  element.toggleAttribute("data-effect-clipped", naturalHeight > maxHeight);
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
  scrollablePreview = false,
  onPinnedChange,
}: PropsWithChildren<{
  className: string;
  label: string;
  content: ReactNode;
  version?: string;
  scrollablePreview?: boolean;
  onPinnedChange?: (open: boolean) => void;
}>) {
  const group = useContext(EffectGroup);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const cursor = useRef<Anchor>();
  const frame = useRef(0);
  const [mode, setMode] = useState<Activation | null>(null);
  const pinned = mode === "pinned";

  const close = useCallback(() => {
    if (group?.current?.close === close) group.current = null;
    setMode(null);
  }, [group]);

  const open = (next: Activation) => {
    const active = group?.current;
    if (active && active.close !== close) {
      // Let the user cross other triggers on the way to a pinned, scrollable bubble.
      if (active.mode === "pinned" && next === "hover") return;
      active.close();
    }
    if (group) group.current = { mode: next, close };
    setMode(next);
  };

  const position = useCallback(() => {
    const anchor = mode === "hover" ? cursor.current : trigger.current?.getBoundingClientRect();
    if (
      anchor &&
      popup.current &&
      !positionPopup(popup.current, anchor, scrollablePreview && pinned)
    )
      close();
  }, [mode, close, pinned, scrollablePreview]);
  const schedulePosition = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      position();
    });
  }, [position]);

  useEffect(
    () => () => {
      if (group?.current?.close === close) group.current = null;
    },
    [group, close],
  );

  useLayoutEffect(() => {
    if (!mode || !popup.current || !trigger.current) return;
    position();
    if (pinned) popup.current.focus({ preventScroll: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedulePosition);
    observer?.observe(popup.current);
    observer?.observe(trigger.current);
    const scroll = (event: Event) => {
      if (event.target === popup.current) return;
      if (mode === "hover") close();
      else schedulePosition();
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
  }, [mode, pinned, close, position, schedulePosition]);

  useLayoutEffect(() => {
    if (!pinned || !onPinnedChange) return;
    onPinnedChange(true);
    return () => onPinnedChange(false);
  }, [pinned, onPinnedChange]);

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
        aria-expanded={mode !== null}
        aria-controls={mode ? id : undefined}
        aria-describedby={mode === "focus" ? id : undefined}
        onPointerEnter={(event) => {
          if (event.pointerType !== "mouse" || pinned) return;
          const { clientX, clientY } = event;
          cursor.current = { left: clientX, right: clientX, top: clientY, bottom: clientY };
          open("hover");
        }}
        onPointerMove={(event) => {
          if (mode !== "hover" || event.pointerType !== "mouse") return;
          const { clientX, clientY } = event;
          cursor.current = { left: clientX, right: clientX, top: clientY, bottom: clientY };
          schedulePosition();
        }}
        onPointerLeave={() => {
          if (mode === "hover") close();
        }}
        onFocus={(event) => {
          if (!pinned && event.currentTarget.matches(":focus-visible")) open("focus");
        }}
        onBlur={(event) => {
          if (!popup.current?.contains(event.relatedTarget)) close();
        }}
        onClick={() => {
          if (pinned) close();
          else open("pinned");
        }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          open("pinned");
        }}
      >
        {children}
      </button>
      {mode &&
        createPortal(
          <div
            ref={popup}
            id={id}
            className={`${arkStyles.portalTheme} ${styles.popup}`}
            data-stronghold-effect={mode}
            data-scrollable-preview={scrollablePreview || undefined}
            role={pinned ? "region" : "tooltip"}
            aria-label={pinned ? label : undefined}
            tabIndex={pinned ? -1 : undefined}
            onBlur={(event) => {
              if (
                event.relatedTarget !== trigger.current &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                close();
            }}
          >
            <div className={styles.content} data-standalone={version === undefined || undefined}>
              {content}
            </div>
            {version !== undefined && (
              <div className={styles.version}>
                <VersionBadge label={version} />
              </div>
            )}
            {scrollablePreview && mode !== "pinned" && (
              <span className={styles.scrollHint} aria-hidden="true">
                {mode === "focus" ? "按 Enter 展开查看全部" : "点击展开查看全部"}
              </span>
            )}
          </div>,
          document.body,
        )}
    </>
  );
}
