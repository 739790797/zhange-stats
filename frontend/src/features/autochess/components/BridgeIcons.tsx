import { Tooltip } from "antd";
import {
  AimOutlined,
  AlertOutlined,
  ApartmentOutlined,
  ApiOutlined,
  AppstoreOutlined,
  ArrowUpOutlined,
  BankOutlined,
  BarChartOutlined,
  BlockOutlined,
  BookOutlined,
  BulbOutlined,
  CodeSandboxOutlined,
  ControlOutlined,
  CrownOutlined,
  DeleteOutlined,
  DeploymentUnitOutlined,
  DisconnectOutlined,
  DollarCircleFilled,
  DoubleRightOutlined,
  ExperimentOutlined,
  EyeOutlined,
  FireFilled,
  FireOutlined,
  FlagOutlined,
  GiftOutlined,
  GoldOutlined,
  HeartFilled,
  HomeOutlined,
  HourglassOutlined,
  InsuranceOutlined,
  InteractionOutlined,
  LinkOutlined,
  LockOutlined,
  MedicineBoxOutlined,
  MinusCircleOutlined,
  PlayCircleFilled,
  PlusCircleOutlined,
  PlusSquareOutlined,
  RadarChartOutlined,
  ReadOutlined,
  ReloadOutlined,
  RetweetOutlined,
  RiseOutlined,
  RocketOutlined,
  SafetyCertificateOutlined,
  SafetyOutlined,
  SelectOutlined,
  SettingOutlined,
  ShoppingOutlined,
  SkinOutlined,
  StarFilled,
  StockOutlined,
  StopOutlined,
  SyncOutlined,
  TeamOutlined,
  ThunderboltFilled,
  ThunderboltOutlined,
  ToolOutlined,
  TrophyOutlined,
  UnlockOutlined,
  UserOutlined,
  UsergroupAddOutlined,
  WalletOutlined,
  WarningOutlined,
} from "@ant-design/icons";
import type { DamageType, RoundNodeKind, StockId, UnitSkillKind } from "../engine/types";
import {
  modifierEntries,
  statInfo,
  statValue,
  type DisplayModifiers,
  type StatId,
} from "../model/statInfo";
import { TRAIT_MAP } from "../data/traits";
import { resolveEquipmentIconAsset, resolveTraitIconAsset } from "../engine/assetLoader";
import { getEquipmentDisplayName } from "../data/equipment";
import type { TraitId } from "../engine/types";
import { PixelAssetIcon } from "./PixelAssetIcon";
import s from "./Bridge.module.css";

