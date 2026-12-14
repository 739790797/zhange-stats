import { useState, type CSSProperties } from "react";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

interface PixelAssetIconProps {
  url: string | null | undefined;
  alt: string;
  size?: number;
  secondaryUrl?: string | null;
  secondaryAlt?: string;
  badgeText?: string;
  accentColor?: string;
  fallbackLabel?: string;
  facing?: 1 | -1;
  pixelated?: boolean;
  isUnitSprite?: boolean;
  scale?: number;
  className?: string;
  style?: CSSProperties;
}

export function PixelAssetIcon({
  url,
  alt,
  size = 24,
  secondaryUrl,
  secondaryAlt,
  badgeText,
  accentColor,
  fallbackLabel,
  facing = 1,
  pixelated = true,
  isUnitSprite = false,
  scale = 1,
  className,
  style,
}: PixelAssetIconProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [failedOverlay, setFailedOverlay] = useState<string | null>(null);
  const canRenderImg = Boolean(url) && failedUrl !== url;
  const secondarySize = Math.max(10, Math.round(size * 0.46));

  const imgStyle: CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: "contain",
    objectPosition: isUnitSprite ? "center bottom" : "center center",
    imageRendering: pixelated ? "pixelated" : "auto",
    transform:
      [facing < 0 ? "scaleX(-1)" : "", scale !== 1 ? `scale(${scale})` : ""]
        .filter(Boolean)
        .join(" ") || undefined,
    transformOrigin: isUnitSprite ? "center 88%" : "center center",
    display: "block",
  };

  return (
    <span
      className={[styles.pixelIconWrap, className].filter(Boolean).join(" ")}
      style={{
        width: size,
        height: size,
        minWidth: size,
        borderColor: accentColor,
        ...style,
      }}
    >
      {canRenderImg ? (
        <img
          src={url!}
          loading={isUnitSprite ? "eager" : "lazy"}
          decoding="async"
          alt={alt}
          draggable={false}
          style={imgStyle}
          onError={() => setFailedUrl(url ?? null)}
        />
      ) : (
        <span
          role="img"
          aria-label={alt}
          className={styles.pixelIconFallback}
          style={{
            backgroundColor: accentColor ? `${accentColor}26` : "rgba(51, 65, 85, 0.72)",
            borderColor: accentColor ?? "rgba(148, 163, 184, 0.45)",
            fontSize: Math.max(9, Math.floor(size * 0.42)),
          }}
        >
          {(fallbackLabel ?? alt.slice(0, 1)) || "?"}
        </span>
      )}

      {secondaryUrl && secondaryUrl !== failedOverlay && canRenderImg && (
        <img
          src={secondaryUrl}
          loading="lazy"
          onError={() => setFailedOverlay(secondaryUrl)}
          alt={secondaryAlt ?? ""}
          draggable={false}
          className={styles.pixelIconSecondary}
          style={{
            width: secondarySize,
            height: secondarySize,
            imageRendering: pixelated ? "pixelated" : "auto",
          }}
        />
      )}

      {badgeText && <span className={styles.pixelIconBadge}>{badgeText}</span>}
    </span>
  );
}
