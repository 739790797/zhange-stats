import { parseMsDocToHtml } from "@file-viewer/doc";
import { unzipSync } from "fflate";
import mammoth from "mammoth";
import { MAX_EMBED_BYTES } from "./articleImages";

// 仅在选中 Word 文档后启动；不加载外链文件，不将 Word 原件发往服务器。
async function wordHtml(bytes: ArrayBuffer): Promise<string> {
  const data = new Uint8Array(bytes);
  if (data[0] === 0xd0 && data[1] === 0xcf) {
    const result = await parseMsDocToHtml(bytes, {
      parseOptions: { maxPictureBytes: MAX_EMBED_BYTES },
      renderOptions: { reviewMode: "final", externalResourcePolicy: "allow" },
    });
    if (result.html.includes("msdoc-image-fallback")) throw new Error();
    return result.html;
  }

  // 只扫描 ZIP 目录，不重复解压正文与媒体。先拒绝异常大的展开尺寸。
  let total = 0;
  unzipSync(data, {
    filter: ({ originalSize }) => {
      total += originalSize;
      if (total > 100 * 1024 * 1024) throw new Error();
      return false;
    },
  });
  const result = await mammoth.convertToHtml(
    { arrayBuffer: bytes },
    { externalFileAccess: false, includeEmbeddedStyleMap: false },
  );
  if (result.messages.some((item) => item.type === "error")) throw new Error();
  return result.value;
}

self.onmessage = async ({ data }: MessageEvent<ArrayBuffer>) => {
  try {
    self.postMessage(await wordHtml(data));
  } catch {
    self.postMessage(null);
  }
};
