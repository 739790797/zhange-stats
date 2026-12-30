import { useQuery } from "@tanstack/react-query";
import { Alert, Spin, Tag } from "antd";
import dayjs from "dayjs";
import { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import {
  fetchTarkovAmmo,
  fetchTarkovGuns,
  type TarkovGunItem,
} from "@/features/guides/tarkov/api/guidesApi";
import { apiError } from "@/shared/api/apiError";
import { useTarkovGameMode } from "@/features/guides/tarkov/providers/tarkovGameModeContext";
import { formatCaliberLabel } from "@/features/guides/tarkov/model/tarkovGunCategories";
import { TarkovGunsTable } from "@/features/guides/tarkov/components/TarkovGunsTable";
import styles from "./TarkovGunsPanel.module.css";

const EMPTY_ITEMS: TarkovGunItem[] = [];

type Props = {
  pickHref?: (gunId: string) => string;
  onPick?: (gunId: string) => void;
  caliberHref?: (caliber: string) => string;
  /** 弹窗内嵌：不读 URL 筛选、不链口径、去掉页头来源 */
  compact?: boolean;
  /** 手册子类对应的 weapon_class；不传则不过滤 */
  weaponClasses?: string[];
};

const CONTROLLED_GUN_SOURCE_URLS: Record<
  string,
  Record<string, { label: string; href: string }>
> = {
  "json.tarkov.dev": {
    pvp: {
      label: "json.tarkov.dev/regular/items",
      href: "https://json.tarkov.dev/regular/items",
    },
    pve: {
      label: "json.tarkov.dev/pve/items",
      href: "https://json.tarkov.dev/pve/items",
    },
  },
};

function formatSyncedAt(value: string | null | undefined): string {
  if (!value) return "—";
  const d = dayjs(value);
  return d.isValid() ? d.format("YYYY-MM-DD HH:mm:ss") : value;
}

function renderGunSource(source: string | null | undefined, gameMode: string) {
  const key = (source || "").trim();
  const modeKey = (gameMode || "").trim().toLowerCase();
  const hit = CONTROLLED_GUN_SOURCE_URLS[key]?.[modeKey];
  if (!hit) {
    return <span>{key || "未知"}</span>;
  }
  return (
    <a href={hit.href} target="_blank" rel="noreferrer">
      {hit.label}
    </a>
  );
}

export function TarkovGunsPanel({
  pickHref,
  onPick,
  caliberHref,
  compact = false,
  weaponClasses,
}: Props = {}) {
  const gameMode = useTarkovGameMode();
  const [searchParams, setSearchParams] = useSearchParams();
  const ammoFilterId = compact ? null : (searchParams.get("ammo") || "").trim() || null;
  const caliberFilterValues = useMemo(() => {
    if (compact) return [] as string[];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const raw of searchParams.getAll("caliber")) {
      const val = raw.trim();
      if (!val || seen.has(val)) continue;
      seen.add(val);
      out.push(val);
    }
    return out;
  }, [compact, searchParams]);

  const gunsQuery = useQuery({
    queryKey: ["guides-tarkov-guns", gameMode],
    queryFn: fetchTarkovGuns,
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const ammoQuery = useQuery({
    queryKey: ["guides-tarkov-ammo", gameMode],
    queryFn: fetchTarkovAmmo,
    enabled: Boolean(ammoFilterId),
    staleTime: 5 * 60_000,
    retry: 1,
  });

  const items = gunsQuery.data?.items ?? EMPTY_ITEMS;
  const visibleItems = useMemo(() => {
    if (!weaponClasses?.length) return items;
    const allow = new Set(weaponClasses);
    return items.filter((row) => allow.has(row.weapon_class || ""));
  }, [items, weaponClasses]);

  const ammoFilterLabel = useMemo(() => {
    if (!ammoFilterId) return null;
    const hit = ammoQuery.data?.items.find((row) => row.id === ammoFilterId);
    if (!hit) return ammoFilterId;
    return hit.name || hit.short_name || ammoFilterId;
  }, [ammoFilterId, ammoQuery.data?.items]);

  const clearAmmoFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("ammo");
    setSearchParams(next, { replace: true });
  };

  const clearCaliberFilter = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("caliber");
    setSearchParams(next, { replace: true });
  };

  const setCaliberFilterValues = (values: string[] | null) => {
    const next = new URLSearchParams(searchParams);
    next.delete("caliber");
    for (const raw of values || []) {
      const val = raw.trim();
      if (val) next.append("caliber", val);
    }
    setSearchParams(next, { replace: true });
  };

  if (gunsQuery.isLoading) {
    return (
      <div className={styles.status}>
        <Spin tip="加载枪械数据…" />
      </div>
    );
  }

  if (gunsQuery.isError) {
    return (
      <Alert
        type="error"
        showIcon
        message="枪械数据加载失败"
        description={apiError(gunsQuery.error, "枪械数据加载失败")}
      />
    );
  }

  const meta = gunsQuery.data;

  return (
    <div className={compact ? `${styles.stack} ${styles.compact}` : styles.stack}>
      {compact ? null : (
        <div className={styles.meta}>
          <div>数据来源：{renderGunSource(meta?.source, gameMode)}</div>
          <div>
            更新时间：{formatSyncedAt(meta?.synced_at)}
            {` · 共 ${visibleItems.length} 把`}
          </div>
        </div>
      )}

      {ammoFilterId || caliberFilterValues.length > 0 ? (
        <div className={styles.filters}>
          <span className={styles.filterLabel}>当前筛选：</span>
          {ammoFilterId ? (
            <Tag closable color="orange" onClose={clearAmmoFilter}>
              可用弹药：{ammoFilterLabel}
            </Tag>
          ) : null}
          {caliberFilterValues.length > 0 ? (
            <Tag closable color="orange" onClose={clearCaliberFilter}>
              口径：{caliberFilterValues.map((c) => formatCaliberLabel(c)).join("、")}
            </Tag>
          ) : null}
        </div>
      ) : null}

      <div className={compact ? undefined : styles.panel}>
        <TarkovGunsTable
          data={visibleItems}
          ammoFilterId={ammoFilterId}
          caliberFilterValues={compact ? undefined : caliberFilterValues}
          onCaliberFilterChange={compact ? undefined : setCaliberFilterValues}
          pickHref={pickHref}
          onPick={onPick}
          caliberHref={caliberHref}
          linkCaliber={!compact}
          pickColumns={compact}
        />
      </div>
    </div>
  );
}
