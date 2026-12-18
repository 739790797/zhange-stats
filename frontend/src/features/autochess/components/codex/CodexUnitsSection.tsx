import { Glyph, Stat, Modifiers, TraitMark } from "../BridgeIcons";
import { RichStatText } from "../RichStatText";
import { statInfo, statValue, type StatId } from "../../model/statInfo";
import { useEffect, useMemo, useState } from "react";
import { Input, Segmented, Select, Tag, Tooltip } from "antd";
import { ArrowRightOutlined, SearchOutlined } from "@ant-design/icons";
import { PixelAssetIcon } from "@/features/autochess/components/PixelAssetIcon";
import { SkillDescription } from "@/features/autochess/components/SkillDescription";
import { UnitAnimPreview } from "@/features/autochess/components/codex/UnitAnimPreview";
import { POOL_COPIES_BY_COST } from "@/features/autochess/data/economy";
import {
  CONSTELLATION_TIER_LABELS,
  getSignatureWeaponForUnit,
} from "@/features/autochess/data/equipment";
import {
  COST_COLORS,
  ROLE_META,
  TRAIT_CATEGORY_LABELS,
  TRAIT_DEFINITIONS,
  TRAIT_MAP,
} from "@/features/autochess/data/traits";
import { getUnitDef, isMihoyoUnit, unitSellPrice } from "@/features/autochess/data/units";
import {
  resolveEquipmentIconAsset,
  resolveRoleIconAsset,
  resolveTraitIconAsset,
  resolveUnitAnimAsset,
  resolveUnitSpriteAsset,
} from "@/features/autochess/engine/assetLoader";
import { resolveSkillSpecForStar } from "@/features/autochess/engine/skillScaling";
import type {
  FriendDisplayStrategy,
  RoleId,
  TraitId,
  UnitCost,
  UnitStar,
} from "@/features/autochess/engine/types";
import {
  GROWTH_KIND_META,
  type CodexSortDir,
  type CodexUnitSortKey,
  type CodexUnitSpecialFilter,
  computeUnitPreviewStats,
  filterCodexUnits,
  sortCodexUnits,
} from "@/features/autochess/model/codexModel";
import styles from "@/features/autochess/components/codex/Codex.module.css";

interface CodexUnitsSectionProps {
  friendDisplayStrategy: FriendDisplayStrategy;
  focusedUnitId?: string | null;
  onNavigateToTrait: (traitId: TraitId) => void;
  onNavigateToEquipment: (equipmentId: string) => void;
}

const ROLE_ORDER: readonly RoleId[] = [
  "tank",
  "warrior",
  "marksman",
  "mage",
  "assassin",
  "support",
] as const;

interface UnitTableStatColumn {
  readonly key: Extract<
    CodexUnitSortKey,
    "maxHp" | "startMana" | "ad" | "ap" | "armor" | "mr" | "attackSpeed" | "range"
  >;
  readonly label: string;
  readonly headerTooltip?: string;
}

const UNIT_TABLE_STAT_COLUMNS: readonly UnitTableStatColumn[] = [
  { key: "maxHp", label: "生命值" },
  { key: "startMana", label: "初始法力值", headerTooltip: "括号内为满蓝释放技能所需最大法力值" },
  { key: "ad", label: "攻击力" },
  { key: "ap", label: "法术强度" },
  { key: "armor", label: "护甲" },
  { key: "mr", label: "魔抗" },
  { key: "attackSpeed", label: "攻击速度", headerTooltip: "每秒攻击次数 (/s)" },
  { key: "range", label: "攻击距离", headerTooltip: "可命中目标的最大格子距离" },
] as const;

