export type TeamSide = "ally" | "enemy";

export type UnitCost = 1 | 2 | 3 | 4 | 5;

export type UnitStar = 1 | 2 | 3;

export type MainFactionId =
  | "gongan"
  | "uesugi"
  | "agent"
  | "rhodes"
  | "wol"
  | "tarkov"
  | "free_market"
  | "mihoyo";

export type ClassTraitId =
  | "guardian"
  | "brawler"
  | "vanguard"
  | "sniper"
  | "gunner"
  | "arcanist"
  | "shadow"
  | "medic";

export type HighTraitId = "chief" | "nightowl" | "gacha" | "mecha";

export type TraitId = MainFactionId | ClassTraitId | HighTraitId;

/** Backwards-compatible alias used across engine/UI; covers all 20 traits. */
export type FactionId = TraitId;

export type TraitCategory = "faction" | "class" | "high";

export type RoleId = "tank" | "warrior" | "marksman" | "mage" | "assassin" | "support";

export type DamageType = "physical" | "magic" | "true";

export type ItemRarity = "common" | "rare" | "epic" | "legendary";

export type RogueItemTrigger = "passive" | "instant" | "consumable";

export type RoundNodeKind =
  | "pve_warmup"
  | "pvp"
  | "pve_elite"
  | "pve_mini_boss"
  | "pve_mid_boss"
  | "pve_final_boss"
  | "endless_pvp"
  | "endless_boss";

export type MapNodeKind =
  | "battle_warmup"
  | "battle_pvp"
  | "battle_elite"
  | "shop"
  | "campfire"
  | "boss";

export interface MapNode {
  id: string;
  act: number;
  depth: number;
  lane: number;
  kind: MapNodeKind;
  nextIds: string[];
  isShortcutToBoss?: boolean;
}

export interface ActMapState {
  act: number;
  maxDepth: number;
  nodes: MapNode[];
  currentNodeId: string;
  visitedNodeIds: string[];
  pursuerDepth: number;
  pursuerIntercept?: boolean;
}

export interface ShopNodeOffer {
  slot: number;
  itemId: string | null;
  cost: number;
  rarity: ItemRarity;
  purchased: boolean;
}

export type RewardEntryKind =
  | "rogue_item_choice"
  | "recruit_unit_choice"
  | "gold_bundle"
  | "component_grant";

export interface RewardEntry {
  id: string;
  kind: RewardEntryKind;
  title: string;
  subtitle: string;
  claimed: boolean;
  rarityLabel?: string;
  optionItemIds?: string[];
  optionUnitIds?: string[];
  goldAmount?: number;
  componentCount?: number;
}

export interface RewardHubState {
  act: number;
  stepInMap: number;
  totalSteps: number;
  nodeKind: MapNodeKind;
  battleWinner: BattleResult["winner"];
  entries: RewardEntry[];
  activeEntryId: string | null;
}

export interface CampfireNodeState {
  mode: "hub" | "explore_pick" | "recruit_pick" | "done";
  healAmount: number;
  resolvedAction?: "rest" | "explore" | "recruit";
  optionItemIds?: string[];
  optionUnitIds?: string[];
}

export type GrowthUnitKind =
  | "hp_per_round"
  | "ad_per_kill"
  | "gold_every_2_rounds"
  | "ad_per_round";

export type UnitSkillKind =
  | "attack_mode"
  | "fortify_shield"
  | "cleave_strike"
  | "snipe_shot"
  | "rapid_volley"
  | "arcane_blast"
  | "shadow_strike"
  | "blink_strike"
  | "ally_heal"
  | "team_barrier"
  | "team_heal_barrier";

export interface UnitSkillSpec {
  kind: UnitSkillKind;
  name: string;
  /** Concise player-facing description (<= 2 sentences for >= 60% of roster). */
  summary: string;
  /** Optional template using `{{ratioPct}}`, `{{flat}}`, `{{duration}}` tokens for multi-star inline display. */
  summaryTemplate?: string;
  /** Primary scaling ratio (1-star baseline; resolved per star via `ratioByStar` when present). */
  ratio?: number;
  /** 1★ / 2★ / 3★ scaling ratios. */
  ratioByStar?: readonly [number, number, number];
  /** Flat bonus or duration in seconds. */
  flat?: number;
  /** 1★ / 2★ / 3★ flat bonuses. */
  flatByStar?: readonly [number, number, number];
  durationSec?: number;
  /** 1★ / 2★ / 3★ durations in seconds. */
  durationByStar?: readonly [number, number, number];
  radius?: number;
}

