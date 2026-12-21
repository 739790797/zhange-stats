import { useState } from "react";
import type { MoyuGameItem } from "@/features/moyu/api/moyuApi";

type MoyuGameLogoProps = {
  game: Pick<
    MoyuGameItem,
    "id" | "badge_glyph" | "accent_color" | "logo_url" | "logo_pixelated" | "logo_surface"
  >;
  size?: "md" | "sm";
};

export function MoyuGameLogo({ game, size = "md" }: MoyuGameLogoProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const logoUrl = game.logo_url ?? null;
  const showImage = Boolean(logoUrl && failedUrl !== logoUrl);
  const sizeClass = size === "sm" ? " moyu-glyph-sm" : "";

  if (showImage && logoUrl) {
    const surfaceClass =
      game.logo_surface === "dark" ? " moyu-glyph-logo-dark" : " moyu-glyph-logo-light";
    const imgClass = `moyu-glyph-img${game.logo_pixelated ? " moyu-glyph-img-pixelated" : ""}`;
    return (
      <span className={`moyu-glyph moyu-glyph-logo${sizeClass}${surfaceClass}`} aria-hidden="true">
        <img
          src={logoUrl}
          alt=""
          className={imgClass}
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(logoUrl)}
        />
      </span>
    );
  }

  return (
    <span
      className={`moyu-glyph${sizeClass}`}
      style={{ background: game.accent_color }}
      aria-hidden="true"
    >
      {game.badge_glyph}
    </span>
  );
}
