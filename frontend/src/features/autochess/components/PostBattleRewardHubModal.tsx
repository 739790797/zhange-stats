import { Button, Modal, Space, Tag, Typography } from "antd";
import { ArrowLeftOutlined, CheckCircleFilled, RightOutlined } from "@ant-design/icons";
import { Glyph, Modifiers } from "./BridgeIcons";
import { PixelAssetIcon } from "./PixelAssetIcon";
import { RichStatText } from "./RichStatText";
import { SkillDescription } from "./SkillDescription";
import { RARITY_META, getRogueItemDef, isBossOnlyTraitItem } from "../data/items";
import { COST_COLORS, ROLE_META, TRAIT_MAP } from "../data/traits";
import { getUnitDef } from "../data/units";
import {
  DEFAULT_FRIEND_DISPLAY_STRATEGY,
  resolveRogueItemIconAsset,
  resolveRoleIconAsset,
  resolveUnitSpriteAsset,
} from "../engine/assetLoader";
import { getMapNodeLabel } from "../engine/mapGenerator";
import { canChooseRecruit } from "../engine/runManager";
import type { FriendDisplayStrategy, RewardEntry, RewardHubState, RunState } from "../engine/types";
import s from "./Bridge.module.css";
import styles from "@/features/autochess/pages/AutochessPage.module.css";

const { Text } = Typography;

interface PostBattleRewardHubModalProps {
  open: boolean;
  run: RunState;
  rewardHub: RewardHubState | null;
  friendDisplayStrategy?: FriendDisplayStrategy;
  onClickEntry: (entryId: string) => void;
  onCloseEntry: () => void;
  onPickOption: (optionId: string, entryId?: string) => void;
  onSkipAll: () => void;
}

function entryGlyph(kind: RewardEntry["kind"]) {
  if (kind === "component_grant") return "craft" as const;
  if (kind === "gold_bundle") return "gold" as const;
  if (kind === "recruit_unit_choice") return "units" as const;
  return "reward" as const;
}

function entryStatusTag(entry: RewardEntry) {
  if (entry.claimed) {
    return (
      <Tag color="success" style={{ margin: 0 }}>
        <CheckCircleFilled /> 已领取
      </Tag>
    );
  }
  if (entry.kind === "rogue_item_choice" || entry.kind === "recruit_unit_choice") {
    return (
      <Tag color="processing" style={{ margin: 0 }}>
        三选一 <RightOutlined />
      </Tag>
    );
  }
  return (
    <Tag color="gold" style={{ margin: 0 }}>
      点击领取
    </Tag>
  );
}

