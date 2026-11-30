import type {
  StrongholdCommunity,
  StrongholdDiaryEffectHistory,
  StrongholdRecord,
  StrongholdVersion,
} from "@/features/platforms/skland/api/strongholdApi";

type Revision = StrongholdVersion["resource_revision"];

type FilterData = Pick<StrongholdCommunity, "versions" | "selected_version_key">;

export function versionLabel(key?: string | null, revision?: Revision) {
  const day = revision?.day.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (revision && day) {
    const text = `${day[1]}年${Number(day[2])}月${Number(day[3])}日`;
    return revision.observed ? `收录于 ${text}` : text;
  }
  return key?.slice(key.indexOf(":") + 1) || "未知";
}

export function diaryEffectVersion(
  effect: { version_key?: string | null; effect_history?: StrongholdDiaryEffectHistory | null },
  legacyVersionFor: (key?: string | null) => string,
) {
  if (!effect.effect_history) return legacyVersionFor(effect.version_key);
  const latest = effect.effect_history.versions[0];
  return latest?.resource_revision
    ? versionLabel(latest.version_id, latest.resource_revision)
    : latest?.version_id || versionLabel(effect.version_key);
}

export function recordVersionLabel(
  record: Pick<StrongholdRecord, "version_key" | "resource_revision">,
) {
  return versionLabel(record.version_key, record.resource_revision);
}

export function filterVersionLabel(filter: string, data?: FilterData) {
  if (filter === "all") return "不限";
  const key = filter === "latest" ? data?.selected_version_key : filter;
  if (!key) return data ? "未知" : "待确认";
  const version = data?.versions.find((item) => item.key === key);
  return versionLabel(key, version?.resource_revision);
}
