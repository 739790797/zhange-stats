import { Image, Input, Table } from "antd";
import type { ColumnsType, TableProps } from "antd/es/table";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { TarkovGunItem } from "@/features/guides/tarkov/api/guidesApi";
import {
  formatCaliberLabel,
  formatWeaponClass,
} from "@/features/guides/tarkov/model/tarkovGunCategories";
import { resolveCompatibleAmmoSet } from "@/features/guides/tarkov/model/tarkovItemFormat";
import { itemDetailHref, ITEMS_BASE_PATH } from "@/features/guides/tarkov/model/tarkovItemTypes";
import { hdPreviewUrl, transparentThumbUrl } from "@/features/guides/tarkov/model/tarkovItemImages";
import tableStyles from "./TarkovDarkTable.module.css";

type GunRowWithMeta = TarkovGunItem & {
  unknown_fields?: string[];
};

function isGunStatUnknown(row: GunRowWithMeta, key: SortKey): boolean {
  if (row.unknown_fields?.includes(key)) return true;
  const val = row[key];
  return val == null || !Number.isFinite(Number(val));
}

function compareGunStat(
  a: GunRowWithMeta,
  b: GunRowWithMeta,
  key: SortKey,
  order: "ascend" | "descend",
): number {
  const aUnknown = isGunStatUnknown(a, key);
  const bUnknown = isGunStatUnknown(b, key);
  if (aUnknown && bUnknown) return 0;
  if (aUnknown) return 1;
  if (bUnknown) return -1;
  const delta = Number(a[key]) - Number(b[key]);
  return order === "ascend" ? delta : -delta;
}

type Props = {
  data: TarkovGunItem[];
  /** 仅展示 allowed_ammo_ids 含该弹药 id 的枪械 */
  ammoFilterId?: string | null;
  /** URL ?caliber= 口径筛选（原始口径 id，单值兼容） */
  caliberFilterParam?: string | null;
  /** URL ?caliber= 口径筛选（受控多值） */
  caliberFilterValues?: string[];
  /** 受控口径变更回调；提供时表内不再维护本地口径筛选状态（消除隐藏交集） */
  onCaliberFilterChange?: (values: string[] | null) => void;
  /** 点枪名 / 整行跳转；不传则进图鉴物品详情 */
  pickHref?: (gunId: string) => string;
  /** 点枪名 / 整行回调；优先于 pickHref */
  onPick?: (gunId: string) => void;
  /** 口径筛链接；不传则留在图鉴枪支表 */
  caliberHref?: (caliber: string) => string;
  /** 口径列是否做成链接，默认 true */
  linkCaliber?: boolean;
  /** 选枪弹窗：口径 / 图片 / 名称 / 类型 */
  pickColumns?: boolean;
};

type SortKey =
  | "fire_rate"
  | "ergonomics"
  | "recoil_vertical"
  | "recoil_horizontal"
  | "effective_distance";

function buildCaliberRowSpan(rows: TarkovGunItem[]): Map<string, number> {
  const map = new Map<string, number>();
  let i = 0;
  while (i < rows.length) {
    let j = i + 1;
    while (j < rows.length && rows[j].caliber === rows[i].caliber) j += 1;
    map.set(rows[i].id, j - i);
    for (let k = i + 1; k < j; k += 1) map.set(rows[k].id, 0);
    i = j;
  }
  return map;
}