export function PostBattleRewardHubModal({
  open,
  run,
  rewardHub,
  friendDisplayStrategy = DEFAULT_FRIEND_DISPLAY_STRATEGY,
  onClickEntry,
  onCloseEntry,
  onPickOption,
  onSkipAll,
}: PostBattleRewardHubModalProps) {
  if (!rewardHub) return null;

  const activeEntry = rewardHub.activeEntryId
    ? (rewardHub.entries.find((e) => e.id === rewardHub.activeEntryId && !e.claimed) ?? null)
    : null;

  const winnerBadge =
    rewardHub.battleWinner === "ally"
      ? { color: "success", label: rewardHub.nodeKind === "boss" ? "首领击破" : "战斗胜利" }
      : rewardHub.battleWinner === "draw"
        ? { color: "default", label: "平局补给" }
        : { color: "warning", label: "失利补给" };

  return (
    <Modal
      className={s.consoleModal}
      open={open}
      destroyOnClose
      closable={false}
      footer={null}
      width={activeEntry ? 860 : 520}
      title={
        <div className={styles.rewardHubHeaderRow}>
          <Space size={8} wrap>
            <Glyph id="reward" color="#ffc65c" size={20} />
            <span>
              {activeEntry
                ? activeEntry.title
                : `战后战利品 · Act ${rewardHub.act} 步 ${rewardHub.stepInMap}/10`}
            </span>
          </Space>
          <Space size={6}>
            <Tag color={winnerBadge.color} style={{ margin: 0 }}>
              {winnerBadge.label}
            </Tag>
            <Tag style={{ margin: 0 }}>{getMapNodeLabel(rewardHub.nodeKind, rewardHub.act)}</Tag>
          </Space>
        </div>
      }
    >
      {!activeEntry ? (
        <div className={styles.rewardHubShell} aria-label="战后奖励清单">
          <Text type="secondary" style={{ fontSize: 12, textAlign: "center" }}>
            点击条目领取奖励；也可以随时放弃未领取奖励直接前往下一步路线。
          </Text>

          <div className={styles.rewardHubStack}>
            {rewardHub.entries.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={styles.rewardHubEntryBtn}
                disabled={entry.claimed}
                data-claimed={entry.claimed}
                aria-label={`${entry.title} ${entry.claimed ? "已领取" : "待领取"}`}
                onClick={() => onClickEntry(entry.id)}
              >
                <span className={styles.rewardHubEntryIcon}>
                  <Glyph
                    id={entryGlyph(entry.kind)}
                    color={entry.claimed ? "#64748b" : "#ffc65c"}
                    size={22}
                  />
                </span>
                <span className={styles.rewardHubEntryBody}>
                  <strong>{entry.title}</strong>
                  <small>{entry.subtitle}</small>
                </span>
                <span className={styles.rewardHubEntryStatus}>{entryStatusTag(entry)}</span>
              </button>
            ))}
          </div>

          <div className={styles.rewardHubFooter}>
            <Button
              size="large"
              className={styles.rewardSkipBtn}
              aria-label="放弃"
              onClick={onSkipAll}
            >
              放弃
            </Button>
          </div>
        </div>
      ) : (
        <div className={styles.rewardHubPickerShell}>
          <div className={styles.rewardHubPickerMeta}>
            <Button size="small" icon={<ArrowLeftOutlined />} onClick={onCloseEntry}>
              返回清单
            </Button>
            <Text type="secondary" style={{ fontSize: 12 }}>
              {activeEntry.subtitle}
            </Text>
          </div>

          {activeEntry.kind === "rogue_item_choice" && (
            <div className={styles.rewardGrid}>
              {(activeEntry.optionItemIds ?? []).map((itemId) => {
                const def = getRogueItemDef(itemId);
                if (!def) return null;
                const itemIcon = resolveRogueItemIconAsset(itemId);
                const bossOnly = isBossOnlyTraitItem(def.id);
                return (
                  <button
                    type="button"
                    className={s.rewardCard}
                    key={itemId}
                    aria-label={`领取 ${def.name}`}
                    onClick={() => onPickOption(itemId, activeEntry.id)}
                    style={{ borderTop: `3px solid ${RARITY_META[def.rarity].color}` }}
                  >
                    <Space direction="vertical" size={6} style={{ width: "100%" }}>
                      <div className={styles.recruitCardHeader}>
                        <PixelAssetIcon
                          url={itemIcon.url}
                          secondaryUrl={itemIcon.secondaryUrl}
                          alt={def.name}
                          size={64}
                          accentColor={RARITY_META[def.rarity].color}
                        />
                        <Space direction="vertical" size={4} align="center">
                          <Space size={4} wrap style={{ justifyContent: "center" }}>
                            <Tag color={RARITY_META[def.rarity].color} style={{ margin: 0 }}>
                              {RARITY_META[def.rarity].label}
                            </Tag>
                            <Tag style={{ margin: 0 }}>
                              {def.trigger === "passive"
                                ? "常驻被动"
                                : def.trigger === "consumable"
                                  ? "主动消耗"
                                  : "获取即效"}
                            </Tag>
                            {bossOnly && (
                              <Tag color="gold" style={{ margin: 0 }}>
                                Boss 专属羁绊
                              </Tag>
                            )}
                          </Space>
                          <strong>{def.name}</strong>
                        </Space>
                      </div>
                      {def.teamStats && (
                        <div className={styles.rewardStatsWrap}>
                          <Modifiers stats={def.teamStats} />
                        </div>
                      )}
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        <RichStatText text={def.description} />
                      </Text>
                    </Space>
                  </button>
                );
              })}
            </div>
          )}

          {activeEntry.kind === "recruit_unit_choice" && (
            <div className={styles.rewardGrid}>
              {(activeEntry.optionUnitIds ?? []).map((unitId) => {
                const def = getUnitDef(unitId);
                if (!def) return null;
                const sprite = resolveUnitSpriteAsset({
                  unitId,
                  role: def.role,
                  isFriendUnit: def.isFriendUnit,
                  spriteKey: def.spriteKey,
                  avatarUrl: def.avatarUrl,
                  strategy: friendDisplayStrategy,
                });
                const roleIcon = resolveRoleIconAsset(def.role);
                const selectable = canChooseRecruit(run, unitId);
                return (
                  <button
                    type="button"
                    className={s.rewardCard}
                    key={unitId}
                    aria-label={`招募 ${def.name}`}
                    disabled={!selectable}
                    onClick={() => onPickOption(unitId, activeEntry.id)}
                    style={{ borderTop: `3px solid ${COST_COLORS[def.cost]}` }}
                  >
                    <Space direction="vertical" size={6} style={{ width: "100%" }}>
                      <div className={styles.recruitCardHeader}>
                        <PixelAssetIcon
                          url={sprite.url}
                          alt={def.name}
                          size={82}
                          isUnitSprite
                          fallbackLabel={def.name.slice(0, 1)}
                          accentColor={COST_COLORS[def.cost]}
                        />
                        <Space direction="vertical" size={2} align="center">
                          <Space size={4} wrap>
                            <Tag color={COST_COLORS[def.cost]} style={{ margin: 0 }}>
                              {def.cost}费
                            </Tag>
                            <Tag style={{ margin: 0 }}>
                              <span className={styles.inlineTagContent}>
                                <PixelAssetIcon
                                  url={roleIcon.url}
                                  alt={ROLE_META[def.role].label}
                                  size={14}
                                />
                                <span>{ROLE_META[def.role].label}</span>
                              </span>
                            </Tag>
                          </Space>
                          <strong>{def.name}</strong>
                        </Space>
                      </div>
                      <Space size={4} wrap>
                        {def.factions.map((fid) => (
                          <Tag
                            key={fid}
                            color={TRAIT_MAP[fid]?.color ?? "default"}
                            style={{ margin: 0 }}
                          >
                            {TRAIT_MAP[fid]?.name ?? fid}
                          </Tag>
                        ))}
                      </Space>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {def.skill.name}：<SkillDescription skill={def.skill} activeStar={1} />
                      </Text>
                      {!selectable && (
                        <Text type="danger" style={{ fontSize: 12 }}>
                          备战席已满或牌库已空，可返回清单或放弃
                        </Text>
                      )}
                    </Space>
                  </button>
                );
              })}
            </div>
          )}

          <div className={styles.rewardHubFooter}>
            <Button onClick={onCloseEntry}>返回清单</Button>
            <Button className={styles.rewardSkipBtn} aria-label="放弃" onClick={onSkipAll}>
              放弃
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}
