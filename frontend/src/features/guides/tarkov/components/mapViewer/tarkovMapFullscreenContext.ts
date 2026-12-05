import { createContext, useContext } from "react";
import { resolveMapOverlayContainer } from "@/features/guides/tarkov/model/tarkovMapFullscreen";

export type TarkovMapFullscreenRoot = {
  root: HTMLElement | null;
  fullscreen: boolean;
  toggle: () => void;
};

export const TarkovMapFullscreenRootContext = createContext<TarkovMapFullscreenRoot>({
  root: null,
  fullscreen: false,
  toggle: () => {},
});

export function useTarkovMapOverlayContainer(): HTMLElement | undefined {
  const { root, fullscreen } = useContext(TarkovMapFullscreenRootContext);
  return resolveMapOverlayContainer(root, fullscreen);
}
