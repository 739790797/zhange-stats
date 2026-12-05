/** @vitest-environment jsdom */
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PhoneAuthMode } from "@/features/auth/model/phoneAuth";
import { useQrBindSession, type QrBindPoll, type QrBindStart } from "./useQrBindSession";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("useQrBindSession", () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  beforeEach(() => {
    vi.useFakeTimers();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not leak poll interval if unmounted while start() is still pending", async () => {
    const startDef = deferred<QrBindStart>();
    const poll = vi.fn().mockResolvedValue({ status: "waiting" } satisfies QrBindPoll);
    const onBound = vi.fn().mockResolvedValue(undefined);

    function Harness() {
      const { qrPanel } = useQrBindSession({
        waitingHint: "等待扫码",
        imageAlt: "qr",
        initialMode: "qr",
        start: () => startDef.promise,
        poll,
        onBound,
      });
      return createElement("div", null, qrPanel);
    }

    act(() => {
      root.render(createElement(Harness));
    });
    act(() => {
      root.unmount();
    });

    await act(async () => {
      startDef.resolve({ scan_id: "s1", qr_image: "data:image/png;base64,AA==" });
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(10_000);
      await Promise.resolve();
    });

    expect(poll).not.toHaveBeenCalled();
    expect(onBound).not.toHaveBeenCalled();
  });

  it("does not start polling if user switches away from qr while start() is pending", async () => {
    const startDef = deferred<QrBindStart>();
    const poll = vi.fn().mockResolvedValue({ status: "waiting" } satisfies QrBindPoll);
    const onBound = vi.fn().mockResolvedValue(undefined);
    let changeMode!: (m: PhoneAuthMode) => void;

    function Harness() {
      const { qrPanel, onModeChange } = useQrBindSession({
        waitingHint: "等待扫码",
        imageAlt: "qr",
        initialMode: "qr",
        start: () => startDef.promise,
        poll,
        onBound,
      });
      changeMode = onModeChange;
      return createElement("div", null, qrPanel);
    }

    act(() => {
      root.render(createElement(Harness));
    });
    act(() => {
      changeMode("sms");
    });

    await act(async () => {
      startDef.resolve({ scan_id: "s2", qr_image: "data:image/png;base64,AA==" });
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });

    expect(poll).not.toHaveBeenCalled();
  });

  it("prevents overlapping poll calls and invokes onBound at most once", async () => {
    const pollDef = deferred<QrBindPoll>();
    const poll = vi.fn().mockReturnValue(pollDef.promise);
    const onBound = vi.fn().mockResolvedValue(undefined);

    function Harness() {
      const { qrPanel } = useQrBindSession({
        waitingHint: "等待扫码",
        imageAlt: "qr",
        initialMode: "qr",
        start: async () => ({ scan_id: "s3", qr_image: "data:image/png;base64,AA==" }),
        poll,
        onBound,
      });
      return createElement("div", null, qrPanel);
    }

    await act(async () => {
      root.render(createElement(Harness));
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });
    expect(poll).toHaveBeenCalledTimes(1);

    await act(async () => {
      pollDef.resolve({ status: "ok", message: "绑定成功" });
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(6_000);
      await Promise.resolve();
    });

    expect(onBound).toHaveBeenCalledTimes(1);
    expect(onBound).toHaveBeenCalledWith("绑定成功");
  });
});
