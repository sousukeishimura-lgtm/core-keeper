import {
  ChestEntity,
  CookedDishData,
  EquipmentLoadout,
  FoodBuffSpec,
  InventorySlot,
  PlayerPouchesState,
} from './item';
import { BiomeId, Direction } from './world';
import type {
  AllyMapMarker,
  ChatMessageEntry,
  OnlineConnectionStatus,
} from '../../shared/protocol';

export type GamePhase = 'title' | 'playing' | 'paused' | 'gameover';

export type ActiveModal =
  | 'none'
  | 'inventory'
  | 'crafting'
  | 'core'
  | 'skills'
  | 'cooking'
  | 'worldmap'
  | 'automation'
  | 'ranch'
  | 'guide';

export type SkillId =
  | 'mining'
  | 'running'
  | 'melee'
  | 'vitality'
  | 'crafting'
  | 'ranged'
  | 'farming'
  | 'fishing'
  | 'cooking'
  | 'magic'
  | 'summoning'
  | 'explosives';

export interface SkillTalentDef {
  id: string;
  name: string;
  description: string;
  maxRank: number;
  effectKey: string;
  valuePerRank: number;
}

export interface SkillDef {
  id: SkillId;
  name: string;
  shortLabel: string;
  accentHex: string;
  passiveDescription: string;
  passivePerLevel: number;
  passiveUnit: 'flat' | 'pct';
  xpBase: number;
  xpPerLevel: number;
  isCookingCurve?: boolean;
  talents: SkillTalentDef[];
}

export interface SkillProgress {
  level: number;
  xp: number;
  totalXp: number;
  xpNext: number;
  talents: Record<string, number>;
}

export type SkillsState = Record<SkillId, SkillProgress>;

export interface ActiveFoodBuff {
  dishName: string;
  quality: 'normal' | 'rare' | 'epic';
  remainingSec: number;
  maxDurationSec: number;
  buffs: FoodBuffSpec;
}

export interface CookingPotState {
  input1: string | null;
  input2: string | null;
  outputDish: CookedDishData | null;
  outputCount: number;
  xpAwarded?: boolean;
}

export interface CookingCodexEntry {
  pairKey: string;
  ingredientIds: [string, string];
  dishName: string;
  bestQuality: 'normal' | 'rare' | 'epic';
  timesCooked: number;
}

export type EnemyPolicy =
  | 'leaper'
  | 'charger'
  | 'kiter'
  | 'boss_slime'
  | 'boss_worm'
  | 'boss_mage'
  | 'boss_titan'
  | 'boss_dragon'
  | 'boss_commander'
  | 'boss_void';

export interface BossSoulBuffSpec {
  damagePct?: number;
  miningPct?: number;
  armorFlat?: number;
  moveSpeedPct?: number;
  critPct?: number;
  maxHpBonus?: number;
  hpRegenPerSec?: number;
}

export interface EnemyDef {
  id: string;
  name: string;
  isBoss: boolean;
  arc?: number;
  biomeId: BiomeId;
  policy: EnemyPolicy;
  maxHp: number;
  damage: number;
  armor: number;
  speed: number;
  radius: number;
  aggroRange: number;
  attackRange: number;
  attackCooldownSec: number;
  windupSec: number;
  primaryHex: string;
  accentHex: string;
  spawnAnchor?: { x: number; y: number };
  soulId?: string;
  soulName?: string;
  soulDescription?: string;
  soulBuffs?: BossSoulBuffSpec;
  drops: { itemId: string; min: number; max: number; chance: number; guaranteed?: boolean }[];
}

export interface EnemyInstance {
  uid: number;
  defId: string;
  name: string;
  isBoss: boolean;
  policy: EnemyPolicy;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  damage: number;
  armor: number;
  speed: number;
  radius: number;
  state: 'idle' | 'move' | 'windup' | 'attack' | 'recover' | 'dying';
  stateTimer: number;
  cooldownTimer: number;
  hitFlashTimer: number;
  dyingTimer: number;
  telegraphX: number;
  telegraphY: number;
  telegraphRadius: number;
  orbitAngle: number;
  segments?: { x: number; y: number }[];
}

export interface ProjectileInstance {
  uid: number;
  fromPlayer: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  damage: number;
  radius: number;
  life: number;
  colorHex: string;
  armorIgnoring?: boolean;
  isCrit?: boolean;
  skillId?: 'magic' | 'ranged';
  ownerPlayerId?: string;
}