export interface BaseUnitStats {
  maxHp: number;
  ad: number;
  ap: number;
  attackSpeed: number;
  critChance: number; // 0..1
  critDamage: number; // default 2.0 (200%)
  armor: number;
  mr: number;
  armorPenFlat: number;
  armorPenPct: number; // 0..1
  magicPenFlat: number;
  magicPenPct: number; // 0..1
  tenacity: number; // 0..1
  healShieldPower: number; // e.g. 0.1 = +10%
  lifesteal: number; // 0..1 basic attack lifesteal
  omnivamp: number; // 0..1 all non-thorns damage omnivamp
  range: number; // grid cell units (12 x 5 board)
  moveSpeed: number; // cells per second
  maxMana: number;
  startMana: number;
  manaPerAttack: number;
  manaOnHit: number;
}

export type FriendDisplayStrategy = "pixel_hero" | "pixel_mannequin" | "avatar";

export type AutochessVfxId =
  | "vfx_slash_red"
  | "vfx_atk_slash"
  | "vfx_proj_bullet"
  | "vfx_proj_arcane"
  | "vfx_crit_burst"
  | "vfx_fortify_shield"
  | "vfx_snipe_shot"
  | "vfx_arcane_blast"
  | "vfx_shadow_strike"
  | "vfx_ally_heal"
  | "vfx_team_barrier"
  | "vfx_cc_gongan_prison"
  | "vfx_cc_agent_foam"
  | "vfx_status_burn"
  | "vfx_status_agent_scan"
  | "vfx_tarkov_insurance"
  | "vfx_unit_death"
  | "vfx_mecha_summon"
  | "vfx_wol_limitbreak";

export type AutochessSfxKey =
  | "atk_slash"
  | "atk_shot"
  | "atk_arcane"
  | "crit_hit"
  | "skill_cast"
  | "shield_up"
  | "heal"
  | "cc_prison"
  | "cc_foam"
  | "cc_stun"
  | "cc_slow"
  | "cc_silence"
  | "cc_knockup"
  | "agent_scan"
  | "tarkov_insurance"
  | "mecha_summon"
  | "wol_limitbreak"
  | "unit_death"
  | "unit_star_up"
  | "unit_merge_constellation"
  | "equip_combine"
  | "gacha_gold"
  | "market_liquidation"
  | "battle_start"
  | "battle_frenzy"
  | "battle_victory"
  | "battle_defeat";

export interface CombatVfxEvent {
  id: number;
  tick: number;
  vfxId: AutochessVfxId;
  sfxKey?: AutochessSfxKey;
  sourceUid?: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  radius?: number;
  scale?: number;
  durationSec: number;
  elapsedSec: number;
  color?: string;
  followUnitUid?: string;
}

export interface UnitDefinition {
  id: string;
  name: string;
  cost: UnitCost;
  /** Primary display faction (first entry in factions). */
  faction: TraitId;
  /** All traits (main faction, class, high/special) this unit belongs to. */
  factions: readonly TraitId[];
  role: RoleId;
  /** Optional custom sprite key overriding id-based asset resolution (e.g. PVE bosses). */
  spriteKey?: string;
  /** Optional custom texture path; undefined triggers geometry + centered text fallback. */
  avatarUrl?: string;
  skillId: string;
  skill: UnitSkillSpec;
  /** If set, this unit only appears in the shop when the specified trait is active. */
  shopRequiresTrait?: TraitId;
  /** If set, this 1-cost unit permanently grows across rounds/kills. */
  growthKind?: GrowthUnitKind;
  /** Exclusive signature weapon ID for Mihoyo units (1-to-1 binding). */
  signatureWeaponId?: string;
  /** True for friend units (3..5 cost). */
  isFriendUnit?: boolean;
  stats: BaseUnitStats;
}

export interface EnemyTemplateUnit {
  id: string;
  name: string;
  role: RoleId;
  cost: UnitCost;
  star: UnitStar;
  faction?: TraitId;
  spriteKey?: string;
  col: number; // 1..5 in enemy local coords (Col 5 closest to center)
  row: number; // 1..5
  equipmentIds?: string[];
  stats: BaseUnitStats;
}

