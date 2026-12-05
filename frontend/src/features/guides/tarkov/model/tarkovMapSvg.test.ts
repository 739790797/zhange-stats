/** @vitest-environment jsdom */

import { describe, expect, it } from "vitest";
import {
  hasExternalSvgUrlRef,
  isSameDocumentSvgRef,
  sanitizeSvgStyleCss,
  sanitizeTarkovMapSvg,
  TARKOV_MAP_SVG_PURIFY,
} from "./tarkovMapSvg";

describe("TARKOV_MAP_SVG_PURIFY", () => {
  it("uses the SVG profiles and keeps <use>, which the maps rely on", () => {
    expect(TARKOV_MAP_SVG_PURIFY.USE_PROFILES).toEqual({
      svg: true,
      svgFilters: true,
    });
    expect(TARKOV_MAP_SVG_PURIFY.ADD_TAGS).toContain("use");
    expect(TARKOV_MAP_SVG_PURIFY.ALLOWED_TAGS).toBeUndefined();
    expect(TARKOV_MAP_SVG_PURIFY.ADD_ATTR).toBeUndefined();
    expect(TARKOV_MAP_SVG_PURIFY.FORBID_TAGS).toEqual(
      expect.arrayContaining(["a", "image", "feImage", "foreignObject", "script"]),
    );
  });
});

describe("isSameDocumentSvgRef", () => {
  it("only accepts in-document fragment references", () => {
    expect(isSameDocumentSvgRef("#ladder-1")).toBe(true);
    expect(isSameDocumentSvgRef(" #a")).toBe(true);
    expect(isSameDocumentSvgRef("https://evil.example/x.svg#a")).toBe(false);
    expect(isSameDocumentSvgRef("data:image/svg+xml,<svg/>")).toBe(false);
    expect(isSameDocumentSvgRef("")).toBe(false);
  });
});

describe("sanitizeTarkovMapSvg", () => {
  it("strips dangerous tags, external refs and CSS exfiltration while keeping local <use> and classes", () => {
    const raw = `
      <svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">
        <defs>
          <style>
            @import url("https://evil.example/leak.css");
            .cls-1 { fill: #222; background: url(https://evil.example/px.png); filter: url(#glow); }
          </style>
          <g id="ladder-1"><rect width="10" height="10" /></g>
        </defs>
        <g id="Ground_Level">
          <use xlink:href="#ladder-1" class="cls-1" />
          <use xlink:href="https://evil.example/x.svg#pwn" />
          <image href="https://evil.example/beacon.png" width="10" height="10" />
          <a href="https://evil.example/phish"><rect width="5" height="5" /></a>
          <foreignObject><div>html</div></foreignObject>
          <rect style="background:url(https://evil.example/s.png)" fill="url(https://evil.example/f.svg#x)" />
          <script>alert(1)</script>
        </g>
      </svg>
    `;
    const clean = sanitizeTarkovMapSvg(raw);
    expect(clean).toContain('xlink:href="#ladder-1"');
    expect(clean).toContain(".cls-1");
    expect(clean).toContain("url(#glow)");
    expect(clean).not.toContain("evil.example");
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("<image");
    expect(clean).not.toContain("<foreignObject");
    expect(clean).not.toContain("<a ");
    expect(clean).not.toContain("@import");
    expect(hasExternalSvgUrlRef("url(#ok)")).toBe(false);
    expect(hasExternalSvgUrlRef("url(https://evil.example/x)")).toBe(true);
    expect(sanitizeSvgStyleCss("@import url(https://evil.example); .a{fill:#111}")).not.toContain(
      "evil.example",
    );
  });

  it("blocks CSS comments obfuscation, expression(), javascript:, SVG2 href, animate, feImage and iframe", () => {
    const raw = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
        <defs>
          <style>
            .a { width: exp/*comment*/ression(alert(1)); }
            .b { background: java/*c*/script:alert(1); }
            .c { fill: u/*x*/rl("https://evil.example/leak.svg"); stroke: #333; }
          </style>
          <filter id="f"><feImage href="https://evil.example/img.png" /></filter>
          <g id="local-dot"><circle r="2" /></g>
        </defs>
        <use href="#local-dot" />
        <use href="https://evil.example/remote.svg#x" />
        <rect style="width: exp/*hide*/ression(alert(1))" />
        <rect style="background: java/*hide*/script:alert(1)" />
        <rect style="background: u/*hide*/rl(https://evil.example/bg.png)" />
        <rect style="fill: #111">
          <animate attributeName="href" to="https://evil.example/a" />
        </rect>
        <iframe src="https://evil.example/frame.html"></iframe>
      </svg>
    `;
    const clean = sanitizeTarkovMapSvg(raw);
    expect(clean).toContain('href="#local-dot"');
    expect(clean).toContain("stroke: #333");
    expect(clean).not.toContain("evil.example");
    expect(clean).not.toMatch(/expression\s*\(/i);
    expect(clean).not.toMatch(/javascript\s*:/i);
    expect(clean).not.toContain("<animate");
    expect(clean).not.toContain("<feImage");
    expect(clean).not.toContain("<feimage");
    expect(clean).not.toContain("<iframe");
    expect(hasExternalSvgUrlRef("u/*x*/rl(https://evil.example/a)")).toBe(true);
    expect(sanitizeSvgStyleCss(".x{background:java/*c*/script:alert(1);fill:#000}")).not.toMatch(
      /javascript/i,
    );
  });
});
