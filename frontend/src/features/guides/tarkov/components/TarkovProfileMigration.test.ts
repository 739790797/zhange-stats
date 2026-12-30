// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "@/features/auth/model/authStore";
import { TarkovGameModeProvider } from "../providers/tarkovGameModeProvider";
import { useTarkovGameModeControls } from "../providers/tarkovGameModeContext";
import { resetTarkovGameModeRuntime } from "../model/tarkovGameMode";
import { claimTarkovProgressOwner } from "../model/tarkovProgressOwner";
import {
  resetTarkovPmcFactionRuntime,
  TARKOV_PMC_FACTION_STORAGE_KEY,
} from "../model/tarkovPmcFaction";
import { TarkovProfilePanel } from "./TarkovProfilePanel";

const { put, error } = vi.hoisted(() => ({ put: vi.fn(), error: vi.fn() }));
vi.mock("@/shared/api/http", () => ({ client: { put, get: vi.fn() } }));
vi.mock("antd", () => ({
  message: { error },
  InputNumber: () => null,
  Spin: () => null,
  Alert: () => null,
  Tooltip: ({ children }: { children?: unknown }) => children ?? null,
}));
vi.mock("./TarkovTraderThumb", () => ({ TarkovTraderThumb: () => null }));

function Switch() {
  const { mode, setMode } = useTarkovGameModeControls();
  return h("button", { onClick: () => setMode(mode === "pvp" ? "pve" : "pvp") }, mode);
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetTarkovGameModeRuntime();
  resetTarkovPmcFactionRuntime();
  useAuthStore.setState({
    user: { id: 11 } as NonNullable<ReturnType<typeof useAuthStore.getState>["user"]>,
  });
  claimTarkovProgressOwner(localStorage, 11);
  localStorage.setItem(
    TARKOV_PMC_FACTION_STORAGE_KEY,
    JSON.stringify({ pvp: "bear", pve: "usec" }),
  );
  host = document.createElement("div");
  root = createRoot(host);
  client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { gcTime: Infinity },
    },
  });
  for (const mode of ["pvp", "pve"]) {
    client.setQueryData(["guides-tarkov-profile", mode], { pmc_faction: "", player_level: 1 });
    client.setQueryData(["guides-tarkov-traders", mode], { items: [] });
    client.setQueryData(["guides-tarkov-prestige", mode], { tiers: [], task_specs: {} });
  }
});

afterEach(() => {
  act(() => root.unmount());
  client.clear();
  useAuthStore.setState({ user: null });
  localStorage.clear();
  resetTarkovGameModeRuntime();
  resetTarkovPmcFactionRuntime();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function renderPanel() {
  act(() =>
    root.render(
      h(
        QueryClientProvider,
        { client },
        h(
          MemoryRouter,
          null,
          h(TarkovGameModeProvider, {
            children: [h(Switch, { key: "s" }), h(TarkovProfilePanel, { key: "p" })],
          }),
        ),
      ),
    ),
  );
}

describe("TarkovProfilePanel faction migration (RF-136)", () => {
  it("migrates both pvp and pve local factions independently when cloud is empty", async () => {
    put.mockImplementation(async (_url: string, patch: { pmc_faction: string }) => ({
      data: { pmc_faction: patch.pmc_faction, player_level: 1 },
    }));
    renderPanel();
    await flush();
    expect(put).toHaveBeenCalledTimes(1);
    expect(put).toHaveBeenLastCalledWith(
      "/guides/tarkov/profile",
      { pmc_faction: "bear" },
      expect.objectContaining({ params: { game_mode: "pvp" } }),
    );

    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "pvp")!.click();
    });
    await flush();
    expect(put).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenLastCalledWith(
      "/guides/tarkov/profile",
      { pmc_faction: "usec" },
      expect.objectContaining({ params: { game_mode: "pve" } }),
    );
  });

  it("retries failed migration after switching away and back instead of marking migrated early", async () => {
    put
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ data: { pmc_faction: "usec", player_level: 1 } })
      .mockResolvedValueOnce({ data: { pmc_faction: "bear", player_level: 1 } });
    renderPanel();
    await flush();
    expect(put).toHaveBeenCalledTimes(1);

    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "pvp")!.click();
    });
    await flush();
    expect(put).toHaveBeenCalledTimes(2);

    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "pve")!.click();
    });
    await flush();
    expect(put).toHaveBeenCalledTimes(3);
    expect(put).toHaveBeenLastCalledWith(
      "/guides/tarkov/profile",
      { pmc_faction: "bear" },
      expect.objectContaining({ params: { game_mode: "pvp" } }),
    );
  });

  it("does not overwrite a manual selection made after migration failure", async () => {
    put
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ data: { pmc_faction: "usec", player_level: 1 } });
    renderPanel();
    await flush();
    expect(put).toHaveBeenCalledTimes(1);

    await act(async () => {
      [...host.querySelectorAll("button")].find((b) => b.textContent === "USEC")!.click();
    });
    await flush();
    expect(put).toHaveBeenCalledTimes(2);
    expect(put).toHaveBeenLastCalledWith(
      "/guides/tarkov/profile",
      { pmc_faction: "usec" },
      expect.objectContaining({ params: { game_mode: "pvp" } }),
    );
    expect(client.getQueryData(["guides-tarkov-profile", "pvp"])).toEqual({
      pmc_faction: "usec",
      player_level: 1,
    });
  });
});
