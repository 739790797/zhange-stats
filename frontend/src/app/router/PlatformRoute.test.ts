// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlatformRoute } from "@/app/router/PlatformRoute";
import { useAuthStore } from "@/features/auth/model/authStore";
import * as featuresApi from "@/features/platforms/shared/api/platformFeaturesApi";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/features/platforms/shared/api/platformFeaturesApi", () => ({
  fetchPlatformFeaturesEffective: vi.fn(),
}));

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await Promise.resolve();
    });
  }
}

function renderGate(qc: QueryClient, container: HTMLElement) {
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(
          QueryClientProvider,
          { client: qc },
          createElement(
            PlatformRoute,
            { featureId: "guides.tarkov", allowGuest: true } as Parameters<typeof PlatformRoute>[0],
            createElement("div", { id: "ok" }, "tarkov-content"),
          ),
        ),
      ),
    );
  });
  return root;
}

describe("PlatformRoute RF-152 guest & logged-in feature gate", () => {
  afterEach(() => {
    useAuthStore.setState({ user: null });
    vi.clearAllMocks();
    document.body.innerHTML = "";
  });

  it("does not call /platform-features/effective for guest and renders children when enabled", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = renderGate(qc, container);
    await flush();

    expect(featuresApi.fetchPlatformFeaturesEffective).not.toHaveBeenCalled();
    expect(container.querySelector("#ok")?.textContent).toBe("tarkov-content");
    act(() => root.unmount());
  });

  it("switches guest Tarkov route to FeatureUnavailablePage on 403 该功能未启用 or X-Feature-Disabled header, ignoring other 403s", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = renderGate(qc, container);

    // Non-feature 403 (e.g. room password) must NOT trigger disabled page
    await act(async () => {
      await qc
        .fetchQuery({
          queryKey: ["guides-tarkov-raid-room", "r1"],
          queryFn: async () => {
            throw { response: { status: 403, data: { detail: "需要房间密码" } } };
          },
        })
        .catch(() => {});
    });
    await flush();
    expect(container.querySelector("#ok")?.textContent).toBe("tarkov-content");

    // Backend feature-disabled 403 switches guest view to FeatureUnavailablePage
    await act(async () => {
      await qc
        .fetchQuery({
          queryKey: ["guides-tarkov-bosses", "pvp"],
          queryFn: async () => {
            throw {
              response: {
                status: 403,
                data: { detail: "该功能未启用" },
                headers: { "x-feature-disabled": "guides.tarkov" },
              },
            };
          },
        })
        .catch(() => {});
    });
    await flush();
    expect(featuresApi.fetchPlatformFeaturesEffective).not.toHaveBeenCalled();
    expect(container.querySelector("#ok")).toBeNull();
    expect(container.textContent).toContain("逃离塔科夫");
    act(() => root.unmount());
  });

  it("handles logged-in feature enabled and disabled states via effective features API", async () => {
    useAuthStore.setState({
      user: {
        id: 1,
        username: "u",
        display_name: "U",
        email: "u@example.com",
        is_admin: false,
      } as never,
    });
    vi.mocked(featuresApi.fetchPlatformFeaturesEffective).mockResolvedValueOnce({
      "guides.tarkov": false,
    } as never);

    const qcOff = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const c1 = document.createElement("div");
    document.body.appendChild(c1);
    const r1 = renderGate(qcOff, c1);
    await flush();
    expect(featuresApi.fetchPlatformFeaturesEffective).toHaveBeenCalledTimes(1);
    expect(c1.querySelector("#ok")).toBeNull();
    expect(c1.textContent).toContain("逃离塔科夫");
    act(() => r1.unmount());

    vi.mocked(featuresApi.fetchPlatformFeaturesEffective).mockResolvedValueOnce({
      "guides.tarkov": true,
    } as never);
    const qcOn = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const c2 = document.createElement("div");
    document.body.appendChild(c2);
    const r2 = renderGate(qcOn, c2);
    await flush();
    expect(c2.querySelector("#ok")?.textContent).toBe("tarkov-content");
    act(() => r2.unmount());
  });

  it("renders children when platform-features-effective refreshes to enabled after a stale 403", async () => {
    useAuthStore.setState({
      user: {
        id: 2,
        username: "u2",
        display_name: "U2",
        email: "u2@example.com",
        is_admin: false,
      } as never,
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    // Seed an older 403 feature-disabled error first.
    await qc
      .fetchQuery({
        queryKey: ["guides-tarkov-bosses", "pvp"],
        queryFn: async () => {
          throw {
            response: {
              status: 403,
              data: { detail: "该功能未启用" },
              headers: { "x-feature-disabled": "guides.tarkov" },
            },
          };
        },
      })
      .catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, 15));
    vi.mocked(featuresApi.fetchPlatformFeaturesEffective).mockResolvedValueOnce({
      "guides.tarkov": true,
    } as never);

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = renderGate(qc, container);
    await flush();
    expect(container.querySelector("#ok")?.textContent).toBe("tarkov-content");
    act(() => root.unmount());
  });
});
