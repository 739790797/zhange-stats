import { Navigate, useSearchParams } from "react-router-dom";
import { resolveLegacyItemsHubRedirect } from "@/features/guides/tarkov/model/tarkovItemTypes";

/** 旧总览 / ?tab= 深链转到手册一级；叶子 tab 并进对应子类；默认进装备。 */
export default function TarkovItemsHubPage() {
  const [params] = useSearchParams();
  return <Navigate to={resolveLegacyItemsHubRedirect(params)} replace />;
}
