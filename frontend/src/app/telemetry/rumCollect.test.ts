/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  axiosRequestPath,
  enqueueRum,
  flushRum,
  isImagePath,
  sanitizeRumUrl,
  shouldCollectApiUrl,
  shouldCollectImageResource,
  startRum,
} from "./rumCollect";

describe("shouldCollectApiUrl", () => {
  it("skips ingest and polling", () => {
    expect(shouldCollectApiUrl("/api/client-rum")).toBe(false);
    expect(shouldCollectApiUrl("/api/client-errors")).toBe(false);
    expect(shouldCollectApiUrl("/api/settings/runtime-logs")).toBe(false);
    expect(shouldCollectApiUrl("/api/settings/runtime-health")).toBe(false);
    expect(shouldCollectApiUrl("/api/settings/rum")).toBe(false);
    expect(shouldCollectApiUrl("/health")).toBe(false);
  });

  it("collects business APIs", () => {
    expect(shouldCollectApiUrl("/api/guides/tarkov/items")).toBe(true);
    expect(shouldCollectApiUrl("/guides/tarkov/maps")).toBe(true);
  });
});

describe("axiosRequestPath", () => {
  it("joins baseURL and relative url", () => {
    expect(axiosRequestPath({ baseURL: "/api", url: "/guides/tarkov/items" })).toBe(
      "/api/guides/tarkov/items",
    );
    expect(
      axiosRequestPath({
        baseURL: "/api",
        url: "guides/tarkov/items?game_mode=pve",
      }),
    ).toBe("/api/guides/tarkov/items");
  });

  it("uses pathname of absolute urls", () => {
    expect(axiosRequestPath({ url: "https://example.test/api/members/1?x=1" })).toBe(
      "/api/members/1",
    );
  });
});

describe("shouldCollectImageResource", () => {
  const origin = "https://zhange.example";

  it("collects third-party img and tile png", () => {
    expect(
      shouldCollectImageResource({
        name: "https://assets.tarkov.dev/foo-icon.webp",
        initiatorType: "img",
        pageOrigin: origin,
      }),
    ).toBe(true);
    expect(
      shouldCollectImageResource({
        name: "https://assets.tarkov.dev/maps/factory/0/0/0.png",
        initiatorType: "css",
        pageOrigin: origin,
      }),
    ).toBe(true);
  });

  it("skips same-origin, scripts, fetch, data", () => {
    expect(
      shouldCollectImageResource({
        name: `${origin}/uploads/avatars/1.jpg`,
        initiatorType: "img",
        pageOrigin: origin,
      }),
    ).toBe(false);
    expect(
      shouldCollectImageResource({
        name: "https://static.geetest.com/gt.js",
        initiatorType: "script",
        pageOrigin: origin,
      }),
    ).toBe(false);
    expect(
      shouldCollectImageResource({
        name: "https://assets.tarkov.dev/items.json",
        initiatorType: "fetch",
        pageOrigin: origin,
      }),
    ).toBe(false);
    expect(
      shouldCollectImageResource({
        name: "data:image/png;base64,aaa",
        initiatorType: "img",
        pageOrigin: origin,
      }),
    ).toBe(false);
  });
});

describe("isImagePath", () => {
  it("detects image extensions", () => {
    expect(isImagePath("/a/b.webp")).toBe(true);
    expect(isImagePath("/a/b.js")).toBe(false);
  });
});

describe("sanitizeRumUrl and unload transport", () => {
  afterEach(() => {
    flushRum();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("strips query strings and fragments from image and api urls", () => {
    expect(
      sanitizeRumUrl("img", "https://cdn.example.test/avatars/u1.webp?token=secret&sig=123#frag"),
    ).toBe("https://cdn.example.test/avatars/u1.webp");
    expect(sanitizeRumUrl("api", "/api/members/1?ticket=abc#section")).toBe("/api/members/1");
  });

  it("prefers sendBeacon on hidden/unload flush and strips query before sending", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const sendBeaconMock = vi.fn().mockReturnValue(true);
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(navigator, "sendBeacon", {
      value: sendBeaconMock,
      configurable: true,
      writable: true,
    });

    startRum();
    enqueueRum({
      kind: "img",
      url: "https://cdn.example.test/icons/item.png?auth=topsecret#hash",
      duration_ms: 42,
    });
    flushRum({ preferBeacon: true });

    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    const [url, blob] = sendBeaconMock.mock.calls[0] as [string, Blob];
    expect(url).toBe("/api/client-rum");
    const parsed = JSON.parse(await blob.text()) as { events: Array<{ url: string }> };
    expect(parsed.events[0]?.url).toBe("https://cdn.example.test/icons/item.png");
  });

  it("falls back to fetch(keepalive) when sendBeacon returns false", () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    const sendBeaconMock = vi.fn().mockReturnValue(false);
    vi.stubGlobal("fetch", fetchMock);
    Object.defineProperty(navigator, "sendBeacon", {
      value: sendBeaconMock,
      configurable: true,
      writable: true,
    });

    startRum();
    enqueueRum({
      kind: "api",
      url: "/api/guides/tarkov/items?secret=1",
      duration_ms: 15,
      status: 200,
    });
    flushRum({ preferBeacon: true });

    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.keepalive).toBe(true);
    expect(String(init.body)).not.toContain("secret=1");
  });
});
