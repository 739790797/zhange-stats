import { useQuery } from "@tanstack/react-query";
import { createContext, useState } from "react";
import { useAuthStore } from "@/features/auth/model/authStore";
import {
  arknightsOperatorOwnershipQueryKey,
  fetchArknightsOperatorOwnership,
} from "@/features/platforms/skland/api/sklandApi";
import { LOCAL_QUERY_STALE_MS } from "@/shared/lib/queryCache";
import type { OperatorOwnership } from "./operatorListModel";

export const ArknightsPortraitOwnership = createContext<{
  uid?: string | null;
  owned?: OperatorOwnership["owned"];
}>({});

export function useArknightsOperatorRole() {
  const userId = useAuthStore((state) => state.user?.id);
  const [selected, setSelected] = useState<{ userId: number | undefined; uid: string }>();
  const requestedUid = selected?.userId === userId ? selected?.uid : undefined;
  const initial = useQuery({
    queryKey: [...arknightsOperatorOwnershipQueryKey, userId],
    queryFn: ({ signal }) => fetchArknightsOperatorOwnership(undefined, signal),
    enabled: userId != null,
    staleTime: LOCAL_QUERY_STALE_MS,
    retry: false,
  });
  const roles = initial.data?.roles;
  const defaultUid = initial.data?.uid;
  const uid = roles?.find((role) => role.uid === requestedUid)?.uid ?? defaultUid;
  const otherUid = uid && uid !== defaultUid ? uid : undefined;
  const alternative = useQuery({
    queryKey: [...arknightsOperatorOwnershipQueryKey, userId, otherUid],
    queryFn: ({ signal }) => fetchArknightsOperatorOwnership(otherUid, signal),
    enabled: userId != null && Boolean(otherUid),
    staleTime: LOCAL_QUERY_STALE_MS,
    retry: false,
  });
  const ownership = otherUid ? alternative : initial;
  const data = ownership.data;
  return {
    uid,
    roles,
    ownership,
    owned: data?.status === "ok" && data.uid === uid ? data.owned : undefined,
    selectRole: (nextUid: string) => setSelected({ userId, uid: nextUid }),
  };
}