export function TarkovGunsTable({
  data,
  ammoFilterId = null,
  caliberFilterParam = null,
  caliberFilterValues,
  onCaliberFilterChange,
  pickHref,
  onPick,
  caliberHref,
  linkCaliber = true,
  pickColumns = false,
}: Props) {
  const navigate = useNavigate();
  const [sortKey, setSortKey] = useState<SortKey>("ergonomics");
  const [sortOrder, setSortOrder] = useState<"ascend" | "descend">("descend");
  const [caliberFilter, setCaliberFilter] = useState<string[] | null>(null);
  const [classFilter, setClassFilter] = useState<string[] | null>(null);
  const [nameKeyword, setNameKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const controlledCaliber = Boolean(onCaliberFilterChange);
  const activeCaliberFilter = useMemo<string[] | null>(() => {
    if (controlledCaliber) {
      return caliberFilterValues && caliberFilterValues.length > 0 ? caliberFilterValues : null;
    }
    if (caliberFilterValues && caliberFilterValues.length > 0) return caliberFilterValues;
    if (caliberFilterParam) return [caliberFilterParam];
    return caliberFilter && caliberFilter.length > 0 ? caliberFilter : null;
  }, [caliberFilter, caliberFilterParam, caliberFilterValues, controlledCaliber]);

  const caliberFilters = useMemo(() => {
    const set = new Set(data.map((r) => r.caliber).filter(Boolean));
    return Array.from(set)
      .sort((a, b) => formatCaliberLabel(a).localeCompare(formatCaliberLabel(b), "zh"))
      .map((c) => ({ text: formatCaliberLabel(c), value: c }));
  }, [data]);

  const classFilters = useMemo(() => {
    const set = new Set(data.map((r) => r.weapon_class || ""));
    return Array.from(set)
      .sort((a, b) => formatWeaponClass(a).localeCompare(formatWeaponClass(b), "zh"))
      .map((c) => ({ text: formatWeaponClass(c), value: c }));
  }, [data]);

  const rows = useMemo(() => {
    let list = data;
    if (ammoFilterId) {
      list = list.filter((r) =>
        resolveCompatibleAmmoSet(r.allowed_ammo_ids || [], r.default_ammo_id).confirmedIds.includes(
          ammoFilterId,
        ),
      );
    }
    if (activeCaliberFilter && activeCaliberFilter.length > 0) {
      const allow = new Set(activeCaliberFilter);
      list = list.filter((r) => allow.has(r.caliber));
    }
    if (classFilter && classFilter.length > 0) {
      const allow = new Set(classFilter);
      list = list.filter((r) => allow.has(r.weapon_class || ""));
    }
    const q = nameKeyword.trim().toLowerCase();
    if (q) {
      list = list.filter((r) => {
        const name = (r.name || "").toLowerCase();
        const shortName = (r.short_name || "").toLowerCase();
        return name.includes(q) || shortName.includes(q);
      });
    }
    return [...list].sort((a, b) => {
      const byCaliber = formatCaliberLabel(a.caliber).localeCompare(
        formatCaliberLabel(b.caliber),
        "zh",
      );
      if (byCaliber !== 0) return byCaliber;
      if (pickColumns) {
        return (a.name || a.short_name || "").localeCompare(b.name || b.short_name || "", "zh");
      }
      return compareGunStat(a as GunRowWithMeta, b as GunRowWithMeta, sortKey, sortOrder);
    });
  }, [
    activeCaliberFilter,
    ammoFilterId,
    classFilter,
    data,
    nameKeyword,
    pickColumns,
    sortKey,
    sortOrder,
  ]);

  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(page, pageCount);
  const pageRows = useMemo(
    () => rows.slice((currentPage - 1) * pageSize, currentPage * pageSize),
    [rows, currentPage, pageSize],
  );
  const caliberRowSpan = useMemo(() => buildCaliberRowSpan(pageRows), [pageRows]);
  const caliberGroupStartIds = useMemo(() => {
    const ids = new Set<string>();
    for (let i = 1; i < pageRows.length; i += 1) {
      if (pageRows[i].caliber !== pageRows[i - 1].caliber) ids.add(pageRows[i].id);
    }
    return ids;
  }, [pageRows]);

  const onTableChange: TableProps<TarkovGunItem>["onChange"] = (pagination, filters, sorter) => {
    const nextSize = pagination.pageSize || pageSize;
    if (nextSize !== pageSize) {
      setPageSize(nextSize);
      setPage(1);
    } else if (pagination.current) {
      setPage(pagination.current);
    }
    const calibers = filters?.caliber;
    const classes = filters?.weapon_class;
    const nextCalibers = Array.isArray(calibers) && calibers.length ? calibers.map(String) : null;
    if (onCaliberFilterChange) {
      onCaliberFilterChange(nextCalibers);
    } else {
      setCaliberFilter(nextCalibers);
    }
    setClassFilter(Array.isArray(classes) && classes.length ? classes.map(String) : null);

    const s = Array.isArray(sorter) ? sorter[0] : sorter;
    const key = s?.columnKey;
    const order = s?.order;
    // Ant Design「取消排序」时 order 为空；也可能不带 columnKey，需一律回默认
    if (
      order &&
      (key === "fire_rate" ||
        key === "ergonomics" ||
        key === "recoil_vertical" ||
        key === "recoil_horizontal" ||
        key === "effective_distance")
    ) {
      setSortKey(key);
      setSortOrder(order);
    } else if (!order) {
      setSortKey("ergonomics");
      setSortOrder("descend");
    }
  };

  const columns: ColumnsType<TarkovGunItem> = [
    {
      title: "口径",
      dataIndex: "caliber",
      key: "caliber",
      width: pickColumns ? 128 : 88,
      fixed: pickColumns ? undefined : "left",
      filters: caliberFilters,
      filteredValue: activeCaliberFilter,
      filterSearch: true,
      onCell: (row) => ({
        rowSpan: caliberRowSpan.get(row.id) ?? 1,
        style: {
          verticalAlign: "middle",
          textAlign: "left",
          fontWeight: 600,
        },
      }),
      render: (caliber: string) => {
        const label = formatCaliberLabel(caliber);
        const raw = (caliber || "").trim();
        if (!raw || !linkCaliber) return label;
        const href = caliberHref
          ? caliberHref(raw)
          : `${ITEMS_BASE_PATH}/guns?caliber=${encodeURIComponent(raw)}`;
        return (
          <Link to={href} title={`筛选口径 ${label}`} onClick={(e) => e.stopPropagation()}>
            {label}
          </Link>
        );
      },
    },
    {
      title: "图片",
      dataIndex: "icon_link",
      key: "icon",
      width: pickColumns ? 148 : 56,
      align: "center",
      render: (src: string) => {
        const thumb = transparentThumbUrl(src);
        const hd = hdPreviewUrl(src) || thumb;
        const size = pickColumns ? { width: 128, height: 56 } : { width: 36, height: 36 };
        return thumb ? (
          // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- 只拦冒泡：缩略图和预览层（portal 也沿 React 树冒泡）的点击别触发整行；键盘走名称列
          <span
            className={pickColumns ? tableStyles.pickThumb : undefined}
            onClick={(e) => e.stopPropagation()}
          >
            <Image
              src={thumb}
              alt=""
              width={size.width}
              height={size.height}
              preview={{ src: hd, mask: false }}
              style={{
                objectFit: "contain",
                display: "block",
                margin: "0 auto",
                cursor: "zoom-in",
              }}
            />
          </span>
        ) : (
          <span style={{ color: "#8a8a8a" }}>—</span>
        );
      },
    },
    {
      title: (
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 16,
          }}
        >
          <span style={{ flex: "none" }}>名称</span>
          <Input
            allowClear
            size="small"
            placeholder="关键词搜索"
            value={nameKeyword}
            onChange={(e) => setNameKeyword(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            style={{ width: pickColumns ? 180 : 140 }}
          />
        </div>
      ),
      dataIndex: "name",
      key: "name",
      ellipsis: true,
      ...(pickColumns ? {} : { width: 260 }),
      render: (_: unknown, row) => {
        const label = row.name || row.short_name || row.id;
        const picking = Boolean(onPick || pickHref);
        if (onPick) {
          return (
            <button
              type="button"
              className={tableStyles.namePick}
              title="进入改枪"
              onClick={(event) => {
                event.stopPropagation();
                onPick(row.id);
              }}
            >
              {label}
            </button>
          );
        }
        return (
          <Link
            to={pickHref ? pickHref(row.id) : itemDetailHref("guns", row.id)}
            title={picking ? "进入改枪" : "查看枪械详情"}
            onClick={(e) => e.stopPropagation()}
          >
            {label}
          </Link>
        );
      },
    },
    {
      title: "类型",
      dataIndex: "weapon_class",
      key: "weapon_class",
      width: pickColumns ? 160 : 140,
      filters: classFilters,
      filteredValue: classFilter,
      filterSearch: true,
      render: (v: string) => formatWeaponClass(v),
    },
    {
      title: "射速",
      dataIndex: "fire_rate",
      key: "fire_rate",
      width: 72,
      align: "right",
      sorter: true,
      sortOrder: sortKey === "fire_rate" ? sortOrder : null,
      render: (v: number, row) => (isGunStatUnknown(row as GunRowWithMeta, "fire_rate") ? "—" : v),
    },
    {
      title: "人机",
      dataIndex: "ergonomics",
      key: "ergonomics",
      width: 72,
      align: "right",
      sorter: true,
      sortOrder: sortKey === "ergonomics" ? sortOrder : null,
      render: (v: number, row) =>
        isGunStatUnknown(row as GunRowWithMeta, "ergonomics")
          ? "—"
          : Number.isFinite(v)
            ? Math.round(v * 10) / 10
            : "—",
    },
    {
      title: "垂后坐",
      dataIndex: "recoil_vertical",
      key: "recoil_vertical",
      width: 80,
      align: "right",
      sorter: true,
      sortOrder: sortKey === "recoil_vertical" ? sortOrder : null,
      render: (v: number, row) =>
        isGunStatUnknown(row as GunRowWithMeta, "recoil_vertical") ? "—" : v,
    },
    {
      title: "横后坐",
      dataIndex: "recoil_horizontal",
      key: "recoil_horizontal",
      width: 80,
      align: "right",
      sorter: true,
      sortOrder: sortKey === "recoil_horizontal" ? sortOrder : null,
      render: (v: number, row) =>
        isGunStatUnknown(row as GunRowWithMeta, "recoil_horizontal") ? "—" : v,
    },
    {
      title: "射击模式",
      dataIndex: "fire_modes",
      key: "fire_modes",
      width: 112,
      render: (modes: string[] | undefined) => {
        if (!modes?.length) return "—";
        const labels: Record<string, string> = {
          single: "单发",
          fullauto: "全自动",
          burst: "点射",
          semiauto: "半自动",
          doublet: "两连发",
          doubleaction: "双动式",
        };
        return modes.map((m) => labels[m.toLowerCase()] || m).join(" / ");
      },
    },
    {
      title: "有效距离",
      dataIndex: "effective_distance",
      key: "effective_distance",
      width: 88,
      align: "right",
      sorter: true,
      sortOrder: sortKey === "effective_distance" ? sortOrder : null,
      render: (v: number, row) =>
        isGunStatUnknown(row as GunRowWithMeta, "effective_distance") ? "—" : v,
    },
  ];

  const visibleColumns = pickColumns
    ? columns.filter((column) => {
        const key = String(column.key || "");
        return key === "caliber" || key === "icon" || key === "name" || key === "weapon_class";
      })
    : columns;

  return (
    <Table<TarkovGunItem>
      className={`${tableStyles.table}${pickColumns ? ` ${tableStyles.pick}` : ""}`}
      size="small"
      rowKey="id"
      columns={visibleColumns}
      dataSource={rows}
      pagination={{
        current: currentPage,
        pageSize,
        showSizeChanger: true,
        pageSizeOptions: ["20", "50", "100"],
      }}
      scroll={pickColumns ? { y: "calc(100dvh - 260px)" } : { x: 1100 }}
      onChange={onTableChange}
      rowClassName={(row) => (caliberGroupStartIds.has(row.id) ? tableStyles.caliberStart : "")}
      onRow={
        onPick || pickHref
          ? (row) => ({
              onClick: () => {
                if (onPick) onPick(row.id);
                else if (pickHref) navigate(pickHref(row.id));
              },
              style: { cursor: "pointer" },
            })
          : undefined
      }
      locale={{ emptyText: "当前筛选下无枪械" }}
    />
  );
}