export interface PveWaveDefinition {
  id: string;
  stage: number;
  round: number;
  kind: RoundNodeKind;
  title: string;
  bonusGold: number;
  units: EnemyTemplateUnit[];
}

export interface StatModifier {
  maxHp?: number;
  maxHpPct?: number;
  ad?: number;
  adPct?: number;
  ap?: number;
  apPct?: number;
  attackSpeedPct?: number;
  critChance?: number;
  critDamage?: number;
  armor?: number;
  armorPct?: number;
  mr?: number;
  mrPct?: number;
  armorPenFlat?: number;
  armorPenPct?: number;
  magicPenFlat?: number;
  magicPenPct?: number;
  tenacity?: number;
  healShieldPower?: number;
  lifesteal?: number;
  omnivamp?: number;
  range?: number;
  moveSpeedPct?: number;
  damageDealtPct?: number;
  damageTakenPct?: number;
  startMana?: number;
}

/** Periodic/on-hit/on-combat-start hooks handled cleanly by engine. */
export type EquipmentEffectSpec =
  | { kind: "thorns"; damage: number; critDmgReductionPct?: number }
  | { kind: "start_shield"; shieldPctMaxHp: number; durationSec: number; postShieldAp?: number }
  | { kind: "heal_on_attack"; flatHeal: number }
  | { kind: "bonus_true_hit"; damage: number }
  | { kind: "spell_amp_on_cast"; apGain: number }
  | {
      kind: "burn_on_hit";
      dps?: number;
      pctMaxHpPerSec?: number;
      woundPct?: number;
      durationSec: number;
    }
  | { kind: "high_hp_dmg_amp"; thresholdPct: number; dmgAmp: number }
  | {
      kind: "threshold_shield";
      hpThresholdPct: number;
      shieldPctMaxHp: number;
      shieldDurationSec: number;
      armor?: number;
      mr?: number;
      adPct?: number;
      lifesteal?: number;
      bonusMana?: number;
      untargetableSec?: number;
      cleanse?: boolean;
    }
  | { kind: "mana_on_attack"; extraMana: number }
  | { kind: "mana_refund_on_cast"; mana: number }
  | { kind: "stacking_as_on_attack"; asPct: number; maxStacks?: number }
  | {
      kind: "stacking_ad_on_attack";
      adPct: number;
      apPerStack?: number;
      maxStacks: number;
      maxStackAsPct?: number;
      maxStackArmor?: number;
      maxStackMr?: number;
    }
  | {
      kind: "sunder_on_hit";
      damageType: "physical" | "magic";
      shredPct: number;
      durationSec: number;
    }
  | { kind: "on_cast_as"; asPct: number; durationSec: number }
  | { kind: "spell_crit"; critDmgIfAlreadyCrit?: number }
  | { kind: "periodic_ap"; intervalSec: number; apGain: number }
  | {
      kind: "aura_shred";
      radius: number;
      armorShredPct?: number;
      magicShredPct?: number;
      armor?: number;
      mr?: number;
      bonusDurationSec?: number;
    }
  | { kind: "armor_mr_per_attacker"; resistPerTarget: number }
  | { kind: "regen_pct_max_hp"; pctPerInterval: number; intervalSec: number }
  | {
      kind: "healthy_dmg_reduction";
      hpThresholdPct: number;
      baseReductionPct: number;
      healthyReductionPct: number;
    }
  | { kind: "adaptive_helm" }
  | { kind: "hand_of_justice" }
  | {
      kind: "cc_immune";
      durationSec: number;
      periodicAsIntervalSec?: number;
      periodicAsPct?: number;
    }
  | { kind: "amp_on_crit"; dmgPct: number; durationSec: number; maxStacks: number }
  | { kind: "thiefs_gloves" };

export interface UnitPermanentBuffs {
  adPct?: number;
  apPct?: number;
  maxHpPct?: number;
  critChance?: number;
  critDamage?: number;
  armorPenPct?: number;
  magicPenPct?: number;
  ironDiscipline?: number;
}

