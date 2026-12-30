import { Image } from "antd";
import { Link } from "react-router-dom";
import { formatMoney } from "@/features/guides/tarkov/model/tarkovItemFormat";
import { hdPreviewUrl, transparentThumbUrl } from "@/features/guides/tarkov/model/tarkovItemImages";
import { itemHrefFromTypes } from "@/features/guides/tarkov/model/tarkovItemTypes";
import catalog from "./TarkovItemCatalogPanel.module.css";
import styles from "./TarkovGuideItemCell.module.css";
import type { TarkovGuideItemRef } from "@/features/guides/tarkov/model/tarkovGuideItemCost";

export type { TarkovGuideItemRef };

export function TarkovGuideItemCell({
  item,
  showCount = true,
  showPrice = false,
  alwaysCount = false,
  highlight = false,
}: {
  item: TarkovGuideItemRef;
  showCount?: boolean;
  showPrice?: boolean;
  alwaysCount?: boolean;
  highlight?: boolean;
}) {
  const label = item.name || item.short_name || item.id;
  const thumb = transparentThumbUrl(item.icon_link);
  const hd = hdPreviewUrl(item.icon_link) || thumb;
  const count = Number(item.count || 1);
  const countLabel = (item.types || []).includes("money")
    ? count.toLocaleString("zh-CN")
    : String(count);
  const showQty = showCount && (alwaysCount || count !== 1);
  return (
    <span className={`${catalog.nameCell} ${highlight ? styles.highlight : ""}`}>
      {thumb ? (
        <Image
          src={thumb}
          alt=""
          width={36}
          height={36}
          preview={{ src: hd, mask: false }}
          style={{ objectFit: "contain", flex: "0 0 36px" }}
        />
      ) : (
        <span style={{ width: 36, height: 36, flex: "0 0 36px" }} />
      )}
      <span className={styles.body}>
        <Link className={catalog.nameLink} to={itemHrefFromTypes(item.id, item.types || [])}>
          {showQty ? `${countLabel}× ${label}` : label}
        </Link>
        {item.found_in_raid ? <span className={styles.fir}>战局内找到</span> : null}
        {item.tool ? <span className={styles.fir}>工具（不消耗）</span> : null}
        {item.functional ? <span className={styles.fir}>功能件</span> : null}
        {item.min_level != null && item.min_level > 0 ? (
          <span className={styles.fir}>≥Lv.{item.min_level}</span>
        ) : null}
        {showPrice ? <span className={styles.price}>{formatMoney(item.flea_price)}</span> : null}
      </span>
    </span>
  );
}

export function TarkovItemRefGrid({
  items,
  showCount = false,
}: {
  items: TarkovGuideItemRef[];
  showCount?: boolean;
}) {
  if (!items.length) return null;
  return (
    <div className={styles.grid}>
      {items.map((item, index) => {
        const label = item.name || item.short_name || item.id;
        const thumb = transparentThumbUrl(item.icon_link) || item.icon_link;
        const count = Number(item.count || 1);
        const text = showCount && count > 1 ? `${count}× ${label}` : label;
        return (
          <Link
            key={`${item.id}-${index}`}
            className={`${styles.chip} ${item.badge ? styles.chipMarked : ""}`}
            to={itemHrefFromTypes(item.id, item.types || [])}
            title={item.badge ? `${item.badge} · ${text}` : text}
          >
            {item.badge ? <span className={styles.chipBadge}>{item.badge}</span> : null}
            <span className={styles.chipIcon}>{thumb ? <img src={thumb} alt="" /> : null}</span>
            <span className={styles.chipName}>{text}</span>
          </Link>
        );
      })}
    </div>
  );
}

export function TarkovGuideItemStack({
  items,
  highlightId,
  alwaysCount = false,
}: {
  items: TarkovGuideItemRef[] | undefined;
  highlightId?: string;
  alwaysCount?: boolean;
}) {
  if (!items?.length) return <span>—</span>;
  return (
    <div className={styles.stack}>
      {items.map((item, index) => (
        <TarkovGuideItemCell
          key={`${item.id}-${index}`}
          item={item}
          showCount
          alwaysCount={alwaysCount}
          highlight={Boolean(highlightId) && item.id === highlightId}
        />
      ))}
    </div>
  );
}
