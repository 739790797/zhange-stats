import { describe, expect, it } from "vitest";
import { safeHttpUrl } from "./safeHttpUrl";

describe("safeHttpUrl", () => {
  it("放行合法 http/https 链接", () => {
    expect(safeHttpUrl("https://escapefromtarkov.fandom.com/wiki/Debut")).toBe(
      "https://escapefromtarkov.fandom.com/wiki/Debut",
    );
    expect(safeHttpUrl("  http://example.com/a?b=1#c  ")).toBe("http://example.com/a?b=1#c");
  });

  it("拒绝非 http(s) 协议、控制字符与非法 URL", () => {
    expect(safeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(safeHttpUrl("JAVASCRIPT:alert(1)")).toBeNull();
    expect(safeHttpUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(safeHttpUrl("vbscript:msgbox(1)")).toBeNull();
    expect(safeHttpUrl("https://example.com/a\r\nb")).toBeNull();
    expect(safeHttpUrl("https://example.com/a\u0000b")).toBeNull();
    expect(safeHttpUrl("//evil.example/path")).toBeNull();
    expect(safeHttpUrl("/relative/path")).toBeNull();
    expect(safeHttpUrl("")).toBeNull();
    expect(safeHttpUrl(null)).toBeNull();
    expect(safeHttpUrl(undefined)).toBeNull();
  });
});