export interface EquipmentDefinition {
  id: string;
  name: string;
  kind: "component" | "completed" | "emblem" | "crown" | "special" | "signature";
  cost: number;
  description: string;
  iconUrl?: string;
  recipe?: readonly [string, string];
  stats: StatModifier;
  grantsFaction?: TraitId;
  bonusPopulation?: number;
  occupiesAllSlots?: boolean;
  /** If set, this equipment can appear in the shop when the specified trait is active. */
  shopRequiresTrait?: TraitId;
  /** If set, this signature weapon can ONLY be equipped on the specified Mihoyo unit. */
  exclusiveUnitId?: string;
  /** Periodic/on-hit/on-combat-start hooks handled cleanly by engine. */
  effect?: EquipmentEffectSpec;
  effects?: readonly EquipmentEffectSpec[];
}

export type RogueCombatEffectSpec =
  | { kind: "start_shield"; shieldPctMaxHp: number; durationSec: number; postShieldAp?: number }
  | { kind: "high_hp_dmg_amp"; thresholdPct: number; dmgAmp: number }
  | { kind: "will_o_wisp"; radius: number; pctMaxHp: number }
  | { kind: "piggy_bank"; dmgPer10Gold: number; maxDmgPct: number }
  | { kind: "rookie_camp"; maxCostExclusive: number; maxHpBonus: number };

export interface RogueItemDefinition {
  id: string;
  name: string;
  rarity: ItemRarity;
  trigger: RogueItemTrigger;
  unique?: boolean;
  cost: number;
  description: string;
  iconUrl?: string;
  /** Permanent +1 trait point relic (no equipment slot needed). */
  grantsTraitPoint?: TraitId;
  /** Passive/run modifier effects. */
  runEffect?: {
    maxHpDelta?: number;
    healHp?: number;
    goldGrant?: number;
    xpGrant?: number;
    populationCapDelta?: number;
    interestCapDelta?: number;
    lossDamageReduction?: number;
    roundBonusGold?: number;
    winBonusGold?: number;
    freeRefreshPerRound?: number;
    shopDiscount?: number;
    shopRefreshDiscount?: number;
    xpBuyBonus?: number;
    lethalRevivePct?: number;
    preventFreeMarketDropOnce?: boolean;
    mihoyoVirtualConstellation?: number;
    grantRandomComponent?: number;
    grantEquipmentId?: string;
    /** Triggers a 3-choice targeted faction recruit modal on acquire. */
    openTargetedRecruitFaction?: MainFactionId | "any";
    /** Multiplies 1-cost growth unit gains by +100%. */
    growthCatalystBonus?: number;
  };
  /** Team-wide combat stat modifier (passive items). */
  teamStats?: StatModifier;
  /** Dynamic passive combat hook. */
  combatEffect?: RogueCombatEffectSpec;
  /** Consumable single-use effect. */
  consumableEffect?:
    | { kind: "grant_gold"; amount: number; perTurnBonus?: number }
    | { kind: "heal_player"; amount: number }
    | { kind: "grant_xp"; amount: number }
    | { kind: "grant_random_component"; count: number }
    | { kind: "next_battle_buff"; stats: StatModifier }
    | { kind: "targeted_recruit"; faction: MainFactionId | "any" }
    | { kind: "apply_unit_buff"; buffs: UnitPermanentBuffs; allowBench?: boolean }
    | { kind: "duplicate_unit" }
    | { kind: "open_forge" };
}

export interface TraitTier {
  count: number;
  summary: string;
}

export interface TraitDefinition {
  id: TraitId;
  name: string;
  category: TraitCategory;
  color: string;
  description: string;
  tiers: readonly TraitTier[];
}

export interface BoardUnitInstance {
  uid: string;
  unitId: string;
  star: UnitStar;
  /** 1..5 in local team coordinates (Col 5 is frontline closest to neutral buffer). */
  col: number;
  /** 1..5 top to bottom. */
  row: number;
  equipmentIds: string[];
  /** Mihoyo constellation level 0..6 (displayed as +1..+6 when > 0). */
  constellation?: number;
  /** Permanent stacks accumulated by 1-cost growth units. */
  growthStacks?: number;
  /** Permanent per-unit buff stacks applied by consumables (inherited across merges). */
  buffs?: UnitPermanentBuffs;
  /** Number of 1★ copies inside this unit created outside the finite card pool (e.g. 高级调度函). */
  nonPoolCopies?: number;
  /** Non-roster enemies (PVE mobs/bosses) can provide inline override stats/name/role. */
  spriteKey?: string;
  customName?: string;
  customRole?: RoleId;
  customFaction?: TraitId;
  customFactions?: readonly TraitId[];
  customCost?: UnitCost;
  customStats?: BaseUnitStats;
}

