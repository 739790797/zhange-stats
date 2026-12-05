type KatexModule = typeof import("katex").default;

let katexCache: KatexModule | null = null;
let katexPromise: Promise<KatexModule> | null = null;

export const ARTICLE_MATH_INLINE_CLASS = "article-math";
export const ARTICLE_MATH_BLOCK_CLASS = "article-math-block";
export const ARTICLE_MATH_MAX = 2000;

const MATH_TAG = /<(span|div)\s+class=(["'])([^"']*)\2\s*>([\s\S]*?)<\/\1>/gi;

export function getLoadedKatex(): KatexModule | null {
  return katexCache;
}

export async function loadKatex(): Promise<KatexModule> {
  if (katexCache) return katexCache;
  if (!katexPromise) {
    katexPromise = Promise.all([import("katex"), import("katex/dist/katex.min.css")])
      .then(([mod]) => {
        katexCache = mod.default;
        return katexCache;
      })
      .catch((err) => {
        katexPromise = null;
        throw err;
      });
  }
  return katexPromise;
}

export function hasArticleMathInHtml(html: string): boolean {
  return Boolean(html && html.includes("article-math"));
}

export function normalizeArticleMath(src: string): string {
  let text = src || "";
  if (text.includes("\0")) text = text.split("\0").join("");
  return text.trim().slice(0, ARTICLE_MATH_MAX);
}

export function isArticleMathClass(name: string): boolean {
  return name === ARTICLE_MATH_INLINE_CLASS || name === ARTICLE_MATH_BLOCK_CLASS;
}

export function decodeArticleMathText(html: string): string {
  return (html || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

export function escapeArticleMathText(text: string): string {
  return (text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderWithKatex(
  katex: KatexModule,
  src: string,
  display: boolean,
): { html: string; error: string | null } {
  const latex = normalizeArticleMath(src);
  if (!latex) return { html: "", error: "请输入公式" };
  try {
    return {
      html: katex.renderToString(latex, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        strict: "ignore",
        maxSize: 20,
        maxExpand: 200,
        output: "html",
      }),
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "公式无效";
    return { html: "", error: message };
  }
}

export function renderArticleMathHtml(
  src: string,
  display: boolean,
): { html: string; error: string | null; loading?: boolean } {
  const latex = normalizeArticleMath(src);
  if (!latex) return { html: "", error: "请输入公式" };
  if (!katexCache) {
    return { html: escapeArticleMathText(latex), error: null, loading: true };
  }
  return renderWithKatex(katexCache, latex, display);
}

export async function renderArticleMathHtmlAsync(
  src: string,
  display: boolean,
): Promise<{ html: string; error: string | null }> {
  const latex = normalizeArticleMath(src);
  if (!latex) return { html: "", error: "请输入公式" };
  const katex = await loadKatex();
  return renderWithKatex(katex, latex, display);
}

function replaceMathTagsWithKatex(html: string, katex: KatexModule): string {
  return html.replace(MATH_TAG, (full, tag, _q, className, inner) => {
    const tokens = String(className || "").split(/\s+/);
    const display = tokens.includes(ARTICLE_MATH_BLOCK_CLASS);
    const inline = tokens.includes(ARTICLE_MATH_INLINE_CLASS);
    if (!display && !inline) return full;
    const latex = normalizeArticleMath(decodeArticleMathText(inner));
    const { html: math, error } = renderWithKatex(katex, latex, display);
    const cls = display ? ARTICLE_MATH_BLOCK_CLASS : ARTICLE_MATH_INLINE_CLASS;
    if (error) {
      return `<${tag} class="${cls} article-math-error" title="${escapeArticleMathText(error)}">${escapeArticleMathText(latex)}</${tag}>`;
    }
    return `<${tag} class="${cls}">${math}</${tag}>`;
  });
}

export function renderArticleMathInHtml(html: string): string {
  if (!hasArticleMathInHtml(html) || !katexCache) return html;
  return replaceMathTagsWithKatex(html, katexCache);
}

export async function renderArticleMathInHtmlAsync(html: string): Promise<string> {
  if (!hasArticleMathInHtml(html)) return html;
  const katex = await loadKatex();
  return replaceMathTagsWithKatex(html, katex);
}
