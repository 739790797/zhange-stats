import DOMPurify, { type Config } from "dompurify";

/** 底图里大量 `<use xlink:href="#…">` 复用图形；DOMPurify 默认按危险标签剔除，须显式放行。 */
export const TARKOV_MAP_SVG_PURIFY: Config = {
  USE_PROFILES: { svg: true, svgFilters: true },
  ADD_TAGS: ["use"],
  FORBID_TAGS: [
    "a",
    "image",
    "feImage",
    "foreignObject",
    "script",
    "iframe",
    "object",
    "embed",
    "animate",
    "set",
    "animateMotion",
    "animateTransform",
  ],
};

const CSS_COMMENT_RE = /\/\*[\s\S]*?\*\//g;
const URL_FUNC_RE = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi;
const UNSAFE_CSS_RE = /@import\b|expression\s*\(|-moz-binding\b|javascript\s*:/i;

function stripCssComments(css: string): string {
  return (css || "").replace(CSS_COMMENT_RE, "");
}

export function isSameDocumentSvgRef(value: string): boolean {
  return value.trim().startsWith("#");
}

export function hasExternalSvgUrlRef(value: string): boolean {
  const cleaned = stripCssComments(value);
  URL_FUNC_RE.lastIndex = 0;
  let match = URL_FUNC_RE.exec(cleaned);
  while (match) {
    const raw = (match[1] ?? match[2] ?? match[3] ?? "").trim();
    if (!isSameDocumentSvgRef(raw)) return true;
    match = URL_FUNC_RE.exec(cleaned);
  }
  return false;
}

/** 清理 SVG 内联 `<style>` 中的外部资源加载、表达式或 `@import`，保留类样式（如 `.cls-1`）。 */
export function sanitizeSvgStyleCss(css: string): string {
  const withoutComments = stripCssComments(css);
  const withoutImports = withoutComments.replace(/@import[^;{}]*(?:;|$)/gi, "");
  return withoutImports
    .replace(URL_FUNC_RE, (full, d1?: string, d2?: string, d3?: string) => {
      const target = (d1 ?? d2 ?? d3 ?? "").trim();
      return isSameDocumentSvgRef(target) ? full : "none";
    })
    .replace(/expression\s*\([^)]*\)/gi, "none")
    .replace(/javascript\s*:[^;{}'"`)]*/gi, "none")
    .replace(/-moz-binding\s*:[^;{}]+/gi, "");
}

type Purifier = ReturnType<typeof DOMPurify>;

let mapSvgPurifier: Purifier | null = null;

/** 独立实例：文章正文在默认实例上挂了按白名单删 class 的钩子，会剥掉底图样式。 */
function purifier(): Purifier {
  if (mapSvgPurifier) return mapSvgPurifier;
  const next = DOMPurify(window);
  next.addHook("uponSanitizeAttribute", (_node, event) => {
    const attr = event.attrName.toLowerCase();
    if (attr === "href" || attr === "xlink:href") {
      if (!isSameDocumentSvgRef(event.attrValue)) event.keepAttr = false;
      return;
    }
    if (attr === "style") {
      const cleanedStyle = stripCssComments(event.attrValue);
      if (UNSAFE_CSS_RE.test(cleanedStyle) || hasExternalSvgUrlRef(cleanedStyle)) {
        event.keepAttr = false;
      }
      return;
    }
    if (
      /url\s*\(/i.test(stripCssComments(event.attrValue)) &&
      hasExternalSvgUrlRef(event.attrValue)
    ) {
      event.keepAttr = false;
    }
  });
  next.addHook("afterSanitizeElements", (node) => {
    if (node.nodeName.toLowerCase() === "style") {
      node.textContent = sanitizeSvgStyleCss(node.textContent || "");
    }
  });
  mapSvgPurifier = next;
  return next;
}

/** assets.tarkov.dev / GitHub 的地图 SVG 是第三方内容，写进 innerHTML 前先净化。 */
export function sanitizeTarkovMapSvg(text: string): string {
  return purifier().sanitize(text, TARKOV_MAP_SVG_PURIFY);
}