export interface BenchUnitInstance {
  uid: string;
  unitId: string;
  star: UnitStar;
  equipmentIds: string[];
  constellation?: number;
  growthStacks?: number;
  buffs?: UnitPermanentBuffs;
  nonPoolCopies?: number;
}

export interface ShopUnitOffer {
  slot: number;
  unitId: string | null;
  cost: number;
  purchased: boolean;
}

export interface ShopEquipmentOffer {
  slot: number;
  offerKind?: "equipment" | "unit";
  equipmentId: string | null;
  unitId?: string | null;
  cost: number;
  purchased: boolean;
}

export interface ShopItemOffer {
  slot: number;
  itemId: string | null;
  cost: number;
  purchased: boolean;
}

export interface ThreeColumnShop {
  units: ShopUnitOffer[];
  equipment: ShopEquipmentOffer[];
  /** Optional legacy V4 compatibility field; V5 runs do not roll/display bottom shop items. */
  items?: ShopItemOffer[];
  locked: boolean;
  /** Independent lock for the 6-slot equipment shop; legacy saves backfill from `locked`. */
  equipmentLocked: boolean;
}

export interface OwnedRogueItem {
  uid: string;
  itemId: string;
  consumed?: boolean;
  shattered?: boolean;
  turnsHeld?: number;
}

export interface DynamicRunRules {
  maxHp: number;
  maxPopulationBase: number;
  bonusPopulation: number;
  interestCap: number;
  interestStep: number;
  lossDamageFlatReduction: number;
  roundBonusGold: number;
  freeRefreshPerRound: number;
  shopRefreshCost: number;
  xpBuyCost: number;
  xpBuyAmount: number;
  growthCatalystLevel?: number;
}

export interface MilestoneChoiceModal {
  round: number;
  rarityLabel: string;
  optionItemIds: string[];
}

export interface TargetedRecruitModal {
  sourceUid?: string;
  factionLabel: string;
  optionUnitIds: string[];
}

export interface PendingForgeModal {
  sourceUid: string;
  optionEquipmentIds: string[];
}

export type StockId =
  | "stock_hp"
  | "stock_resist"
  | "stock_ad"
  | "stock_ap"
  | "stock_as"
  | "stock_pen";

export type StockPositionSide = "long" | "short";
export type StockLeverage = 1 | 2 | 3;

export interface StockDefinition {
  id: StockId;
  code: string;
  name: string;
  statLabel: string;
  tierLabel: "蓝筹稳健" | "主力波段" | "高波妖股";
  initialPrice: number;
  minPrice: number;
  maxPrice: number;
  /** Minimum single-round move percentage (e.g. 0.05 = 5%). */
  minChangePct: number;
  /** Maximum single-round move percentage (e.g. 0.16 = 16%). */
  maxChangePct: number;
  /** Stat gained per 1g effective notional value (shares * currentPrice). */
  statPerGoldLabel: string;
}

export interface StockMarketQuote {
  stockId: StockId;
  price: number;
  lastPrice: number;
  lastChangePct: number;
}

export interface StockPosition {
  uid: string;
  stockId: StockId;
  side: StockPositionSide;
  leverage: StockLeverage;
  /** Gold collateral locked in the independent brokerage account. */
  margin: number;
  entryPrice: number;
  /** Nominal shares = (margin * leverage) / entryPrice. */
  shares: number;
  openedRound: number;
}

export interface FreeMarketState {
  quotes: Record<StockId, StockMarketQuote>;
  positions: StockPosition[];
  realizedPnl: number;
  liquidatedCount: number;
  lastSettlementSummary: string | null;
}

export interface MihoyoGachaState {
  /** Gold accumulated toward next guaranteed character constellation hit. */
  unitGoldSpent: number;
  /** Gold accumulated toward next guaranteed signature weapon hit. */
  weaponGoldSpent: number;
  totalUnitPulls: number;
  totalWeaponPulls: number;
  lastPullSummary: string | null;
}