const glyphs = {
  maxHp: HeartFilled,
  maxHpPct: HeartFilled,
  shield: SafetyCertificateOutlined,
  armor: SafetyOutlined,
  armorPct: SafetyOutlined,
  mr: InsuranceOutlined,
  mrPct: InsuranceOutlined,
  ad: ThunderboltFilled,
  adPct: ThunderboltFilled,
  ap: ExperimentOutlined,
  apPct: ExperimentOutlined,
  attackSpeed: DoubleRightOutlined,
  attackSpeedPct: DoubleRightOutlined,
  critChance: AimOutlined,
  critDamage: FireFilled,
  armorPenFlat: DisconnectOutlined,
  armorPenPct: DisconnectOutlined,
  magicPenFlat: ApiOutlined,
  magicPenPct: ApiOutlined,
  tenacity: LinkOutlined,
  healShieldPower: MedicineBoxOutlined,
  range: RadarChartOutlined,
  moveSpeed: RocketOutlined,
  moveSpeedPct: RocketOutlined,
  startMana: BulbOutlined,
  maxMana: CodeSandboxOutlined,
  manaPerAttack: RetweetOutlined,
  manaOnHit: SyncOutlined,
  damageDealtPct: RiseOutlined,
  damageTakenPct: BlockOutlined,
  gold: DollarCircleFilled,
  interest: BankOutlined,
  refresh: ReloadOutlined,
  freeRefresh: GiftOutlined,
  lock: LockOutlined,
  unlock: UnlockOutlined,
  xp: ArrowUpOutlined,
  population: TeamOutlined,
  pool: AppstoreOutlined,
  star: StarFilled,
  growth: RiseOutlined,
  constellation: DeploymentUnitOutlined,
  signature: CrownOutlined,
  craft: ToolOutlined,
  equip: SkinOutlined,
  remove: MinusCircleOutlined,
  sell: DeleteOutlined,
  physical: ThunderboltOutlined,
  magic: ExperimentOutlined,
  true: AimOutlined,
  heal: PlusSquareOutlined,
  control: StopOutlined,
  burn: FireOutlined,
  frenzy: FireFilled,
  death: DisconnectOutlined,
  attack_mode: ControlOutlined,
  fortify_shield: SafetyCertificateOutlined,
  cleave_strike: InteractionOutlined,
  snipe_shot: AimOutlined,
  rapid_volley: DoubleRightOutlined,
  arcane_blast: ExperimentOutlined,
  shadow_strike: SelectOutlined,
  blink_strike: ThunderboltFilled,
  ally_heal: MedicineBoxOutlined,
  team_barrier: PlusCircleOutlined,
  pve_warmup: FlagOutlined,
  pvp: UsergroupAddOutlined,
  pve_elite: RocketOutlined,
  pve_mini_boss: AlertOutlined,
  pve_mid_boss: WarningOutlined,
  pve_final_boss: CrownOutlined,
  endless_pvp: SyncOutlined,
  endless_boss: FireFilled,
  reward: GiftOutlined,
  endless: SyncOutlined,
  score: TrophyOutlined,
  banners: GoldOutlined,
  pity: HourglassOutlined,
  answer: CrownOutlined,
  intel: EyeOutlined,
  market: StockOutlined,
  positions: WalletOutlined,
  frozen: LockOutlined,
  liquidation: AlertOutlined,
  stock_hp: HeartFilled,
  stock_ad: ThunderboltFilled,
  stock_ap: ExperimentOutlined,
  stock_resist: SafetyOutlined,
  stock_as: DoubleRightOutlined,
  stock_pen: DisconnectOutlined,
  codex: ReadOutlined,
  rules: BookOutlined,
  ranking: TrophyOutlined,
  report: BarChartOutlined,
  settings: SettingOutlined,
  home: HomeOutlined,
  play: PlayCircleFilled,
  bag: ShoppingOutlined,
  traits: ApartmentOutlined,
  bench: TeamOutlined,
  units: UserOutlined,
  equipment: SkinOutlined,
  items: GiftOutlined,
  mechanics: ControlOutlined,
} satisfies Record<
  StatId | UnitSkillKind | StockId | RoundNodeKind | DamageType,
  typeof HeartFilled
> &
  Record<string, typeof HeartFilled>;
export type GlyphId = keyof typeof glyphs;
export function Glyph({ id, color, size = 16 }: { id: GlyphId; color?: string; size?: number }) {
  const Icon = glyphs[id];
  return (
    <Icon
      aria-hidden="true"
      style={{ fontSize: size, color, verticalAlign: "-0.13em", flexShrink: 0 }}
    />
  );
}
export function Stat({ id, value }: { id: StatId; value: number }) {
  const [label, color, hint] = statInfo[id];
  return (
    <Tooltip title={hint}>
      <span className={s.stat}>
        <Glyph id={id} color={color} />
        <span>{label}</span>
        <strong>{statValue(id, value)}</strong>
      </span>
    </Tooltip>
  );
}
export function Modifiers({ stats }: { stats: DisplayModifiers }) {
  return (
    <>
      {modifierEntries(stats).map(({ id, text }) => (
        <Tooltip key={id} title={statInfo[id][2]}>
          <span className={s.modifier}>
            <Glyph id={id} color={statInfo[id][1]} />
            {text}
          </span>
        </Tooltip>
      ))}
    </>
  );
}
export function TraitMark({ id, size = 20 }: { id: TraitId; size?: number }) {
  return (
    <PixelAssetIcon
      url={resolveTraitIconAsset(id).url}
      size={size}
      alt={TRAIT_MAP[id].name}
      accentColor={TRAIT_MAP[id].color}
    />
  );
}
export function EquipmentMark({ token, size = 32 }: { token: string; size?: number }) {
  const icon = resolveEquipmentIconAsset(token);
  return <PixelAssetIcon {...icon} alt={getEquipmentDisplayName(token)} size={size} />;
}
