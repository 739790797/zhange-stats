import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { uploadArticleAsset } from "../api/articlesApi";
import { createArticleUploadQueue } from "./articleUploadQueue";

vi.mock("../api/articlesApi", () => ({ uploadArticleAsset: vi.fn() }));
const upload = vi.mocked(uploadArticleAsset);
const image = new File(["sample"], "sample.png");
const result = { url: "/uploads/articles/sample.png", serial: "UF00000001" };
const limited = (retryAfter?: string) => ({
  response: { status: 429, headers: retryAfter ? { "retry-after": retryAfter } : undefined },
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T05:00:00Z"));
  upload.mockReset().mockResolvedValue(result);
});
afterEach(() => vi.useRealTimers());

describe("酒馆配图上传队列", () => {
  it("34 张样例规模的配图按顺序上传，不主动等待", async () => {
    const enqueue = createArticleUploadQueue();
    const signal = new AbortController().signal;
    const onWait = vi.fn();
    const files = Array.from({ length: 34 }, (_, n) => new File(["sample"], `${n}.png`));
    const batch = (async () => {
      for (const file of files) await enqueue(file, signal, onWait);
    })();
    await vi.advanceTimersByTimeAsync(0);
    expect(upload).toHaveBeenCalledTimes(34);
    expect(onWait.mock.calls.every(([waiting]) => !waiting)).toBe(true);
    await batch;
    expect(upload.mock.calls.map(([file]) => file)).toEqual(files);
  });

  it.each(["2", "Mon, 14 Dec 2026 05:00:02 GMT"])(
    "遵守 Retry-After（%s）重试当前文件",
    async (retryAfter) => {
      upload.mockRejectedValueOnce(limited(retryAfter));
      const onWait = vi.fn();
      const controller = new AbortController();
      const pending = createArticleUploadQueue()(image, controller.signal, onWait);
      await vi.advanceTimersByTimeAsync(0);
      expect(onWait).toHaveBeenLastCalledWith(true);
      await vi.advanceTimersByTimeAsync(1999);
      expect(upload).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(await pending).toBe(result);
      expect(upload.mock.calls).toEqual([
        [image, controller.signal],
        [image, controller.signal],
      ]);
    },
  );

  it("缺少响应头时逐步退避，停止后再次继续也不抢跑", async () => {
    upload.mockRejectedValueOnce(limited()).mockRejectedValueOnce(limited());
    const enqueue = createArticleUploadQueue();
    const controller = new AbortController();
    const onWait = vi.fn();
    const pending = expect(enqueue(image, controller.signal, onWait)).rejects.toMatchObject({
      name: "AbortError",
    });
    await vi.advanceTimersByTimeAsync(5000);
    expect(onWait).toHaveBeenLastCalledWith(true);
    controller.abort();
    await pending;
    const resumed = enqueue(image, new AbortController().signal, onWait);
    await vi.advanceTimersByTimeAsync(9999);
    expect(upload).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(await resumed).toBe(result);
  });

  it.each([400, 403, 413, 503])("不会重发响应为 %s 的上传", async (status) => {
    const error = { response: { status } };
    upload.mockRejectedValueOnce(error);
    await expect(
      createArticleUploadQueue()(image, new AbortController().signal, vi.fn()),
    ).rejects.toBe(error);
    expect(upload).toHaveBeenCalledTimes(1);
  });
});