export function CodexUnitsSection({
  friendDisplayStrategy,
  focusedUnitId,
  onNavigateToTrait,
  onNavigateToEquipment,
}: CodexUnitsSectionProps) {
  const [search, setSearch] = useState("");
  const [costFilter, setCostFilter] = useState<UnitCost | "all">("all");
  const [traitFilter, setTraitFilter] = useState<TraitId | "all">("all");
  const [roleFilter, setRoleFilter] = useState<RoleId | "all">("all");
  const [specialFilter, setSpecialFilter] = useState<CodexUnitSpecialFilter>("all");
  const [selectedUnitId, setSelectedUnitId] = useState<string>(
    () => focusedUnitId ?? "gongan_rookie",
  );
  const [previewStar, setPreviewStar] = useState<UnitStar>(1);
  const [previewConstellation, setPreviewConstellation] = useState<number>(0);
  const [sortKey, setSortKey] = useState<CodexUnitSortKey | null>(null);
  const [sortDir, setSortDir] = useState<CodexSortDir>("none");

  useEffect(() => {
    if (focusedUnitId && getUnitDef(focusedUnitId)) {
      setSelectedUnitId(focusedUnitId);
      setSearch("");
      setCostFilter("all");
      setTraitFilter("all");
      setRoleFilter("all");
      setSpecialFilter("all");
      setPreviewConstellation(0);
    }
  }, [focusedUnitId]);

  const filteredUnits = useMemo(
    () =>
      filterCodexUnits({
        search,
        cost: costFilter,
        trait: traitFilter,
        role: roleFilter,
        special: specialFilter,
      }),
    [search, costFilter, traitFilter, roleFilter, specialFilter],
  );

  const sortedUnits = useMemo(
    () => sortCodexUnits(filteredUnits, sortKey, sortDir, previewStar),
    [filteredUnits, sortKey, sortDir, previewStar],
  );

  const handleToggleSort = (key: CodexUnitSortKey) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortKey(null);
      setSortDir("none");
    }
  };

  const renderSortArrow = (key: CodexUnitSortKey) => {
    if (sortKey !== key || sortDir === "none") return <span className={styles.sortArrow}>⇅</span>;
    return <span className={styles.sortArrow}>{sortDir === "asc" ? "▲" : "▼"}</span>;
  };

  const getAriaSort = (key: CodexUnitSortKey): "ascending" | "descending" | "none" => {
    if (sortKey !== key || sortDir === "none") return "none";
    return sortDir === "asc" ? "ascending" : "descending";
  };

  const activeUnit = useMemo(() => {
    const matched = sortedUnits.find((u) => u.id === selectedUnitId);
    return matched ?? sortedUnits[0] ?? getUnitDef(selectedUnitId) ?? null;
  }, [sortedUnits, selectedUnitId]);

  const traitSelectOptions = useMemo(() => {
    const groups = (["faction", "class", "high"] as const).map((cat) => ({
      label: TRAIT_CATEGORY_LABELS[cat],
      options: TRAIT_DEFINITIONS.filter((tr) => tr.category === cat).map((tr) => ({
        label: tr.name,
        value: tr.id,
      })),
    }));
    return [{ label: "全部 20 羁绊", value: "all" as const }, ...groups];
  }, []);

  const effectiveConstellation =
    activeUnit && isMihoyoUnit(activeUnit.id) ? previewConstellation : 0;
  const previewStats = activeUnit
    ? computeUnitPreviewStats(activeUnit, previewStar, effectiveConstellation)
    : null;
  const displayStats = activeUnit && previewStats ? { ...activeUnit.stats, ...previewStats } : null;
  const activeSignature = activeUnit ? getSignatureWeaponForUnit(activeUnit.id) : undefined;
  const isMagicAttacker = activeUnit?.role === "mage" || activeUnit?.role === "support";

  return (
    <div className={styles.codexShell}>
      <div className={styles.filterPanel}>
        <div className={styles.filterRow}>
          <Input
            allowClear
            size="small"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            prefix={<SearchOutlined />}
            placeholder="搜索棋子名 / 技能 / 羁绊 / 专武..."
            style={{ width: 250 }}
          />
          <Select
            size="small"
            value={traitFilter}
            onChange={(v) => setTraitFilter(v)}
            options={traitSelectOptions}
            style={{ width: 170 }}
            showSearch
            optionFilterProp="label"
            aria-label="按羁绊筛选棋子"
          />
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>定位：</span>
            <button
              type="button"
              className={`${styles.filterPill} ${roleFilter === "all" ? styles.filterPillActive : ""}`}
              onClick={() => setRoleFilter("all")}
            >
              全部
            </button>
            {ROLE_ORDER.map((roleId) => {
              const meta = ROLE_META[roleId];
              const roleIcon = resolveRoleIconAsset(roleId);
              return (
                <button
                  key={roleId}
                  type="button"
                  className={`${styles.filterPill} ${roleFilter === roleId ? styles.filterPillActive : ""}`}
                  onClick={() => setRoleFilter((prev) => (prev === roleId ? "all" : roleId))}
                >
                  <PixelAssetIcon url={roleIcon.url} alt={meta.label} size={18} />
                  <span>{meta.label}</span>
                </button>
              );
            })}
          </div>
          <span className={styles.resultCountText}>匹配 {filteredUnits.length} 枚棋子</span>
        </div>

        <div className={styles.filterRow}>
          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>费用：</span>
            <button
              type="button"
              className={`${styles.filterPill} ${costFilter === "all" ? styles.filterPillActive : ""}`}
              onClick={() => setCostFilter("all")}
            >
              全部
            </button>
            {([1, 2, 3, 4, 5] as const).map((cost) => (
              <button
                key={cost}
                type="button"
                className={`${styles.filterPill} ${costFilter === cost ? styles.filterPillActive : ""}`}
                style={
                  costFilter === cost
                    ? { borderColor: COST_COLORS[cost], color: "#f8fafc" }
                    : undefined
                }
                onClick={() => setCostFilter((prev) => (prev === cost ? "all" : cost))}
              >
                <span className={styles.colorDot} style={{ backgroundColor: COST_COLORS[cost] }} />
                <span>{cost}费</span>
              </button>
            ))}
          </div>

          <div className={styles.filterGroup}>
            <span className={styles.filterLabel}>专题：</span>
            {(
              [
                ["all", "全部"],
                ["friend", "群友棋子"],
                ["growth", "1费养成"],
                ["mihoyo", "米卫兵命座 (7)"],
                ["hidden", "特工隐藏 (2)"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`${styles.filterPill} ${specialFilter === key ? styles.filterPillActive : ""}`}
                onClick={() => setSpecialFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className={styles.unitsWorkspace}>
        <div className={styles.unitsTableWrap}>
          {sortedUnits.length === 0 ? (
            <div className={styles.inspectorBlock}>
              <span className={styles.inspectorBodyText}>
                没有符合当前筛选条件的棋子，请尝试清空搜索词或放宽筛选条件。
              </span>
            </div>
          ) : (
            <table className={styles.unitsTable} aria-label="棋子图鉴列表">
              <thead>
                <tr>
                  <th rowSpan={2}>形象</th>
                  <th rowSpan={2} aria-sort={getAriaSort("name")}>
                    <button
                      type="button"
                      className={`${styles.sortHeaderBtn} ${sortKey === "name" && sortDir !== "none" ? styles.sortHeaderBtnActive : ""}`}
                      onClick={() => handleToggleSort("name")}
                    >
                      <span>名称</span>
                      {renderSortArrow("name")}
                    </button>
                  </th>
                  <th rowSpan={2} aria-sort={getAriaSort("role")}>
                    <button
                      type="button"
                      className={`${styles.sortHeaderBtn} ${sortKey === "role" && sortDir !== "none" ? styles.sortHeaderBtnActive : ""}`}
                      onClick={() => handleToggleSort("role")}
                    >
                      <span>职业定位</span>
                      {renderSortArrow("role")}
                    </button>
                  </th>
                  <th rowSpan={2} aria-sort={getAriaSort("cost")}>
                    <button
                      type="button"
                      className={`${styles.sortHeaderBtn} ${sortKey === "cost" && sortDir !== "none" ? styles.sortHeaderBtnActive : ""}`}
                      onClick={() => handleToggleSort("cost")}
                    >
                      <span>费用</span>
                      {renderSortArrow("cost")}
                    </button>
                  </th>
                  <th rowSpan={2}>羁绊</th>
                  <th rowSpan={2}>技能</th>
                  <th
                    colSpan={UNIT_TABLE_STAT_COLUMNS.length}
                    className={styles.unitsGroupHeaderCell}
                  >
                    <div className={styles.unitsGroupHeaderInner}>
                      <span>基础属性</span>
                      <span
                        className={styles.starToggleGroup}
                        role="group"
                        aria-label="属性星级切换"
                      >
                        {([1, 2, 3] as const).map((star) => (
                          <button
                            key={star}
                            type="button"
                            className={`${styles.starToggleBtn} ${previewStar === star ? styles.starToggleBtnActive : ""}`}
                            aria-pressed={previewStar === star}
                            onClick={() => setPreviewStar(star)}
                          >
                            {star}★
                          </button>
                        ))}
                      </span>
                    </div>
                  </th>
                </tr>
                <tr>
                  {UNIT_TABLE_STAT_COLUMNS.map((col) => {
                    const headerBtn = (
                      <button
                        type="button"
                        className={`${styles.sortHeaderBtn} ${sortKey === col.key && sortDir !== "none" ? styles.sortHeaderBtnActive : ""}`}
                        onClick={() => handleToggleSort(col.key)}
                      >
                        <span>{col.label}</span>
                        {renderSortArrow(col.key)}
                      </button>
                    );
                    return (
                      <th
                        key={col.key}
                        aria-sort={getAriaSort(col.key)}
                        className={styles.unitStatHeaderCell}
                      >
                        {col.headerTooltip ? (
                          <Tooltip title={col.headerTooltip}>{headerBtn}</Tooltip>
                        ) : (
                          headerBtn
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {sortedUnits.map((unit) => {
                  const isSelected = activeUnit?.id === unit.id;
                  const sprite = resolveUnitSpriteAsset({
                    unitId: unit.id,
                    role: unit.role,
                    isFriendUnit: unit.isFriendUnit,
                    spriteKey: unit.spriteKey,
                    avatarUrl: unit.avatarUrl,
                    strategy: friendDisplayStrategy,
                  });
                  const hasAnim = Boolean(
                    resolveUnitAnimAsset({
                      unitId: unit.id,
                      role: unit.role,
                      isFriendUnit: unit.isFriendUnit,
                      spriteKey: unit.spriteKey,
                      avatarUrl: unit.avatarUrl,
                      strategy: friendDisplayStrategy,
                    }),
                  );
                  const roleMeta = ROLE_META[unit.role];
                  const roleIcon = resolveRoleIconAsset(unit.role);
                  const rowStats = computeUnitPreviewStats(unit, previewStar, 0);
                  const selectRow = () => {
                    setSelectedUnitId(unit.id);
                    if (!isMihoyoUnit(unit.id)) setPreviewConstellation(0);
                  };
                  return (
                    <tr
                      key={unit.id}
                      className={`${styles.unitRow} ${isSelected ? styles.unitRowSelected : ""}`}
                      aria-selected={isSelected}
                      onClick={selectRow}
                    >
                      <td>
                        <PixelAssetIcon
                          url={sprite.url}
                          alt={unit.name}
                          size={40}
                          isUnitSprite
                          fallbackLabel={unit.name.slice(0, 1)}
                          accentColor={COST_COLORS[unit.cost]}
                        />
                      </td>
                      <td className={styles.unitRowNameCell}>
                        <button
                          type="button"
                          className={styles.unitRowNameBtn}
                          aria-pressed={isSelected}
                          onClick={(e) => {
                            e.stopPropagation();
                            selectRow();
                          }}
                        >
                          {unit.name}
                        </button>
                        {(unit.isFriendUnit ||
                          unit.growthKind ||
                          unit.shopRequiresTrait ||
                          hasAnim) && (
                          <div className={styles.unitRowTags}>
                            {unit.isFriendUnit && (
                              <Tag
                                color="cyan"
                                style={{ margin: 0, fontSize: 11, lineHeight: "15px" }}
                              >
                                群友
                              </Tag>
                            )}
                            {unit.growthKind && (
                              <Tag
                                color="green"
                                style={{ margin: 0, fontSize: 11, lineHeight: "15px" }}
                              >
                                养成
                              </Tag>
                            )}
                            {unit.shopRequiresTrait && (
                              <Tag
                                color="orange"
                                style={{ margin: 0, fontSize: 11, lineHeight: "15px" }}
                              >
                                隐藏
                              </Tag>
                            )}
                            {hasAnim && (
                              <Tag
                                color="geekblue"
                                style={{ margin: 0, fontSize: 11, lineHeight: "15px" }}
                              >
                                实装动作
                              </Tag>
                            )}
                          </div>
                        )}
                      </td>
                      <td>
                        <span
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 5,
                            whiteSpace: "nowrap",
                          }}
                        >
                          <PixelAssetIcon url={roleIcon.url} alt={roleMeta.label} size={18} />
                          <span>{roleMeta.label}</span>
                        </span>
                      </td>
                      <td style={{ whiteSpace: "nowrap" }}>
                        <span style={{ color: COST_COLORS[unit.cost], fontWeight: 700 }}>
                          {unit.cost} 金
                        </span>
                      </td>
                      <td>
                        <div className={styles.unitCardTraits}>
                          {unit.factions.map((fid) => {
                            const tr = TRAIT_MAP[fid];
                            return (
                              <span key={fid} className={styles.miniTraitBadge}>
                                <TraitMark id={fid} size={16} />
                                <span>{tr?.name ?? fid}</span>
                              </span>
                            );
                          })}
                        </div>
                      </td>
                      <td>
                        <Tooltip
                          zIndex={980}
                          title={
                            <div style={{ maxWidth: 320 }}>
                              <div style={{ fontWeight: 700, marginBottom: 4 }}>
                                {unit.skill.name}
                              </div>
                              <SkillDescription skill={unit.skill} activeStar={previewStar} />
                            </div>
                          }
                        >
                          <button
                            type="button"
                            className={styles.skillHoverTarget}
                            aria-label={`${unit.name} 技能：${unit.skill.name}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              selectRow();
                            }}
                          >
                            <Glyph id={unit.skill.kind} size={15} />
                            <span>{unit.skill.name}</span>
                          </button>
                        </Tooltip>
                      </td>
                      <td className={styles.unitStatCell}>{rowStats.maxHp}</td>
                      <td
                        className={styles.unitStatCell}
                        title={`初始法力值 ${rowStats.startMana} / 最大法力值 ${rowStats.maxMana}`}
                      >
                        {rowStats.startMana}
                        <span className={styles.unitStatManaMax}>/{rowStats.maxMana}</span>
                      </td>
                      <td className={styles.unitStatCell}>{rowStats.ad}</td>
                      <td className={styles.unitStatCell}>{rowStats.ap}</td>
                      <td className={styles.unitStatCell}>{rowStats.armor}</td>
                      <td className={styles.unitStatCell}>{rowStats.mr}</td>
                      <td className={styles.unitStatCell}>
                        {statValue("attackSpeed", rowStats.attackSpeed)}
                      </td>
                      <td className={styles.unitStatCell}>
                        {Number(rowStats.range.toFixed(2))} 格
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {activeUnit && previewStats && (
          <aside className={styles.unitInspector} aria-label="棋子详情档案">
            {(() => {
              const sprite = resolveUnitSpriteAsset({
                unitId: activeUnit.id,
                role: activeUnit.role,
                isFriendUnit: activeUnit.isFriendUnit,
                spriteKey: activeUnit.spriteKey,
                avatarUrl: activeUnit.avatarUrl,
                strategy: friendDisplayStrategy,
              });
              const unitAnim = resolveUnitAnimAsset({
                unitId: activeUnit.id,
                role: activeUnit.role,
                isFriendUnit: activeUnit.isFriendUnit,
                spriteKey: activeUnit.spriteKey,
                avatarUrl: activeUnit.avatarUrl,
                strategy: friendDisplayStrategy,
              });
              const roleMeta = ROLE_META[activeUnit.role];
              const roleIcon = resolveRoleIconAsset(activeUnit.role);
              const isMihoyo = isMihoyoUnit(activeUnit.id);
              const displayName =
                isMihoyo && effectiveConstellation > 0
                  ? `${activeUnit.name}+${effectiveConstellation}`
                  : activeUnit.name;

              return (
                <>
                  <div className={styles.inspectorHero}>
                    <div
                      className={styles.inspectorHeroSprite}
                      style={{ borderColor: COST_COLORS[activeUnit.cost] }}
                    >
                      <PixelAssetIcon
                        url={sprite.url}
                        alt={displayName}
                        size={106}
                        isUnitSprite
                        fallbackLabel={activeUnit.name.slice(0, 1)}
                        accentColor={COST_COLORS[activeUnit.cost]}
                      />
                    </div>
                    <div className={styles.inspectorHeroMeta}>
                      <div className={styles.inspectorName}>{displayName}</div>
                      <div className={styles.unitCardSubRow}>
                        <Tag color={COST_COLORS[activeUnit.cost]} style={{ margin: 0 }}>
                          {activeUnit.cost} 费
                        </Tag>
                        <Tag style={{ margin: 0 }}>
                          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
                            <PixelAssetIcon url={roleIcon.url} alt={roleMeta.label} size={18} />
                            <span>{roleMeta.label}</span>
                          </span>
                        </Tag>
                        {activeUnit.isFriendUnit && (
                          <Tag color="cyan" style={{ margin: 0 }}>
                            群友棋子
                          </Tag>
                        )}
                      </div>
                      <span className={styles.statName}>
                        <Glyph id="pool" /> 个人牌库：{POOL_COPIES_BY_COST[activeUnit.cost]} 张 ·
                        卖出 {unitSellPrice(activeUnit.cost, previewStar)} 金
                        {activeUnit.shopRequiresTrait ? " · 需 2 特工于装备商店首格解锁" : ""}
                      </span>
                    </div>
                  </div>

                  {unitAnim && (
                    <UnitAnimPreview
                      key={activeUnit.id}
                      unitName={activeUnit.name}
                      skillName={activeUnit.skill.name}
                      skillKind={activeUnit.skill.kind}
                      anim={unitAnim}
                    />
                  )}

                  <div className={styles.inspectorControls}>
                    <div className={styles.controlLine}>
                      <span>星级倍率预览：</span>
                      <Segmented
                        size="small"
                        value={previewStar}
                        onChange={(v) => setPreviewStar(v as UnitStar)}
                        options={[
                          { label: "1★ (1.0×)", value: 1 },
                          { label: "2★ (1.8×)", value: 2 },
                          { label: "3★ (3.2×)", value: 3 },
                        ]}
                      />
                    </div>
                    {isMihoyo && (
                      <div className={styles.controlLine}>
                        <span>命座加成：</span>
                        <Select
                          size="small"
                          value={effectiveConstellation}
                          onChange={setPreviewConstellation}
                          style={{ width: 146 }}
                          options={[
                            { label: "0 命（未合并）", value: 0 },
                            ...CONSTELLATION_TIER_LABELS.map((desc, idx) => ({
                              label: desc,
                              value: idx + 1,
                            })),
                          ]}
                        />
                      </div>
                    )}
                  </div>

                  {isMihoyo && (
                    <div className={styles.noteBanner}>
                      米卫兵双成长机制：基础属性约为同费棋子的 87%，通过抽卡/合并升至 +6
                      命并搭配专武爆发。
                      {effectiveConstellation >= 6
                        ? " 当前已开启 +6 命（胜场 +60% 经济收益）。"
                        : ""}
                    </div>
                  )}

                  {activeUnit.id === "shd_hunter" && (
                    <div className={styles.noteBanner}>
                      特工隐藏高费辅助棋子（治疗无人机）：激活 2 特工且玩家 ≥ 6 级后仅可在装备商店第
                      1 格刷出，技能释放纳米修复蜂巢为全队同时提供治疗与等额
                      <RichStatText text="护盾值" />。
                    </div>
                  )}

                  {activeUnit.growthKind && (
                    <div className={styles.inspectorBlock}>
                      <div className={styles.inspectorBlockTitle}>
                        <span style={{ color: "#4ade80" }}>
                          {GROWTH_KIND_META[activeUnit.growthKind].label}
                        </span>
                      </div>
                      <span className={styles.inspectorBodyText}>
                        <RichStatText text={GROWTH_KIND_META[activeUnit.growthKind].detail} />
                      </span>
                    </div>
                  )}

                  <div className={styles.statGrid}>
                    {displayStats &&
                      (Object.keys(statInfo) as StatId[]).map(
                        (id) =>
                          id in displayStats && (
                            <Stat
                              key={id}
                              id={id}
                              value={displayStats[id as keyof typeof displayStats]}
                            />
                          ),
                      )}
                  </div>
                  <div className={styles.inspectorBlock}>
                    <div className={styles.inspectorBlockTitle}>
                      <span>
                        <Glyph id={activeUnit.skill.kind} /> 主动技能：{activeUnit.skill.name}
                      </span>
                      {(() => {
                        const resolvedSkill = resolveSkillSpecForStar(
                          activeUnit.skill,
                          previewStar,
                        );
                        return (
                          resolvedSkill.ratio !== undefined && (
                            <Tag color="geekblue" style={{ margin: 0 }}>
                              倍率 {Math.round(resolvedSkill.ratio * 100)}%
                            </Tag>
                          )
                        );
                      })()}
                    </div>
                    <span className={styles.inspectorBodyText}>
                      <SkillDescription skill={activeUnit.skill} activeStar={previewStar} />
                    </span>
                    <span className={styles.statName}>
                      <Glyph id={isMagicAttacker ? "magic" : "physical"} /> 普攻类型：
                      <RichStatText
                        text={
                          isMagicAttacker
                            ? "魔法伤害（0.35 攻击力 + 0.85 法术强度）"
                            : "物理伤害（1.0 攻击力）"
                        }
                      />
                      {roleMeta.manaOnHit ? (
                        <>
                          {" · 前排职业拥有"}
                          <RichStatText text="受击回蓝" />
                        </>
                      ) : (
                        ""
                      )}
                    </span>
                  </div>

                  <div className={styles.inspectorBlock}>
                    <div className={styles.inspectorBlockTitle}>
                      <span>所属羁绊（点击跳转详情）</span>
                    </div>
                    <div className={styles.memberStrip}>
                      {activeUnit.factions.map((fid) => {
                        const tr = TRAIT_MAP[fid];
                        const icon = resolveTraitIconAsset(fid);
                        return (
                          <Tooltip key={fid} title={`点击在羁绊图鉴查看【${tr?.name ?? fid}】`}>
                            <button
                              type="button"
                              className={styles.clickableChipBtn}
                              style={{ borderColor: tr?.color ?? undefined }}
                              onClick={() => onNavigateToTrait(fid)}
                            >
                              <PixelAssetIcon
                                url={icon.url}
                                secondaryUrl={icon.secondaryUrl}
                                alt={tr?.name ?? fid}
                                size={16}
                                accentColor={tr?.color}
                              />
                              <span>{tr?.name ?? fid}</span>
                              <ArrowRightOutlined style={{ fontSize: 12, color: "#94a3b8" }} />
                            </button>
                          </Tooltip>
                        );
                      })}
                    </div>
                  </div>

                  {activeSignature && (
                    <div className={styles.inspectorBlock}>
                      <div className={styles.inspectorBlockTitle}>
                        <span style={{ color: "#f9a8d4" }}>专属武器（仅本人可穿戴）</span>
                        <Tag color="magenta" style={{ margin: 0 }}>
                          {activeSignature.cost} 金池
                        </Tag>
                      </div>
                      {(() => {
                        const eqIcon = resolveEquipmentIconAsset(activeSignature.id);
                        return (
                          <button
                            type="button"
                            className={styles.clickableChipBtn}
                            style={{ justifyContent: "space-between", width: "100%" }}
                            onClick={() => onNavigateToEquipment(activeSignature.id)}
                          >
                            <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                              <PixelAssetIcon
                                url={eqIcon.url}
                                secondaryUrl={eqIcon.secondaryUrl}
                                badgeText={eqIcon.badgeText}
                                accentColor={eqIcon.accentColor}
                                alt={activeSignature.name}
                                size={38}
                              />
                              <span style={{ fontWeight: 700 }}>{activeSignature.name}</span>
                            </span>
                            <ArrowRightOutlined style={{ fontSize: 12, color: "#f9a8d4" }} />
                          </button>
                        );
                      })()}
                      <div className={styles.statChipWrap}>
                        <Modifiers stats={activeSignature.stats} />
                      </div>
                      <span className={styles.inspectorBodyText}>
                        <RichStatText text={activeSignature.description} />
                      </span>
                    </div>
                  )}
                </>
              );
            })()}
          </aside>
        )}
      </div>
    </div>
  );
}
