import type { components } from "@/shared/api/generated/schema";
import type { CheckinResponse } from "@/features/platforms/shared/api/types";

export type SklandStatus = components["schemas"]["SklandStatusOut"];

export type SklandCheckinResponse = CheckinResponse;

export type ArknightsAttendanceCalendar = components["schemas"]["ArknightsAttendanceCalendarOut"];

export type EndfieldAttendanceCalendar = components["schemas"]["EndfieldAttendanceCalendarOut"];

export type GameScheduleEvent = components["schemas"]["GameScheduleEventOut"];

export type GameScheduleCalendar = components["schemas"]["GameScheduleCalendarOut"];

export type SklandQrStart = components["schemas"]["SklandQrStartResponse"];

export type SklandQrPoll = components["schemas"]["SklandQrPollResponse"];
