import type { components } from "@/shared/api/generated/schema";

export type SteamNowItem = components["schemas"]["SteamNowItem"];

export type SteamPollResult = components["schemas"]["SteamPollResult"];

export type SteamCalendarGranularity =
  components["schemas"]["SteamCalendarResponse"]["granularity"];

export type SteamDayData = components["schemas"]["SteamDayResponse"];

export type SteamTimelineRow = components["schemas"]["SteamTimelineRow"];

export type SteamAppStoreCard = components["schemas"]["SteamAppStoreCard"];