export interface PlayerState {
  x: number;
  y: number;
  vx: number;
  vy: number;
  facingX: number;
  facingY: number;
  hp: number;
  maxHp: number;
  hunger: number;
  maxHunger: number;
  walkDistanceAccum: number;
  runXpDistAccum: number;
  miningLevel: number;
  miningXp: number;
  miningXpNext: number;
  meleeLevel: number;
  meleeXp: number;
  skills: SkillsState;
  permanentMaxHpBonus: number;
  consumedPermanentHpIds: string[];
  activeFoodBuff: ActiveFoodBuff | null;
  cookingCodex: CookingCodexEntry[];
  selectedHotbarIndex: number;
  activeLoadoutIndex: number;
  loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout];
  hotbar: (InventorySlot | null)[];
  inventory: (InventorySlot | null)[];
  swingTimer: number;
  swingDuration: number;
  invulnTimer: number;
  blocking: boolean;
  tilesMined: number;
  blocksPlaced: number;
  enemiesDefeated: number;
}

export interface DroppedItem {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  cookedData?: CookedDishData;
  durability?: number;
  maxDurability?: number;
  reinforced?: boolean;
}

export type CattleFeedType = 'crop' | 'bug' | 'kelp';
export type CattleColorGene = 'standard' | 'golden' | 'prism' | 'abyssal';

export interface CattleSpeciesDef {
  id: string;
  name: string;
  englishName: string;
  feedType: CattleFeedType;
  acceptedFeedIds: string[];
  produceItemId: string;
  produceCount: number;
  breedingCooldownSec: number;
  rareMutationChance: number;
  primaryHex: string;
  accentHex: string;
  biomeId: BiomeId;
  isV13New?: boolean;
  description: string;
}

export interface CattleEntity {
  id: string;
  speciesId: string;
  name: string;
  x: number;
  y: number;
  homeX: number;
  homeY: number;
  isBaby: boolean;
  hungerMeals: number;
  digestTimerSec: number;
  babyMealsDigested: number;
  cumulativeFeedings: number;
  breedingEnabled: boolean;
  breedingCooldownSec: number;
  colorGene: CattleColorGene;
  wanderAngle: number;
  wanderTimer: number;
  totalProduced: number;
}

export interface FeedingTroughEntity {
  key: string;
  tx: number;
  ty: number;
  feedItemId: string | null;
  count: number;
}

export interface HardenedSapEntity {
  key: string;
  tx: number;
  ty: number;
  charges: number;
  bugTimerSec: number;
}

export interface SavedCattleData {
  cattle: CattleEntity[];
  troughs: FeedingTroughEntity[];
  saps: HardenedSapEntity[];
}

export interface ActiveBomb {
  uid: number;
  itemId: string;
  x: number;
  y: number;
  fuseRemainingSec: number;
  maxFuseSec: number;
  radius: number;
  wallDamage: number;
  entityDamage: number;
  colorHex: string;
}

export interface BossStatusSummary {
  id: string;
  name: string;
  arc: number;
  biomeName: string;
  anchorX: number;
  anchorY: number;
  distance: number;
  defeated: boolean;
  coreItemId: string;
  coreSocketed: boolean;
  maxHp: number;
  primaryHex: string;
  soulId?: string;
  soulName?: string;
  soulDescription?: string;
  soulUnlocked?: boolean;
  soulActive?: boolean;
}

export interface ActiveBossHud {
  name: string;
  hp: number;
  maxHp: number;
}

export interface DebugMetrics {
  fps: number;
  frameMs: number;
  drawCalls: number;
  loadedChunks: number;
  playerX: number;
  playerY: number;
  biomeId: BiomeId;
  biomeName: string;
  storageUsedKb: number;
  workerQueueMs: number;
  timeScale: number;
  isSoftwareGl: boolean;
  activeEnemies: number;
  dpr: number;
  renderedGroundInstances: number;
  renderedWallInstances: number;
}

export type AutomationDeviceKind =
  | 'wire'
  | 'generator'
  | 'lever'
  | 'pressure_plate'
  | 'kinetic_dynamo'
  | 'logic_circuit'
  | 'cross_circuit'
  | 'delay_circuit'
  | 'electric_lamp'
  | 'electric_door'
  | 'conveyor'
  | 'drill'
  | 'robot_arm'
  | 'fish_trap';

export interface AutomationDevice {
  key: string;
  tx: number;
  ty: number;
  kind: AutomationDeviceKind;
  dir: Direction;
  power: number;
  powerNS?: number;
  powerEW?: number;
  leverOn?: boolean;
  platePressed?: boolean;
  pulseTimer?: number;
  delaySec?: number;
  delayQueue?: { remainingSec: number; value: number }[];
  delayOutput?: number;
  workAccum?: number;
  swingAnim?: number;
  holdingItemId?: string | null;
  filterItemId?: string | null;
  trapStorage?: Record<string, number>;
  wallProgress?: number;
}