export interface BattleUnitTelemetry {
  uid: string;
  unitId: string;
  name: string;
  side: TeamSide;
  star: UnitStar;
  cost: UnitCost;
  role: RoleId;
  faction: TraitId | null;
  constellation?: number;
  alive: boolean;
  hp: number;
  maxHp: number;
  damageDealt: number;
  damageTaken: number;
  kills: number;
}

export interface BattleResult {
  seed: number;
  winner: TeamSide | "draw";
  durationTicks: number;
  durationSec: number;
  enteredFrenzy: boolean;
  allySurvivors: number;
  allySurvivorStars: number;
  enemySurvivors: number;
  enemySurvivorStars: number;
  allyDamageTotal: number;
  enemyDamageTotal: number;
  /** Tarkov loot crates dropped by ally side during this battle. */
  allyTarkovLoot?: number;
  /** Highest Xiao stack count reached by ally Mihoyo 「版本答案」. */
  allyMihoyoXiaoStacks?: number;
  allyVersionAnswerUid?: string | null;
  telemetry: BattleUnitTelemetry[];
  highlights: string[];
}

export interface CombatContext {
  freeMarketMod: StatModifier;
  extraBuffs: StatModifier[];
  versionAnswerUid: string | null;
  gold?: number;
}

export interface OpponentSnapshotPayload {
  /** Absent only on legacy mirrors or a template without a real account. */
  combatContext?: CombatContext;
  source: "pvp" | "pve";
  snapshotId?: number | null;
  opponentName: string;
  opponentAvatarUrl?: string | null;
  roundNum: number;
  powerRating: number;
  board: BoardUnitInstance[];
  itemIds: string[];
}

export interface RunState {
  version: number;
  runId: string | null;
  seed: number;
  rngState: number;
  status: "active" | "cleared_choice" | "finished";
  phase:
    | "prep"
    | "battle"
    | "reward"
    | "map_choice"
    | "shop_node"
    | "campfire"
    | "endless_choice"
    | "game_over";
  round: number; // global progression step (totalSteps: 1..30+ in V5, 1..20+ in V4)
  stage: number; // current Act (1..3 main story, 4+ endless)
  act: number;
  stepInMap: number; // 1..10 within current Act map
  totalSteps: number; // global step counter matching `round`
  battlesFought: number; // 1-based combat ordinal used for PVP matchmaking
  cleared: boolean;
  isEndless: boolean;
  hp: number;
  gold: number;
  level: number;
  xp: number;
  winStreak: number;
  lossStreak: number;
  freeRefreshesLeft: number;
  rules: DynamicRunRules;
  pool: Record<string, number>;
  board: BoardUnitInstance[];
  bench: BenchUnitInstance[];
  equipmentBag: string[];
  items: OwnedRogueItem[];
  nextBattleBuffs: StatModifier[];
  shop: ThreeColumnShop;
  currentMap: ActMapState;
  shopNodeOffers: ShopNodeOffer[];
  rewardHub: RewardHubState | null;
  campfireState: CampfireNodeState | null;
  pendingReward: MilestoneChoiceModal | null;
  /** Targeted faction recruit 3-choice modal triggered by roguelike recruit items. */
  pendingRecruit: TargetedRecruitModal | null;
  /** Blacksmith voucher forge selection modal. */
  pendingForge?: PendingForgeModal | null;
  /** Mihoyo dual-banner gacha pity & pull stats. */
  mihoyoGacha: MihoyoGachaState;
  /** Independent Free Market stock brokerage account & quotes. */
  freeMarket: FreeMarketState;
  /** Character constellation shards (unitIds) won from Mihoyo Character Banner; drag/click onto unit for +1. */
  mihoyoShardBag: string[];
  /** Board unit UID designated as Mihoyo (4) 「版本答案」. */
  mihoyoVersionAnswerUid: string | null;
  /** Frozen before shopping. Scouting controls visibility, not assignment. */
  roundLock: { opponent: OpponentSnapshotPayload; seed: number } | null;
  entryPower: number;
  pendingResults: { round_num: number; winner: BattleResult["winner"] }[];
  /** Last effective team modifiers, before consumables expire and quotes settle. */
  lastCombatContext?: CombatContext;
  lastBattle: BattleResult | null;
  lastOpponent: OpponentSnapshotPayload | null;
  totalWins: number;
  totalLosses: number;
  totalDraws: number;
}
