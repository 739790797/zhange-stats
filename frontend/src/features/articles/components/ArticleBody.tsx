import DOMPurify from "dompurify";
import { useEffect, useMemo, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeSanitize, { defaultSchema } from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import {
  ARTICLE_HTML_ATTRS,
  ARTICLE_HTML_TAGS,
  filterArticleClasses,
  isSafeArticleHref,
} from "@/features/articles/model/articleHtml";
import { isSafeArticleImageSrc } from "@/features/articles/model/articleImages";
import {
  getLoadedKatex,
  hasArticleMathInHtml,
  renderArticleMathInHtml,
  renderArticleMathInHtmlAsync,
} from "@/features/articles/model/articleMath";
import "./articleRichtext.css";
import styles from "./ArticleBody.module.css";

const markdownSchema = {
  ...defaultSchema,
  attributes: {
    ...defaultSchema.attributes,
    img: ["src", "alt", "title", "width", "height"],
    a: ["href", "title", "target", "rel"],
  },
};

const htmlSanitize = {
  ALLOWED_TAGS: ARTICLE_HTML_TAGS,
  ALLOWED_ATTR: ARTICLE_HTML_ATTRS,
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto):|\/(?!\/)|#)/i,
};

type Purifier = ReturnType<typeof DOMPurify>;
let articlePurifier: Purifier | null = null;

/** 使用独立 DOMPurify 实例挂钩子，避免污染全局 DOMPurify 单例。 */
function getArticlePurifier(): Purifier {
  if (articlePurifier) return articlePurifier;
  const next = DOMPurify(window);
  next.addHook("afterSanitizeAttributes", (node) => {
    if (!(node instanceof Element)) return;
    if (node.hasAttribute("class")) {
      const nextClass = filterArticleClasses(node.getAttribute("class") || "");
      if (nextClass) node.setAttribute("class", nextClass);
      else node.removeAttribute("class");
    }
    if (node.tagName === "IMG" && !isSafeArticleImageSrc(node.getAttribute("src") || "")) {
      node.removeAttribute("src");
    }
    if (node.tagName === "A" && !isSafeArticleHref(node.getAttribute("href") || "")) {
      node.removeAttribute("href");
    }
  });
  articlePurifier = next;
  return next;
}

function ArticleImage({ src, alt, title }: { src?: string; alt?: string; title?: string }) {
  if (!src || !isSafeArticleImageSrc(src)) return null;
  return <img src={src} alt={alt || ""} title={title} loading="lazy" />;
}

export function ArticleBody({
  body,
  format,
  className,
}: {
  body: string;
  format: string;
  className?: string;
}) {
  const sanitizedHtml = useMemo(
    () =>
      format === "html" && body.trim() ? getArticlePurifier().sanitize(body, htmlSanitize) : "",
    [body, format],
  );
  const hasMath = format === "html" && hasArticleMathInHtml(sanitizedHtml);
  const [hydrated, setHydrated] = useState<{ source: string; html: string } | null>(null);

  useEffect(() => {
    if (!hasMath) {
      setHydrated(null);
      return;
    }
    if (getLoadedKatex()) {
      setHydrated({ source: sanitizedHtml, html: renderArticleMathInHtml(sanitizedHtml) });
      return;
    }
    let cancelled = false;
    void renderArticleMathInHtmlAsync(sanitizedHtml)
      .then((rendered) => {
        if (!cancelled) setHydrated({ source: sanitizedHtml, html: rendered });
      })
      .catch(() => {
        /* KaTeX 加载失败时保留原始公式文本 */
      });
    return () => {
      cancelled = true;
    };
  }, [hasMath, sanitizedHtml]);

  if (!body.trim()) {
    return <div className={styles.empty}>暂无正文</div>;
  }
  const rootClass = className ? `${styles.body} ${className}` : styles.body;
  if (format === "html") {
    const matchedHtml = hydrated && hydrated.source === sanitizedHtml ? hydrated.html : null;
    const html = hasMath ? (matchedHtml ?? renderArticleMathInHtml(sanitizedHtml)) : sanitizedHtml;
    return <div className={rootClass} dangerouslySetInnerHTML={{ __html: html }} />;
  }
  return (
    <div className={rootClass}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeSanitize, markdownSchema]]}
        components={{
          img: ({ src, alt, title }) => <ArticleImage src={src} alt={alt} title={title} />,
        }}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}