export interface OreBoulderEntity {
  key: string;
  tx: number;
  ty: number;
  oreItemId: string;
  remaining: number;
  maxReserve: number;
}

export interface AutoFurnaceState {
  key: string;
  tx: number;
  ty: number;
  inputOreId: string | null;
  inputCount: number;
  progressSec: number;
  outputIngotId: string | null;
  outputCount: number;
}

export interface SavedAutomationData {
  devices: AutomationDevice[];
  boulders: OreBoulderEntity[];
  furnaces: AutoFurnaceState[];
}

export interface AutomationBoulderHud {
  key: string;
  tx: number;
  ty: number;
  oreItemId: string;
  oreName: string;
  remaining: number;
  maxReserve: number;
  attachedDrills: number;
  poweredDrills: number;
  ratePerHour: number;
}

export interface AutomationArmHud {
  key: string;
  tx: number;
  ty: number;
  dir: Direction;
  power: number;
  filterItemId: string | null;
  holdingItemId: string | null;
}

export interface AutomationFurnaceHud {
  key: string;
  tx: number;
  ty: number;
  inputOreId: string | null;
  inputCount: number;
  outputIngotId: string | null;
  outputCount: number;
  progressPct: number;
}

export interface AutomationHudSummary {
  totalDevices: number;
  generatorCount: number;
  poweredDeviceCount: number;
  activeDrillCount: number;
  totalOrePerHour: number;
  boulders: AutomationBoulderHud[];
  arms: AutomationArmHud[];
  furnaces: AutomationFurnaceHud[];
}

export interface WorldMapMarker {
  tx: number;
  ty: number;
  kind: 'chest' | 'station' | 'cooking_pot' | 'boulder' | 'generator' | 'ranch';
  label: string;
}

export interface HudSnapshot {
  phase: GamePhase;
  activeModal: ActiveModal;
  openChestId: string | null;
  craftStationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce';
  craftStationTier: number;
  craftStationCoords: { x: number; y: number } | null;
  nearbyHasFurnace?: boolean;
  nearbyHasReinforce?: boolean;
  nearbyHasCookingPot?: boolean;
  nearbyChestCount: number;
  hp: number;
  maxHp: number;
  armorTotal: number;
  attackTotal: number;
  miningPowerTotal: number;
  blockReductionPct: number;
  blocking: boolean;
  hunger: number;
  maxHunger: number;
  wellFedThreshold: number;
  hungerDamagePct: number;
  permanentMaxHpBonus: number;
  ancientCoins: number;
  skills: SkillsState;
  activeFoodBuff: ActiveFoodBuff | null;
  cookingPot: CookingPotState;
  cookingCodex: CookingCodexEntry[];
  miningLevel: number;
  miningXp: number;
  miningXpNext: number;
  playerX: number;
  playerY: number;
  biomeId: BiomeId;
  biomeName: string;
  seed: number;
  hardMode: boolean;
  selectedHotbarIndex: number;
  activeLoadoutIndex: number;
  loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout];
  hotbar: (InventorySlot | null)[];
  inventory: (InventorySlot | null)[];
  pouches: PlayerPouchesState;
  chests: ChestEntity[];
  cattle: CattleEntity[];
  troughs: FeedingTroughEntity[];
  saps: HardenedSapEntity[];
  unlockedSoulIds: string[];
  activeSoulIds: string[];
  hoveredTileName: string | null;
  hoveredTileHp: { current: number; max: number } | null;
  hoveredTileCoords: { x: number; y: number } | null;
  activeBoss: ActiveBossHud | null;
  bossSummaries: BossStatusSummary[];
  socketedCores: string[];
  greatBarrierUnlocked: boolean;
  tilesMined: number;
  blocksPlaced: number;
  enemiesDefeated: number;
  muted: boolean;
  lastSavedAt: number | null;
  hasExistingSave: boolean;
  toastMessage: string | null;
  nearbyInteractKind: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough' | null;
  placementDir: Direction;
  dashCooldownRatio?: number;
  automationSummary: AutomationHudSummary;
  playMode?: 'local' | 'online';
  onlineStatus?: OnlineConnectionStatus;
  onlinePlayerCount?: number;
  onlineNickname?: string;
  onlineProfile?: string | null;
  onlineAllies?: AllyMapMarker[];
  chatMessages?: ChatMessageEntry[];
  chatOpenSignal?: number;
}
