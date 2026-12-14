import { getSchema } from "@tiptap/core";
import { DOMParser as EditorParser, DOMSerializer } from "@tiptap/pm/model";
import DOMPurify from "dompurify";
import { isComposerEmptyHtml, markdownToArticleHtml } from "./articleComposer";
import { ARTICLE_HTML_ATTRS, ARTICLE_HTML_TAGS, isSafeArticleHref } from "./articleHtml";
import {
  MAX_EMBED_BYTES,
  articleFileExt,
  isSafeArticleImageSrc,
  rejectArticleImageFile,
} from "./articleImages";
import { articleSchemaExtensions } from "./articleTiptap";

const FORMATS = [".doc", ".docx", ".txt", ".md", ".markdown", ".html", ".htm"];
export const ARTICLE_IMPORT_ACCEPT = FORMATS.join(",");
const MAX_BODY = 500_000; // 与 articles.service 的 HTML 正文长度限制一致

function decodeText(bytes: ArrayBuffer): string {
  const [first, second] = new Uint8Array(bytes);
  if (first === 0xff && second === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  if (first === 0xfe && second === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("gb18030", { fatal: true }).decode(bytes);
  }
}

function readWord(bytes: ArrayBuffer): Promise<string> {
  const worker = new Worker(new URL("./articleWord.worker.ts", import.meta.url), {
    type: "module",
  });
  return new Promise<string>((resolve, reject) => {
    const timer = window.setTimeout(() => finish(null), 30_000);
    function finish(html: string | null) {
      window.clearTimeout(timer);
      worker.terminate();
      if (html) resolve(html);
      else
        reject(
          new Error("无法解析 Word 文档或其中的图片，请检查文件是否加密，或另存为 DOCX 后重试"),
        );
    }
    worker.onmessage = (event: MessageEvent<string | null>) => finish(event.data);
    worker.onerror = () => finish(null);
    worker.postMessage(bytes, [bytes]);
  });
}

async function readHtml(file: File) {
  const ext = articleFileExt(file.name);
  if (!FORMATS.includes(ext)) throw new Error("请选择 Word、TXT、Markdown 或 HTML 文件");
  if (!file.size) throw new Error("文件为空");
  if (file.size > 50 * 1024 * 1024) throw new Error("文档不能超过 50MB");
  const bytes = await file.arrayBuffer();
  // 一些编辑器导出的 .doc 实际是 HTML；真正的 Word 文件按二进制格式解析。
  if (ext === ".docx" || (ext === ".doc" && [0xd0, 0x50].includes(new Uint8Array(bytes)[0]))) {
    return readWord(bytes);
  }
  let text: string;
  try {
    text = decodeText(bytes);
    if (text.includes("\0")) throw new Error();
  } catch {
    throw new Error("无法读取文档，请检查格式或另存为 UTF-8 编码");
  }
  if (ext === ".doc" && !/^\s*<(?:!doctype|html|\?xml|body|p\b|div\b)/i.test(text)) {
    throw new Error("无法识别此 DOC 格式，请另存为 DOCX 后重试");
  }
  if (ext === ".txt") {
    if (text.length > MAX_BODY) throw new Error("正文过长，请分篇导入");
    const escaped = document.createElement("div");
    escaped.textContent = text;
    return `<p>${escaped.innerHTML.replace(/\r\n?|\n/g, "</p><p>")}</p>`;
  }
  if (ext === ".md" || ext === ".markdown") return markdownToArticleHtml(text, true);
  return text;
}

function embeddedImage(src: string, index: number): File {
  const prefix = /^data:image\/(png|jpe?g|gif|webp);base64,/i.exec(src);
  if (!prefix) throw new Error(`第 ${index} 张内嵌图片仅支持 JPG、PNG、WebP 或 GIF`);
  const encoded = src.slice(prefix[0].length).replace(/\s/g, "");
  if (encoded.length > Math.ceil(MAX_EMBED_BYTES / 3) * 4) throw new Error("图片不能超过 20MB");
  let binary: string;
  try {
    binary = atob(encoded);
    if (!binary) throw new Error();
  } catch {
    throw new Error(`第 ${index} 张内嵌图片数据无效`);
  }
  if (binary.length > MAX_EMBED_BYTES) throw new Error("图片不能超过 20MB");
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const type = prefix[1].toLowerCase().replace("jpg", "jpeg");
  return new File([bytes], `image-${index}.${type}`, { type: `image/${type}` });
}

function localImagePath(src: string): string {
  let path = src.split(/[?#]/, 1)[0];
  try {
    path = decodeURIComponent(path);
  } catch {
    // 文件名中的百分号未转义时仍按原名匹配。
  }
  path = path.replace(/\\/g, "/").replace(/^\.\//, "");
  if (!path || /^[a-z][\w+.-]*:|^\/|\/$/i.test(path)) {
    throw new Error("文档中存在无效或不安全的图片地址，请检查后重试");
  }
  return path;
}

type UploadImage = (file: File, index: number, total: number) => Promise<string>;

/** 在脱离页面的 DOM 中预检。只有确认导入、全部图片就绪后才向表单交付完整 HTML。 */
export async function prepareArticleImport(file: File) {
  const html = await readHtml(file);
  const fragment = DOMPurify.sanitize(html, {
    RETURN_DOM_FRAGMENT: true,
    ALLOWED_TAGS: ARTICLE_HTML_TAGS,
    ALLOWED_ATTR: ARTICLE_HTML_ATTRS,
    ALLOW_DATA_ATTR: false,
    // 旧 Word 的加粗、斜体等由编辑器从样式解析为语义标签，不保留原始样式。
    ADD_ATTR: articleFileExt(file.name) === ".doc" ? ["style"] : [],
  });
  if (!fragment) throw new Error("无法读取文档正文");
  for (const link of fragment.querySelectorAll("a[href]")) {
    if (!isSafeArticleHref(link.getAttribute("href") || "")) link.removeAttribute("href");
  }
  const images = fragment.querySelectorAll("img");
  const embedded = new Map<string, File>();
  const localPaths = new Map<string, string>();
  const pending = new Map<number, File | string>();
  images.forEach((image, i) => {
    // Word 与 Markdown 常把单图包在段落里。编辑器的图片是块节点，直接解析会多出空段。
    const parent = image.parentElement;
    if (parent?.tagName === "P" && parent.childElementCount === 1 && !parent.textContent.trim()) {
      const figure = image.ownerDocument.createElement("figure");
      parent.replaceWith(figure);
      figure.append(image);
    }
    const src = image.getAttribute("src")?.trim() || "";
    if (/^data:/i.test(src)) {
      const picture = embedded.get(src) ?? embeddedImage(src, i + 1);
      embedded.set(src, picture);
      pending.set(i, picture);
    } else if (!isSafeArticleImageSrc(src)) {
      const path = localImagePath(src);
      const name = path.slice(path.lastIndexOf("/") + 1);
      if (localPaths.has(name) && localPaths.get(name) !== path) {
        throw new Error(`不同目录中存在同名配图 ${name}，请区分文件名并更新引用`);
      }
      localPaths.set(name, path);
      pending.set(i, name);
    } else return;
    image.setAttribute("src", "/"); // 只用于下方的编辑器结构检查，不写入文章
  });

  const schema = getSchema(articleSchemaExtensions());
  const parsed = EditorParser.fromSchema(schema).parse(fragment);
  const doc = document.implementation.createHTMLDocument();
  doc.body.append(
    DOMSerializer.fromSchema(schema).serializeFragment(parsed.content, { document: doc }),
  );
  const rendered = doc.body.querySelectorAll("img");
  if (rendered.length !== images.length) throw new Error("部分图片无法放入正文，请调整排版后重试");
  if (isComposerEmptyHtml(doc.body.innerHTML)) throw new Error("文档中没有可导入的正文");
  const uploaded = new Map<File, string>();

  return {
    title: file.name.slice(0, -articleFileExt(file.name).length).trim().slice(0, 200),
    excerpt: parsed
      .textBetween(0, parsed.content.size, " ", (node) =>
        node.type.name === "image" ? "[图片]" : " ",
      )
      .trim()
      .slice(0, 120),
    imageCount: rendered.length,
    localNames: [...localPaths.keys()],
    async complete(localFiles: File[], upload: UploadImage, prefix = "") {
      if (prefix.length + doc.body.innerHTML.length > MAX_BODY)
        throw new Error("正文过长，请分篇导入");
      const files = new Map<File, HTMLImageElement[]>();
      for (const [i, source] of pending) {
        const picture =
          typeof source === "string" ? localFiles.find((f) => f.name === source) : source;
        if (!picture) throw new Error(`缺少配图：${source}`);
        const reason = rejectArticleImageFile(picture);
        if (reason) throw new Error(`${picture.name}：${reason}`);
        const targets = files.get(picture) ?? [];
        targets.push(rendered[i]);
        files.set(picture, targets);
      }
      // 重复引用只上传一次；中断后在同一弹窗重试时复用已成功的 URL。
      let index = 0;
      for (const [picture, targets] of files) {
        index++;
        const url = uploaded.get(picture) ?? (await upload(picture, index, files.size));
        if (!isSafeArticleImageSrc(url)) throw new Error("配图上传失败，请重试");
        uploaded.set(picture, url);
        for (const image of targets) image.setAttribute("src", url);
      }
      const body = prefix + doc.body.innerHTML;
      if (body.length > MAX_BODY) throw new Error("正文过长，请分篇导入");
      return body;
    },
  };
}

export type ArticleImportPreview = Awaited<ReturnType<typeof prepareArticleImport>>;
