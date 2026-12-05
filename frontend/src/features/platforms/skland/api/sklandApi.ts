import { client } from "../../../../shared/api/http";
import type { components } from "../../../../shared/api/generated/schema";
import type {
  ArknightsAttendanceCalendar,
  EndfieldAttendanceCalendar,
  GameScheduleCalendar,
  SklandCheckinResponse,
  SklandQrPoll,
  SklandQrStart,
  SklandStatus,
} from "@/features/platforms/skland/api/types";

/** 签到 status：后端 force 默认 true；此处默认 true 且始终显式传参（勿省略）。 */
export async function fetchSklandStatus(includeRoles = true, force = true) {
  const { data } = await client.get<SklandStatus>("/skland/status", {
    params: {
      include_roles: includeRoles,
      force,
    },
    timeout: 60000,
  });
  return data;
}

export async function fetchEndfieldCatalog(signal?: AbortSignal) {
  const { data } = await client.get<components["schemas"]["EndfieldCatalogVersionOut"][]>(
    "/skland/endfield/catalog",
    { signal },
  );
  return data;
}

export async function fetchArknightsOperatorReleases(signal?: AbortSignal) {
  const { data } = await client.get<components["schemas"]["ArknightsOperatorReleasesOut"]>(
    "/skland/arknights/operator-releases",
    { signal },
  );
  return data;
}

export const arknightsOperatorOwnershipQueryKey = ["arknights-operator-ownership"] as const;

export async function fetchArknightsOperatorOwnership(uid?: string, signal?: AbortSignal) {
  const { data } = await client.get<components["schemas"]["ArknightsOperatorOwnershipOut"]>(
    "/skland/arknights/operator-ownership",
    { params: uid ? { uid } : undefined, signal, timeout: 60000 },
  );
  return data;
}

export async function fetchEndfieldAttendanceCalendar(uid?: string, force = false) {
  const { data } = await client.get<EndfieldAttendanceCalendar>(
    "/skland/endfield/attendance-calendar",
    {
      params: {
        ...(uid ? { uid } : {}),
        force,
      },
      timeout: 60000,
    },
  );
  return data;
}

export async function fetchArknightsAttendanceCalendar(uid?: string, force = false) {
  const { data } = await client.get<ArknightsAttendanceCalendar>(
    "/skland/arknights/attendance-calendar",
    {
      params: {
        ...(uid ? { uid } : {}),
        force,
      },
      timeout: 60000,
    },
  );
  return data;
}

/** 活动日历（game-schedule 代理）；force 回源。 */
export async function fetchSklandGameEvents(game: "arknights" | "endfield", force = false) {
  const { data } = await client.get<GameScheduleCalendar>("/skland/game-events", {
    params: { game, force },
    timeout: 60000,
  });
  return data;
}

export async function bindSklandPassword(phone: string, password: string) {
  const { data } = await client.post<SklandStatus>("/skland/bind/password", {
    phone,
    password,
  });
  return data;
}

export async function sendSklandSms(phone: string) {
  const { data } = await client.post<{ message: string }>("/skland/bind/sms/send", { phone });
  return data;
}

export async function bindSklandSms(phone: string, code: string) {
  const { data } = await client.post<SklandStatus>("/skland/bind/sms", {
    phone,
    code,
  });
  return data;
}

export async function unbindSkland() {
  const { data } = await client.delete<SklandStatus>("/skland/bind");
  return data;
}

export async function updateSklandRolePref(
  payload: components["schemas"]["CheckinRolePrefUpdate"],
) {
  const { data } = await client.patch<SklandStatus>("/skland/role-prefs", payload);
  return data;
}

export async function triggerSklandCheckin(payload?: components["schemas"]["CheckinNowBody"]) {
  const { data } = await client.post<SklandCheckinResponse>("/skland/checkin", payload ?? {});
  return data;
}

export async function startSklandQrBind() {
  const { data } = await client.post<SklandQrStart>("/skland/qr/start");
  return data;
}

export async function pollSklandQrBind(scanId: string) {
  const { data } = await client.get<SklandQrPoll>("/skland/qr/poll", {
    params: { scan_id: scanId },
  });
  return data;
}
