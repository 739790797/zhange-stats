/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { prepareArticleImport } from "./articleImport";

const image = "data:image/png;base64,iVBORw0KGgo=";
const articleUrl = "/uploads/articles/a.png";
const read = (name: string, text: string) => prepareArticleImport(new File([text], name));

describe("导入酒馆正文", () => {
  it("保留 TXT 的换行和空行，不把标签当成 HTML", async () => {
    const draft = await read("游记.第一章.TXT", "\uFEFF第一行\r\n\r\n<img src='1.png'> & 末尾");
    expect(draft.title).toBe("游记.第一章");
    expect(draft.imageCount).toBe(0);
    expect(await draft.complete([], vi.fn())).toBe(
      "<p>第一行</p><p></p><p>&lt;img src='1.png'&gt; &amp; 末尾</p>",
    );
  });

  it("能读 GBK 中文文本", async () => {
    const draft = await prepareArticleImport(
      new File([new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])], "gb.txt"),
    );
    expect(await draft.complete([], vi.fn())).toBe("<p>中文</p>");
  });

  it("保留 Markdown 排版、引用式图片、原生图片及站内外链接的顺序", async () => {
    const draft = await read(
      "图文.markdown",
      [
        "# 标题",
        "",
        "**开始** ![山][a] 之后",
        "",
        '<img src="/uploads/articles/old.gif">',
        "",
        "![景](https://example.org/photo.jpg)",
        "",
        "[a]: ./img/山%201.png",
      ].join("\n"),
    );
    expect(draft.localNames).toEqual(["山 1.png"]);
    const local = new File(["png"], "山 1.png");
    const upload = vi.fn().mockResolvedValue(articleUrl);
    const html = await draft.complete(
      [new File(["other"], "未引用.jpg"), local],
      upload,
      "<p>原文</p>",
    );
    expect(upload).toHaveBeenCalledExactlyOnceWith(local, 1, 1);
    expect(html).toMatch(
      /<p>原文<\/p><h1>标题<\/h1>.*<strong>开始<\/strong>.*a\.png.*之后.*old\.gif.*photo\.jpg/s,
    );
    expect(html).toContain('alt="山"');
    expect(html).not.toContain("./img/");
  });

  it.each([".doc", ".htm", ".html"])(
    "导入 HTML 型 %s 时清理脚本，重复内嵌图只上传一次",
    async (ext) => {
      const draft = await read(
        `图文${ext}`,
        `<html><body><script>bad()</script><a href="javascript:bad()">链接</a>
      <p>甲<img src="${image}" onerror="bad()">乙</p><figure><img alt="图" src="${image}"><figcaption>图注</figcaption></figure></body></html>`,
      );
      expect(draft.imageCount).toBe(2);
      const upload = vi.fn(async (file: File) => {
        expect(file.type).toBe("image/png");
        expect(file.size).toBe(8);
        return articleUrl;
      });
      const html = await draft.complete([], upload);
      expect(upload).toHaveBeenCalledOnce();
      expect(html.match(/\/uploads\/articles\/a\.png/g)).toHaveLength(2);
      expect(html).toMatch(/甲.*a\.png.*乙.*a\.png.*图注/s);
      expect(html).not.toMatch(/bad\(|script|onerror|data:/i);
    },
  );

  it("缺图不上传，失败后重试保留先前成功的图片", async () => {
    const draft = await read("图片.md", `![1](${image})\n\n![2](b.jpg)`);
    const upload = vi
      .fn()
      .mockResolvedValueOnce(articleUrl)
      .mockRejectedValueOnce(new Error("限流"))
      .mockResolvedValueOnce("/uploads/articles/b.jpg");
    await expect(draft.complete([], upload)).rejects.toThrow("缺少配图：b.jpg");
    expect(upload).not.toHaveBeenCalled();
    const files = [new File(["b"], "b.jpg")];
    await expect(draft.complete(files, upload)).rejects.toThrow("限流");
    expect(await draft.complete(files, upload)).toMatch(/a\.png.*b\.jpg/s);
    expect(upload).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["empty.md", "   ", "没有可导入"],
    ["empty.txt", "", "文件为空"],
    ["bad.doc", "损坏的文件", "无法识别"],
    ["重名.md", "![](one/same.jpg) ![](two/same.jpg)", "同名配图"],
    ["bad.rtf", "{}", "请选择"],
    ["bad.html", '<img src="javascript:bad()">', "无效"],
    ["bad.html", '<img src="data:image/svg+xml;base64,AA==">', "仅支持"],
    ["bad.html", '<img src="data:image/png;base64,?">', "数据无效"],
  ])("拒绝不支持的 %s（%s）", async (name, content, reason) => {
    await expect(read(name, content)).rejects.toThrow(reason);
  });
});
