import { createContext } from "react";

// Only the site shell owns the navigation drawer and the user's sidebar preference.
export const BridgeNavigation = createContext<{
  openSiteMenu: () => void;
  homeHref: string;
} | null>(null);
