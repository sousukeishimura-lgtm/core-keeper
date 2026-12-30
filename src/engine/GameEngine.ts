import {
  ALL_BOSSES,
  CATTLE_CONFIG,
  DASH_CONFIG,
  MINING_CONFIG,
  PHASE5_KIT_ITEMS,
  RECIPE_DEFS,
  SKILL_CONFIG,
  SOUL_BOSS_DEFS,
  WALL_BLOCKS_LIGHT,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getCattleSpeciesDef,
  getGroundDef,
  getItemDef,
  getOverlayDef,
  getSkillDef,
  getWallDef,
} from '../data/registry';
import { SceneRenderer } from '../renderer/SceneRenderer';
import { isOnlineActionBlocked, isOnlineModalSupported } from '../ui/uiGuards';
import { reuseVersionedSnapshot, type VersionedSnapshot } from '../ui/uiPerfA11y';
import {
  AutomationSystem,
  AutomationTickContext,
  DIR_LABELS,
  boulderOverlayToOre,
  extractPlainItemFromChest,
  getLampLightFactor,
  hasItemMetadata,
  oreToBoulderOverlay,
  overlayToDeviceKind,
  rotateDirCW,
  tileKey,
} from '../simulation/AutomationSystem';
import {
  MAX_CATTLE_SPAWNED_CHUNKS,
  createDemoRanchState,
  feedCattle,
  stepCattleSimulation,
  trySpawnWildCattleForFreshChunk,
  tryStockTrough,
} from '../simulation/CattleSystem';
import {
  dampScalar,
  stepLocalPositionWithCornerSlide,
  stepLocomotionVelocityInto,
} from '../simulation/CharacterMotion';
import {
  DashState,
  createInitialDashState,
  getDashCooldownRatio,
  stepDash,
  tryTriggerDash,
} from '../simulation/DashSystem';
import {
  ComputedPlayerStats,
  POUCH_KINDS,
  POUCH_LABELS,
  addCookedDishToPlayerDetailed,
  addItemToPlayer,
  addItemToPlayerDetailed,
  addItemToPlayerRemaining,
  addItemToPouches,
  addItemToSlots,
  canEquipItemInSlot,
  canMergeSlots,
  classifyItemToPouch,
  computePlayerStats,
  consumeItemAcrossSources,
  consumeSlotDurability,
  countAvailableMaterials,
  craftAllIngotsFromInventory,
  craftRecipe,
  craftRecipeBatch,
  createChestEntity,
  createInitialPouches,
  createInventorySlot,
  findNearbyEligibleChests,
  getActiveLoadout,
  getMaxCraftableCount,
  isRecipeAllowedAtStation,
  isValidArc1BossCoreId,
  normalizePouches,
  quickStackToNearbyChests as quickStackToNearbyChestsCore,
  reinforceEquipmentSlot,
  sortInventorySlots,
  storeMatchingItemsToPouches,
  transferSlotToSlots,
  upgradePouchTier,
} from '../simulation/InventorySystem';
import {
  executeMerchantPurchase,
  executeMerchantSellGem,
} from '../simulation/MerchantSystem';
import { rollRuinChestLoot, stampRuinRoomIntoChunkCells } from '../simulation/RuinTreasureSystem';
import {
  applyMiningHit,
  computeMiningDamage,
  getRecipeCraftingXp,
  isBridgeBlockedByPlayers,
  isLavaHazardCell,
  isNaturalGlowMushroomHarvest,
  tickWallRegeneration,
  tileDamageKey,
  tryPlaceItemAt,
} from '../simulation/MiningSystem';
import {
  resolveDirectionalMiningWall,
  shouldInterceptMiningForEnemy,
} from '../simulation/MiningAim';
import {
  addSkillXp,
  allocateTalentPoint,
  applyPermanentHpSources,
  computeSkillBonuses,
  createActiveFoodBuff,
  createInitialSkillsState,
  getSkillXpToNextLevel,
  normalizeSkillsState,
  recordCookingCodex,
  resetSkillTalents,
  rollCookingQuality,
  rollExtraOreDrops,
  rollHarvestBonusDrops,
  rollRareFishBonus,
  stepWalkingHungerDrain,
  synthesizeCookedDish,
} from '../simulation/SurvivalSystem';
import {
  MobilePlaceKind,
  cycleHotbarSlot,
  resolveMobilePlacementTarget,
  selectSmartMobileTarget,
  shouldAutoPlaceDuringHold,
} from '../simulation/TouchControlMath';
import {
  DEFAULT_WORLD_CONFIG,
  doesTileBlockLight,
  generateChunkCells,
  getBiomeAt,
  getRuinRoomPlacementForChunk,
  isTileWalkable,
} from '../simulation/WorldGenerator';
import { normalizeSavedWorldMeta, triggerFileDownload } from '../storage/ExportImport';
import {
  ActiveBossHud,
  ActiveModal,
  BossStatusSummary,
  CookingPotState,
  DebugMetrics,
  DroppedItem,
  EnemyInstance,
  GamePhase,
  HudSnapshot,
  PlayerState,
  ProjectileInstance,
  SavedCattleData,
  SkillId,
} from '../types/entity';
import {
  ChestEntity,
  EquipSlotKey,
  EquipmentLoadout,
  InventorySlot,
  PlayerPouchesState,
  PouchKind,
} from '../types/item';
import { SavedWorldMeta } from '../types/save';
import {
  ActiveWallDamage,
  CHUNK_SIZE,
  ChunkData,
  Direction,
  GroundId,
  LightSource,
  OverlayId,
  WallId,
  WorldConfig,
  chunkKey,
  getDamageStage,
  getGroundId,
  getOverlayId,
  getWallId,
  isCellExplored,
  localIndex,
  packCell,
  setCellDamageStage,
  setCellExplored,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';
import { WorkerRequest, WorkerResponse } from '../workers/workerProtocol';
import { AudioEngine } from './AudioEngine';
import { CombatController } from './CombatController';
import { InputManager } from './InputManager';
import { PersistenceCoordinator, WorkerPersistenceBridge } from './PersistenceCoordinator';
import { WorldMapDataPayload, WorldMapManager } from './WorldMapManager';
import { NetClient } from '../net/NetClient';
import { OnlineMoveAccumulator, OnlineMovePacket } from '../net/OnlineMoveAccumulator';
import { PredictionBuffer } from '../net/PredictionBuffer';
import {
  LAVA_DAMAGE_INTERVAL_SEC,
  LAVA_DAMAGE_PER_TICK,
  ONLINE_BLOCK_SPEED_MULTIPLIER,
  ONLINE_CHAT_HISTORY_LIMIT,
  ONLINE_DASH_SPEED_MULTIPLIER,
  ONLINE_DEFAULT_MINE_COOLDOWN_MS,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PLAYER_SPEED,
  SERVER_CHUNK_SIZE,
  serverChunkKey,
} from '../../shared/constants';
import {
  AllyMapMarker,
  ChatMessageEntry,
  OnlineConnectionStatus,
  OnlineSlotRef,
  PROTOCOL_VERSION,
  RemotePlayerSnapshot,
  ServerToClientMessage,
  computeOnlineDisplayAttack,
  computeOnlinePlayerCombatStats,
  isUnsupportedOnlinePlaceable,
  sanitizeActiveFoodBuff,
  stripControlAndBidi,
} from '../../shared/protocol';
import { extractPlayerAppearance, resolveHeldVisualKind } from '../../shared/appearance';
import { AdaptiveDprController } from '../renderer/AdaptiveDpr';
import { classifyFootstepSurface } from '../simulation/GameFeelMath';
import {
  computeAdjacentChunkEdgeMasks,
  computeDirtyChunkSectorsForWorldTile,
  computeDirtySectorMaskForLocalTile as computeDirtySectorMaskForLocalTileCore,
} from '../renderer/WallCullingMath';
import {
  clampWalkableVisualOffset,
  isBlockingPlaceableItem,
  isSpawnProtectedTile,
} from '../../shared/collision';

const LOGIC_DT = 1 / 20; // Fixed 20Hz simulation step (50ms)
const PLAYER_SPEED = ONLINE_PLAYER_SPEED;
const PLAYER_RADIUS = 0.28;
const WORLD_ID = 'default';

export const ONLINE_MINE_TOOL_TTL_MS = 2000;

export interface PendingOnlineMineTool {
  actionSeq: number;
  tx: number;
  ty: number;
  itemId: string;
  hotbarIndex: number;
  sentAtMs: number;
}

export function pruneExpiredMineTools(
  list: PendingOnlineMineTool[],
  nowMs: number,
  ttlMs = ONLINE_MINE_TOOL_TTL_MS,
): number {
  let removed = 0;
  for (let i = list.length - 1; i >= 0; i--) {
    if (nowMs - list[i].sentAtMs > ttlMs || list[i].sentAtMs > nowMs + ttlMs) {
      list.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

export function resolveMineToolEntry(
  list: PendingOnlineMineTool[],
  match: { actionSeq?: number; tx?: number; ty?: number },
  nowMs: number,
  ttlMs = ONLINE_MINE_TOOL_TTL_MS,
): PendingOnlineMineTool | null {
  pruneExpiredMineTools(list, nowMs, ttlMs);
  let idx = -1;
  if (typeof match.actionSeq === 'number') {
    idx = list.findIndex((e) => e.actionSeq === match.actionSeq);
  } else if (typeof match.tx === 'number' && typeof match.ty === 'number') {
    idx = list.findIndex((e) => e.tx === match.tx && e.ty === match.ty);
  }
  if (idx < 0) return null;
  const [entry] = list.splice(idx, 1);
  return entry;
}

export const LOCAL_DROP_MAX_COUNT = 240;
export const LOCAL_IMPORTANT_DROP_MAX_COUNT = 1024;
export const LOCAL_DROP_LIFETIME_SEC = 300;

export function isImportantLocalDrop(
  drop: Pick<DroppedItem, 'itemId' | 'durability' | 'maxDurability' | 'reinforced' | 'cookedData'>,
): boolean {
  if (
    drop.durability !== undefined ||
    drop.maxDurability !== undefined ||
    Boolean(drop.reinforced) ||
    Boolean(drop.cookedData)
  ) {
    return true;
  }
  return getItemDef(drop.itemId)?.category === 'boss_core';
}

export function addLocalDroppedItem(
  drops: DroppedItem[],
  incoming: DroppedItem,
  maxPlain = LOCAL_DROP_MAX_COUNT,
  maxImportant = LOCAL_IMPORTANT_DROP_MAX_COUNT,
): void {
  const important = isImportantLocalDrop(incoming);
  if (!important) {
    const maxStack = Math.max(1, getItemDef(incoming.itemId)?.maxStack ?? 99);
    let remaining = incoming.count;
    for (let i = 0; i < drops.length && remaining > 0; i++) {
      const existing = drops[i];
      if (existing.itemId !== incoming.itemId || isImportantLocalDrop(existing)) continue;
      if (Math.hypot(existing.x - incoming.x, existing.y - incoming.y) > 0.65) continue;
      const space = Math.max(0, maxStack - existing.count);
      if (space <= 0) continue;
      const add = Math.min(space, remaining);
      existing.count += add;
      existing.age = 0;
      remaining -= add;
    }
    if (remaining <= 0) return;
    incoming = { ...incoming, count: remaining };
  }

  drops.push(incoming);

  // Enforce plain drop cap without ever evicting important drops
  let plainCount = 0;
  for (let i = 0; i < drops.length; i++) {
    if (!isImportantLocalDrop(drops[i])) plainCount++;
  }
  while (plainCount > maxPlain) {
    const idx = drops.findIndex((d) => !isImportantLocalDrop(d));
    if (idx < 0) break;
    drops.splice(idx, 1);
    plainCount--;
  }

  // Enforce hard total cap (prefer evicting plain drops first)
  while (drops.length > maxImportant) {
    const plainIdx = drops.findIndex((d) => !isImportantLocalDrop(d));
    if (plainIdx >= 0) {
      drops.splice(plainIdx, 1);
    } else {
      drops.shift();
    }
  }
}

export function pruneExpiredLocalDrops(
  drops: DroppedItem[],
  dt: number,
  lifetimeSec = LOCAL_DROP_LIFETIME_SEC,
): number {
  let removed = 0;
  for (let i = drops.length - 1; i >= 0; i--) {
    const d = drops[i];
    if (dt > 0) d.age += dt;
    if (!isImportantLocalDrop(d) && d.age >= lifetimeSec) {
      drops.splice(i, 1);
      removed++;
    }
  }
  return removed;
}

export function pruneWallDamageForServerChunk(
  wallDamage: Map<string, ActiveWallDamage>,
  scx: number,
  scy: number,
): number {
  let removed = 0;
  for (const key of Array.from(wallDamage.keys())) {
    const comma = key.indexOf(',');
    if (comma < 0) continue;
    const tx = Number(key.slice(0, comma));
    const ty = Number(key.slice(comma + 1));
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) continue;
    if (Math.floor(tx / SERVER_CHUNK_SIZE) === scx && Math.floor(ty / SERVER_CHUNK_SIZE) === scy) {
      wallDamage.delete(key);
      removed++;
    }
  }
  return removed;
}

export function buildEquipDurabilityKey(loadout: EquipmentLoadout): string {
  const slots = [
    loadout.helmet,
    loadout.chest,
    loadout.legs,
    loadout.offhand,
    loadout.ring1,
    loadout.ring2,
  ];
  return slots
    .map((s) => `${s?.durability ?? -1}:${s?.reinforced ? 1 : 0}`)
    .join('|');
}

export function computeDirtySectorMaskForLocalTile(lx: number, ly: number): number {
  return computeDirtySectorMaskForLocalTileCore(lx, ly);
}

export type SlotLocationRef =
  | { container: 'hotbar'; index: number }
  | { container: 'inventory'; index: number }
  | { container: 'chest'; chestId: string; index: number }
  | { container: 'equip'; slotKey: EquipSlotKey }
  | { container: 'pouch'; pouchKind: PouchKind; index: number };

export interface EngineCallbacks {
  onHudUpdate: (hud: HudSnapshot) => void;
  onDebugUpdate: (metrics: DebugMetrics) => void;
  onToggleDebug: () => void;
  onIconsReady: (icons: Map<string, string>) => void;
}

const MAX_VISIBLE_LIGHTS = 28;
const PLAYER_TORCH_COLOR: [number, number, number] = [1.0, 0.66, 0.24];
const PLAYER_STAFF_COLOR: [number, number, number] = [0.42, 0.82, 1.0];
const PLAYER_AMBIENT_COLOR: [number, number, number] = [0.74, 0.84, 1.0];
const LAMP_LIGHT_COLOR: [number, number, number] = [1.0, 0.94, 0.68];

/**
 * Core Abyssal Core engine (Phase 1 + Phase 2):
 * 20Hz fixed simulation + 60fps 2.5D Three.js renderer, Web Worker chunking,
 * 40-slot inventory + 3 loadouts + 18-slot chests, 8-tier crafting & reinforcement,
 * combat (75% armor cap + 360° shield block), 16x16 mob spawns, and Arc 1 Bosses.
 */
export class GameEngine {
  private renderer: SceneRenderer;
  private audio: AudioEngine;
  private input: InputManager;
  private persistence: PersistenceCoordinator;
  private worldMap: WorldMapManager;
  private workerBridge: WorkerPersistenceBridge;
  private combat: CombatController;
  private cb: EngineCallbacks;

  private worker: Worker | null = null;
  private workerRequestId = 0;
  private pendingChunks = new Map<string, { cx: number; cy: number; requestedAt: number; requestId: number }>();
  private pendingChunkInstallQueue: Array<{
    cx: number;
    cy: number;
    cells: Uint32Array;
    dirtySave: boolean;
    awaitingPersistedLoad?: boolean;
    fromStorage?: boolean;
  }> = [];
  private pendingInstallKeys = new Set<string>();
  private pendingWorkerRequests = new Map<
    number,
    { resolve: (res: WorkerResponse) => void; reject: (err: Error) => void }
  >();
  private lastWorkerMs = 0;
  private opfsAvailable = false;
  private bootstrapDone = false;
  private bootstrapGeneration = 0;
  private userRequestedStart = false;
  private hasUnsavedChanges = false;
  private saveVersion = 0;
  private dashState: DashState = createInitialDashState();
  private lastPageLeaveSaveMs = -Infinity;
  private lastOpfsWarningMs = 0;
  private readonly handleVisibilityChange: () => void;
  private readonly handlePageHide: () => void;

  private phase: GamePhase = 'title';
  private activeModal: ActiveModal = 'none';
  private postModalClickGuardUntilMs = 0;
  private openChestId: string | null = null;
  private craftStationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce' = 'hand';
  private craftStationTier = 0;
  private craftStationCoords: { x: number; y: number } | null = null;

  private worldConfig: WorldConfig = { ...DEFAULT_WORLD_CONFIG, hardMode: false };
  private chunks = new Map<string, ChunkData>();
  private depletedBoulderTiles = new Set<string>();
  private wildCattleSpawnedChunks = new Set<string>();
  private ruinSpawnedChunks = new Set<string>();
  private wallDamage = new Map<string, ActiveWallDamage>();
  private chests = new Map<string, ChestEntity>();
  private droppedItems: DroppedItem[] = [];
  private defeatedBossIds = new Set<string>();
  private socketedCoreIds = new Set<string>();
  private greatBarrierUnlocked = false;

  private nextDropId = 1;

  private player: PlayerState;

  private frameHandle = 0;
  private frameHandleKind: 'none' | 'raf' | 'timeout' = 'none';
  private pendingGlSync: WebGLSync | null = null;
  private destroyed = false;
  private lastFrameTime = 0;
  private logicAccum = 0;
  private simTimeSec = 0;
  private playTimeSec = 0;
  private elapsedRealSec = 0;
  private hitstopSec = 0;
  private timeScale = 1;
  private actionCooldownSec = 0;
  private footstepAccum = 0;
  private envDamageAccum = 0;

  private hoveredTile: { x: number; y: number } | null = null;
  private lastHudEmit = 0;
  private lastDebugEmit = 0;
  private debugEnabled = false;
  private lastAutoSaveSec = 0;
  private lastSavedAt: number | null = null;
  private storageUsedKb = 0;
  private fpsSmooth = 60;
  private frameMsSmooth = 16;

  private toastMessage: string | null = null;
  private toastUntilSec = 0;

  private lightsCache: LightSource[] = [];
  private lightsPool: LightSource[] = [];
  private staticLightsCache: {
    tx: number;
    ty: number;
    ovId: OverlayId;
    radius: number;
    intensity: number;
    color: [number, number, number];
    priority: number;
    flickers: boolean;
  }[] = [];
  private lightCandidatesBuffer: {
    x: number;
    y: number;
    radius: number;
    intensity: number;
    color: [number, number, number];
    flicker: number;
    priority: number;
    distSq: number;
  }[] = [];
  private lightCandidatesPool: {
    x: number;
    y: number;
    radius: number;
    intensity: number;
    color: [number, number, number];
    flicker: number;
    priority: number;
    distSq: number;
  }[] = [];
  private lastChunkCx = Number.NaN;
  private lastChunkCy = Number.NaN;
  private lastChunkRef: ChunkData | null = null;
  private worldTileMutationVersion = 0;
  private hudProgressVersion = 1;
  private lastTickBiomeKey = '';
  private lastTickBiome: ReturnType<typeof getBiomeAt> | null = null;
  private lastAppearanceInvVersion = -1;
  private lastAppearanceHotbarIdx = -1;
  private lastAppearanceLoadoutIdx = -1;
  private readonly adaptiveDpr: AdaptiveDprController;
  private readonly chunkStatsScratch = { groundInstances: 0, wallInstances: 0 };
  private readonly getLoadedTileFastBound = (tx: number, ty: number): number =>
    this.getLoadedTileFast(tx, ty);
  private readonly locomotionVelOut = { vx: 0, vy: 0 };
  private lastFootstepSurfaceKey = -1;
  private cachedNearbyStationsKey = '';
  private cachedNearbyStations = {
    hasFurnace: false,
    hasReinforce: false,
    hasCookingPot: false,
  };
  private cachedInteractableKey = '';
  private cachedInteractable: {
    tx: number;
    ty: number;
    kind: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough';
  } | null = null;
  private cachedHudUnlockedSouls: VersionedSnapshot<string[]> | null = null;
  private cachedHudActiveSouls: VersionedSnapshot<string[]> | null = null;
  private cachedHudSocketedCores: VersionedSnapshot<string[]> | null = null;

  private invalidateChunkLookupCache(): void {
    this.lastChunkCx = Number.NaN;
    this.lastChunkCy = Number.NaN;
    this.lastChunkRef = null;
    this.worldTileMutationVersion++;
  }

  private readonly isLightOpaqueBound = (tx: number, ty: number): boolean =>
    doesTileBlockLight(this.getLoadedTileFast(tx, ty)) || this.automation.isDoorBlocking(tx, ty);

  private readonly fillLightOpacityGridBound = (
    originX: number,
    originY: number,
    size: number,
    outOpaque: Uint8Array,
  ): void => {
    outOpaque.fill(0);
    const maxX = originX + size - 1;
    const maxY = originY + size - 1;
    const minCx = worldToChunkCoord(originX);
    const maxCx = worldToChunkCoord(maxX);
    const minCy = worldToChunkCoord(originY);
    const maxCy = worldToChunkCoord(maxY);

    for (let cy = minCy; cy <= maxCy; cy++) {
      const chunkBaseY = cy * CHUNK_SIZE;
      const startLy = Math.max(0, originY - chunkBaseY);
      const endLy = Math.min(CHUNK_SIZE - 1, maxY - chunkBaseY);
      for (let cx = minCx; cx <= maxCx; cx++) {
        const chunk = this.chunks.get(chunkKey(cx, cy));
        if (!chunk) continue;
        const cells = chunk.cells;
        const chunkBaseX = cx * CHUNK_SIZE;
        const startLx = Math.max(0, originX - chunkBaseX);
        const endLx = Math.min(CHUNK_SIZE - 1, maxX - chunkBaseX);
        const dstXBase = chunkBaseX - originX;

        for (let ly = startLy; ly <= endLy; ly++) {
          const dstRow = (chunkBaseY + ly - originY) * size;
          const srcRow = ly * CHUNK_SIZE;
          for (let lx = startLx; lx <= endLx; lx++) {
            outOpaque[dstRow + dstXBase + lx] = WALL_BLOCKS_LIGHT[(cells[srcRow + lx] >>> 8) & 0xff];
          }
        }
      }
    }

    if (this.automation.hasClosedDoors()) {
      for (const dev of this.automation.devices.values()) {
        if (dev.kind !== 'electric_door' || dev.power > 0) continue;
        if (dev.tx >= originX && dev.tx <= maxX && dev.ty >= originY && dev.ty <= maxY) {
          outOpaque[(dev.ty - originY) * size + (dev.tx - originX)] = 1;
        }
      }
    }
  };
  private lastLightScanTileX = Number.NaN;
  private lastLightScanTileY = Number.NaN;
  private staticLightsDirty = true;

  private lastPlayerTileX = Number.NaN;
  private lastPlayerTileY = Number.NaN;
  private lastMinimapRenderMs = 0;
  private hasExistingSave = false;

  // Phase 3: 2-Slot Cooking Pot
  private cookingPot: CookingPotState = {
    input1: null,
    input2: null,
    outputDish: null,
    outputCount: 0,
    xpAwarded: false,
  };
  private regenCarry = 0;

  // Phase 4: Electrical Automation, Logic Circuits, Ore Boulders & Logistics
  private automation = new AutomationSystem();
  private placementDir: Direction = 1;
  private lastAutomationLightingVersion = -1;
  private automationActorsBuffer: Array<{ x: number; y: number }> = [];
  private automationActorPool: Array<{ x: number; y: number }> = [];
  private automationTickContext: AutomationTickContext;
  private touchModeActive = false;
  private touchHoldLastPlace: { tx: number; ty: number; timeSec: number; itemId: string } | null =
    null;
  private desktopHoldLastPlace: { tx: number; ty: number; timeSec: number; itemId: string } | null =
    null;

  // Cached HUD snapshots to reduce GC when modal is closed
  private cachedBossSummaries: BossStatusSummary[] | null = null;
  private cachedChestsSnapshot: ChestEntity[] | null = null;
  private cachedSkillsSnapshot: PlayerState['skills'] | null = null;
  private cachedPouchesSnapshot: PlayerPouchesState | null = null;
  private cachedNearbyChestCount: number | null = null;
  private cachedAncientCoins: number | null = null;
  private cachedCookingCodexSnapshot: HudSnapshot['cookingCodex'] | null = null;
  private cachedCattleSnapshot: HudSnapshot['cattle'] | null = null;
  private cachedTroughsSnapshot: HudSnapshot['troughs'] | null = null;
  private cachedSapsSnapshot: HudSnapshot['saps'] | null = null;
  private cachedAutomationSummary: HudSnapshot['automationSummary'] | null = null;

  // Phase 5: 7-Species Cattle Ranching, 4 Scrollable Pouches, Bombs & Toggleable Boss Souls
  private pouches: PlayerPouchesState = createInitialPouches('small');
  private cattleData: SavedCattleData = { cattle: [], troughs: [], saps: [] };
  private unlockedSoulIds = new Set<string>();
  private activeSoulIds = new Set<string>();

  // Online Shared World (Express + WebSocket + SQLite)
  private playMode: 'local' | 'online' = 'local';
  private netClient: NetClient;
  private predictionBuffer = new PredictionBuffer();
  private onlineStatus: OnlineConnectionStatus = 'disconnected';
  private onlinePlayerId: string | null = null;
  private onlineNickname = '';
  private onlinePlayerCount = 0;
  private remotePlayers: RemotePlayerSnapshot[] = [];
  private onlineAllies: AllyMapMarker[] = [];
  private onlineEnemies: EnemyInstance[] = [];
  private onlineEnemyPrevPos = new Map<number, { x: number; y: number }>();
  private onlineProjectiles: ProjectileInstance[] = [];
  private onlineDrops: DroppedItem[] = [];
  private onlineActiveBoss: ActiveBossHud | null = null;
  private onlineLastSnapMs = 0;
  private onlineLastBlockSent = false;
  private onlineSelfDead = false;
  private onlineRespawnPendingUntilMs = 0;
  private onlineSelfArmor: number | null = null;
  private onlineSelfBlockReduction: number | null = null;
  private onlineSelfMoveSpeedMult = 1;
  private titleSelectedMode: 'online' | 'local' = 'online';
  private chatMessages: ChatMessageEntry[] = [];
  private chatOpenSignal = 0;
  private onlineServerChunks = new Map<string, { scx: number; scy: number }>();
  private onlineMoveAccum = new OnlineMoveAccumulator(LOGIC_DT);
  private onlineTeleportEpoch = 0;
  private onlineLogicX = 0;
  private onlineLogicY = 0;
  private onlineVisualErrorX = 0;
  private onlineVisualErrorY = 0;
  private onlineVisualVx = 0;
  private onlineVisualVy = 0;
  private onlinePlaceCooldownUntilMs = 0;
  private pendingOnlineMineTools: PendingOnlineMineTool[] = [];
  private nextOnlineMineActionSeq = 1;
  private pendingOnlineCraftRecipeIds: string[] = [];
  private pendingOnlineDash = false;
  private onlineDashPreInvuln: number | null = null;
  private localWorldDirtyAfterOnline = false;
  private cachedPlayerStats: ComputedPlayerStats | null = null;
  private cachedActiveSoulIdsArr: string[] = [];
  private statsMutationVersion = 0;
  private cachedStatsVer = -1;
  private cachedStatsHotbarIdx = -1;
  private cachedStatsLoadoutIdx = -1;
  private cachedStatsHeldSlot: InventorySlot | null = null;
  private cachedStatsHeldDur: number | undefined = undefined;
  private cachedStatsHeldReinf = false;
  private cachedStatsLoadoutRef: EquipmentLoadout | null = null;
  private cachedStatsEquipDurKey = '';
  private hudInventoryVersion = 1;
  private cachedHudHotbar: VersionedSnapshot<(InventorySlot | null)[]> | null = null;
  private cachedHudInventory: VersionedSnapshot<(InventorySlot | null)[]> | null = null;
  private cachedHudLoadouts: VersionedSnapshot<[EquipmentLoadout, EquipmentLoadout, EquipmentLoadout]> | null = null;
  private cachedStatsEq0: InventorySlot | null = null;
  private cachedStatsEq1: InventorySlot | null = null;
  private cachedStatsEq2: InventorySlot | null = null;
  private cachedStatsEq3: InventorySlot | null = null;
  private cachedStatsEq4: InventorySlot | null = null;
  private cachedStatsEq5: InventorySlot | null = null;
  private cachedStatsHungerInt = -1;
  private cachedStatsPermHp = -1;
  private cachedStatsFoodBuff: PlayerState['activeFoodBuff'] = null;

  constructor(container: HTMLElement, callbacks: EngineCallbacks, autoStart = false) {
    this.cb = callbacks;
    this.persistence = new PersistenceCoordinator();
    this.worldMap = new WorldMapManager();
    this.workerBridge = {
      isOpfsWorkerReady: () => this.opfsAvailable && Boolean(this.worker),
      hasWorker: () => Boolean(this.worker),
      nextRequestId: () => ++this.workerRequestId,
      getWorldEpoch: () => this.bootstrapGeneration,
      postWorker: (req, transfer) => this.postWorker(req, transfer),
      sendWorkerRequest: (req, transfer, timeoutMs) => this.sendWorkerRequest(req, transfer, timeoutMs),
    };
    this.audio = new AudioEngine();
    this.renderer = new SceneRenderer(container);
    this.adaptiveDpr = new AdaptiveDprController({
      nativeDpr: this.renderer.getPixelRatio(),
      isSoftwareGl: this.renderer.isSoftwareGl,
    });
    this.renderer.setAdaptivePixelRatio(this.adaptiveDpr.getCurrentDpr());
    this.renderer.setOnResizeCallback(() => {
      this.adaptiveDpr.notifyResize();
      const nextDpr = this.adaptiveDpr.updateNativeDpr(
        typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1,
      );
      if (nextDpr !== null) {
        this.renderer.setAdaptivePixelRatio(nextDpr);
      }
    });
    this.combat = new CombatController({
      getPlayer: () => this.player,
      getPlayerStats: () => this.getPlayerStats(),
      getWorldConfig: () => this.worldConfig,
      getSimTimeSec: () => this.simTimeSec,
      getGreatBarrierUnlocked: () => this.greatBarrierUnlocked,
      getDefeatedBossIds: () => this.defeatedBossIds,
      getSocketedCoreIds: () => this.socketedCoreIds,
      getUnlockedSoulIds: () => this.unlockedSoulIds,
      getActiveSoulIds: () => this.activeSoulIds,
      getWallDamageMap: () => this.wallDamage,
      getTile: (tx, ty) => this.getTile(tx, ty),
      getLoadedTileFast: (tx, ty) => this.getLoadedTileFast(tx, ty),
      setTile: (tx, ty, cell) => this.setTile(tx, ty, cell),
      canEntityOccupy: (wx, wy, r) => this.canEntityOccupy(wx, wy, r),
      isProjectileBlockedAt: (tx, ty) => this.automation.isDoorBlocking(tx, ty),
      consumeSelectedHotbar: (amount) => this.consumeSelectedHotbar(amount),
      setActionCooldown: (sec) => {
        this.actionCooldownSec = sec;
      },
      setHitstop: (sec) => {
        this.hitstopSec = sec;
      },
      spawnDrop: (drop) => {
        this.pushLocalDrop({ ...drop, id: this.nextDropId++ });
      },
      getDroppedItems: () => this.droppedItems,
      hasBossCoreItem: (coreItemId) => {
        const counts = countAvailableMaterials(
          this.player.hotbar,
          this.player.inventory,
          Array.from(this.chests.values()),
          this.pouches,
        );
        return (counts.get(coreItemId) ?? 0) > 0;
      },
      grantGuaranteedDrop: (itemId, count) => {
        const added = addItemToPlayerDetailed(this.player, itemId, count);
        if (added.remaining === 0) {
          this.markMetaDirty();
          this.invalidateHeavyHudCache();
          return true;
        }
        return false;
      },
      grantSkillXp: (skillId, amount) => this.grantSkillXp(skillId, amount),
      onOverlayDestroyed: (tx, ty, overlayId) => this.handleOverlayDestroyed(tx, ty, overlayId),
      onPlayerDeath: () => this.setPhase('gameover'),
      onStateMutated: () => {
        this.markMetaDirty();
      },
      markMinimapDirty: () => {
        this.worldMap.minimapDirty = true;
      },
      showToast: (msg) => this.showToast(msg),
      emitHud: (force) => this.emitHud(force),
      flushPendingChunksSync: (minAgeMs) => this.flushPendingChunksSync(minAgeMs),
      audio: this.audio,
      renderer: this.renderer,
    });

    const settings = this.persistence.loadSettings();
    this.audio.setMuted(settings.muted);
    this.worldConfig.seed = settings.lastSeed;

    this.player = this.createDefaultPlayer();
    this.automationTickContext = this.createReusableAutomationTickContext();
    this.cb.onIconsReady(this.renderer.atlas.iconUrls);

    this.input = new InputManager(this.renderer.renderer.domElement, {
      onSelectHotbar: (idx) => this.selectHotbar(idx),
      onWheelHotbar: (delta) => this.selectHotbar((this.player.selectedHotbarIndex + delta + 10) % 10),
      onTogglePause: () => this.handleEscapeOrPause(),
      onToggleInventory: () => this.toggleModal('inventory'),
      onToggleCrafting: () => this.openHandOrNearbyCrafting(),
      onToggleCoreModal: () => this.toggleModal('core'),
      onToggleSkills: () => this.toggleModal('skills'),
      onToggleCooking: () => this.toggleModal('cooking'),
      onToggleWorldMap: () => this.toggleModal('worldmap'),
      onToggleAutomation: () => this.toggleModal('automation'),
      onToggleRanch: () => this.toggleModal('ranch'),
      onToggleGuide: () => this.toggleModal('guide'),
      onRotatePlacement: () => this.rotatePlacementDir(),
      onCycleLoadout: () => this.switchLoadout((this.player.activeLoadoutIndex + 1) % 3),
      onDash: () => this.triggerDash(),
      onToggleDebug: () => this.cb.onToggleDebug(),
      onToggleMute: () => this.toggleMute(),
      onQuickSave: () => void this.saveAll(true),
      onOpenChat: () => {
        if (this.playMode === 'online' && this.phase === 'playing' && this.activeModal === 'none') {
          this.chatOpenSignal += 1;
          this.emitHud(true);
        }
      },
      onWarpHome: () => this.warpToHome(),
      onTitleStart: () => {
        if (this.phase !== 'title') return;
        if (this.titleSelectedMode === 'online') {
          this.startOnlineGame(this.onlineNickname || undefined);
        } else {
          this.startGame();
        }
      },
      onUserGesture: () => this.audio.unlock(),
    });

    this.netClient = new NetClient({
      onStatusChange: (status) => {
        this.onlineStatus = status;
        if (this.playMode === 'online') {
          if (status === 'reconnecting') {
            this.showToast('サーバーへ再接続しています...');
          }
          this.emitHud(true);
        }
      },
      onMessage: (msg) => {
        if (this.playMode === 'online') {
          this.handleOnlineServerMessage(msg);
        }
      },
      onKicked: () => {
        if (this.playMode === 'online') {
          this.showToast('別のタブで同じプロフィールが接続されたため切断されました');
          this.emitHud(true);
        }
      },
    });
    this.onlineNickname = this.netClient.getSavedNickname();

    const triggerBackgroundSave = () => {
      if (this.destroyed || !this.bootstrapDone || this.playMode === 'online') return;
      if (!this.hasUnsavedChanges && !this.hasDirtyChunks()) return;
      const now = performance.now();
      if (now - this.lastPageLeaveSaveMs < 1000) return;
      this.lastPageLeaveSaveMs = now;
      void this.saveAll(false);
    };
    this.handleVisibilityChange = () => {
      if (document.hidden) {
        triggerBackgroundSave();
      }
    };
    this.handlePageHide = () => {
      triggerBackgroundSave();
    };
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    window.addEventListener('pagehide', this.handlePageHide);

    const urlParams =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    if (urlParams?.get('mode') === 'local') {
      this.titleSelectedMode = 'local';
    }
    const autoStartOnline = autoStart && urlParams?.get('mode') === 'online';

    this.initWorker();
    void this.bootstrapPersistence(autoStart && !autoStartOnline);

    if (autoStartOnline) {
      const requestedNick = urlParams?.get('nick') ?? this.onlineNickname;
      this.startOnlineGame(requestedNick || undefined);
    }

    this.lastFrameTime = performance.now();
    this.scheduleNextFrame();
  }

  private createDefaultPlayer(): PlayerState {
    const loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout] = [
      createEmptyLoadout(),
      createEmptyLoadout(),
      createEmptyLoadout(),
    ];
    // Equip starter wooden shield in loadout 1 offhand so Space 360° block works right away
    loadouts[0].offhand = createInventorySlot('wooden_shield', 1);

    const skills = createInitialSkillsState();
    const player: PlayerState = {
      x: 0.5,
      y: 3.2,
      vx: 0,
      vy: 0,
      facingX: 0,
      facingY: 1,
      hp: 100,
      maxHp: 100,
      hunger: SKILL_CONFIG.hungerInitial,
      maxHunger: SKILL_CONFIG.hungerMax,
      walkDistanceAccum: 0,
      runXpDistAccum: 0,
      miningLevel: skills.mining.level,
      miningXp: skills.mining.xp,
      miningXpNext: skills.mining.xpNext,
      meleeLevel: skills.melee.level,
      meleeXp: skills.melee.xp,
      skills,
      permanentMaxHpBonus: 0,
      consumedPermanentHpIds: [],
      activeFoodBuff: null,
      cookingCodex: [],
      selectedHotbarIndex: 0,
      activeLoadoutIndex: 0,
      loadouts,
      hotbar: createStarterHotbar(),
      inventory: createStarterInventory(),
      swingTimer: 0,
      swingDuration: 0.22,
      invulnTimer: 0,
      blocking: false,
      tilesMined: 0,
      blocksPlaced: 0,
      enemiesDefeated: 0,
    };
    const initStats = computePlayerStats(player);
    player.maxHp = initStats.maxHp;
    player.hp = initStats.maxHp;
    return player;
  }

  private initWorker(): void {
    try {
      this.worker = new Worker(new URL('../workers/world.worker.ts', import.meta.url), {
        type: 'module',
      });
      this.worker.onmessage = (e: MessageEvent<WorkerResponse>) => {
        const msg = e.data;
        if (msg.type === 'READY') {
          this.opfsAvailable = msg.opfsAvailable;
        } else if (msg.type === 'CHUNK_SAVED') {
          const activeChunk = PersistenceCoordinator.isWorkerMessageCurrent(
            msg.worldEpoch,
            this.bootstrapGeneration,
            this.playMode,
          )
            ? this.chunks.get(chunkKey(msg.cx, msg.cy))
            : undefined;
          void this.persistence.handleOpfsChunkSaved(
            WORLD_ID,
            msg.cx,
            msg.cy,
            msg.persistedToOpfs,
            activeChunk,
            msg.saveSeq,
          );
          if (!msg.persistedToOpfs) {
            const nowMs = performance.now();
            if (nowMs - this.lastOpfsWarningMs > 15000) {
              this.lastOpfsWarningMs = nowMs;
              this.showToast('OPFS書き込み縮退を検知: IndexedDBへ自動退避しました');
            }
          }
        } else if (msg.type === 'CHUNK_DATA') {
          const key = chunkKey(msg.cx, msg.cy);
          this.lastWorkerMs = msg.elapsedMs;
          // If this chunk was explicitly awaited via sendWorkerRequest, let the caller install it directly
          if (msg.requestId !== undefined && this.pendingWorkerRequests.has(msg.requestId)) {
            const pendingReq = this.pendingWorkerRequests.get(msg.requestId)!;
            this.pendingWorkerRequests.delete(msg.requestId);
            const tracked = this.pendingChunks.get(key);
            if (tracked && tracked.requestId === msg.requestId) {
              this.pendingChunks.delete(key);
            }
            pendingReq.resolve(msg);
            return;
          }
          if (
            !PersistenceCoordinator.isWorkerMessageCurrent(
              msg.worldEpoch,
              this.bootstrapGeneration,
              this.playMode,
            )
          ) {
            return;
          }
          const tracked = this.pendingChunks.get(key);
          if (tracked && (msg.requestId === undefined || tracked.requestId === msg.requestId)) {
            this.pendingChunks.delete(key);
          }
          const cells = new Uint32Array(msg.buffer);
          const existing = this.chunks.get(key);
          if (existing) {
            if (msg.fromStorage) {
              this.applyPersistedChunkCells(existing, cells);
            } else {
              const myGen = this.bootstrapGeneration;
              void this.persistence
                .loadChunkFallback(WORLD_ID, msg.cx, msg.cy)
                .then((idbCells) => {
                  if (this.destroyed || myGen !== this.bootstrapGeneration) return;
                  if (idbCells) {
                    this.applyOrQueuePersistedChunk(msg.cx, msg.cy, idbCells);
                  } else {
                    this.clearProvisionalLoadState(msg.cx, msg.cy, true);
                  }
                })
                .catch(() => {
                  if (this.destroyed || myGen !== this.bootstrapGeneration) return;
                  this.clearProvisionalLoadState(msg.cx, msg.cy, false);
                });
            }
            return;
          }
          this.enqueueChunkInstall(
            msg.cx,
            msg.cy,
            cells,
            false,
            !msg.fromStorage,
            Boolean(msg.fromStorage),
          );
          if (!msg.fromStorage) {
            const myGen = this.bootstrapGeneration;
            void this.persistence
              .loadChunkFallback(WORLD_ID, msg.cx, msg.cy)
              .then((idbCells) => {
                if (this.destroyed || myGen !== this.bootstrapGeneration) return;
                if (idbCells) {
                  this.applyOrQueuePersistedChunk(msg.cx, msg.cy, idbCells);
                } else {
                  this.clearProvisionalLoadState(msg.cx, msg.cy, true);
                }
              })
              .catch(() => {
                if (this.destroyed || myGen !== this.bootstrapGeneration) return;
                this.clearProvisionalLoadState(msg.cx, msg.cy, false);
              });
          }
          return;
        } else if (msg.type === 'ERROR') {
          if (msg.requestId !== undefined) {
            const pendingReq = this.pendingWorkerRequests.get(msg.requestId);
            if (pendingReq) {
              this.pendingWorkerRequests.delete(msg.requestId);
              pendingReq.reject(new Error(msg.message));
            }
            let matchedChunk = false;
            for (const [key, req] of Array.from(this.pendingChunks.entries())) {
              if (req.requestId === msg.requestId) {
                this.pendingChunks.delete(key);
                if (!this.chunks.has(key)) {
                  this.generateAndInstallChunkWithFallback(req.cx, req.cy, false);
                }
                matchedChunk = true;
              }
            }
            if (!matchedChunk) {
              this.flushPendingChunksSync();
            }
          } else {
            this.flushPendingChunksSync();
          }
          return;
        }

        if ('requestId' in msg && msg.requestId !== undefined) {
          const pendingReq = this.pendingWorkerRequests.get(msg.requestId);
          if (pendingReq) {
            this.pendingWorkerRequests.delete(msg.requestId);
            pendingReq.resolve(msg);
          }
        }
      };
      this.worker.onerror = () => {
        this.worker = null;
        this.opfsAvailable = false;
        for (const pendingReq of this.pendingWorkerRequests.values()) {
          pendingReq.reject(new Error('World worker crashed'));
        }
        this.pendingWorkerRequests.clear();
        void this.persistence.handleOpfsWorkerError(WORLD_ID);
        this.flushPendingChunksSync();
      };
    } catch {
      this.worker = null;
    }
  }

  private enqueueChunkInstall(
    cx: number,
    cy: number,
    cells: Uint32Array,
    dirtySave: boolean,
    awaitingPersistedLoad = false,
    fromStorage = false,
  ): void {
    const key = chunkKey(cx, cy);
    if (this.chunks.has(key) || this.pendingInstallKeys.has(key)) return;
    this.pendingInstallKeys.add(key);
    this.pendingChunkInstallQueue.push({
      cx,
      cy,
      cells,
      dirtySave,
      awaitingPersistedLoad,
      fromStorage,
    });
  }

  private clearProvisionalLoadState(cx: number, cy: number, confirmedFresh = true): void {
    const key = chunkKey(cx, cy);
    const current = this.chunks.get(key);
    if (current) {
      current.awaitingPersistedLoad = false;
      current.pendingEditIndices = undefined;
      if (this.playMode === 'local') {
        this.syncChunkOreBoulders(current);
        if (confirmedFresh) {
          this.maybeSpawnWildCattleForFreshChunk(current, false);
          this.maybePopulateRuinChestForFreshChunk(current, false);
        }
      }
      return;
    }
    for (let q = 0; q < this.pendingChunkInstallQueue.length; q++) {
      const entry = this.pendingChunkInstallQueue[q];
      if (entry.cx === cx && entry.cy === cy) {
        entry.awaitingPersistedLoad = false;
        entry.fromStorage = !confirmedFresh;
        break;
      }
    }
  }

  private drainOnePendingChunkInstall(): void {
    if (this.pendingChunkInstallQueue.length === 0) return;
    const pcx = worldToChunkCoord(Math.floor(this.player.x));
    const pcy = worldToChunkCoord(Math.floor(this.player.y));

    let bestIdx = 0;
    let bestDistSq = Infinity;
    for (let i = 0; i < this.pendingChunkInstallQueue.length; i++) {
      const q = this.pendingChunkInstallQueue[i];
      const ddx = q.cx - pcx;
      const ddy = q.cy - pcy;
      const dSq = ddx * ddx + ddy * ddy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        bestIdx = i;
      }
    }

    const item = this.pendingChunkInstallQueue.splice(bestIdx, 1)[0];
    const key = chunkKey(item.cx, item.cy);
    this.pendingInstallKeys.delete(key);
    if (this.chunks.has(key)) return;
    // Skip installing chunks that are already far out of streaming range
    if (Math.abs(item.cx - pcx) > 3 || Math.abs(item.cy - pcy) > 3) return;
    this.installChunk(
      item.cx,
      item.cy,
      item.cells,
      item.dirtySave,
      Boolean(item.awaitingPersistedLoad),
      Boolean(item.fromStorage),
    );
  }

  private flushPendingChunksSync(minAgeMs = 0): void {
    if (this.pendingChunks.size === 0) return;
    const now = performance.now();
    for (const [key, req] of Array.from(this.pendingChunks.entries())) {
      if (minAgeMs > 0 && now - req.requestedAt < minAgeMs) continue;
      this.pendingChunks.delete(key);
      if (this.chunks.has(key)) {
        const myGen = this.bootstrapGeneration;
        const loader = this.workerBridge.hasWorker()
          ? this.persistence.loadPersistedChunk(WORLD_ID, req.cx, req.cy, this.workerBridge)
          : this.persistence.loadChunkFallback(WORLD_ID, req.cx, req.cy);
        void loader
          .then((savedCells) => {
            if (this.destroyed || myGen !== this.bootstrapGeneration) return;
            if (savedCells) {
              this.applyOrQueuePersistedChunk(req.cx, req.cy, savedCells);
            } else {
              this.clearProvisionalLoadState(req.cx, req.cy, true);
            }
          })
          .catch(() => {
            if (this.destroyed || myGen !== this.bootstrapGeneration) return;
            this.clearProvisionalLoadState(req.cx, req.cy, false);
          });
        continue;
      }
      if (this.pendingInstallKeys.has(key)) continue;
      this.generateAndInstallChunkWithFallback(req.cx, req.cy, false);
    }
  }

  private applyPersistedChunkCells(current: ChunkData, savedCells: Uint32Array): void {
    if (PersistenceCoordinator.mergeFallbackChunkIntoActive(current, savedCells)) {
      this.applyDepletedBouldersToChunk(current);
      this.markAdjacentChunkEdgeSectorsDirty(current.cx, current.cy);
      this.worldMap.syncChunk(current, this.resolveChestLabel);
      this.worldMap.minimapDirty = true;
      this.staticLightsDirty = true;
      this.renderer.lighting.markDirty();
    }
  }

  private applyOrQueuePersistedChunk(cx: number, cy: number, savedCells: Uint32Array): void {
    const key = chunkKey(cx, cy);
    const current = this.chunks.get(key);
    if (current) {
      this.applyPersistedChunkCells(current, savedCells);
      return;
    }
    // If still waiting in the frame-paced install queue, replace its cells before installation
    for (let q = 0; q < this.pendingChunkInstallQueue.length; q++) {
      const entry = this.pendingChunkInstallQueue[q];
      if (entry.cx === cx && entry.cy === cy) {
        entry.cells = savedCells.slice();
        entry.awaitingPersistedLoad = false;
        entry.fromStorage = true;
        break;
      }
    }
  }

  private generateAndInstallChunkWithFallback(cx: number, cy: number, immediate = true): void {
    const key = chunkKey(cx, cy);
    if (this.chunks.has(key)) return;
    const cells = generateChunkCells(cx, cy, this.worldConfig);
    if (immediate) {
      this.installChunk(cx, cy, cells, false, true, false);
    } else {
      this.enqueueChunkInstall(cx, cy, cells, false, true, false);
    }
    // Query OPFS worker first when available, falling back to IndexedDB on miss/timeout/error
    const myGen = this.bootstrapGeneration;
    void this.persistence
      .loadPersistedChunk(WORLD_ID, cx, cy, this.workerBridge)
      .then((savedCells) => {
        if (this.destroyed || myGen !== this.bootstrapGeneration) return;
        if (savedCells) {
          this.applyOrQueuePersistedChunk(cx, cy, savedCells);
        } else {
          this.clearProvisionalLoadState(cx, cy, true);
        }
      })
      .catch(() => {
        if (this.destroyed || myGen !== this.bootstrapGeneration) return;
        this.clearProvisionalLoadState(cx, cy, false);
      });
  }

  private postWorker(req: WorkerRequest, transfer?: Transferable[]): void {
    if (!this.worker) return;
    if (transfer && transfer.length > 0) {
      this.worker.postMessage(req, transfer);
    } else {
      this.worker.postMessage(req);
    }
  }

  private sendWorkerRequest(
    req: WorkerRequest & { requestId: number },
    transfer?: Transferable[],
    timeoutMs = 5000,
  ): Promise<WorkerResponse | null> {
    if (!this.worker) return Promise.resolve(null);
    return new Promise<WorkerResponse | null>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        if (this.pendingWorkerRequests.delete(req.requestId)) {
          resolve(null);
        }
      }, timeoutMs);
      this.pendingWorkerRequests.set(req.requestId, {
        resolve: (res) => {
          window.clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          window.clearTimeout(timer);
          reject(err);
        },
      });
      this.postWorker(req, transfer);
    });
  }

  private async bootstrapPersistence(autoStart: boolean): Promise<void> {
    const myGen = this.bootstrapGeneration;
    const info = await this.persistence.requestPersistentStorage();
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    this.storageUsedKb = info.usedKb;

    const rawSaved = await this.persistence.loadWorldMeta(WORLD_ID);
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    const saved = rawSaved ? normalizeSavedWorldMeta(rawSaved) : null;
    if (saved) {
      this.hasExistingSave = true;
      this.worldConfig = { ...DEFAULT_WORLD_CONFIG, hardMode: false, ...saved.config };
      this.playTimeSec = saved.playTimeSec ?? 0;
      this.lastSavedAt = saved.savedAt;
      const base = this.createDefaultPlayer();
      const restoredSkills = normalizeSkillsState(saved.player.skills);
      if (!saved.player.skills && saved.player.miningLevel > 1) {
        restoredSkills.mining.level = saved.player.miningLevel;
        restoredSkills.mining.xp = saved.player.miningXp;
        restoredSkills.mining.xpNext = getSkillXpToNextLevel('mining', saved.player.miningLevel);
      }
      this.player = {
        ...base,
        ...saved.player,
        skills: restoredSkills,
        miningLevel: restoredSkills.mining.level,
        miningXp: restoredSkills.mining.xp,
        miningXpNext: restoredSkills.mining.xpNext,
        meleeLevel: restoredSkills.melee.level,
        meleeXp: restoredSkills.melee.xp,
        permanentMaxHpBonus: saved.player.permanentMaxHpBonus ?? 0,
        consumedPermanentHpIds: [...(saved.player.consumedPermanentHpIds ?? [])],
        activeFoodBuff: saved.player.activeFoodBuff ?? null,
        cookingCodex: [...(saved.player.cookingCodex ?? [])],
        loadouts: saved.player.loadouts ?? base.loadouts,
        activeLoadoutIndex: saved.player.activeLoadoutIndex ?? 0,
        enemiesDefeated: saved.player.enemiesDefeated ?? 0,
        vx: 0,
        vy: 0,
        facingX: 0,
        facingY: 1,
        walkDistanceAccum: 0,
        runXpDistAccum: 0,
        swingTimer: 0,
        invulnTimer: 0,
        blocking: false,
      };
      this.chests.clear();
      for (const c of saved.chests ?? []) {
        this.chests.set(c.id, c);
      }
      this.defeatedBossIds = new Set(saved.defeatedBossIds ?? []);
      this.socketedCoreIds = new Set(saved.socketedCoreIds ?? []);
      this.unlockedSoulIds = new Set(saved.unlockedSoulIds ?? []);
      this.activeSoulIds = new Set(saved.activeSoulIds ?? []);
      this.hudProgressVersion++;
      this.invalidatePlayerStats();
      this.greatBarrierUnlocked = Boolean(saved.greatBarrierUnlocked);
      this.pouches = normalizePouches(saved.player.pouches);
      if (saved.cattle) {
        this.cattleData = {
          cattle: (saved.cattle.cattle ?? []).map((c) => ({ ...c })),
          troughs: (saved.cattle.troughs ?? []).map((t) => ({ ...t })),
          saps: (saved.cattle.saps ?? []).map((s) => ({ ...s })),
        };
      } else {
        this.cattleData = { cattle: [], troughs: [], saps: [] };
      }
      const restoredStats = this.getPlayerStats();
      this.player.maxHp = restoredStats.maxHp;
      this.player.hp = Math.min(this.player.hp, restoredStats.maxHp);
      if (saved.cookingPot) {
        this.cookingPot = {
          input1: saved.cookingPot.input1 ?? null,
          input2: saved.cookingPot.input2 ?? null,
          outputDish: saved.cookingPot.outputDish ?? null,
          outputCount: saved.cookingPot.outputCount ?? 0,
          xpAwarded: Boolean(saved.cookingPot.xpAwarded),
        };
      } else {
        this.cookingPot = { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
      }
      if (saved.automation) {
        this.automation.deserialize(saved.automation);
      } else {
        this.automation.clear();
      }
      this.depletedBoulderTiles = new Set(saved.depletedBoulderTiles ?? []);
      this.wildCattleSpawnedChunks = new Set(saved.cattleSpawnedChunks ?? []);
      this.ruinSpawnedChunks = new Set(saved.ruinSpawnedChunks ?? []);
      this.worldMap.restorePersisted(
        saved,
        this.chests.values(),
        this.cattleData.troughs,
        this.automation.furnaces.values(),
        this.resolveChestLabel,
      );
    } else {
      const settings = this.persistence.loadSettings();
      this.hasExistingSave = false;
      this.worldConfig = {
        ...DEFAULT_WORLD_CONFIG,
        seed: settings.lastSeed ?? DEFAULT_WORLD_CONFIG.seed,
        hardMode: false,
      };
      this.playTimeSec = 0;
      this.lastSavedAt = null;
      this.player = this.createDefaultPlayer();
      this.chests.clear();
      this.defeatedBossIds.clear();
      this.socketedCoreIds.clear();
      this.unlockedSoulIds.clear();
      this.activeSoulIds.clear();
      this.greatBarrierUnlocked = false;
      this.pouches = createInitialPouches();
      this.cattleData = { cattle: [], troughs: [], saps: [] };
      this.cookingPot = { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
      this.automation.clear();
      this.depletedBoulderTiles.clear();
      this.wildCattleSpawnedChunks.clear();
      this.ruinSpawnedChunks.clear();
      this.worldMap.clear();
      this.hudProgressVersion++;
      this.invalidatePlayerStats();
      this.invalidateHeavyHudCache();
    }

    this.postWorker({
      type: 'INIT_WORLD',
      worldId: WORLD_ID,
      config: this.worldConfig,
    });

    await this.ensureSurroundingChunksImmediate(myGen);
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    this.ensureChunksAround(this.player.x, this.player.y, false);
    if (!saved?.automation) {
      this.seedStarterOreBoulders();
    }
    this.revealExplorationAround(this.player.x, this.player.y, 9);
    if (!saved) {
      this.combat.seedInitialCavernSlimes();
    }

    this.bootstrapDone = true;
    if (autoStart || this.userRequestedStart) {
      this.startGame();
    } else {
      this.setPhase('title');
    }
    this.emitHud(true);
  }

  private seedStarterOreBoulders(): void {
    const starterBoulders: { tx: number; ty: number; oreId: string }[] = [
      { tx: 6, ty: -4, oreId: 'copper_ore' },
      { tx: 16, ty: 12, oreId: 'tin_ore' },
      { tx: -16, ty: -14, oreId: 'iron_ore' },
    ];
    for (const b of starterBoulders) {
      if (this.automation.getBoulder(b.tx, b.ty)) continue;
      const cell = this.getTile(b.tx, b.ty);
      if (cell !== 0) {
        const gId = getGroundId(cell) === GroundId.Void ? GroundId.Dirt : getGroundId(cell);
        const flags = (cell >>> 28) & 0x0f;
        this.setTile(b.tx, b.ty, packCell(gId, WallId.None, oreToBoulderOverlay(b.oreId), 0, flags));
      }
      this.automation.addBoulder(b.tx, b.ty, b.oreId);
    }
  }

  private async ensureSurroundingChunksImmediate(expectedGen?: number): Promise<void> {
    const pcx = worldToChunkCoord(Math.floor(this.player.x));
    const pcy = worldToChunkCoord(Math.floor(this.player.y));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (this.destroyed || (expectedGen !== undefined && expectedGen !== this.bootstrapGeneration)) {
          return;
        }
        const cx = pcx + dx;
        const cy = pcy + dy;
        const key = chunkKey(cx, cy);
        if (this.chunks.has(key)) continue;

        let cells: Uint32Array | null = null;
        let fromStorage = false;
        if (this.worker) {
          try {
            const res = await this.sendWorkerRequest(
              {
                type: 'LOAD_OR_GENERATE_CHUNK',
                requestId: ++this.workerRequestId,
                cx,
                cy,
                worldEpoch: expectedGen ?? this.bootstrapGeneration,
              },
              undefined,
              2500,
            );
            if (this.destroyed || (expectedGen !== undefined && expectedGen !== this.bootstrapGeneration)) {
              return;
            }
            if (res && res.type === 'CHUNK_DATA') {
              if (res.fromStorage) {
                cells = new Uint32Array(res.buffer);
                fromStorage = true;
              } else {
                // Worker generated fresh; check legacy IDB fallback in case OPFS had no file
                const idbCells = await this.persistence.loadChunkFallback(WORLD_ID, cx, cy);
                if (this.destroyed || (expectedGen !== undefined && expectedGen !== this.bootstrapGeneration)) {
                  return;
                }
                if (idbCells) {
                  cells = idbCells.slice();
                  fromStorage = true;
                } else {
                  cells = new Uint32Array(res.buffer);
                  fromStorage = false;
                }
              }
            }
          } catch {
            cells = null;
          }
        }
        if (!cells) {
          const fallback = await this.persistence.loadChunkFallback(WORLD_ID, cx, cy);
          if (this.destroyed || (expectedGen !== undefined && expectedGen !== this.bootstrapGeneration)) {
            return;
          }
          if (fallback) {
            cells = fallback.slice();
            fromStorage = true;
          } else {
            cells = generateChunkCells(cx, cy, this.worldConfig);
            fromStorage = false;
          }
        }
        this.installChunk(cx, cy, cells, false, false, fromStorage);
      }
    }
  }

  private syncChunkOreBoulders(chunk: ChunkData): void {
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const ovId = getOverlayId(chunk.cells[ly * CHUNK_SIZE + lx]);
        if (ovId === OverlayId.None) continue;
        const ovDef = getOverlayDef(ovId);
        if (!ovDef?.isBoulder) continue;
        const oreId = boulderOverlayToOre(ovId);
        if (!oreId) continue;
        const tx = chunk.cx * CHUNK_SIZE + lx;
        const ty = chunk.cy * CHUNK_SIZE + ly;
        if (!this.automation.getBoulder(tx, ty) && !this.depletedBoulderTiles.has(tileKey(tx, ty))) {
          this.automation.addBoulder(tx, ty, oreId);
        }
      }
    }
  }

  private maybeSpawnWildCattleForFreshChunk(chunk: ChunkData, fromStorage: boolean): void {
    const res = trySpawnWildCattleForFreshChunk({
      playMode: this.playMode,
      fromStorage,
      cx: chunk.cx,
      cy: chunk.cy,
      cells: chunk.cells,
      worldConfig: this.worldConfig,
      spawnedChunks: this.wildCattleSpawnedChunks,
      cattle: this.cattleData.cattle,
    });
    if (res.registered) {
      this.markMetaDirty();
      if (res.spawnedCount > 0) {
        this.invalidateHeavyHudCache();
      }
    }
  }

  private maybePopulateRuinChestForFreshChunk(chunk: ChunkData, fromStorage: boolean): void {
    if (this.playMode !== 'local' || fromStorage || this.ruinSpawnedChunks.has(chunk.key)) {
      return;
    }
    const placement = getRuinRoomPlacementForChunk(chunk.cx, chunk.cy, this.worldConfig);
    if (!placement) return;
    stampRuinRoomIntoChunkCells(chunk.cells, placement);
    chunk.dirtyMesh = true;
    chunk.dirtySectorMask = 0xffff;
    chunk.dirtySave = true;
    chunk.dirtyTerrain = true;
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();

    if (this.ruinSpawnedChunks.size < 2048) {
      this.ruinSpawnedChunks.add(chunk.key);
    }
    const alreadyExists = Array.from(this.chests.values()).some(
      (c) => c.tx === placement.centerTx && c.ty === placement.centerTy,
    );
    if (!alreadyExists) {
      const chest = createChestEntity(placement.centerTx, placement.centerTy, '古代遺跡の宝箱');
      const loot = rollRuinChestLoot(
        placement.biomeId,
        placement.centerTx,
        placement.centerTy,
        this.worldConfig.seed,
      );
      for (let i = 0; i < loot.length; i++) {
        transferSlotToSlots(chest.slots, loot[i]);
      }
      this.chests.set(chest.id, chest);
      this.invalidateHeavyHudCache();
    }
    this.worldMap.syncChunk(chunk, this.resolveChestLabel);
    this.worldMap.minimapDirty = true;
    this.markMetaDirty();
  }

  private applyDepletedBouldersToChunk(chunk: ChunkData): void {
    if (this.depletedBoulderTiles.size === 0) return;
    const baseTx = chunk.cx * CHUNK_SIZE;
    const baseTy = chunk.cy * CHUNK_SIZE;
    for (const key of Array.from(this.depletedBoulderTiles)) {
      const sep = key.indexOf(',');
      if (sep < 0) continue;
      const tx = Number(key.slice(0, sep));
      const ty = Number(key.slice(sep + 1));
      if (tx >= baseTx && tx < baseTx + CHUNK_SIZE && ty >= baseTy && ty < baseTy + CHUNK_SIZE) {
        const lx = tx - baseTx;
        const ly = ty - baseTy;
        const idx = localIndex(lx, ly);
        const cell = chunk.cells[idx];
        const ovDef = getOverlayDef(getOverlayId(cell));
        if (ovDef?.isBoulder) {
          const flags = (cell >>> 28) & 0x0f;
          chunk.cells[idx] = packCell(getGroundId(cell), WallId.None, OverlayId.None, 0, flags);
          chunk.dirtySave = true;
          chunk.dirtyTerrain = true;
        }
        this.depletedBoulderTiles.delete(key);
      }
    }
  }

  private installChunk(
    cx: number,
    cy: number,
    cells: Uint32Array,
    dirtySave: boolean,
    awaitingPersistedLoad = false,
    fromStorage = false,
  ): void {
    const key = chunkKey(cx, cy);
    const chunk: ChunkData = {
      cx,
      cy,
      key,
      cells,
      dirtyMesh: true,
      dirtySave,
      dirtyTerrain: false,
      dirtySectorMask: 0xffff,
      awaitingPersistedLoad,
      pendingEditIndices: awaitingPersistedLoad ? new Set<number>() : undefined,
      generatedAt: performance.now(),
    };
    this.applyDepletedBouldersToChunk(chunk);
    if (this.playMode === 'local' && !awaitingPersistedLoad) {
      if (!fromStorage) {
        this.maybePopulateRuinChestForFreshChunk(chunk, false);
      }
      this.syncChunkOreBoulders(chunk);
      if (!fromStorage) {
        this.maybeSpawnWildCattleForFreshChunk(chunk, false);
      }
    }
    this.chunks.set(key, chunk);
    this.invalidateChunkLookupCache();
    this.worldMap.syncChunk(chunk, this.resolveChestLabel);
    this.renderer.syncChunk(chunk, this.getLoadedTileFastBound);
    this.markAdjacentChunkEdgeSectorsDirty(cx, cy);
    this.worldMap.minimapDirty = true;
    this.staticLightsDirty = true;
  }

  private markTileAndNeighborSectorsDirty(tx: number, ty: number): void {
    const entries = computeDirtyChunkSectorsForWorldTile(tx, ty);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const target = this.chunks.get(chunkKey(entry.cx, entry.cy));
      if (!target) continue;
      target.dirtyMesh = true;
      target.dirtySectorMask = (target.dirtySectorMask ?? 0) | entry.sectorMask;
    }
  }

  private markAdjacentChunkEdgeSectorsDirty(cx: number, cy: number): void {
    const entries = computeAdjacentChunkEdgeMasks(cx, cy);
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const neighbor = this.chunks.get(chunkKey(entry.cx, entry.cy));
      if (!neighbor) continue;
      neighbor.dirtyMesh = true;
      neighbor.dirtySectorMask = (neighbor.dirtySectorMask ?? 0) | entry.sectorMask;
    }
  }

  public setMinimapCanvas(canvas: HTMLCanvasElement | null): void {
    this.worldMap.setMinimapCanvas(canvas);
    this.worldMap.renderMinimap(
      this.player.x,
      this.player.y,
      this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
      this.playMode === 'online' ? this.onlineAllies : [],
    );
  }

  public getHasExistingSave(): boolean {
    return this.hasExistingSave;
  }

  public getSeed(): number {
    return this.worldConfig.seed;
  }

  public setPhase(phase: GamePhase): void {
    this.phase = phase;
    document.body.dataset.state = phase;
    if (phase === 'playing') {
      this.input.setModalOpen(this.activeModal !== 'none');
      this.input.clearHeld();
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    } else if (phase === 'paused' || phase === 'gameover' || phase === 'title') {
      this.activeModal = 'none';
      this.openChestId = null;
      this.input.setModalOpen(false);
      this.input.clearHeld();
      if (phase === 'paused' && this.playMode === 'local') {
        void this.saveAll(false);
      }
      if (phase === 'title' && this.playMode === 'online') {
        this.disconnectOnline();
      }
    }
    this.emitHud(true);
  }

  private handleEscapeOrPause(): void {
    if (this.phase === 'playing' && this.activeModal !== 'none') {
      this.setActiveModal('none');
      return;
    }
    this.togglePause();
  }

  public setActiveModal(modal: ActiveModal): void {
    if (this.playMode === 'online' && modal !== 'none' && !isOnlineModalSupported(modal)) {
      this.showToast('この機能はシングルプレイ専用です');
      return;
    }
    const wasOpen = this.activeModal !== 'none';
    this.activeModal = modal;
    this.input.setModalOpen(modal !== 'none');
    this.input.clearHeld();
    if (modal !== 'inventory') {
      this.openChestId = null;
    }
    if (modal !== 'crafting') {
      this.craftStationCoords = null;
    }
    if (modal === 'none') {
      if (wasOpen) {
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        this.postModalClickGuardUntilMs = nowMs + 180;
      }
      this.input.pointerInside = false;
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      this.refreshSmartHoverPreview();
    }
    this.emitHud(true);
  }

  private refreshSmartHoverPreview(): void {
    const heldSlot = this.player.hotbar[this.player.selectedHotbarIndex];
    const heldItem = heldSlot ? getItemDef(heldSlot.itemId) : undefined;
    const smart = selectSmartMobileTarget({
      playerX: this.player.x,
      playerY: this.player.y,
      facingX: this.player.facingX,
      facingY: this.player.facingY,
      aimRange: heldItem?.isRanged ? 10.5 : (heldItem?.attackRange ?? 2.4),
      miningReach: MINING_CONFIG.baseMiningReachTiles,
      preferCombat: heldItem?.category === 'weapon',
      enemies: (this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies)
        .filter((e) => e.state !== 'dying')
        .map((e) => ({ x: e.x, y: e.y, radius: e.radius })),
      isMineableWallAt: (mx, my) => {
        const wId = getWallId(this.getTile(mx, my));
        if (wId === WallId.None || wId === WallId.Obsidian) return false;
        if (wId === WallId.GreatBarrier && !this.greatBarrierUnlocked) return false;
        return true;
      },
    });
    this.hoveredTile = { x: smart.tx, y: smart.ty };
    const dist = Math.hypot(smart.tx + 0.5 - this.player.x, smart.ty + 0.5 - this.player.y);
    const hasWall = getWallId(this.getTile(smart.tx, smart.ty)) !== WallId.None;
    this.renderer.updateHoverCursor(
      smart.tx,
      smart.ty,
      dist <= MINING_CONFIG.baseMiningReachTiles,
      hasWall,
    );
  }

  public toggleModal(modal: ActiveModal): void {
    if (this.phase !== 'playing') return;
    if (this.activeModal === modal) {
      this.setActiveModal('none');
    } else {
      this.setActiveModal(modal);
    }
  }

  public openHandOrNearbyCrafting(): void {
    if (this.phase !== 'playing') return;
    if (this.activeModal === 'crafting') {
      this.setActiveModal('none');
      return;
    }
    // Check if standing near a placed station (within 3.5 tiles) to auto-connect highest tier
    let bestKind: 'hand' | 'workbench' | 'furnace' | 'reinforce' = 'hand';
    let bestTier = 0;
    let bestCoords: { x: number; y: number } | null = null;
    const px = Math.floor(this.player.x);
    const py = Math.floor(this.player.y);

    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const tx = px + dx;
        const ty = py + dy;
        const ovId = getOverlayId(this.getLoadedTileFast(tx, ty));
        const ov = getOverlayDef(ovId);
        if (!ov?.isStation || ov.stationKind === 'cooking') continue;
        if (ov.stationKind === 'workbench' && (ov.workbenchTier ?? 1) > bestTier) {
          bestKind = 'workbench';
          bestTier = ov.workbenchTier ?? 1;
          bestCoords = { x: tx, y: ty };
        } else if (bestKind === 'hand' && ov.stationKind) {
          bestKind = ov.stationKind;
          bestTier = ov.workbenchTier ?? 0;
          bestCoords = { x: tx, y: ty };
        }
      }
    }

    this.craftStationKind = bestKind;
    this.craftStationTier = bestTier;
    this.craftStationCoords = bestCoords;
    this.setActiveModal('crafting');
  }

  public openStationCrafting(
    kind: 'hand' | 'workbench' | 'furnace' | 'reinforce',
    tier: number,
    coords: { x: number; y: number } | null,
  ): void {
    this.craftStationKind = kind;
    this.craftStationTier = tier;
    this.craftStationCoords = coords;
    this.setActiveModal('crafting');
  }

  private getNearbyStationFlags(): {
    hasFurnace: boolean;
    hasReinforce: boolean;
    hasCookingPot: boolean;
  } {
    const px = Math.floor(this.player.x);
    const py = Math.floor(this.player.y);
    const qx = Math.floor(this.player.x * 4);
    const qy = Math.floor(this.player.y * 4);
    const key = `${qx},${qy},${this.worldTileMutationVersion}`;
    if (key === this.cachedNearbyStationsKey) {
      return this.cachedNearbyStations;
    }
    let hasFurnace = false;
    let hasReinforce = false;
    let hasCookingPot = false;
    const maxDist = 4.5;

    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const tx = px + dx;
        const ty = py + dy;
        if (Math.hypot(tx + 0.5 - this.player.x, ty + 0.5 - this.player.y) > maxDist) continue;
        const ovId = getOverlayId(this.getLoadedTileFast(tx, ty));
        const ov = getOverlayDef(ovId);
        if (!ov?.isStation) continue;
        if (ov.stationKind === 'furnace') hasFurnace = true;
        else if (ov.stationKind === 'reinforce') hasReinforce = true;
        else if (ov.stationKind === 'cooking') hasCookingPot = true;
      }
    }
    this.cachedNearbyStationsKey = key;
    this.cachedNearbyStations = { hasFurnace, hasReinforce, hasCookingPot };
    return this.cachedNearbyStations;
  }

  public openChest(chestId: string): void {
    if (!this.chests.has(chestId)) return;
    this.openChestId = chestId;
    if (this.playMode === 'online' && this.onlineStatus === 'connected') {
      this.netClient.send({ type: 'chest_open', chestId });
    }
    this.setActiveModal('inventory');
  }

  public setTitleSelectedMode(mode: 'online' | 'local'): void {
    this.titleSelectedMode = mode;
  }

  public startGame(newSeed?: number): void {
    if (this.playMode === 'online') {
      this.disconnectOnline();
    }
    this.playMode = 'local';
    this.userRequestedStart = true;
    this.audio.unlock();
    if (this.localWorldDirtyAfterOnline) {
      this.localWorldDirtyAfterOnline = false;
      this.bootstrapDone = false;
      this.bootstrapGeneration++;
      this.chunks.clear();
      this.invalidateChunkLookupCache();
      this.lastAppearanceInvVersion = -1;
      this.lastTickBiomeKey = '';
      this.pendingChunks.clear();
      this.pendingChunkInstallQueue = [];
      this.pendingInstallKeys.clear();
      this.wallDamage.clear();
      this.chests.clear();
      this.openChestId = null;
      this.worldMap.clear();
      this.renderer.clearChunks();
      this.invalidateHeavyHudCache();
      void this.bootstrapPersistence(true);
      return;
    }
    if (
      typeof newSeed === 'number' &&
      Number.isFinite(newSeed) &&
      newSeed !== this.worldConfig.seed &&
      !this.hasExistingSave
    ) {
      this.worldConfig.seed = Math.floor(Math.abs(newSeed)) || 20260417;
      void this.resetWorldWithSeed(this.worldConfig.seed, true);
      return;
    }
    if (!this.bootstrapDone) {
      return;
    }
    this.setPhase('playing');
  }

  public startOnlineGame(nickname?: string): void {
    this.audio.unlock();
    this.playMode = 'online';
    this.localWorldDirtyAfterOnline = true;
    this.bootstrapGeneration++; // Cancel any in-flight local bootstrap writes
    this.userRequestedStart = false;

    this.chunks.clear();
    this.invalidateChunkLookupCache();
    this.lastAppearanceInvVersion = -1;
    this.lastTickBiomeKey = '';
    this.onlineServerChunks.clear();
    this.pendingChunks.clear();
    this.pendingChunkInstallQueue = [];
    this.pendingInstallKeys.clear();
    this.wallDamage.clear();
    this.chests.clear();
    this.droppedItems = [];
    this.automation.clear();
    this.cattleData = { cattle: [], troughs: [], saps: [] };
    this.wildCattleSpawnedChunks.clear();
    this.ruinSpawnedChunks.clear();
    this.defeatedBossIds.clear();
    this.socketedCoreIds.clear();
    this.unlockedSoulIds.clear();
    this.activeSoulIds.clear();
    this.greatBarrierUnlocked = false;
    this.pouches = createInitialPouches();
    this.cookingPot = { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
    this.depletedBoulderTiles.clear();
    this.hudProgressVersion++;
    this.invalidatePlayerStats();
    this.combat.reset();
    this.dashState = createInitialDashState();
    this.predictionBuffer.reset();
    this.remotePlayers = [];
    this.onlineAllies = [];
    this.onlineEnemies = [];
    this.onlineEnemyPrevPos.clear();
    this.onlineProjectiles = [];
    this.onlineDrops = [];
    this.onlineActiveBoss = null;
    this.onlineLastSnapMs = performance.now();
    this.onlineLastBlockSent = false;
    this.onlineSelfDead = false;
    this.onlineRespawnPendingUntilMs = 0;
    this.onlineSelfArmor = null;
    this.onlineSelfBlockReduction = null;
    this.onlineSelfMoveSpeedMult = 1;
    this.chatMessages = [];
    this.chatOpenSignal = 0;
    this.onlinePlayerId = null;
    this.onlinePlayerCount = 0;
    this.onlineMoveAccum.reset();
    this.onlineLogicX = 0;
    this.onlineLogicY = 0;
    this.onlineVisualErrorX = 0;
    this.onlineVisualErrorY = 0;
    this.onlineVisualVx = 0;
    this.onlineVisualVy = 0;
    this.onlinePlaceCooldownUntilMs = 0;
    this.pendingOnlineMineTools = [];
    this.pendingOnlineCraftRecipeIds = [];
    this.pendingOnlineDash = false;
    this.onlineDashPreInvuln = null;
    this.worldMap.clear();
    this.renderer.clearChunks();
    this.renderer.clearRemotePlayers();
    this.renderer.floatingText.clear();
    this.invalidateHeavyHudCache();

    this.player = this.createDefaultPlayer();
    this.onlineLogicX = this.player.x;
    this.onlineLogicY = this.player.y;
    this.activeModal = 'none';
    this.openChestId = null;
    this.input.setModalOpen(false);
    this.onlineStatus = 'connecting';
    this.netClient.connect(nickname);
    this.setPhase('playing');
  }

  public disconnectOnline(): void {
    this.netClient.disconnect();
    this.onlineStatus = 'disconnected';
    this.onlinePlayerId = null;
    this.onlinePlayerCount = 0;
    this.remotePlayers = [];
    this.onlineAllies = [];
    this.onlineEnemies = [];
    this.onlineEnemyPrevPos.clear();
    this.onlineProjectiles = [];
    this.onlineDrops = [];
    this.onlineActiveBoss = null;
    this.onlineLastBlockSent = false;
    this.onlineSelfDead = false;
    this.onlineRespawnPendingUntilMs = 0;
    this.onlineSelfArmor = null;
    this.onlineSelfBlockReduction = null;
    this.onlineSelfMoveSpeedMult = 1;
    this.player.activeFoodBuff = null;
    this.chatMessages = [];
    this.onlineServerChunks.clear();
    this.chunks.clear();
    this.invalidateChunkLookupCache();
    this.lastAppearanceInvVersion = -1;
    this.lastTickBiomeKey = '';
    this.pendingChunks.clear();
    this.pendingChunkInstallQueue = [];
    this.pendingInstallKeys.clear();
    this.wallDamage.clear();
    this.chests.clear();
    this.automation.clear();
    this.openChestId = null;
    this.pendingOnlineMineTools = [];
    this.pendingOnlineCraftRecipeIds = [];
    this.onlineVisualErrorX = 0;
    this.onlineVisualErrorY = 0;
    this.onlineVisualVx = 0;
    this.onlineVisualVy = 0;
    this.onlineMoveAccum.reset();
    this.predictionBuffer.reset();
    this.worldMap.clear();
    this.renderer.clearChunks();
    this.renderer.clearRemotePlayers();
    this.renderer.floatingText.clear();
    this.invalidatePlayerStats();
    this.invalidateHeavyHudCache();
    this.playMode = 'local';
  }

  public sendChat(text: string): void {
    if (this.playMode !== 'online' || this.onlineStatus !== 'connected') return;
    const trimmed = text.trim();
    if (!trimmed) return;
    this.netClient.send({ type: 'chat', text: trimmed });
  }

  public warpToHome(): void {
    if (this.phase !== 'playing' || this.activeModal !== 'none') return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') return;
      this.netClient.send({ type: 'warp_home' });
      return;
    }
    void this.teleportTo(0, 3);
  }

  public warpToArena(bossId: string, tx: number, ty: number): void {
    if (this.phase !== 'playing') return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      this.netClient.send({ type: 'warp_arena', bossId });
      return;
    }
    void this.teleportTo(tx, ty);
  }

  public warpToAlly(targetPlayerId: string): { ok: boolean; error?: string } {
    if (this.phase !== 'playing') {
      return { ok: false, error: 'プレイ中のみワープできます' };
    }
    if (this.playMode !== 'online') {
      return { ok: false, error: 'オンラインモード専用機能です' };
    }
    if (this.onlineStatus !== 'connected') {
      const msg = 'サーバーへ接続中です';
      this.showToast(msg);
      return { ok: false, error: msg };
    }
    if (this.onlineSelfDead || this.player.hp <= 0) {
      const msg = '戦闘不能中はワープできません';
      this.showToast(msg);
      return { ok: false, error: msg };
    }
    const ally = this.onlineAllies.find((a) => a.playerId === targetPlayerId);
    if (!ally) {
      const msg = '対象の味方が見つかりません';
      this.showToast(msg);
      return { ok: false, error: msg };
    }
    const sent = this.netClient.send({ type: 'warp_ally', targetPlayerId });
    if (!sent) {
      const msg = 'ワープ要求を送信できませんでした';
      this.showToast(msg);
      return { ok: false, error: msg };
    }
    return { ok: true };
  }

  private consumeOnlineItem(itemId: string): void {
    const selIdx = this.player.selectedHotbarIndex;
    const tryConsume = (slots: (InventorySlot | null)[], idx: number): boolean => {
      const slot = slots[idx];
      if (!slot || slot.itemId !== itemId || slot.count <= 0) return false;
      slot.count -= 1;
      if (slot.count <= 0) slots[idx] = null;
      return true;
    };
    if (tryConsume(this.player.hotbar, selIdx)) return;
    for (let i = 0; i < this.player.hotbar.length; i++) {
      if (tryConsume(this.player.hotbar, i)) return;
    }
    for (let i = 0; i < this.player.inventory.length; i++) {
      if (tryConsume(this.player.inventory, i)) return;
    }
  }

  private decodeServerChunkCells(base64: string): Uint32Array | null {
    try {
      const bin = atob(base64);
      const expectedBytes = SERVER_CHUNK_SIZE * SERVER_CHUNK_SIZE * 4;
      if (bin.length !== expectedBytes) return null;
      const bytes = new Uint8Array(expectedBytes);
      for (let i = 0; i < expectedBytes; i++) {
        bytes[i] = bin.charCodeAt(i);
      }
      return new Uint32Array(bytes.buffer);
    } catch {
      return null;
    }
  }

  private applyOnlineChunkData(
    scx: number,
    scy: number,
    cellsBase64: string,
    dirs?: Array<{ tx: number; ty: number; dir: Direction }>,
  ): void {
    const serverCells = this.decodeServerChunkCells(cellsBase64);
    if (!serverCells) return;

    const rcx = Math.floor(scx / 4);
    const rcy = Math.floor(scy / 4);
    const subX = ((scx % 4) + 4) % 4;
    const subY = ((scy % 4) + 4) % 4;
    const renderKey = chunkKey(rcx, rcy);

    let renderChunk = this.chunks.get(renderKey);
    if (!renderChunk) {
      renderChunk = {
        cx: rcx,
        cy: rcy,
        key: renderKey,
        cells: new Uint32Array(CHUNK_SIZE * CHUNK_SIZE),
        dirtyMesh: true,
        dirtySectorMask: 0,
        dirtySave: false,
        generatedAt: Date.now(),
      };
      this.chunks.set(renderKey, renderChunk);
      this.invalidateChunkLookupCache();
    }

    const dirMap = dirs && dirs.length > 0 ? new Map<string, Direction>() : null;
    if (dirMap && dirs) {
      for (const entry of dirs) {
        dirMap.set(tileKey(entry.tx, entry.ty), entry.dir);
      }
    }

    const dstCells = renderChunk.cells;
    const baseTx = scx * SERVER_CHUNK_SIZE;
    const baseTy = scy * SERVER_CHUNK_SIZE;
    const baseLx = subX * SERVER_CHUNK_SIZE;
    const baseLy = subY * SERVER_CHUNK_SIZE;

    let devicesChanged = false;
    for (let sy = 0; sy < SERVER_CHUNK_SIZE; sy++) {
      const dstRow = (baseLy + sy) * CHUNK_SIZE + baseLx;
      const srcRow = sy * SERVER_CHUNK_SIZE;
      const ty = baseTy + sy;
      for (let sx = 0; sx < SERVER_CHUNK_SIZE; sx++) {
        const tx = baseTx + sx;
        const cell = setCellExplored(serverCells[srcRow + sx]);
        dstCells[dstRow + sx] = cell;
        this.worldMap.updateTile(tx, ty, cell, false, this.resolveChestLabel);
        const ovId = getOverlayId(cell);
        const devKind = overlayToDeviceKind(ovId);
        if (devKind) {
          const syncedDir = dirMap?.get(tileKey(tx, ty)) ?? 1;
          const dev = this.automation.addDevice(tx, ty, devKind, syncedDir, true);
          if (devKind === 'electric_door' && dev) {
            dev.power = 1;
          }
          devicesChanged = true;
        } else if (this.automation.getDevice(tx, ty)) {
          this.automation.removeDevice(tx, ty, true);
          devicesChanged = true;
        }
      }
    }
    if (devicesChanged) {
      this.automation.evaluatePowerNetwork();
    }

    renderChunk.dirtyMesh = true;
    let onlineMask = 1 << (subY * 4 + subX);
    if (subX > 0) onlineMask |= 1 << (subY * 4 + (subX - 1));
    if (subX < 3) onlineMask |= 1 << (subY * 4 + (subX + 1));
    if (subY > 0) onlineMask |= 1 << ((subY - 1) * 4 + subX);
    if (subY < 3) onlineMask |= 1 << ((subY + 1) * 4 + subX);
    renderChunk.dirtySectorMask = (renderChunk.dirtySectorMask ?? 0) | onlineMask;
    if (subX === 0 || subX === 3 || subY === 0 || subY === 3) {
      this.markAdjacentChunkEdgeSectorsDirty(rcx, rcy);
    }
    this.onlineServerChunks.set(serverChunkKey(scx, scy), { scx, scy });
    this.worldTileMutationVersion++;
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
    this.worldMap.bumpRevision();
    this.worldMap.minimapDirty = true;
  }

  private unloadOnlineChunk(scx: number, scy: number): void {
    this.onlineServerChunks.delete(serverChunkKey(scx, scy));
    pruneWallDamageForServerChunk(this.wallDamage, scx, scy);
    // [M-2] Clean up client chest & automation device caches residing inside the unloaded server chunk
    let chestRemoved = false;
    for (const [chestId, chest] of this.chests.entries()) {
      if (
        Math.floor(chest.tx / SERVER_CHUNK_SIZE) === scx &&
        Math.floor(chest.ty / SERVER_CHUNK_SIZE) === scy
      ) {
        this.chests.delete(chestId);
        if (this.openChestId === chestId) {
          this.openChestId = null;
        }
        chestRemoved = true;
      }
    }
    let devicesRemoved = false;
    for (const dev of Array.from(this.automation.devices.values())) {
      if (
        Math.floor(dev.tx / SERVER_CHUNK_SIZE) === scx &&
        Math.floor(dev.ty / SERVER_CHUNK_SIZE) === scy
      ) {
        this.automation.removeDevice(dev.tx, dev.ty, true);
        devicesRemoved = true;
      }
    }
    if (devicesRemoved) {
      this.automation.evaluatePowerNetwork();
    }
    if (chestRemoved) {
      this.invalidateHeavyHudCache();
    }
    const rcx = Math.floor(scx / 4);
    const rcy = Math.floor(scy / 4);
    const subX = ((scx % 4) + 4) % 4;
    const subY = ((scy % 4) + 4) % 4;
    const renderKey = chunkKey(rcx, rcy);
    const renderChunk = this.chunks.get(renderKey);
    if (!renderChunk) return;

    // Check if any other 16x16 server chunk still belongs to this 64x64 render chunk
    let hasRemaining = false;
    for (const entry of this.onlineServerChunks.values()) {
      if (Math.floor(entry.scx / 4) === rcx && Math.floor(entry.scy / 4) === rcy) {
        hasRemaining = true;
        break;
      }
    }

    if (!hasRemaining) {
      this.renderer.removeChunk(renderKey);
      this.chunks.delete(renderKey);
      this.invalidateChunkLookupCache();
      this.markAdjacentChunkEdgeSectorsDirty(rcx, rcy);
      return;
    }

    const baseLx = subX * SERVER_CHUNK_SIZE;
    const baseLy = subY * SERVER_CHUNK_SIZE;
    for (let sy = 0; sy < SERVER_CHUNK_SIZE; sy++) {
      const dstRow = (baseLy + sy) * CHUNK_SIZE + baseLx;
      renderChunk.cells.fill(0, dstRow, dstRow + SERVER_CHUNK_SIZE);
    }
    renderChunk.dirtyMesh = true;
    let unloadMask = 1 << (subY * 4 + subX);
    if (subX > 0) unloadMask |= 1 << (subY * 4 + (subX - 1));
    if (subX < 3) unloadMask |= 1 << (subY * 4 + (subX + 1));
    if (subY > 0) unloadMask |= 1 << ((subY - 1) * 4 + subX);
    if (subY < 3) unloadMask |= 1 << ((subY + 1) * 4 + subX);
    renderChunk.dirtySectorMask = (renderChunk.dirtySectorMask ?? 0) | unloadMask;
    if (subX === 0 || subX === 3 || subY === 0 || subY === 3) {
      this.markAdjacentChunkEdgeSectorsDirty(rcx, rcy);
    }
    this.worldTileMutationVersion++;
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
  }

  private handleOnlineServerMessage(msg: ServerToClientMessage): void {
    switch (msg.type) {
      case 'welcome': {
        if (
          typeof msg.protocolVersion === 'number' &&
          msg.protocolVersion !== PROTOCOL_VERSION
        ) {
          this.showToast('サーバーのプロトコル版数が更新されました。ページを再読み込みしてください');
        }
        const isReconnect = this.onlinePlayerId !== null || this.onlineServerChunks.size > 0;
        if (isReconnect) {
          this.chunks.clear();
          this.invalidateChunkLookupCache();
          this.lastAppearanceInvVersion = -1;
          this.lastTickBiomeKey = '';
          this.onlineServerChunks.clear();
          this.chests.clear();
          this.automation.clear();
          this.openChestId = null;
          this.remotePlayers = [];
          this.onlineEnemies = [];
          this.onlineEnemyPrevPos.clear();
          this.onlineProjectiles = [];
          this.onlineDrops = [];
          this.onlineActiveBoss = null;
          this.wallDamage.clear();
          this.worldMap.clear();
          this.renderer.clearChunks();
          this.renderer.clearRemotePlayers();
        }
        this.onlinePlayerId = msg.playerId;
        this.onlineNickname = msg.nickname;
        this.onlinePlayerCount = msg.onlineCount;
        this.onlineMoveAccum.reset();
        this.onlineTeleportEpoch = msg.teleportEpoch ?? 0;
        this.onlineVisualErrorX = 0;
        this.onlineVisualErrorY = 0;
        this.onlineVisualVx = 0;
        this.onlineVisualVy = 0;
        this.onlinePlaceCooldownUntilMs = 0;
        this.pendingOnlineMineTools = [];
        this.pendingOnlineCraftRecipeIds = [];
        this.pendingOnlineDash = false;
        this.onlineDashPreInvuln = null;
        this.socketedCoreIds = new Set(msg.socketedCoreIds ?? []);
        if (msg.defeatedBossIds) {
          this.defeatedBossIds = new Set(msg.defeatedBossIds);
          this.unlockedSoulIds = new Set(
            ALL_BOSSES.filter((b) => b.soulId && this.defeatedBossIds.has(b.id)).map(
              (b) => b.soulId!,
            ),
          );
        }
        this.hudProgressVersion++;
        this.greatBarrierUnlocked = Boolean(msg.greatBarrierUnlocked);
        this.worldConfig = { ...DEFAULT_WORLD_CONFIG, seed: msg.seed, hardMode: false };
        this.player.x = msg.x;
        this.player.y = msg.y;
        this.onlineLogicX = msg.x;
        this.onlineLogicY = msg.y;
        this.player.vx = 0;
        this.player.vy = 0;
        this.player.hp = msg.hp;
        this.player.maxHp = msg.maxHp;
        this.onlineSelfDead = Boolean(msg.dead);
        this.onlineRespawnPendingUntilMs = 0;
        this.onlineSelfArmor = null;
        this.onlineSelfBlockReduction = null;
        this.onlineSelfMoveSpeedMult = 1;
        this.player.activeFoodBuff = sanitizeActiveFoodBuff(msg.inventoryState?.activeFoodBuff);
        this.onlineLastBlockSent = false;
        this.player.blocking = false;
        if (this.onlineSelfDead) {
          this.setPhase('gameover');
        }
        if (msg.inventoryState) {
          this.player.hotbar = msg.inventoryState.hotbar;
          this.player.inventory = msg.inventoryState.inventory;
          this.player.loadouts = msg.inventoryState.loadouts;
          this.player.activeLoadoutIndex = Math.max(0, Math.min(2, msg.inventoryState.activeLoadoutIndex));
          this.player.selectedHotbarIndex = Math.max(0, Math.min(9, msg.inventoryState.selectedHotbarIndex));
          this.player.tilesMined = msg.inventoryState.tilesMined;
          this.player.blocksPlaced = msg.inventoryState.blocksPlaced;
          this.player.permanentMaxHpBonus = msg.inventoryState.permanentMaxHpBonus ?? 0;
          this.player.consumedPermanentHpIds = [
            ...(msg.inventoryState.consumedPermanentHpIds ?? []),
          ];
          this.invalidatePlayerStats();
          this.invalidateHeavyHudCache();
        }
        this.predictionBuffer.reset();
        this.showToast(
          isReconnect ? `共有ワールドへ再接続 (${msg.nickname})` : `共有ワールドへ接続 (${msg.nickname})`,
        );
        this.emitHud(true);
        break;
      }
      case 'chunk_data': {
        this.applyOnlineChunkData(msg.cx, msg.cy, msg.cellsBase64, msg.dirs);
        break;
      }
      case 'chunk_unload': {
        this.unloadOnlineChunk(msg.cx, msg.cy);
        break;
      }
      case 'tile_delta': {
        const prevCell = this.getLoadedTileFast(msg.tx, msg.ty);
        const prevWallDef = getWallDef(getWallId(prevCell));
        const prevOvId = getOverlayId(prevCell);
        const nextCell = setCellExplored(msg.cell);

        const rcx = worldToChunkCoord(msg.tx);
        const rcy = worldToChunkCoord(msg.ty);
        const renderChunk = this.chunks.get(chunkKey(rcx, rcy));
        if (renderChunk) {
          const lx = worldToLocalCoord(msg.tx);
          const ly = worldToLocalCoord(msg.ty);
          renderChunk.cells[localIndex(lx, ly)] = nextCell;
          this.markTileAndNeighborSectorsDirty(msg.tx, msg.ty);
          this.worldMap.updateTile(msg.tx, msg.ty, nextCell, true, this.resolveChestLabel);
          this.worldTileMutationVersion++;
          this.staticLightsDirty = true;
          this.renderer.lighting.markDirty();
          this.worldMap.minimapDirty = true;
        }

        const nextOvId = getOverlayId(nextCell);
        const nextDevKind = overlayToDeviceKind(nextOvId);
        if (nextDevKind) {
          const dev = this.automation.addDevice(msg.tx, msg.ty, nextDevKind, msg.dir ?? 1);
          if (nextDevKind === 'electric_door' && dev) {
            dev.power = 1;
          }
        } else if (overlayToDeviceKind(prevOvId)) {
          this.automation.removeDevice(msg.tx, msg.ty);
        }

        // H-2: Sync authoritative wall HP cache (and clear on break or wall regen)
        const dmgKey = tileDamageKey(msg.tx, msg.ty);
        if (msg.destroyed) {
          this.wallDamage.delete(dmgKey);
        } else if (msg.damaged && typeof msg.remainingHp === 'number' && typeof msg.maxHp === 'number') {
          this.wallDamage.set(dmgKey, {
            tx: msg.tx,
            ty: msg.ty,
            currentHp: msg.remainingHp,
            maxHp: msg.maxHp,
            lastHitTime: this.simTimeSec,
          });
        } else if (getDamageStage(nextCell) === 0 && !msg.damaged && !msg.destroyed) {
          this.wallDamage.delete(dmgKey);
        }

        const dx = msg.tx + 0.5 - this.player.x;
        const dy = msg.ty + 0.5 - this.player.y;
        const isSelf = msg.actorId === this.onlinePlayerId;
        const chipHex = prevWallDef?.baseHex ?? '#d97706';

        // P4-09: Acknowledge matching pending mine tool by actionSeq (with coord fallback + TTL prune).
        // Server inventory_sync is authoritative for durability & drops (P2-08); do not mutate slots here.
        const acknowledgeMatchedMineTool = (): void => {
          resolveMineToolEntry(
            this.pendingOnlineMineTools,
            { actionSeq: msg.actionSeq, tx: msg.tx, ty: msg.ty },
            performance.now(),
          );
        };

        if (msg.resisted) {
          if (isSelf) {
            acknowledgeMatchedMineTool();
            this.audio.playMineHit(1, true, dx, dy);
            this.renderer.spawnParticles(msg.tx + 0.5, 0.55, msg.ty + 0.5, '#94a3b8', 4, 2.2);
            this.renderer.spawnFloatingText(msg.tx + 0.5, 1.1, msg.ty + 0.5, '弾かれた', 'resisted');
            const heldSlot = this.player.hotbar[this.player.selectedHotbarIndex];
            if (heldSlot && heldSlot.durability !== undefined && heldSlot.durability <= 0) {
              const heldDef = getItemDef(heldSlot.itemId);
              this.showToast(`${heldDef?.name ?? 'ツール'}が破損しているため採掘できません`);
            }
          }
        } else if (msg.destroyed) {
          if (isSelf) {
            acknowledgeMatchedMineTool();
            // H-1: Award authoritative mining XP and visual drop feedback to the actor.
            // Inventory additions & tilesMined are synced authoritatively via inventory_sync (P2-08).
            if (typeof msg.xpGained === 'number' && msg.xpGained > 0) {
              this.grantSkillXp('mining', msg.xpGained);
            }
            if (isNaturalGlowMushroomHarvest(prevCell)) {
              this.grantSkillXp('farming', 2);
            }
            if (msg.drops && msg.drops.length > 0) {
              const labels: string[] = [];
              for (const drop of msg.drops) {
                if (!drop || typeof drop.itemId !== 'string' || !(drop.count > 0)) continue;
                const def = getItemDef(drop.itemId);
                if (def) labels.push(`${def.name} ×${drop.count}`);
              }
              if (labels.length > 0) {
                this.renderer.spawnFloatingText(
                  msg.tx + 0.5,
                  1.15,
                  msg.ty + 0.5,
                  `+${labels[0]}`,
                  'normal',
                );
                if (labels.length > 1) {
                  this.showToast(`獲得: ${labels.join(' / ')}`);
                }
              }
            }
            this.invalidateHeavyHudCache();
            this.renderer.addCameraTrauma(0.28);
            this.hitstopSec = 0.028;
          }
          const isOre = Boolean(getOverlayDef(prevOvId)?.isOre || prevWallDef?.dropItemId?.endsWith('_ore') || prevWallDef?.key.endsWith('_ore'));
          if (isSelf) {
            this.renderer.pulseHoverCursor(1.2);
          }
          this.audio.setMineAudioHint(1, isOre);
          this.audio.playWallBreak(prevWallDef?.soundPitch ?? 1, dx, dy);
          this.renderer.spawnParticles(msg.tx + 0.5, 0.45, msg.ty + 0.5, chipHex, 14, 3.4);
          if (isOre) {
            this.renderer.spawnParticles(msg.tx + 0.5, 0.55, msg.ty + 0.5, '#fde047', 6, 3.8);
          }
          this.emitHud(true);
        } else if (msg.damaged) {
          const isOre = Boolean(getOverlayDef(prevOvId)?.isOre || prevWallDef?.dropItemId?.endsWith('_ore') || prevWallDef?.key.endsWith('_ore'));
          if (isSelf) {
            acknowledgeMatchedMineTool();
            this.renderer.addCameraTrauma(0.1);
            this.renderer.pulseHoverCursor(0.9);
            this.emitHud(true);
          }
          const damageStage =
            typeof msg.maxHp === 'number' &&
            msg.maxHp > 0 &&
            typeof msg.remainingHp === 'number'
              ? Math.max(0, Math.min(1, (msg.maxHp - msg.remainingHp) / msg.maxHp))
              : 0.5;
          this.audio.setMineAudioHint(damageStage, isOre);
          this.audio.playMineHit(prevWallDef?.soundPitch ?? 1, false, dx, dy);
          this.renderer.spawnParticles(msg.tx + 0.5, 0.5, msg.ty + 0.5, chipHex, 6, 2.2);
          if (isOre) {
            this.renderer.spawnParticles(msg.tx + 0.5, 0.55, msg.ty + 0.5, '#fde047', 3, 2.8);
          }
        } else if (msg.placed) {
          if (isSelf) {
            this.player.blocksPlaced += 1;
            const placedItemId =
              msg.itemId ?? this.player.hotbar[this.player.selectedHotbarIndex]?.itemId;
            if (placedItemId) {
              this.consumeOnlineItem(placedItemId);
            }
            if (
              this.toastMessage &&
              (this.toastMessage.includes('リスポーン地点') ||
                this.toastMessage.includes('届きません'))
            ) {
              this.toastMessage = null;
            }
            this.invalidateHeavyHudCache();
          }
          this.audio.playPlaceBlock(false, dx, dy);
          this.renderer.spawnParticles(msg.tx + 0.5, 0.28, msg.ty + 0.5, '#fbbf24', 8, 1.8);
          this.emitHud(true);
        }
        break;
      }
      case 'state_snapshot': {
        const countChanged = this.onlinePlayerCount !== msg.onlineCount;
        this.onlinePlayerCount = msg.onlineCount;
        this.remotePlayers = msg.players;
        if (msg.allies) {
          this.onlineAllies = msg.allies;
          if (msg.allies.length > 0) {
            this.worldMap.minimapDirty = true;
            if (this.activeModal === 'worldmap') {
              this.worldMap.bumpRevision();
            }
          }
        }
        if (msg.enemies) {
          this.onlineEnemyPrevPos.clear();
          for (const prev of this.onlineEnemies) {
            this.onlineEnemyPrevPos.set(prev.uid, { x: prev.x, y: prev.y });
          }
          this.onlineEnemies = msg.enemies.map((e) => ({
            uid: e.uid,
            defId: e.defId,
            name: e.name,
            isBoss: e.isBoss,
            policy: e.policy,
            x: e.x,
            y: e.y,
            homeX: e.x,
            homeY: e.y,
            vx: e.vx,
            vy: e.vy,
            hp: e.hp,
            maxHp: e.maxHp,
            damage: 0,
            armor: 0,
            speed: 0,
            radius: e.radius,
            state: e.state,
            stateTimer: typeof e.stateTimer === 'number' ? e.stateTimer : 0,
            cooldownTimer: 0,
            hitFlashTimer: e.hitFlash ? 0.12 : 0,
            dyingTimer: e.dyingTimer,
            telegraphX: e.telegraphX,
            telegraphY: e.telegraphY,
            telegraphRadius: e.telegraphRadius,
            orbitAngle: 0,
          }));
          if (msg.enemies.length > 0) {
            this.worldMap.minimapDirty = true;
          }
          this.onlineLastSnapMs = performance.now();
        }
        if (msg.projectiles) {
          this.onlineProjectiles = msg.projectiles.map((p) => ({
            uid: p.uid,
            fromPlayer: p.fromPlayer,
            x: p.x,
            y: p.y,
            vx: p.vx,
            vy: p.vy,
            damage: 0,
            radius: p.radius,
            life: 1,
            colorHex: p.colorHex,
          }));
        }
        if (msg.drops) {
          this.onlineDrops = msg.drops.map((d) => ({
            id: d.id,
            itemId: d.itemId,
            count: d.count,
            x: d.x,
            y: d.y,
            vx: d.vx,
            vy: d.vy,
            age: 0,
          }));
        }
        if (msg.activeBoss !== undefined) {
          this.onlineActiveBoss = msg.activeBoss;
        }
        const nextEpoch = msg.self.teleportEpoch ?? this.onlineTeleportEpoch;
        if (nextEpoch !== this.onlineTeleportEpoch) {
          this.onlineTeleportEpoch = nextEpoch;
          this.onlineMoveAccum.reset();
          this.predictionBuffer.clearPending();
          this.onlineLogicX = msg.self.x;
          this.onlineLogicY = msg.self.y;
          this.onlineVisualErrorX = 0;
          this.onlineVisualErrorY = 0;
          this.onlineVisualVx = 0;
          this.onlineVisualVy = 0;
          this.player.x = msg.self.x;
          this.player.y = msg.self.y;
        } else {
          const reconciled = this.predictionBuffer.reconcile(
            this.onlineLogicX,
            this.onlineLogicY,
            msg.self.x,
            msg.self.y,
            msg.self.lastProcessedSeq,
            (tx, ty) => this.getLoadedTileFast(tx, ty),
            1.0,
            () => true,
            this.worldTileMutationVersion,
          );
          if (reconciled.snapped) {
            this.onlineMoveAccum.reset();
            this.onlineLogicX = reconciled.x;
            this.onlineLogicY = reconciled.y;
            this.onlineVisualErrorX = 0;
            this.onlineVisualErrorY = 0;
            this.onlineVisualVx = 0;
            this.onlineVisualVy = 0;
            this.player.x = reconciled.x;
            this.player.y = reconciled.y;
          } else {
            const dx = reconciled.x - this.onlineLogicX;
            const dy = reconciled.y - this.onlineLogicY;
            this.onlineLogicX = reconciled.x;
            this.onlineLogicY = reconciled.y;
            // Preserve continuous visual position; exponential decay handles minor corrections smoothly
            this.onlineVisualErrorX -= dx;
            this.onlineVisualErrorY -= dy;
          }
        }
        const prevHp = this.player.hp;
        const prevMaxHp = this.player.maxHp;
        const prevArmor = this.onlineSelfArmor;
        const prevBlockReduction = this.onlineSelfBlockReduction;
        if (typeof msg.self.armor === 'number' && Number.isFinite(msg.self.armor)) {
          this.onlineSelfArmor = msg.self.armor;
        }
        if (typeof msg.self.blockReduction === 'number' && Number.isFinite(msg.self.blockReduction)) {
          this.onlineSelfBlockReduction =
            msg.self.hasShield === false ? 0 : msg.self.blockReduction;
        } else if (msg.self.hasShield === false) {
          this.onlineSelfBlockReduction = 0;
        }
        if (typeof msg.self.moveSpeedMult === 'number' && Number.isFinite(msg.self.moveSpeedMult)) {
          this.onlineSelfMoveSpeedMult = Math.max(0.5, Math.min(2.0, msg.self.moveSpeedMult));
        } else {
          this.onlineSelfMoveSpeedMult = 1;
        }
        const defenseChanged =
          this.onlineSelfArmor !== prevArmor ||
          this.onlineSelfBlockReduction !== prevBlockReduction;
        this.player.hp = msg.self.hp;
        this.player.maxHp = msg.self.maxHp;
        const hpChanged = msg.self.hp !== prevHp;
        const maxHpChanged = msg.self.maxHp !== prevMaxHp;
        if (msg.self.hasShield === false) {
          this.player.blocking = false;
        } else if (this.onlineLastBlockSent === Boolean(msg.self.blocking)) {
          this.player.blocking = Boolean(msg.self.blocking);
        }
        const nowDead = Boolean(msg.self.dead);
        const respawnPending = performance.now() < this.onlineRespawnPendingUntilMs;
        if (!nowDead) {
          this.onlineRespawnPendingUntilMs = 0;
        }
        const effectiveDead = nowDead && !respawnPending;
        if (effectiveDead) {
          this.player.activeFoodBuff = null;
        }
        const deadChanged = effectiveDead !== this.onlineSelfDead;
        this.onlineSelfDead = effectiveDead;
        if (!effectiveDead && !deadChanged && prevHp > 0) {
          if (msg.self.hp > prevHp) {
            this.renderer.spawnFloatingText(
              this.player.x,
              1.35,
              this.player.y,
              `+${Math.round(msg.self.hp - prevHp)}`,
              'heal',
            );
            this.audio.playPickup();
          }
          if (msg.self.maxHp > prevMaxHp && prevMaxHp > 0) {
            this.renderer.spawnFloatingText(
              this.player.x,
              1.65,
              this.player.y,
              `MAX HP +${Math.round(msg.self.maxHp - prevMaxHp)}`,
              'max_hp',
            );
          }
        }
        if (deadChanged) {
          if (effectiveDead && this.phase === 'playing') {
            this.setPhase('gameover');
          } else if (!effectiveDead && this.phase === 'gameover') {
            this.setPhase('playing');
          }
        }
        if (countChanged || deadChanged || hpChanged || maxHpChanged || defenseChanged) {
          this.emitHud(true);
        }
        break;
      }
      case 'chat_message': {
        this.chatMessages = [...this.chatMessages, msg.entry].slice(-ONLINE_CHAT_HISTORY_LIMIT);
        this.emitHud(true);
        break;
      }
      case 'combat_event': {
        const dx = msg.x - this.player.x;
        const dy = msg.y - this.player.y;
        const isSelf = msg.actorId === this.onlinePlayerId;
        switch (msg.kind) {
          case 'player_slash':
            this.audio.playSwordSwing(dx, dy);
            this.renderer.spawnSlashArc(msg.x, msg.y, msg.yaw ?? 0, msg.colorHex ?? '#fde68a');
            break;
          case 'enemy_hit':
            this.audio.playEnemyHit(Boolean(msg.isCrit), dx, dy);
            this.renderer.spawnFloatingText(
              msg.x,
              1.1,
              msg.y,
              String(msg.value ?? 0),
              msg.isCrit ? 'crit' : 'normal',
            );
            this.renderer.spawnParticles(
              msg.x,
              0.5,
              msg.y,
              msg.isCrit ? '#fde047' : '#f87171',
              msg.isCrit ? 8 : 5,
              2.5,
            );
            break;
          case 'enemy_die':
            if (msg.isBoss) {
              this.renderer.spawnBossDefeatBurst(msg.x, msg.y, msg.colorHex ?? '#fbbf24');
              this.audio.playBossDefeatFanfare();
            } else {
              this.renderer.spawnParticles(msg.x, 0.55, msg.y, msg.colorHex ?? '#f97316', 14, 3.2);
            }
            if (isSelf) {
              this.player.enemiesDefeated += 1;
              this.emitHud(true);
            }
            break;
          case 'player_hurt':
            if (isSelf) {
              this.audio.playPlayerHurt();
              this.renderer.addCameraTrauma(0.28);
            }
            this.renderer.spawnFloatingText(msg.x, 1.25, msg.y, `-${msg.value ?? 0}`, 'player_hurt');
            break;
          case 'player_block':
            if (isSelf || Math.hypot(msg.x - this.player.x, msg.y - this.player.y) <= 14) {
              this.audio.playShieldBlock();
            }
            this.renderer.spawnGuardBurst(msg.x, msg.y, '#7dd3fc');
            this.renderer.spawnFloatingText(msg.x, 1.2, msg.y, 'GUARD', 'guard');
            break;
          case 'boss_spawn':
            this.audio.playBossRoar();
            if (msg.label) {
              this.showToast(`ボス出現: ${msg.label}`);
            }
            break;
          case 'pickup':
            if (isSelf && msg.itemId && (msg.count ?? 0) > 0) {
              this.audio.playPickup();
              const def = getItemDef(msg.itemId);
              this.renderer.spawnFloatingText(
                msg.x,
                1.1,
                msg.y,
                `+${def?.name ?? msg.itemId} ×${msg.count}`,
                'normal',
              );
              this.invalidateHeavyHudCache();
              this.emitHud(true);
            }
            break;
        }
        break;
      }
      case 'chest_sync': {
        const chest = msg.chest;
        this.chests.set(chest.id, {
          id: chest.id,
          tx: chest.tx,
          ty: chest.ty,
          label: chest.label,
          ...(chest.locked ? { locked: true } : {}),
          slots: chest.slots.map((s) => (s ? { ...s } : null)),
        });
        this.worldMap.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest, this.resolveChestLabel);
        this.worldMap.bumpRevision();
        this.invalidateHeavyHudCache();
        this.emitHud(true);
        break;
      }
      case 'chest_remove': {
        const removed = this.chests.get(msg.chestId);
        this.chests.delete(msg.chestId);
        if (this.openChestId === msg.chestId) {
          this.openChestId = null;
        }
        if (removed) {
          this.worldMap.syncMarkerAt(removed.tx, removed.ty, OverlayId.None, this.resolveChestLabel);
          this.worldMap.bumpRevision();
        }
        this.invalidateHeavyHudCache();
        this.emitHud(true);
        break;
      }
      case 'inventory_sync': {
        const prevSelectedIdx = this.player.selectedHotbarIndex;
        const prevHeldSlot = this.player.hotbar[prevSelectedIdx];
        const nextSelectedIdx = Math.max(0, Math.min(9, msg.inventoryState.selectedHotbarIndex));
        const nextHeldSlot = msg.inventoryState.hotbar[nextSelectedIdx];
        if (
          prevHeldSlot &&
          nextHeldSlot &&
          prevHeldSlot.itemId === nextHeldSlot.itemId &&
          prevHeldSlot.durability !== undefined &&
          prevHeldSlot.durability > 0 &&
          nextHeldSlot.durability !== undefined &&
          nextHeldSlot.durability <= 0
        ) {
          const brokenDef = getItemDef(nextHeldSlot.itemId);
          this.showToast(
            `${brokenDef?.name ?? 'ツール'}の耐久が0になりました! 修理するか別のツールに切替えてください`,
          );
        }
        this.player.hotbar = msg.inventoryState.hotbar;
        this.player.inventory = msg.inventoryState.inventory;
        this.player.loadouts = msg.inventoryState.loadouts;
        this.player.activeLoadoutIndex = Math.max(0, Math.min(2, msg.inventoryState.activeLoadoutIndex));
        this.player.selectedHotbarIndex = nextSelectedIdx;
        this.player.tilesMined = msg.inventoryState.tilesMined;
        this.player.blocksPlaced = msg.inventoryState.blocksPlaced;
        if (msg.inventoryState.permanentMaxHpBonus !== undefined) {
          this.player.permanentMaxHpBonus = msg.inventoryState.permanentMaxHpBonus;
        }
        if (msg.inventoryState.consumedPermanentHpIds !== undefined) {
          this.player.consumedPermanentHpIds = [...msg.inventoryState.consumedPermanentHpIds];
        }
        if (msg.inventoryState.activeFoodBuff !== undefined) {
          this.player.activeFoodBuff = sanitizeActiveFoodBuff(msg.inventoryState.activeFoodBuff);
        }
        this.invalidatePlayerStats();
        const onlineStats = computeOnlinePlayerCombatStats({
          hotbar: this.player.hotbar,
          inventory: this.player.inventory,
          loadouts: this.player.loadouts,
          activeLoadoutIndex: this.player.activeLoadoutIndex,
          selectedHotbarIndex: this.player.selectedHotbarIndex,
          tilesMined: this.player.tilesMined,
          blocksPlaced: this.player.blocksPlaced,
          permanentMaxHpBonus: this.player.permanentMaxHpBonus,
          consumedPermanentHpIds: this.player.consumedPermanentHpIds,
          activeFoodBuff: this.player.activeFoodBuff,
        });
        this.player.maxHp = onlineStats.maxHp;
        this.player.hp = Math.min(this.player.hp, onlineStats.maxHp);
        this.hudInventoryVersion++;
        this.invalidateHeavyHudCache();
        this.emitHud(true);
        break;
      }
      case 'action_feedback': {
        if (msg.action === 'craft') {
          const times = Math.max(1, msg.craftedTimes ?? 1);
          const pendingIdx = msg.itemId
            ? this.pendingOnlineCraftRecipeIds.findIndex(
                (rid) => RECIPE_DEFS.get(rid)?.outputItemId === msg.itemId,
              )
            : -1;
          const matchedRecipe =
            pendingIdx >= 0
              ? RECIPE_DEFS.get(this.pendingOnlineCraftRecipeIds.splice(pendingIdx, 1)[0])
              : undefined;
          const craftXp = matchedRecipe
            ? getRecipeCraftingXp(matchedRecipe as { id: string; noCraftingXp?: boolean }, times)
            : msg.itemId === 'wood_wall' || msg.itemId === 'wood_wall_block'
              ? 0
              : Math.min(40, times * (times > 1 ? 2 : 3));
          if (craftXp > 0) {
            this.grantSkillXp('crafting', craftXp);
          }
          this.audio.playCraftChime();
          const outName = msg.label ?? (msg.itemId ? getItemDef(msg.itemId)?.name ?? msg.itemId : 'アイテム');
          const verb = times > 1 ? '一括製作しました' : '製作しました';
          this.showToast(`${outName} ×${msg.count ?? 1} を${verb}`);
          this.emitHud(true);
        } else if (msg.action === 'craft_all_ingots') {
          const total = Math.max(1, msg.count ?? 1);
          this.grantSkillXp('crafting', Math.min(40, total * 2));
          this.audio.playCraftChime();
          this.showToast(
            msg.summary
              ? `インゴット一括製作: ${msg.summary} (計${total}個)`
              : `インゴットを計${total}個精錬しました`,
          );
          this.emitHud(true);
        } else if (msg.action === 'reinforce') {
          this.grantSkillXp('crafting', 5);
          this.audio.playCraftChime();
          const name = msg.label ?? (msg.itemId ? getItemDef(msg.itemId)?.name ?? msg.itemId : '装備');
          this.showToast(`${name} を補強 (+15%性能 / 耐久200%)`);
          this.emitHud(true);
        } else if (msg.action === 'use_item') {
          if (msg.cookedData) {
            const activeBuff = createActiveFoodBuff(msg.cookedData);
            if (activeBuff) {
              this.player.activeFoodBuff = activeBuff;
            }
          }
          const hungerGain = msg.hungerGain ?? 0;
          if (hungerGain > 0) {
            this.player.hunger = Math.min(this.player.maxHunger, this.player.hunger + hungerGain);
          }
          this.invalidatePlayerStats();
          this.audio.playPickup();
          const label = msg.label ?? (msg.itemId ? getItemDef(msg.itemId)?.name ?? msg.itemId : 'アイテム');
          const hpHeal = msg.hpHeal ?? 0;
          const permGained = msg.permGained ?? 0;
          const permMsg = permGained > 0 ? ` / 永続最大HP +${permGained}` : '';
          this.showToast(`${label}を使用 (HP +${hpHeal} / 満腹 +${hungerGain}${permMsg})`);
          this.emitHud(true);
        }
        break;
      }
      case 'player_left': {
        this.onlinePlayerCount = msg.onlineCount;
        this.remotePlayers = this.remotePlayers.filter((p) => p.playerId !== msg.playerId);
        this.onlineAllies = this.onlineAllies.filter((a) => a.playerId !== msg.playerId);
        this.worldMap.minimapDirty = true;
        this.emitHud(true);
        break;
      }
      case 'world_meta_sync': {
        const wasUnlocked = this.greatBarrierUnlocked;
        const prevCoreCount = this.socketedCoreIds.size;
        this.socketedCoreIds = new Set(msg.socketedCoreIds);
        if (msg.defeatedBossIds) {
          this.defeatedBossIds = new Set(msg.defeatedBossIds);
          this.unlockedSoulIds = new Set(
            ALL_BOSSES.filter((b) => b.soulId && this.defeatedBossIds.has(b.id)).map(
              (b) => b.soulId!,
            ),
          );
        }
        this.hudProgressVersion++;
        this.greatBarrierUnlocked = Boolean(msg.greatBarrierUnlocked);
        if (!wasUnlocked && this.greatBarrierUnlocked) {
          this.audio.playCoreAwaken();
          this.renderer.spawnParticles(0.5, 1.15, 0.5, '#38bdf8', 24, 3.8);
          this.renderer.addCameraTrauma(0.6);
          this.showToast('アビサル・コア完全覚醒! 封印の大障壁(外周)が解除されました!');
        } else if (this.socketedCoreIds.size > prevCoreCount) {
          this.audio.playCoreAwaken();
          this.renderer.spawnParticles(0.5, 1.15, 0.5, '#38bdf8', 20, 3.4);
          this.showToast(`アビサル・コア奉納 (${this.socketedCoreIds.size}/3)`);
        }
        this.emitHud(true);
        break;
      }
      case 'error': {
        if (typeof msg.actionSeq === 'number') {
          resolveMineToolEntry(
            this.pendingOnlineMineTools,
            { actionSeq: msg.actionSeq },
            performance.now(),
          );
        }
        if (msg.code === 'MINE_REJECTED') {
          // Recover smoothly from transient network-jitter cooldown rejections instead of skipping a full swing
          this.actionCooldownSec = Math.min(this.actionCooldownSec, 0.06);
          if (!msg.message) {
            break;
          }
        }
        this.showToast(`サーバー通知: ${msg.message}`);
        break;
      }
      case 'pong':
        break;
    }
  }

  public async resetWorldWithSeed(seed: number, enterPlaying = true): Promise<void> {
    if (isOnlineActionBlocked(this.playMode, 'resetWorld')) {
      this.showToast('オンラインモードではワールド初期化は利用できません');
      return;
    }
    const myGen = ++this.bootstrapGeneration;
    this.audio.unlock();
    this.worldConfig = {
      ...DEFAULT_WORLD_CONFIG,
      seed: Math.floor(Math.abs(seed)) || 20260417,
      hardMode: this.worldConfig.hardMode ?? false,
    };
    this.persistence.saveSettings({ muted: this.audio.isMuted(), lastSeed: this.worldConfig.seed });

    await this.persistence.clearWorld(WORLD_ID);
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    this.postWorker({ type: 'CLEAR_WORLD', requestId: ++this.workerRequestId });
    this.postWorker({ type: 'INIT_WORLD', worldId: WORLD_ID, config: this.worldConfig });

    this.chunks.clear();
    this.invalidateChunkLookupCache();
    this.lastAppearanceInvVersion = -1;
    this.lastTickBiomeKey = '';
    this.hudProgressVersion++;
    this.depletedBoulderTiles.clear();
    this.wildCattleSpawnedChunks.clear();
    this.ruinSpawnedChunks.clear();
    this.worldMap.clear();
    this.invalidateHeavyHudCache();
    this.pendingChunks.clear();
    this.pendingChunkInstallQueue = [];
    this.pendingInstallKeys.clear();
    this.wallDamage.clear();
    this.chests.clear();
    this.droppedItems = [];
    this.defeatedBossIds.clear();
    this.socketedCoreIds.clear();
    this.unlockedSoulIds.clear();
    this.activeSoulIds.clear();
    this.invalidatePlayerStats();
    this.greatBarrierUnlocked = false;
    this.cookingPot = { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
    this.automation.clear();
    this.pouches = createInitialPouches('small');
    this.cattleData = { cattle: [], troughs: [], saps: [] };
    this.combat.reset();
    this.dashState = createInitialDashState();
    this.renderer.clearChunks();
    this.player = this.createDefaultPlayer();
    this.playTimeSec = 0;
    this.hasExistingSave = false;
    this.markMetaDirty();
    this.activeModal = 'none';
    this.openChestId = null;
    this.input.setModalOpen(false);

    await this.ensureSurroundingChunksImmediate(myGen);
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    this.seedStarterOreBoulders();
    this.revealExplorationAround(this.player.x, this.player.y, 9);
    this.combat.seedInitialCavernSlimes();
    this.bootstrapDone = true;
    await this.saveAll(false);
    if (this.destroyed || myGen !== this.bootstrapGeneration) return;
    this.showToast(`新規ワールド生成 (Seed: ${this.worldConfig.seed})`);
    if (enterPlaying) {
      this.setPhase('playing');
    } else {
      this.emitHud(true);
    }
  }

  public async respawnAtCore(): Promise<void> {
    if (this.playMode === 'online') {
      if (this.onlineStatus === 'connected') {
        this.netClient.send({ type: 'respawn' });
      }
      this.onlineSelfDead = false;
      this.onlineRespawnPendingUntilMs = performance.now() + 2500;
      this.onlineLastBlockSent = false;
      this.player.invulnTimer = 2.0;
      this.dashState = createInitialDashState();
      this.setPhase('playing');
      this.showToast('コア聖域へ帰還しました');
      return;
    }
    if (this.destroyed) return;
    const myGen = this.bootstrapGeneration;
    const stats = this.getPlayerStats();
    this.player.x = 0.5;
    this.player.y = 3.2;
    this.player.vx = 0;
    this.player.vy = 0;
    this.player.hunger = SKILL_CONFIG.hungerInitial; // Section 5.3: respawn hunger is strictly 70
    const nextStats = this.getPlayerStats();
    this.player.maxHp = nextStats.maxHp || stats.maxHp;
    this.player.hp = this.player.maxHp;
    this.player.invulnTimer = 2.0;
    this.dashState = createInitialDashState();
    this.combat.clearSanctuaryOnRespawn();
    this.markMetaDirty();
    await this.ensureSurroundingChunksImmediate(myGen);
    if (this.destroyed || myGen !== this.bootstrapGeneration || this.playMode !== 'local') {
      return;
    }
    this.ensureChunksAround(this.player.x, this.player.y, false);
    this.setPhase('playing');
    this.showToast('コア聖域へ帰還しました (満腹度 70)');
  }

  public togglePause(): void {
    if (this.phase === 'playing') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  public toggleMute(): void {
    const next = !this.audio.isMuted();
    this.audio.setMuted(next);
    this.persistence.saveSettings({ muted: next, lastSeed: this.worldConfig.seed });
    this.emitHud(true);
  }

  public toggleHardMode(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではハードモード切替は利用できません');
      return;
    }
    this.worldConfig.hardMode = !this.worldConfig.hardMode;
    const isHard = Boolean(this.worldConfig.hardMode);
    this.combat.rescaleForHardMode(isHard);
    this.markMetaDirty();
    this.showToast(
      isHard
        ? 'ハードモード有効化 (敵HP/攻撃 2.0x · ボスドロップ 1.5x)'
        : '通常モードへ切替',
    );
    this.emitHud(true);
  }

  public selectHotbar(index: number): void {
    if (index < 0 || index >= 10) return;
    if (this.player.selectedHotbarIndex === index) return;
    this.player.selectedHotbarIndex = index;
    this.touchHoldLastPlace = null;
    if (this.playMode === 'online' && this.onlineStatus === 'connected') {
      this.netClient.send({ type: 'select_hotbar', index });
    }
    this.emitHud(true);
  }

  public cycleHotbarOccupied(delta: 1 | -1): void {
    const nextIdx = cycleHotbarSlot(this.player.hotbar, this.player.selectedHotbarIndex, delta);
    this.selectHotbar(nextIdx);
  }

  public switchLoadout(index: number): void {
    if (index < 0 || index > 2) return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') return;
      this.player.activeLoadoutIndex = index;
      const onlineStats = computeOnlinePlayerCombatStats({
        hotbar: this.player.hotbar,
        inventory: this.player.inventory,
        loadouts: this.player.loadouts,
        activeLoadoutIndex: this.player.activeLoadoutIndex,
        selectedHotbarIndex: this.player.selectedHotbarIndex,
        tilesMined: this.player.tilesMined,
        blocksPlaced: this.player.blocksPlaced,
        permanentMaxHpBonus: this.player.permanentMaxHpBonus,
        consumedPermanentHpIds: this.player.consumedPermanentHpIds,
        activeFoodBuff: this.player.activeFoodBuff,
      });
      this.player.maxHp = onlineStats.maxHp;
      this.player.hp = Math.min(this.player.hp, onlineStats.maxHp);
      this.netClient.send({ type: 'switch_loadout', index });
      this.showToast(`装備セット ${index + 1} に切替`);
      this.emitHud(true);
      return;
    }
    this.player.activeLoadoutIndex = index;
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.markMetaDirty();
    this.showToast(`装備セット ${index + 1} に切替`);
    this.emitHud(true);
  }

  public triggerDash(): void {
    if (this.phase !== 'playing' || this.activeModal !== 'none') return;
    if (this.playMode === 'online' && this.onlineStatus !== 'connected') return;
    this.audio.unlock();
    const move = this.input.getMoveVector();
    if (
      !tryTriggerDash(
        this.dashState,
        move.x,
        move.y,
        this.player.facingX,
        this.player.facingY,
        DASH_CONFIG,
      )
    ) {
      return;
    }
    const prevInvuln = this.player.invulnTimer;
    this.player.invulnTimer = Math.max(this.player.invulnTimer, DASH_CONFIG.invulnSec);
    this.player.facingX = this.dashState.dirX;
    this.player.facingY = this.dashState.dirY;
    if (this.playMode === 'online') {
      this.pendingOnlineDash = true;
      this.onlineDashPreInvuln = prevInvuln;
    } else {
      this.grantSkillXp('running', DASH_CONFIG.runningXpGain);
    }
    this.audio.playDash();
    this.renderer.triggerDashFovKick();
    this.renderer.spawnParticles(this.player.x, 0.35, this.player.y, '#bae6fd', 10, 3.0);
    this.renderer.spawnDashGhost(
      this.player.x,
      this.player.y,
      Math.atan2(this.player.facingX, this.player.facingY),
      '#38bdf8',
    );
    this.emitHud(true);
  }

  private invalidatePlayerStats(): void {
    this.statsMutationVersion++;
    this.cachedPlayerStats = null;
    this.cachedActiveSoulIdsArr = Array.from(this.activeSoulIds);
  }

  private getPlayerStats(): ComputedPlayerStats {
    const p = this.player;
    const heldIdx = p.selectedHotbarIndex;
    const heldSlot = p.hotbar[heldIdx] ?? null;
    const heldDur = heldSlot?.durability;
    const heldReinf = Boolean(heldSlot?.reinforced);
    const loadoutIdx = p.activeLoadoutIndex;
    const loadout = getActiveLoadout(p);
    const hungerInt = Math.floor(p.hunger);
    const e0 = loadout.helmet;
    const e1 = loadout.chest;
    const e2 = loadout.legs;
    const e3 = loadout.offhand;
    const e4 = loadout.ring1;
    const e5 = loadout.ring2;
    const equipDurKey = buildEquipDurabilityKey(loadout);

    if (
      this.cachedPlayerStats &&
      this.cachedStatsVer === this.statsMutationVersion &&
      this.cachedStatsHotbarIdx === heldIdx &&
      this.cachedStatsLoadoutIdx === loadoutIdx &&
      this.cachedStatsHeldSlot === heldSlot &&
      this.cachedStatsHeldDur === heldDur &&
      this.cachedStatsHeldReinf === heldReinf &&
      this.cachedStatsLoadoutRef === loadout &&
      this.cachedStatsEq0 === e0 &&
      this.cachedStatsEq1 === e1 &&
      this.cachedStatsEq2 === e2 &&
      this.cachedStatsEq3 === e3 &&
      this.cachedStatsEq4 === e4 &&
      this.cachedStatsEq5 === e5 &&
      this.cachedStatsEquipDurKey === equipDurKey &&
      this.cachedStatsHungerInt === hungerInt &&
      this.cachedStatsPermHp === p.permanentMaxHpBonus &&
      this.cachedStatsFoodBuff === p.activeFoodBuff &&
      this.cachedActiveSoulIdsArr.length === this.activeSoulIds.size
    ) {
      return this.cachedPlayerStats;
    }

    if (this.cachedActiveSoulIdsArr.length !== this.activeSoulIds.size) {
      this.cachedActiveSoulIdsArr = Array.from(this.activeSoulIds);
    }
    const stats = computePlayerStats(p, this.cachedActiveSoulIdsArr);
    this.cachedPlayerStats = stats;
    this.cachedStatsVer = this.statsMutationVersion;
    this.cachedStatsHotbarIdx = heldIdx;
    this.cachedStatsLoadoutIdx = loadoutIdx;
    this.cachedStatsHeldSlot = heldSlot;
    this.cachedStatsHeldDur = heldDur;
    this.cachedStatsHeldReinf = heldReinf;
    this.cachedStatsLoadoutRef = loadout;
    this.cachedStatsEq0 = e0;
    this.cachedStatsEq1 = e1;
    this.cachedStatsEq2 = e2;
    this.cachedStatsEq3 = e3;
    this.cachedStatsEq4 = e4;
    this.cachedStatsEq5 = e5;
    this.cachedStatsEquipDurKey = equipDurKey;
    this.cachedStatsHungerInt = hungerInt;
    this.cachedStatsPermHp = p.permanentMaxHpBonus;
    this.cachedStatsFoodBuff = p.activeFoodBuff;
    return stats;
  }

  private readSlot(ref: SlotLocationRef): InventorySlot | null {
    if (ref.container === 'hotbar') return this.player.hotbar[ref.index] ?? null;
    if (ref.container === 'inventory') return this.player.inventory[ref.index] ?? null;
    if (ref.container === 'chest') return this.chests.get(ref.chestId)?.slots[ref.index] ?? null;
    if (ref.container === 'pouch') return this.pouches[ref.pouchKind].slots[ref.index] ?? null;
    return getActiveLoadout(this.player)[ref.slotKey] ?? null;
  }

  private writeSlot(ref: SlotLocationRef, val: InventorySlot | null): void {
    if (ref.container === 'hotbar') this.player.hotbar[ref.index] = val;
    else if (ref.container === 'inventory') this.player.inventory[ref.index] = val;
    else if (ref.container === 'chest') {
      const c = this.chests.get(ref.chestId);
      if (c) c.slots[ref.index] = val;
    } else if (ref.container === 'pouch') {
      this.pouches[ref.pouchKind].slots[ref.index] = val;
    } else {
      getActiveLoadout(this.player)[ref.slotKey] = val;
    }
  }

  private toOnlineSlotRef(ref: SlotLocationRef): OnlineSlotRef | null {
    if (ref.container === 'hotbar') return { container: 'hotbar', index: ref.index };
    if (ref.container === 'inventory') return { container: 'inventory', index: ref.index };
    if (ref.container === 'equip') return { container: 'equip', slotKey: ref.slotKey };
    return null;
  }

  public swapSlots(a: SlotLocationRef, b: SlotLocationRef): void {
    if (this.playMode === 'online' && (a.container === 'pouch' || b.container === 'pouch')) {
      this.showToast('オンラインモードでは専用ポーチは利用できません');
      return;
    }
    // Online server-authoritative chest transfers prevent item duplication & desync
    if (this.playMode === 'online' && (a.container === 'chest' || b.container === 'chest')) {
      const validContainer = (ref: SlotLocationRef) =>
        ref.container === 'chest' || ref.container === 'inventory' || ref.container === 'hotbar';
      if (!validContainer(a) || !validContainer(b)) {
        this.showToast('装備・ポーチからチェストへはバッグ経由で移動してください');
        return;
      }
      const chestId = a.container === 'chest' ? a.chestId : b.container === 'chest' ? b.chestId : '';
      if (!chestId || this.onlineStatus !== 'connected') return;
      if (a.container === 'chest' && b.container === 'chest' && a.chestId !== b.chestId) return;
      this.netClient.send({
        type: 'chest_action',
        action: 'swap',
        chestId,
        a: { container: a.container, index: a.index },
        b: { container: b.container, index: b.index },
      });
      return;
    }

    // [C-1] Online server-authoritative inventory/hotbar/equipment swap
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') return;
      const refA = this.toOnlineSlotRef(a);
      const refB = this.toOnlineSlotRef(b);
      if (!refA || !refB) {
        this.showToast('オンラインモードではポーチへの移動は利用できません');
        return;
      }
      this.netClient.send({ type: 'swap_inv_slot', a: refA, b: refB });
      return;
    }

    const slotA = this.readSlot(a);
    const slotB = this.readSlot(b);

    // Validate pouch category compatibility
    if (b.container === 'pouch' && slotA && classifyItemToPouch(slotA.itemId) !== b.pouchKind) {
      this.showToast(`${POUCH_LABELS[b.pouchKind].name}には対応するアイテムのみ収納できます`);
      return;
    }
    if (a.container === 'pouch' && slotB && classifyItemToPouch(slotB.itemId) !== a.pouchKind) {
      this.showToast(`${POUCH_LABELS[a.pouchKind].name}には対応するアイテムのみ収納できます`);
      return;
    }

    // Validate equipment slot compatibility
    if (b.container === 'equip' && slotA) {
      if (!canEquipItemInSlot(slotA.itemId, b.slotKey)) {
        this.showToast('その部位には装備できません');
        return;
      }
    }
    if (a.container === 'equip' && slotB) {
      if (!canEquipItemInSlot(slotB.itemId, a.slotKey)) {
        this.showToast('その部位には装備できません');
        return;
      }
    }

    // Merge stacks only if strictly identical (preserving distinct cookedData and durability/reinforcement)
    if (slotA && slotB && a.container !== 'equip' && b.container !== 'equip' && canMergeSlots(slotA, slotB)) {
      const def = getItemDef(slotA.itemId);
      if (def && slotB.count < def.maxStack) {
        const move = Math.min(slotA.count, def.maxStack - slotB.count);
        slotB.count += move;
        slotA.count -= move;
        if (slotA.count <= 0) this.writeSlot(a, null);
        this.markMetaDirty();
        this.emitHud(true);
        return;
      }
    }

    this.writeSlot(a, slotB);
    this.writeSlot(b, slotA);
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.markMetaDirty();
    this.emitHud(true);
  }

  public quickEquipOrTransfer(ref: SlotLocationRef): void {
    const slot = this.readSlot(ref);
    if (!slot) return;
    const def = getItemDef(slot.itemId);
    if (!def) return;

    // 1. If clicking an equipped slot, move back to bag/hotbar preserving exact durability & reinforcement
    if (ref.container === 'equip') {
      if (this.playMode === 'online') {
        if (this.onlineStatus !== 'connected') return;
        this.netClient.send({ type: 'quick_equip', ref: { container: 'equip', slotKey: ref.slotKey } });
        return;
      }
      let rem = transferSlotToSlots(this.player.inventory, slot);
      if (rem > 0) {
        rem = transferSlotToSlots(this.player.hotbar, { ...slot, count: rem });
      }
      if (rem === 0) {
        this.writeSlot(ref, null);
        const stats = this.getPlayerStats();
        this.player.maxHp = stats.maxHp;
        this.player.hp = Math.min(this.player.hp, stats.maxHp);
        this.markMetaDirty();
        this.emitHud(true);
      } else {
        this.showToast('インベントリに空きがありません');
      }
      return;
    }

    // 1.5 If clicking a pouch slot, move back to inventory/hotbar
    if (ref.container === 'pouch') {
      if (this.playMode === 'online') {
        this.showToast('オンラインモードではポーチ操作は利用できません');
        return;
      }
      let rem = transferSlotToSlots(this.player.inventory, slot);
      if (rem > 0) rem = transferSlotToSlots(this.player.hotbar, { ...slot, count: rem });
      if (rem === 0) this.writeSlot(ref, null);
      else slot.count = rem;
      this.markMetaDirty();
      this.audio.playPickup();
      this.emitHud(true);
      return;
    }

    // 2. If chest is open and item is in bag/hotbar -> move to chest (or chest -> bag), preserving metadata
    if (this.openChestId) {
      const chest = this.chests.get(this.openChestId);
      if (chest) {
        if (this.playMode === 'online') {
          if (
            ref.container === 'chest' ||
            ((ref.container === 'inventory' || ref.container === 'hotbar') && !def.equipSlot)
          ) {
            if (this.onlineStatus !== 'connected') return;
            this.netClient.send({
              type: 'chest_action',
              action: 'quick_transfer',
              chestId: this.openChestId,
              from: ref.container,
              index: ref.index,
            });
            return;
          }
        } else {
          if (ref.container === 'chest') {
            const origCount = slot.count;
            let rem = transferSlotToSlots(this.player.inventory, slot);
            if (rem > 0) {
              rem = transferSlotToSlots(this.player.hotbar, { ...slot, count: rem });
            }
            if (rem === 0) this.writeSlot(ref, null);
            else slot.count = rem;
            if (rem === origCount) {
              this.showToast('インベントリに空きがありません');
            }
            this.markMetaDirty();
            this.emitHud(true);
            return;
          }
          if (!def.equipSlot) {
            const rem = transferSlotToSlots(chest.slots, slot);
            if (rem === 0) this.writeSlot(ref, null);
            else slot.count = rem;
            this.markMetaDirty();
            this.emitHud(true);
            return;
          }
        }
      }
    }

    // 3. Equip armor / shield / ring directly into active loadout
    if (def.equipSlot) {
      if (this.playMode === 'online') {
        if (this.onlineStatus !== 'connected') return;
        const onlineRef = this.toOnlineSlotRef(ref);
        if (!onlineRef) return;
        this.netClient.send({ type: 'quick_equip', ref: onlineRef });
        this.audio.playPickup();
        return;
      }
      const loadout = getActiveLoadout(this.player);
      let targetKey: EquipSlotKey = def.equipSlot;
      if (
        (def.category === 'ring' || def.equipSlot === 'ring1' || def.equipSlot === 'ring2') &&
        loadout.ring1 &&
        !loadout.ring2
      ) {
        targetKey = 'ring2';
      }
      const prev = loadout[targetKey];
      loadout[targetKey] = slot;
      this.writeSlot(ref, prev);
      const stats = this.getPlayerStats();
      this.player.maxHp = stats.maxHp;
      this.player.hp = Math.min(this.player.hp, stats.maxHp);
      this.markMetaDirty();
      this.audio.playPickup();
      this.emitHud(true);
      return;
    }

    // 4. Consume food / potion / cooked meal / permanent HP fruit
    if (slot.cookedData || def.hpRestore || def.hungerRestore || def.permanentMaxHpOnce) {
      this.consumeItemSlot(ref, def);
    }
  }

  private grantSkillXp(skillId: SkillId, amount: number): void {
    if (this.playMode === 'online') return;
    if (amount <= 0) return;
    this.markMetaDirty();
    const res = addSkillXp(this.player.skills, skillId, amount);
    // Sync legacy mining/melee mirrors for HUD & saves
    this.player.miningLevel = this.player.skills.mining.level;
    this.player.miningXp = this.player.skills.mining.xp;
    this.player.miningXpNext = this.player.skills.mining.xpNext;
    this.player.meleeLevel = this.player.skills.melee.level;
    this.player.meleeXp = this.player.skills.melee.xp;

    if (res.leveledUp) {
      this.invalidatePlayerStats();
      const def = getSkillDef(skillId);
      const stats = this.getPlayerStats();
      this.player.maxHp = stats.maxHp;
      this.audio.playCraftChime();
      const ptSuffix = res.newTalentPoints > 0 ? ` (+${res.newTalentPoints} タレントP)` : '';
      this.showToast(`${def.name}スキル Lv.${res.newLevel} に上昇!${ptSuffix}`);
    }
  }

  public allocateTalent(skillId: SkillId, talentId: string): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではスキルタレントの変更は利用できません');
      return;
    }
    const res = allocateTalentPoint(this.player.skills, skillId, talentId);
    if (!res.ok) {
      if (res.reason) this.showToast(res.reason);
      return;
    }
    this.invalidatePlayerStats();
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.markMetaDirty();
    this.audio.playPickup();
    this.emitHud(true);
  }

  public resetSkillTalentsWithCoins(skillId: SkillId): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではタレントリセットは利用できません');
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const counts = countAvailableMaterials(
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    const coins = counts.get('ancient_coin') ?? 0;
    const res = resetSkillTalents(this.player.skills, skillId, coins);
    if (!res.ok) {
      if (res.reason) this.showToast(res.reason);
      return;
    }
    consumeItemAcrossSources(
      'ancient_coin',
      res.coinsSpent,
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    this.invalidatePlayerStats();
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.markMetaDirty();
    this.audio.playCraftChime();
    const def = getSkillDef(skillId);
    this.showToast(
      `${def.name}のタレントをリセット (${res.coinsSpent}古代コイン消費 / ${res.refundedPoints}P返還)`,
    );
    this.emitHud(true);
  }

  public setCookingInput(slotIndex: 1 | 2, itemId: string | null): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは調理鍋は利用できません');
      return;
    }
    if (itemId !== null) {
      const def = getItemDef(itemId);
      if (!def || !def.isCookable) return;
    }
    if (slotIndex === 1) this.cookingPot.input1 = itemId;
    else this.cookingPot.input2 = itemId;
    this.markMetaDirty();
    this.emitHud(true);
  }

  public cookInPot(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは調理鍋は利用できません');
      return;
    }
    if (!this.getNearbyStationFlags().hasCookingPot) {
      this.showToast('調理鍋を設置し、近くで調理してください');
      return;
    }
    if (this.cookingPot.outputDish && this.cookingPot.outputCount > 0) {
      this.showToast('先に完成した料理を手動で取り出してください');
      return;
    }
    const id1 = this.cookingPot.input1;
    const id2 = this.cookingPot.input2;
    if (!id1 || !id2) {
      this.showToast('2つの食材スロットに素材をセットしてください');
      return;
    }

    const nearbyChests = this.getNearbyChestsForCrafting();
    const counts = countAvailableMaterials(
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    if (id1 === id2) {
      if ((counts.get(id1) ?? 0) < 2) {
        this.showToast(`${getItemDef(id1)?.name ?? id1} が2個必要です`);
        return;
      }
    } else {
      if ((counts.get(id1) ?? 0) < 1) {
        this.showToast(`${getItemDef(id1)?.name ?? id1} が不足しています`);
        return;
      }
      if ((counts.get(id2) ?? 0) < 1) {
        this.showToast(`${getItemDef(id2)?.name ?? id2} が不足しています`);
        return;
      }
    }

    const bonuses = computeSkillBonuses(this.player.skills);
    const quality = rollCookingQuality(bonuses.cookingQualityBonus);
    const dish = synthesizeCookedDish(id1, id2, quality, bonuses.foodDurationPct);
    if (!dish) {
      this.showToast('調理できない組み合わせです');
      return;
    }

    if (id1 === id2) {
      consumeItemAcrossSources(
        id1,
        2,
        this.player.hotbar,
        this.player.inventory,
        nearbyChests,
        this.pouches,
      );
    } else {
      consumeItemAcrossSources(
        id1,
        1,
        this.player.hotbar,
        this.player.inventory,
        nearbyChests,
        this.pouches,
      );
      consumeItemAcrossSources(
        id2,
        1,
        this.player.hotbar,
        this.player.inventory,
        nearbyChests,
        this.pouches,
      );
    }

    const extraDish = Math.random() < bonuses.extraDishChance ? 1 : 0;
    const count = 1 + extraDish;
    this.cookingPot.outputDish = dish;
    this.cookingPot.outputCount = count;
    this.cookingPot.xpAwarded = false;
    this.markMetaDirty();

    this.audio.playCraftChime();
    this.showToast(
      `${dish.dishName} ×${count} が完成! 手動で取り出すと調理XP +1`,
    );
    this.emitHud(true);
  }

  public takeCookedDish(): void {
    if (this.playMode === 'online') return;
    const dish = this.cookingPot.outputDish;
    const count = this.cookingPot.outputCount;
    if (!dish || count <= 0) return;

    const { added, remaining } = addCookedDishToPlayerDetailed(this.player, dish, count);
    if (added <= 0) {
      this.showToast('インベントリに空きがありません');
      return;
    }

    const grantXpNow = !this.cookingPot.xpAwarded;
    if (grantXpNow) {
      this.cookingPot.xpAwarded = true;
    }

    if (remaining > 0) {
      this.cookingPot.outputCount = remaining;
    } else {
      this.cookingPot.outputDish = null;
      this.cookingPot.outputCount = 0;
      this.cookingPot.xpAwarded = false;
    }

    recordCookingCodex(this.player.cookingCodex, dish);
    // Exact Section 5.3 rule: Cooking gains +1 XP strictly once per cooked batch on manual dish retrieval
    if (grantXpNow) {
      this.grantSkillXp('cooking', 1);
    }
    this.markMetaDirty();
    this.audio.playPickup();
    const xpSuffix = grantXpNow ? ' / 調理XP +1' : '';
    this.showToast(
      remaining > 0
        ? `${dish.dishName} ×${added} を取り出しました (残 ${remaining}個${xpSuffix})`
        : `${dish.dishName} ×${added} を取り出しました${grantXpNow ? ' (調理XP +1)' : ''}`,
    );
    this.emitHud(true);
  }

  private readonly resolveChestLabel = (tx: number, ty: number): string | undefined =>
    this.chests.get(`chest_${tx}_${ty}`)?.label;

  private invalidateHeavyHudCache(): void {
    this.hudInventoryVersion++;
    this.hudProgressVersion++;
    this.cachedBossSummaries = null;
    this.cachedChestsSnapshot = null;
    this.cachedSkillsSnapshot = null;
    this.cachedPouchesSnapshot = null;
    this.cachedNearbyChestCount = null;
    this.cachedAncientCoins = null;
    this.cachedCookingCodexSnapshot = null;
    this.cachedCattleSnapshot = null;
    this.cachedTroughsSnapshot = null;
    this.cachedSapsSnapshot = null;
    this.cachedAutomationSummary = null;
  }

  public getWorldMapRevision(): number {
    return this.worldMap.getRevision();
  }

  public getWorldMapData(): WorldMapDataPayload {
    return this.worldMap.getWorldMapData({
      playerX: this.player.x,
      playerY: this.player.y,
      bossSummaries: this.combat.buildBossSummaries(),
      seed: this.worldConfig.seed,
      worldConfig: this.worldConfig,
      allies: this.playMode === 'online' ? this.onlineAllies : undefined,
    });
  }

  private consumeItemSlot(ref: SlotLocationRef, def: NonNullable<ReturnType<typeof getItemDef>>): void {
    const slot = this.readSlot(ref);
    if (!slot) return;

    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      if (ref.container !== 'hotbar' && ref.container !== 'inventory') {
        return;
      }
      const sent = this.netClient.send({
        type: 'use_item',
        container: ref.container,
        index: ref.index,
      });
      if (!sent) {
        this.showToast('サーバーへ接続中です');
      }
      return;
    }

    const bonuses = computeSkillBonuses(this.player.skills);
    const healMult = 1 + bonuses.foodHealPct;

    if (slot.cookedData) {
      const dish = slot.cookedData;
      const permGained = applyPermanentHpSources(
        this.player.consumedPermanentHpIds,
        dish.permanentHpSourceIds,
      );
      if (permGained > 0) {
        this.player.permanentMaxHpBonus += permGained;
      }

      const activeBuff = createActiveFoodBuff(dish);
      if (activeBuff) {
        this.player.activeFoodBuff = activeBuff;
      }

      const hpHeal = Math.round(dish.hpRestore * healMult);
      this.player.hunger = Math.min(this.player.maxHunger, this.player.hunger + dish.hungerRestore);
      const nextStats = this.getPlayerStats();
      this.player.maxHp = nextStats.maxHp;
      this.player.hp = Math.min(this.player.maxHp, this.player.hp + hpHeal + permGained);

      slot.count -= 1;
      if (slot.count <= 0) this.writeSlot(ref, null);
      this.markMetaDirty();
      this.audio.playPickup();
      if (hpHeal > 0) {
        this.renderer.spawnFloatingText(this.player.x, 1.35, this.player.y, `+${hpHeal}`, 'heal');
      }
      if (permGained > 0) {
        this.renderer.spawnFloatingText(
          this.player.x,
          1.65,
          this.player.y,
          `MAX HP +${permGained}`,
          'max_hp',
        );
      }
      const permMsg = permGained > 0 ? ` / 永続最大HP +${permGained}` : '';
      this.showToast(
        `${dish.dishName}を食べた (HP +${hpHeal} / 満腹 +${dish.hungerRestore}${permMsg})`,
      );
      this.emitHud(true);
      return;
    }

    let permGained = 0;
    if (def.permanentMaxHpOnce && def.permanentMaxHpOnce > 0) {
      permGained = applyPermanentHpSources(this.player.consumedPermanentHpIds, [def.id]);
      if (permGained > 0) {
        this.player.permanentMaxHpBonus += permGained;
      }
    }

    const hpHeal = Math.round((def.hpRestore ?? 0) * healMult);
    const hungerGain = def.hungerRestore ?? 0;
    this.player.hunger = Math.min(this.player.maxHunger, this.player.hunger + hungerGain);
    const nextStats = this.getPlayerStats();
    this.player.maxHp = nextStats.maxHp;
    this.player.hp = Math.min(this.player.maxHp, this.player.hp + hpHeal + permGained);

    slot.count -= 1;
    if (slot.count <= 0) this.writeSlot(ref, null);
    this.markMetaDirty();
    this.audio.playPickup();
    if (hpHeal > 0) {
      this.renderer.spawnFloatingText(this.player.x, 1.35, this.player.y, `+${hpHeal}`, 'heal');
    }
    if (permGained > 0) {
      this.renderer.spawnFloatingText(
        this.player.x,
        1.65,
        this.player.y,
        `MAX HP +${permGained}`,
        'max_hp',
      );
    }
    const permMsg = permGained > 0 ? ` / 永続最大HP +${permGained}` : '';
    this.showToast(`${def.name}を使用 (HP +${hpHeal} / 満腹 +${hungerGain}${permMsg})`);
    this.emitHud(true);
  }

  public renameChest(chestId: string, label: string): void {
    const chest = this.chests.get(chestId);
    if (!chest) return;
    const nextLabel = stripControlAndBidi(label).trim().slice(0, 20) || '木製チェスト';
    chest.label = nextLabel;
    if (this.playMode === 'online') {
      if (this.onlineStatus === 'connected') {
        this.netClient.send({
          type: 'chest_action',
          action: 'rename',
          chestId,
          label: nextLabel,
        });
      }
      this.worldMap.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest, this.resolveChestLabel);
      this.worldMap.bumpRevision();
      this.invalidateHeavyHudCache();
      this.emitHud(true);
      return;
    }
    this.markMetaDirty();
    this.worldMap.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest, this.resolveChestLabel);
    this.worldMap.bumpRevision();
    this.emitHud(true);
  }

  public depositAllToOpenChest(): void {
    if (!this.openChestId) return;
    const chest = this.chests.get(this.openChestId);
    if (!chest) return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') return;
      this.netClient.send({
        type: 'chest_action',
        action: 'deposit_all',
        chestId: this.openChestId,
      });
      this.audio.playPickup();
      return;
    }
    let moved = 0;
    for (let i = 0; i < this.player.inventory.length; i++) {
      const slot = this.player.inventory[i];
      if (!slot) continue;
      const def = getItemDef(slot.itemId);
      if (def?.category === 'boss_core') continue;
      const rem = transferSlotToSlots(chest.slots, slot);
      if (rem < slot.count) {
        moved++;
        if (rem === 0) this.player.inventory[i] = null;
        else slot.count = rem;
      }
    }
    if (moved > 0) {
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast(`${moved}枠をチェストへ格納しました`);
      this.emitHud(true);
    }
  }

  public quickStackToNearbyChests(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは利用できません');
      return;
    }
    const nearbyChests = findNearbyEligibleChests(
      Math.floor(this.player.x),
      Math.floor(this.player.y),
      Array.from(this.chests.values()),
    );
    if (nearbyChests.length === 0) {
      this.showToast('周囲10マス以内にチェストがありません');
      return;
    }
    const res = quickStackToNearbyChestsCore(this.player, nearbyChests);
    if (res.slotsMoved > 0) {
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast(
        `${res.chestsTouched}基のチェストへ ${res.itemsMoved}個 (${res.slotsMoved}枠) を整理しました`,
      );
      this.emitHud(true);
    } else {
      this.showToast('周辺チェストと同種の整理可能なアイテムがありません');
    }
  }

  public sortPlayerInventory(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは利用できません');
      return;
    }
    const changed = sortInventorySlots(this.player.inventory);
    if (changed) {
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast('メインバッグを整頓しました');
      this.emitHud(true);
    } else {
      this.showToast('すでに整頓されています');
    }
  }

  public buyMerchantOffer(offerId: string): void {
    if (this.playMode === 'online') {
      this.showToast('交易商は現在ローカルモード専用です');
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = executeMerchantPurchase(
      offerId,
      this.player,
      nearbyChests,
      this.pouches,
      {
        greatBarrierUnlocked: this.greatBarrierUnlocked,
        defeatedBossCount: this.defeatedBossIds.size,
      },
    );
    if (res.ok) {
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast(`${res.itemName} ×${res.count} を購入しました (-${res.cost}コイン)`);
      this.emitHud(true);
    } else {
      this.showToast(res.reason ?? '購入できませんでした');
    }
  }

  public sellAncientGem(): void {
    if (this.playMode === 'online') {
      this.showToast('交易商は現在ローカルモード専用です');
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = executeMerchantSellGem(this.player, nearbyChests, this.pouches);
    if (res.ok) {
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast(`古代ジェムを売却しました (+${res.coinsGained}コイン)`);
      this.emitHud(true);
    } else {
      this.showToast(res.reason ?? '売却できませんでした');
    }
  }

  private getCraftingOrigin(): { x: number; y: number } {
    return this.craftStationCoords ?? { x: Math.floor(this.player.x), y: Math.floor(this.player.y) };
  }

  public getNearbyChestsForCrafting(): ChestEntity[] {
    if (this.playMode === 'online') {
      // Online crafting stays atomic against server-synced inventory & pouches until server craft endpoint exists
      return [];
    }
    const origin = this.getCraftingOrigin();
    return findNearbyEligibleChests(origin.x, origin.y, Array.from(this.chests.values()));
  }

  public craftById(recipeId: string, requestedCount = 1): void {
    const recipe = RECIPE_DEFS.get(recipeId);
    if (!recipe) return;
    if (!isRecipeAllowedAtStation(recipe, this.craftStationKind, this.craftStationTier)) {
      this.showToast('現在の作業台ではこのレシピを製作できません');
      return;
    }
    if (recipe.station === 'furnace' && !this.getNearbyStationFlags().hasFurnace) {
      this.showToast('精錬炉を設置し、近くで精錬してください');
      return;
    }
    const batchCount = Math.max(1, Math.min(999, Math.floor(requestedCount)));
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      const available = countAvailableMaterials(this.player.hotbar, this.player.inventory, []);
      const maxPossible = getMaxCraftableCount(recipe, available);
      if (maxPossible <= 0) {
        this.showToast('素材が不足しています');
        return;
      }
      const actualReq = Math.min(maxPossible, batchCount);
      const sent = this.netClient.send({
        type: 'craft_recipe',
        recipeId,
        count: actualReq,
      });
      if (sent) {
        if (this.pendingOnlineCraftRecipeIds.length >= 32) {
          this.pendingOnlineCraftRecipeIds.shift();
        }
        this.pendingOnlineCraftRecipeIds.push(recipeId);
      } else {
        this.showToast('サーバーへ接続中です');
      }
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    if (batchCount <= 1) {
      const res = craftRecipe(recipe, this.player, nearbyChests, this.pouches);
      if (res.ok) {
        const craftXp = getRecipeCraftingXp(recipe as { id: string; noCraftingXp?: boolean }, 1);
        if (craftXp > 0) this.grantSkillXp('crafting', craftXp);
        this.invalidateHeavyHudCache();
        this.markMetaDirty();
        const outName = getItemDef(recipe.outputItemId)?.name ?? recipe.outputItemId;
        this.audio.playCraftChime();
        this.showToast(`${outName} ×${recipe.outputCount} を製作しました`);
        this.emitHud(true);
      } else if (res.reason) {
        this.showToast(res.reason);
      }
      return;
    }
    const res = craftRecipeBatch(recipe, batchCount, this.player, nearbyChests, this.pouches);
    if (res.ok && res.outputTotal > 0) {
      const craftXp = getRecipeCraftingXp(
        recipe as { id: string; noCraftingXp?: boolean },
        res.craftedTimes,
      );
      if (craftXp > 0) this.grantSkillXp('crafting', craftXp);
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      const outName = getItemDef(recipe.outputItemId)?.name ?? recipe.outputItemId;
      this.audio.playCraftChime();
      this.showToast(`${outName} ×${res.outputTotal} を一括製作しました`);
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public craftAllIngots(): void {
    if (!this.getNearbyStationFlags().hasFurnace) {
      this.showToast('精錬炉を設置し、近くでインゴットを一括製作してください');
      return;
    }
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      const sent = this.netClient.send({ type: 'craft_all_ingots' });
      if (!sent) {
        this.showToast('サーバーへ接続中です');
      }
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = craftAllIngotsFromInventory(this.player, nearbyChests, this.pouches);
    if (res.ok && res.totalIngots > 0) {
      this.grantSkillXp('crafting', Math.min(40, res.totalIngots * 2));
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      this.audio.playCraftChime();
      const summary = res.craftedByItem
        .slice(0, 3)
        .map((e) => `${getItemDef(e.itemId)?.name ?? e.itemId}×${e.count}`)
        .join('・');
      const extra = res.craftedByItem.length > 3 ? ` 他` : '';
      this.showToast(`インゴット一括製作: ${summary}${extra} (計${res.totalIngots}個)`);
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public reinforceByRef(ref: SlotLocationRef): void {
    if (!this.getNearbyStationFlags().hasReinforce) {
      this.showToast('修理・補強作業台を設置し、近くで修理・補強してください');
      return;
    }
    const slot = this.readSlot(ref);
    if (!slot) return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      const onlineRef = this.toOnlineSlotRef(ref);
      if (!onlineRef) {
        this.showToast('オンラインモードではバッグまたは装備欄のアイテムのみ補強できます');
        return;
      }
      const sent = this.netClient.send({ type: 'reinforce_slot', ref: onlineRef });
      if (!sent) {
        this.showToast('サーバーへ接続中です');
      }
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = reinforceEquipmentSlot(slot, this.player, nearbyChests, this.pouches);
    if (res.ok) {
      this.grantSkillXp('crafting', 5);
      this.invalidateHeavyHudCache();
      this.markMetaDirty();
      const name = getItemDef(slot.itemId)?.name ?? slot.itemId;
      this.audio.playCraftChime();
      this.showToast(`${name} を補強 (+15%性能 / 耐久200%)`);
      const stats = this.getPlayerStats();
      this.player.maxHp = stats.maxHp;
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public socketBossCore(coreItemId: string): void {
    if (!isValidArc1BossCoreId(coreItemId)) {
      this.showToast('奉納できるのはArc 1ボスの核のみです');
      return;
    }
    if (this.socketedCoreIds.has(coreItemId)) return;
    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        this.showToast('サーバーへ接続中です');
        return;
      }
      this.netClient.send({ type: 'socket_core', coreItemId });
      return;
    }
    // Check player holds the Boss Core in hotbar or inventory
    let removed = false;
    for (const arr of [this.player.hotbar, this.player.inventory]) {
      for (let i = 0; i < arr.length; i++) {
        if (arr[i]?.itemId === coreItemId) {
          arr[i]!.count -= 1;
          if (arr[i]!.count <= 0) arr[i] = null;
          removed = true;
          break;
        }
      }
      if (removed) break;
    }
    if (!removed) {
      this.showToast('対応するボスの核を所持していません');
      return;
    }

    this.socketedCoreIds.add(coreItemId);
    this.hudProgressVersion++;
    this.markMetaDirty();
    this.audio.playCoreAwaken();
    this.renderer.spawnParticles(0.5, 1.15, 0.5, '#38bdf8', 24, 3.8);

    if (this.socketedCoreIds.size >= 3 && !this.greatBarrierUnlocked) {
      this.greatBarrierUnlocked = true;
      this.renderer.addCameraTrauma(0.6);
      this.showToast('アビサル・コア完全覚醒! 封印の大障壁(外周)が解除されました!');
    } else {
      const itemName = getItemDef(coreItemId)?.name ?? coreItemId;
      this.showToast(`${itemName} をコアへ奉納 (${this.socketedCoreIds.size}/3)`);
    }
    this.emitHud(true);
  }

  public grantDevCombatKit(): void {
    if (isOnlineActionBlocked(this.playMode, 'debugCheat')) {
      this.showToast('オンラインモードではデバッグ付与は利用できません');
      return;
    }
    addItemToPlayer(this.player, 'iron_sword', 1);
    addItemToPlayer(this.player, 'arcane_staff', 1);
    addItemToPlayer(this.player, 'iron_shield', 1);
    addItemToPlayer(this.player, 'iron_helm', 1);
    addItemToPlayer(this.player, 'iron_chest', 1);
    addItemToPlayer(this.player, 'iron_legs', 1);
    addItemToPlayer(this.player, 'slime_potion', 10);
    addItemToPlayer(this.player, 'iron_ingot', 24);
    addItemToPlayer(this.player, 'gold_ingot', 12);
    addItemToPlayer(this.player, 'reinforce_bench', 1);
    addItemToPlayer(this.player, 'workbench_iron', 1);
    addItemToPlayer(this.player, 'ancient_coin', 250);
    addItemToPlayer(this.player, 'golden_berry', 5);
    addItemToPlayer(this.player, 'golden_mushroom', 5);
    addItemToPlayer(this.player, 'amber_larva', 1);
    addItemToPlayer(this.player, 'abyssal_heart_fruit', 1);
    this.grantSkillXp('mining', 120);
    this.grantSkillXp('cooking', 35);
    this.grantSkillXp('melee', 100);
    this.markMetaDirty();
    this.audio.playCraftChime();
    this.showToast('テスト戦闘装備・食材・古代コイン・スキルXPを付与しました');
    this.emitHud(true);
  }

  public rotatePlacementDir(): void {
    this.placementDir = rotateDirCW(this.placementDir);
    this.showToast(`設置方向: ${DIR_LABELS[this.placementDir]}`);
    this.emitHud(true);
  }

  public setRobotArmFilter(armKey: string, filterItemId: string | null): void {
    if (this.playMode === 'online') return;
    if (this.automation.setArmFilter(armKey, filterItemId)) {
      this.markMetaDirty();
      const label = filterItemId ? (getItemDef(filterItemId)?.name ?? filterItemId) : '全アイテム許可';
      this.showToast(`ロボットアームのフィルタを設定: ${label}`);
      this.emitHud(true);
    }
  }

  public grantAutomationKit(): void {
    if (isOnlineActionBlocked(this.playMode, 'debugCheat')) {
      this.showToast('オンラインモードではデバッグ付与は利用できません');
      return;
    }
    addItemToPlayer(this.player, 'generator', 4);
    addItemToPlayer(this.player, 'wire', 60);
    addItemToPlayer(this.player, 'drill', 8);
    addItemToPlayer(this.player, 'conveyor', 24);
    addItemToPlayer(this.player, 'robot_arm', 8);
    addItemToPlayer(this.player, 'furnace', 4);
    addItemToPlayer(this.player, 'wooden_chest', 4);
    addItemToPlayer(this.player, 'lever', 4);
    addItemToPlayer(this.player, 'pressure_plate', 4);
    addItemToPlayer(this.player, 'kinetic_dynamo', 2);
    addItemToPlayer(this.player, 'logic_circuit', 4);
    addItemToPlayer(this.player, 'cross_circuit', 4);
    addItemToPlayer(this.player, 'delay_circuit', 4);
    addItemToPlayer(this.player, 'electric_lamp', 6);
    addItemToPlayer(this.player, 'electric_door', 4);
    addItemToPlayer(this.player, 'fish_trap', 2);
    this.markMetaDirty();
    this.audio.playCraftChime();
    this.showToast('Phase 4 自動化・論理回路キット一式を付与しました (Rキーで回転)');
    this.emitHud(true);
  }

  public buildDemoFactory(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではデモ工場の自動構築は利用できません');
      return;
    }
    // Build a complete live automated mining -> smelting -> chest factory beside the Sanctuary (x=6..13, y=-5..-2)
    this.ensureChunksAround(9, -4, true);
    const clearFloor = (tx: number, ty: number) => {
      const cell = this.getTile(tx, ty);
      const flags = (cell >>> 28) & 0x0f;
      this.automation.removeDevice(tx, ty);
      this.automation.unregisterFurnace(tx, ty);
      const oldChestId = `chest_${tx}_${ty}`;
      const prevOv = getOverlayId(cell);
      if (prevOv !== OverlayId.None) {
        this.handleOverlayDestroyed(tx, ty, prevOv);
      }
      if (this.chests.has(oldChestId)) {
        if (this.openChestId === oldChestId) this.openChestId = null;
        this.chests.delete(oldChestId);
      }
      this.setTile(tx, ty, packCell(GroundId.Sanctuary, WallId.None, OverlayId.None, 0, flags));
    };

    for (let ty = -5; ty <= -2; ty++) {
      for (let tx = 5; tx <= 14; tx++) {
        clearFloor(tx, ty);
      }
    }

    const placeOv = (tx: number, ty: number, ovId: OverlayId) => {
      const cell = this.getTile(tx, ty);
      const flags = (cell >>> 28) & 0x0f;
      this.setTile(tx, ty, packCell(GroundId.Sanctuary, WallId.None, ovId, 0, flags));
    };

    // Row y = -4: Copper Boulder(6,-4) <- Drill(7,-4, W) -> Conveyor(8,-4, E) -> Pickup Gap(9,-4) -> Arm1(10,-4, E) -> Furnace(11,-4) -> Arm2(12,-4, E) -> Chest(13,-4)
    this.automation.boulders.delete(tileKey(6, -4));
    placeOv(6, -4, OverlayId.OreBoulderCopper);
    this.automation.addBoulder(6, -4, 'copper_ore');

    placeOv(7, -4, OverlayId.Drill);
    this.automation.addDevice(7, -4, 'drill', 3); // faces West toward boulder

    placeOv(8, -4, OverlayId.Conveyor);
    this.automation.addDevice(8, -4, 'conveyor', 1); // carries East to empty pickup tile (9,-4)

    // (9, -4) intentionally left empty floor to demonstrate strict 1-tile gap before Robot Arm!
    placeOv(10, -4, OverlayId.RobotArm);
    this.automation.addDevice(10, -4, 'robot_arm', 1);

    placeOv(11, -4, OverlayId.Furnace);
    this.automation.registerFurnace(11, -4);

    placeOv(12, -4, OverlayId.RobotArm);
    this.automation.addDevice(12, -4, 'robot_arm', 1);

    const chestId = `chest_13_-4`;
    const chest = createChestEntity(13, -4);
    chest.label = '自動精錬出荷チェスト';
    this.chests.set(chestId, chest);
    placeOv(13, -4, OverlayId.WoodenChest);

    // Row y = -5: Power spine (Generator + Wires + Electric Lamp)
    placeOv(10, -5, OverlayId.Generator);
    this.automation.addDevice(10, -5, 'generator', 1);
    for (const wx of [7, 8, 9, 11, 12]) {
      placeOv(wx, -5, OverlayId.Wire);
      this.automation.addDevice(wx, -5, 'wire', 1);
    }
    placeOv(13, -5, OverlayId.ElectricLamp);
    this.automation.addDevice(13, -5, 'electric_lamp', 1);

    // Row y = -3: Interactive Lever + Electric Door demo
    placeOv(8, -3, OverlayId.Lever);
    this.automation.addDevice(8, -3, 'lever', 1);
    placeOv(9, -3, OverlayId.ElectricDoor);
    this.automation.addDevice(9, -3, 'electric_door', 1);

    // Seed 2 starter copper_ore on the conveyor so player watches live belt -> arm -> furnace motion immediately!
    this.pushLocalDrop({
      id: this.nextDropId++,
      itemId: 'copper_ore',
      count: 2,
      x: 8.25,
      y: -3.5,
      vx: 0,
      vy: 0,
      age: 0.5,
    });

    this.automation.evaluatePowerNetwork();
    this.revealExplorationAround(9.5, -3.5, 10);
    // Position player right beside the factory for clear viewing
    this.player.x = 9.5;
    this.player.y = -1.6;
    this.player.facingX = 0;
    this.player.facingY = -1;
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
    this.markMetaDirty();
    this.audio.playCoreAwaken();
    this.showToast('聖域横に完全自動精錬工場を構築しました!');
    this.emitHud(true);
  }

  public simulateAutomationOffline(hours = 1): void {
    if (isOnlineActionBlocked(this.playMode, 'debugCheat')) {
      this.showToast('オンラインモードではオフライン精算は利用できません');
      return;
    }
    const dtSec = Math.max(60, hours * 3600);
    this.automation.settleElapsedTime(dtSec, this.getAutomationTickContext());
    this.playTimeSec += dtSec;
    this.markMetaDirty();
    this.audio.playCraftChime();
    this.showToast(`オフライン精算完了 (+${hours}時間分の自動採掘・搬送・精錬を反映)`);
    this.emitHud(true);
  }

  // ===== PHASE 5 PUBLIC APIs: Pouches, 7-Species Ranching, Bombs & Boss Souls =====

  public storeToPouches(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは専用ポーチは利用できません');
      return;
    }
    const moved = storeMatchingItemsToPouches(this.player, this.pouches);
    if (moved > 0) {
      this.markMetaDirty();
      this.audio.playPickup();
      this.showToast(`${moved}枠を専用ポーチへ自動収納しました`);
      this.emitHud(true);
    } else {
      this.showToast('収納対象の鉱石・種・魚・貴重品がありません');
    }
  }

  public upgradePouch(kind: PouchKind): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードでは専用ポーチ拡張は利用できません');
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = upgradePouchTier(this.pouches, kind, this.player, nearbyChests);
    if (res.ok && res.nextTier) {
      const tierLabel = res.nextTier === 'large' ? '大 (10枠)' : '中 (8枠)';
      this.markMetaDirty();
      this.audio.playCraftChime();
      this.showToast(`${POUCH_LABELS[kind].name}を${tierLabel}に拡張しました!`);
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public toggleBossSoul(soulId: string): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではボスソウルの切替は利用できません');
      return;
    }
    if (!this.unlockedSoulIds.has(soulId)) {
      this.showToast('対応するボスを撃破すると魂が解放されます');
      return;
    }
    const boss = SOUL_BOSS_DEFS.get(soulId);
    if (this.activeSoulIds.has(soulId)) {
      this.activeSoulIds.delete(soulId);
      this.showToast(`${boss?.soulName ?? '巨人の魂'} をOFFにしました`);
    } else {
      this.activeSoulIds.add(soulId);
      this.showToast(`${boss?.soulName ?? '巨人の魂'} をONにしました!`);
    }
    this.hudProgressVersion++;
    this.invalidatePlayerStats();
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.markMetaDirty();
    this.audio.playPickup();
    this.emitHud(true);
  }

  public grantPhase5Kit(): void {
    if (isOnlineActionBlocked(this.playMode, 'debugCheat')) {
      this.showToast('オンラインモードではデバッグ付与は利用できません');
      return;
    }
    for (const entry of PHASE5_KIT_ITEMS) {
      addItemToPlayer(this.player, entry.itemId, entry.count);
    }
    this.markMetaDirty();
    this.audio.playCraftChime();
    this.showToast('Phase 5 牧場・爆弾・ポーチ収納アイテム一式を付与しました!');
    this.emitHud(true);
  }

  public buildDemoRanchBesideSanctuary(): void {
    if (this.playMode === 'online') {
      this.showToast('オンラインモードではデモ牧場の自動構築は利用できません');
      return;
    }
    const anchorX = -8;
    const anchorY = 7;
    this.ensureChunksAround(anchorX, anchorY, true);

    const inDemoZone = (x: number, y: number): boolean =>
      x >= anchorX - 4 && x <= anchorX + 4.99 && y >= anchorY - 3 && y <= anchorY + 3.99;

    // Clean up any legacy ranch_* marker keys so syncMarkerAt owns all FeedingTrough markers
    this.worldMap.removeMarkersByPrefix('ranch_');

    for (let ty = anchorY - 3; ty <= anchorY + 3; ty++) {
      for (let tx = anchorX - 4; tx <= anchorX + 4; tx++) {
        const prevCell = this.getTile(tx, ty);
        const prevOv = getOverlayId(prevCell);
        this.automation.boulders.delete(tileKey(tx, ty));
        if (prevOv !== OverlayId.None) {
          this.handleOverlayDestroyed(tx, ty, prevOv);
        }
        const flags = (prevCell >>> 28) & 0x0f;
        const isFence =
          (ty === anchorY - 3 || ty === anchorY + 3 || tx === anchorX - 4 || tx === anchorX + 4) &&
          !(tx === anchorX + 4 && Math.abs(ty - anchorY) <= 1);
        const isCornerTorch =
          (tx === anchorX - 3 && ty === anchorY - 2) ||
          (tx === anchorX + 3 && ty === anchorY - 2) ||
          (tx === anchorX - 3 && ty === anchorY + 2) ||
          (tx === anchorX + 3 && ty === anchorY + 2);
        this.setTile(
          tx,
          ty,
          packCell(
            GroundId.Sanctuary,
            isFence ? WallId.Wood : WallId.None,
            !isFence && isCornerTorch ? OverlayId.Torch : OverlayId.None,
            0,
            flags,
          ),
        );
      }
    }

    // Preserve player-owned cattle/troughs/saps outside the demo pen instead of overwriting them
    const preservedCattle = this.cattleData.cattle.filter((c) => !inDemoZone(c.x, c.y));
    const preservedTroughs = this.cattleData.troughs.filter((t) => !inDemoZone(t.tx, t.ty));
    const preservedSaps = this.cattleData.saps.filter((s) => !inDemoZone(s.tx, s.ty));

    const demo = createDemoRanchState(anchorX + 0.5, anchorY + 0.5);
    const remainingSlots = Math.max(0, 40 - preservedCattle.length);
    this.cattleData = {
      cattle: [...preservedCattle, ...demo.cattle.slice(0, remainingSlots)],
      troughs: [...preservedTroughs, ...demo.troughs],
      saps: [...preservedSaps, ...demo.saps],
    };

    for (const trough of demo.troughs) {
      const cell = this.getTile(trough.tx, trough.ty);
      const flags = (cell >>> 28) & 0x0f;
      this.setTile(
        trough.tx,
        trough.ty,
        packCell(GroundId.Sanctuary, WallId.None, OverlayId.FeedingTrough, 0, flags),
      );
    }
    for (const sap of demo.saps) {
      const cell = this.getTile(sap.tx, sap.ty);
      const flags = (cell >>> 28) & 0x0f;
      this.setTile(
        sap.tx,
        sap.ty,
        packCell(GroundId.Sanctuary, WallId.None, OverlayId.HardenedSap, 0, flags),
      );
    }

    // Starter feed & bombs in player bag so they can immediately hand-feed & test
    addItemToPlayer(this.player, 'cave_berry', 10);
    addItemToPlayer(this.player, 'live_bug', 10);
    addItemToPlayer(this.player, 'glow_kelp', 10);
    addItemToPlayer(this.player, 'bomb_basic', 5);

    this.revealExplorationAround(anchorX, anchorY, 10);
    this.player.x = anchorX + 4.8;
    this.player.y = anchorY + 0.5;
    this.player.facingX = -1;
    this.player.facingY = 0;
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
    this.markMetaDirty();
    this.audio.playCoreAwaken();
    this.showToast('聖域南西に全7種家畜牧場を構築しました!');
    this.emitHud(true);
  }

  public handFeedCattle(cattleId: string): void {
    if (this.playMode === 'online') return;
    const c = this.cattleData.cattle.find((x) => x.id === cattleId);
    if (!c) return;
    const sp = getCattleSpeciesDef(c.speciesId);
    if (!sp) return;

    const nearbyChests = this.getNearbyChestsForCrafting();
    const counts = countAvailableMaterials(
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    const availableFeed = sp.acceptedFeedIds.find((id) => (counts.get(id) ?? 0) > 0);
    if (!availableFeed) {
      const names = sp.acceptedFeedIds.map((id) => getItemDef(id)?.name ?? id).join(' / ');
      this.showToast(`好物の餌が不足しています (${names})`);
      return;
    }

    if (!feedCattle(c, availableFeed, 1)) {
      this.showToast(`${c.name}はすでに満腹です`);
      return;
    }

    consumeItemAcrossSources(
      availableFeed,
      1,
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    this.grantSkillXp('farming', 2);
    this.grantSkillXp('summoning', 2);
    this.markMetaDirty();
    this.audio.playPickup();
    this.renderer.spawnParticles(c.x, 0.55, c.y, '#4ade80', 8, 2.2);
    this.showToast(`${c.name}に${getItemDef(availableFeed)?.name ?? '餌'}を与えました!`);
    this.emitHud(true);
  }

  public toggleCattleBreeding(cattleId: string): void {
    if (this.playMode === 'online') return;
    const c = this.cattleData.cattle.find((x) => x.id === cattleId);
    if (!c) return;
    c.breedingEnabled = !c.breedingEnabled;
    this.markMetaDirty();
    this.showToast(`${c.name}の繁殖フラグ: ${c.breedingEnabled ? 'ON' : 'OFF'}`);
    this.emitHud(true);
  }

  public stockTrough(troughKey: string, itemId: string, amount = 5): void {
    if (this.playMode === 'online') return;
    const trough = this.cattleData.troughs.find((t) => t.key === troughKey);
    if (!trough) return;
    if (trough.count > 0 && trough.feedItemId && trough.feedItemId !== itemId) {
      const existingName = getItemDef(trough.feedItemId)?.name ?? trough.feedItemId;
      this.showToast(
        `すでに別種のエサ（${existingName} ×${trough.count}）が入っています。空になってから補充してください`,
      );
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const counts = countAvailableMaterials(
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    const have = counts.get(itemId) ?? 0;
    const add = Math.min(amount, have);
    if (add <= 0) {
      this.showToast(`${getItemDef(itemId)?.name ?? itemId} を所持していません`);
      return;
    }
    const stockRes = tryStockTrough(trough, itemId, add);
    if (!stockRes.ok) {
      if (stockRes.reason) this.showToast(stockRes.reason);
      return;
    }
    consumeItemAcrossSources(
      itemId,
      stockRes.added,
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );
    this.markMetaDirty();
    this.audio.playPickup();
    this.showToast(`餌箱に${getItemDef(itemId)?.name ?? itemId} ×${stockRes.added} を補充しました`);
    this.emitHud(true);
  }

  public simulateRanchTime(minutes = 20): void {
    if (this.playMode === 'online') return;
    if (this.cattleData.cattle.length === 0) {
      this.showToast('先に「聖域横に全7種デモ牧場を構築」を実行してください');
      return;
    }
    const dtSec = Math.max(60, minutes * 60);
    const res = stepCattleSimulation(this.cattleData, dtSec);
    this.playTimeSec += dtSec;

    let totalItems = 0;
    let overflowDropped = 0;
    for (const prod of res.produced) {
      totalItems += prod.count;
      const remPouch = addItemToPouches(this.pouches, prod.itemId, prod.count);
      if (remPouch > 0) {
        const invRes = addItemToPlayerDetailed(this.player, prod.itemId, remPouch);
        if (invRes.remaining > 0) {
          overflowDropped += invRes.remaining;
          this.pushLocalDrop({
            id: this.nextDropId++,
            itemId: prod.itemId,
            count: invRes.remaining,
            x: this.player.x,
            y: this.player.y,
            vx: (Math.random() - 0.5) * 1.4,
            vy: (Math.random() - 0.5) * 1.4,
            age: 0.25,
          });
        }
      }
    }
    if (overflowDropped > 0) {
      this.showToast(`持ち物満杯のため ${overflowDropped}個を足元にドロップしました`);
    }
    if (totalItems > 0 || res.bornBabies.length > 0) {
      this.grantSkillXp(
        'summoning',
        Math.max(2, res.bornBabies.length * 6 + Math.min(10, totalItems)),
      );
    }
    for (const sapKey of res.consumedSapKeys) {
      const [sx, sy] = sapKey.split(',').map(Number);
      const cell = this.getTile(sx, sy);
      if (getOverlayId(cell) === OverlayId.HardenedSap) {
        const flags = (cell >>> 28) & 0x0f;
        this.setTile(sx, sy, packCell(getGroundId(cell), WallId.None, OverlayId.None, 0, flags));
      }
    }

    this.markMetaDirty();
    this.audio.playCraftChime();
    const parts: string[] = [`+${minutes}分精算`];
    if (totalItems > 0) parts.push(`産物 ×${totalItems}`);
    if (res.bornBabies.length > 0) parts.push(`子家畜誕生 ×${res.bornBabies.length}`);
    if (res.grownIds.length > 0) parts.push(`成体成長 ×${res.grownIds.length}`);
    this.showToast(`牧場精算完了 (${parts.join(' / ')})`);
    this.emitHud(true);
  }

  public setTimeScale(scale: number): void {
    if (isOnlineActionBlocked(this.playMode, 'debugCheat')) {
      this.showToast('オンラインモードでは時間倍率の変更はできません');
      return;
    }
    this.timeScale = scale;
    this.logicAccum = 0;
    this.showToast(`時間倍率: ${scale}x`);
  }

  public async teleportTo(
    tx: number,
    ty: number,
    options?: { bypassBarrierLock?: boolean },
  ): Promise<void> {
    if (this.destroyed || this.playMode !== 'local') return;
    if (!options?.bypassBarrierLock && !this.greatBarrierUnlocked && Math.hypot(tx, ty) >= 450) {
      this.showToast('大障壁が封印されているため、外周エリアへは移動できません');
      return;
    }
    const myGen = this.bootstrapGeneration;
    this.player.x = tx + 0.5;
    this.player.y = ty + 0.5;
    await this.ensureSurroundingChunksImmediate(myGen);
    if (this.destroyed || myGen !== this.bootstrapGeneration || this.playMode !== 'local') {
      return;
    }
    this.ensureChunksAround(this.player.x, this.player.y, false);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = Math.floor(tx) + dx;
        const cy = Math.floor(ty) + dy;
        const cell = this.getTile(cx, cy);
        let nextCell = cell;
        const wId = getWallId(nextCell);
        const isBarrierSealed = wId === WallId.GreatBarrier && !this.greatBarrierUnlocked;
        if (wId !== WallId.None && wId !== WallId.Obsidian && !isBarrierSealed) {
          nextCell = (nextCell & ~0xff00) >>> 0;
        }
        const gId = getGroundId(nextCell);
        if (gId === GroundId.Void || gId === GroundId.Water || gId === GroundId.Lava) {
          nextCell = ((nextCell & ~0xff) | GroundId.Dirt) >>> 0;
        }
        if (nextCell !== cell) {
          this.setTile(cx, cy, nextCell);
        }
      }
    }
    this.revealExplorationAround(this.player.x, this.player.y, 9);
    this.combat.ensureNearbyBossesSpawned();
    const biome = getBiomeAt(tx, ty, this.worldConfig);
    this.showToast(`${biome.name} (${tx}, ${ty}) へ移動`);
    this.emitHud(true);
  }

  private markMetaOnlyDirty(): void {
    this.saveVersion++;
    this.hasUnsavedChanges = true;
  }

  private markMetaDirty(): void {
    this.saveVersion++;
    this.hudInventoryVersion++;
    this.hasUnsavedChanges = true;
  }

  private hasDirtyChunks(): boolean {
    for (const chunk of this.chunks.values()) {
      if (chunk.dirtySave) return true;
    }
    return false;
  }

  public async saveAll(notify = true): Promise<void> {
    if (this.playMode === 'online') {
      if (notify) this.showToast('共有ワールドはサーバーSQLiteへ自動保存されます');
      return;
    }
    if (this.destroyed || !this.bootstrapDone) return;
    const saveStartVersion = this.saveVersion;
    const now = Date.now();
    const meta: SavedWorldMeta = {
      version: 3,
      worldId: WORLD_ID,
      config: this.worldConfig,
      savedAt: now,
      playTimeSec: this.playTimeSec,
      player: {
        x: this.player.x,
        y: this.player.y,
        hp: this.player.hp,
        maxHp: this.player.maxHp,
        hunger: this.player.hunger,
        maxHunger: this.player.maxHunger,
        miningLevel: this.player.miningLevel,
        miningXp: this.player.miningXp,
        miningXpNext: this.player.miningXpNext,
        meleeLevel: this.player.meleeLevel,
        meleeXp: this.player.meleeXp,
        selectedHotbarIndex: this.player.selectedHotbarIndex,
        activeLoadoutIndex: this.player.activeLoadoutIndex,
        loadouts: this.player.loadouts,
        hotbar: this.player.hotbar,
        inventory: this.player.inventory,
        pouches: this.pouches,
        tilesMined: this.player.tilesMined,
        blocksPlaced: this.player.blocksPlaced,
        enemiesDefeated: this.player.enemiesDefeated,
        skills: this.player.skills,
        permanentMaxHpBonus: this.player.permanentMaxHpBonus,
        consumedPermanentHpIds: this.player.consumedPermanentHpIds,
        activeFoodBuff: this.player.activeFoodBuff,
        cookingCodex: this.player.cookingCodex,
      },
      chests: Array.from(this.chests.values()),
      defeatedBossIds: Array.from(this.defeatedBossIds),
      socketedCoreIds: Array.from(this.socketedCoreIds),
      unlockedSoulIds: Array.from(this.unlockedSoulIds),
      activeSoulIds: Array.from(this.activeSoulIds),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      cookingPot: { ...this.cookingPot },
      automation: this.automation.serialize(),
      cattle: {
        cattle: this.cattleData.cattle.map((c) => ({ ...c })),
        troughs: this.cattleData.troughs.map((t) => ({ ...t })),
        saps: this.cattleData.saps.map((s) => ({ ...s })),
      },
      exploredMapChunks: this.worldMap.serializeExploredChunks(),
      mapMarkers: this.worldMap.getMarkers(),
      depletedBoulderTiles: Array.from(this.depletedBoulderTiles),
      cattleSpawnedChunks: Array.from(this.wildCattleSpawnedChunks).slice(
        0,
        MAX_CATTLE_SPAWNED_CHUNKS,
      ),
      ruinSpawnedChunks: Array.from(this.ruinSpawnedChunks).slice(
        0,
        MAX_CATTLE_SPAWNED_CHUNKS,
      ),
    };
    const { metaSaved, chunkSaveFailures, storageUsedKb } = await this.persistence.saveSnapshot(
      WORLD_ID,
      meta,
      this.chunks.values(),
      this.workerBridge,
    );

    if (metaSaved) {
      this.hasExistingSave = true;
      this.lastSavedAt = now;
    }
    this.storageUsedKb = storageUsedKb;
    if (!metaSaved || chunkSaveFailures > 0) {
      this.showToast('一部データの保存に失敗しました（ストレージ容量を確認してください）');
    } else {
      if (this.saveVersion === saveStartVersion) {
        this.hasUnsavedChanges = false;
      }
      if (notify) {
        this.showToast('ワールドを保存しました');
      }
    }
    this.emitHud(true);
  }

  public async exportSaveFile(): Promise<void> {
    if (isOnlineActionBlocked(this.playMode, 'exportSave')) {
      this.showToast('オンラインモードではセーブ書き出しは利用できません');
      return;
    }
    await this.saveAll(false);
    const result = await this.persistence.exportGzipBundle(
      WORLD_ID,
      this.worldConfig.seed,
      this.chunks.values(),
      this.workerBridge,
    );
    if (!result) return;
    triggerFileDownload(result.blob, result.filename);
    this.showToast('セーブデータを書き出しました');
  }

  public async importSaveFile(file: File): Promise<void> {
    if (isOnlineActionBlocked(this.playMode, 'importSave')) {
      this.showToast('オンラインモードではセーブ復元は利用できません');
      return;
    }
    try {
      // Phase 1: Strictly parse, validate, and construct all normalized state in memory BEFORE
      // touching any existing save data or live engine fields (non-destructive on failure).
      const { meta, chunks } = await this.persistence.parseImportFile(file);

      const nextWorldConfig: WorldConfig = {
        ...DEFAULT_WORLD_CONFIG,
        hardMode: false,
        ...meta.config,
      };
      const base = this.createDefaultPlayer();
      const restoredSkills = normalizeSkillsState(meta.player.skills);
      const nextPlayer: PlayerState = {
        ...base,
        ...meta.player,
        loadouts: meta.player.loadouts ?? base.loadouts,
        activeLoadoutIndex: meta.player.activeLoadoutIndex ?? 0,
        skills: restoredSkills,
        miningLevel: restoredSkills.mining.level,
        miningXp: restoredSkills.mining.xp,
        miningXpNext: restoredSkills.mining.xpNext,
        meleeLevel: restoredSkills.melee.level,
        meleeXp: restoredSkills.melee.xp,
        permanentMaxHpBonus: meta.player.permanentMaxHpBonus ?? 0,
        consumedPermanentHpIds: [...(meta.player.consumedPermanentHpIds ?? [])],
        activeFoodBuff: meta.player.activeFoodBuff ?? null,
        cookingCodex: [...(meta.player.cookingCodex ?? [])],
        vx: 0,
        vy: 0,
        facingX: 0,
        facingY: 1,
        walkDistanceAccum: 0,
        runXpDistAccum: 0,
        swingTimer: 0,
        invulnTimer: 0,
        blocking: false,
      };
      const nextChests = new Map<string, ChestEntity>();
      for (const c of meta.chests ?? []) {
        nextChests.set(c.id, c);
      }
      const nextDefeatedBossIds = new Set(meta.defeatedBossIds ?? []);
      const nextSocketedCoreIds = new Set(meta.socketedCoreIds ?? []);
      const nextUnlockedSoulIds = new Set(meta.unlockedSoulIds ?? []);
      const nextActiveSoulIds = new Set(meta.activeSoulIds ?? []);
      const nextGreatBarrierUnlocked = Boolean(meta.greatBarrierUnlocked);
      const nextPouches = normalizePouches(meta.player.pouches);
      const nextCattleData: SavedCattleData = meta.cattle
        ? {
            cattle: (meta.cattle.cattle ?? []).map((c) => ({ ...c })),
            troughs: (meta.cattle.troughs ?? []).map((t) => ({ ...t })),
            saps: (meta.cattle.saps ?? []).map((s) => ({ ...s })),
          }
        : { cattle: [], troughs: [], saps: [] };
      const nextCookingPot: CookingPotState = meta.cookingPot
        ? {
            input1: meta.cookingPot.input1 ?? null,
            input2: meta.cookingPot.input2 ?? null,
            outputDish: meta.cookingPot.outputDish ?? null,
            outputCount: meta.cookingPot.outputCount ?? 0,
            xpAwarded: Boolean(meta.cookingPot.xpAwarded),
          }
        : { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
      const nextAutomation = new AutomationSystem();
      nextAutomation.deserialize(meta.automation);
      const nextDepletedBoulderTiles = new Set(meta.depletedBoulderTiles ?? []);

      const importedStats = computePlayerStats(nextPlayer, Array.from(nextActiveSoulIds));
      nextPlayer.maxHp = importedStats.maxHp;
      nextPlayer.hp = Math.min(nextPlayer.hp, importedStats.maxHp);

      // Phase 2: Validation & state normalization succeeded; persist safely with rollback before mutating live state.
      const preGen = this.bootstrapGeneration;
      const replaceRes = await this.persistence.replaceWorldSafely(
        WORLD_ID,
        meta,
        chunks,
        this.workerBridge,
      );
      if (this.destroyed || preGen !== this.bootstrapGeneration) return;
      if (!replaceRes.ok) {
        this.showToast(replaceRes.error ?? 'インポートに失敗しました');
        return;
      }

      const myGen = ++this.bootstrapGeneration;
      this.localWorldDirtyAfterOnline = false;

      this.worldConfig = nextWorldConfig;
      this.postWorker({ type: 'CLEAR_WORLD', requestId: ++this.workerRequestId });
      this.postWorker({ type: 'INIT_WORLD', worldId: WORLD_ID, config: this.worldConfig });

      this.player = nextPlayer;
      this.chests = nextChests;
      this.defeatedBossIds = nextDefeatedBossIds;
      this.socketedCoreIds = nextSocketedCoreIds;
      this.unlockedSoulIds = nextUnlockedSoulIds;
      this.activeSoulIds = nextActiveSoulIds;
      this.invalidatePlayerStats();
      this.greatBarrierUnlocked = nextGreatBarrierUnlocked;
      this.pouches = nextPouches;
      this.cattleData = nextCattleData;
      this.cookingPot = nextCookingPot;
      this.automation = nextAutomation;
      this.depletedBoulderTiles = nextDepletedBoulderTiles;
      this.wildCattleSpawnedChunks = new Set(meta.cattleSpawnedChunks ?? []);
      this.ruinSpawnedChunks = new Set(meta.ruinSpawnedChunks ?? []);
      this.combat.reset();
      this.dashState = createInitialDashState();
      this.playTimeSec = meta.playTimeSec ?? 0;
      this.hasExistingSave = true;
      this.saveVersion++;
      this.hasUnsavedChanges = false;
      this.lastSavedAt = meta.savedAt;
      this.activeModal = 'none';
      this.openChestId = null;
      this.craftStationCoords = null;
      this.input.setModalOpen(false);

      this.chunks.clear();
      this.invalidateChunkLookupCache();
      this.lastAppearanceInvVersion = -1;
      this.lastTickBiomeKey = '';
      this.hudProgressVersion++;
      this.worldMap.restorePersisted(
        meta,
        this.chests.values(),
        this.cattleData.troughs,
        this.automation.furnaces.values(),
        this.resolveChestLabel,
      );
      this.invalidateHeavyHudCache();
      this.pendingChunks.clear();
      this.pendingChunkInstallQueue = [];
      this.pendingInstallKeys.clear();
      this.wallDamage.clear();
      this.droppedItems = [];
      this.renderer.clearChunks();

      const pcx = worldToChunkCoord(Math.floor(this.player.x));
      const pcy = worldToChunkCoord(Math.floor(this.player.y));
      const workerImportChunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
      const workerTransfers: Transferable[] = [];
      for (const entry of chunks) {
        const cells = new Uint32Array(entry.buffer.slice(0));
        if (Math.abs(entry.cx - pcx) <= 2 && Math.abs(entry.cy - pcy) <= 2) {
          this.installChunk(entry.cx, entry.cy, cells, false, false, true);
        }
        const workerBuf = cells.slice().buffer as ArrayBuffer;
        workerImportChunks.push({ cx: entry.cx, cy: entry.cy, buffer: workerBuf });
        workerTransfers.push(workerBuf);
      }
      if (this.workerBridge.hasWorker() && workerImportChunks.length > 0) {
        try {
          await this.workerBridge.sendWorkerRequest(
            {
              type: 'IMPORT_CHUNKS',
              requestId: this.workerBridge.nextRequestId(),
              chunks: workerImportChunks,
            },
            workerTransfers,
          );
        } catch {
          // IndexedDB fallback already persisted every imported chunk
        }
      }
      this.ensureChunksAround(this.player.x, this.player.y, false);
      if (this.destroyed || myGen !== this.bootstrapGeneration) return;

      await this.ensureSurroundingChunksImmediate(myGen);
      if (this.destroyed || myGen !== this.bootstrapGeneration) return;
      this.bootstrapDone = true;
      this.revealExplorationAround(this.player.x, this.player.y, 9);
      this.showToast('セーブデータを復元しました');
      this.setPhase('playing');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'インポートに失敗しました');
    }
  }

  public showToast(msg: string): void {
    this.toastMessage = msg;
    this.toastUntilSec = this.elapsedRealSec + 2.8;
    this.emitHud(true);
  }

  private getChunk(cx: number, cy: number): ChunkData | undefined {
    if (cx === this.lastChunkCx && cy === this.lastChunkCy && this.lastChunkRef) {
      return this.lastChunkRef;
    }
    const chunk = this.chunks.get(chunkKey(cx, cy));
    if (chunk) {
      this.lastChunkCx = cx;
      this.lastChunkCy = cy;
      this.lastChunkRef = chunk;
    }
    return chunk;
  }

  public getTile(tx: number, ty: number): number {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    let chunk = this.getChunk(cx, cy);
    if (!chunk) {
      if (this.playMode === 'online') return 0;
      // On-demand chunk hydration for active play area so blocks never stop generating
      if (Math.abs(tx - this.player.x) <= 140 && Math.abs(ty - this.player.y) <= 140) {
        this.pendingChunks.delete(chunkKey(cx, cy));
        this.generateAndInstallChunkWithFallback(cx, cy);
        chunk = this.getChunk(cx, cy);
      }
      if (!chunk) return 0;
    }
    return chunk.cells[localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty))];
  }

  private setTile(tx: number, ty: number, cell: number): void {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    let chunk = this.getChunk(cx, cy);
    if (!chunk) {
      this.pendingChunks.delete(chunkKey(cx, cy));
      this.generateAndInstallChunkWithFallback(cx, cy, true);
      chunk = this.getChunk(cx, cy);
      if (!chunk) return;
    }
    const lx = worldToLocalCoord(tx);
    const ly = worldToLocalCoord(ty);
    const idx = localIndex(lx, ly);
    chunk.cells[idx] = cell;
    if (chunk.awaitingPersistedLoad) {
      if (!chunk.pendingEditIndices) chunk.pendingEditIndices = new Set<number>();
      chunk.pendingEditIndices.add(idx);
    }
    chunk.dirtySave = true;
    chunk.dirtyTerrain = true;
    this.markTileAndNeighborSectorsDirty(tx, ty);
    this.worldTileMutationVersion++;
    this.markMetaDirty();
    this.worldMap.updateTile(tx, ty, cell, true, this.resolveChestLabel);
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
  }

  private ensureChunksAround(wx: number, wy: number, syncImmediate = false): void {
    if (this.playMode === 'online') return;
    const pcx = worldToChunkCoord(Math.floor(wx));
    const pcy = worldToChunkCoord(Math.floor(wy));
    const loadRadius = 2; // Expanded 5x5 chunk streaming window (320x320 tiles)

    // Watchdog: enqueue any worker-requested chunks stuck > 600ms to frame-paced install queue
    this.flushPendingChunksSync(600);

    for (let dy = -loadRadius; dy <= loadRadius; dy++) {
      for (let dx = -loadRadius; dx <= loadRadius; dx++) {
        const cx = pcx + dx;
        const cy = pcy + dy;
        const key = chunkKey(cx, cy);
        if (this.chunks.has(key) || this.pendingInstallKeys.has(key)) continue;

        const isCurrentChunk = dx === 0 && dy === 0;
        if (syncImmediate || isCurrentChunk) {
          if (this.pendingChunks.has(key)) {
            // Worker request is already in flight; install temporary generated chunk so
            // current tile collision is immediate without issuing a duplicate Worker query.
            const cells = generateChunkCells(cx, cy, this.worldConfig);
            this.installChunk(cx, cy, cells, false, true, false);
          } else {
            this.generateAndInstallChunkWithFallback(cx, cy, true);
          }
        } else if (!this.worker) {
          this.pendingChunks.delete(key);
          this.generateAndInstallChunkWithFallback(cx, cy, false);
        } else if (!this.pendingChunks.has(key)) {
          const requestId = ++this.workerRequestId;
          this.pendingChunks.set(key, { cx, cy, requestedAt: performance.now(), requestId });
          this.postWorker({
            type: 'LOAD_OR_GENERATE_CHUNK',
            requestId,
            cx,
            cy,
            worldEpoch: this.bootstrapGeneration,
          });
        }
      }
    }

    for (const [key, chunk] of this.chunks.entries()) {
      if (Math.abs(chunk.cx - pcx) > 3 || Math.abs(chunk.cy - pcy) > 3) {
        // [H-1] Keep provisional chunks with local pending edits loaded until persisted merge finishes
        if (chunk.awaitingPersistedLoad && (chunk.pendingEditIndices?.size ?? 0) > 0) {
          continue;
        }
        if (chunk.dirtySave && !chunk.awaitingPersistedLoad) {
          void this.persistence.saveSingleChunk(WORLD_ID, chunk, this.workerBridge);
        }
        this.renderer.removeChunk(key);
        this.chunks.delete(key);
        this.invalidateChunkLookupCache();
        this.markAdjacentChunkEdgeSectorsDirty(chunk.cx, chunk.cy);
      }
    }
  }

  private revealExplorationAround(wx: number, wy: number, radius: number): void {
    const baseTx = Math.floor(wx);
    const baseTy = Math.floor(wy);
    const r2 = radius * radius;
    let changed = false;
    for (let dy = -radius; dy <= radius; dy++) {
      for (let dx = -radius; dx <= radius; dx++) {
        if (dx * dx + dy * dy > r2) continue;
        const tx = baseTx + dx;
        const ty = baseTy + dy;
        const cx = worldToChunkCoord(tx);
        const cy = worldToChunkCoord(ty);
        const chunk = this.getChunk(cx, cy);
        if (!chunk) continue;
        const idx = localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty));
        const cell = chunk.cells[idx];
        if (!isCellExplored(cell)) {
          const nextCell = setCellExplored(cell);
          chunk.cells[idx] = nextCell;
          chunk.dirtySave = true;
          this.worldMap.updateTile(tx, ty, nextCell, false, this.resolveChestLabel);
          changed = true;
        }
      }
    }
    if (changed) {
      this.markMetaDirty();
      this.worldMap.bumpRevision();
      this.worldMap.minimapDirty = true;
    }
  }

  private consumeSelectedHotbar(amount = 1): void {
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    if (!slot) return;
    slot.count -= amount;
    if (slot.count <= 0) {
      this.player.hotbar[this.player.selectedHotbarIndex] = null;
    }
    this.markMetaDirty();
  }

  public setDebugEnabled(enabled: boolean): void {
    this.debugEnabled = enabled;
    if (enabled) {
      this.emitDebug();
      this.lastDebugEmit = performance.now();
    }
  }

  private cancelScheduledFrame(): void {
    if (this.frameHandleKind === 'raf') {
      cancelAnimationFrame(this.frameHandle);
    } else if (this.frameHandleKind === 'timeout') {
      window.clearTimeout(this.frameHandle);
    }
    this.frameHandle = 0;
    this.frameHandleKind = 'none';
  }

  private scheduleNextFrame(): void {
    if (this.destroyed) return;
    this.cancelScheduledFrame();
    if (this.renderer.isSoftwareGl) {
      const gl = this.renderer.renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      this.pendingGlSync = sync;
      gl.flush();
      const poll = () => {
        if (this.destroyed) {
          if (this.pendingGlSync) {
            gl.deleteSync(this.pendingGlSync);
            this.pendingGlSync = null;
          }
          return;
        }
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.frameHandleKind = 'timeout';
          this.frameHandle = window.setTimeout(poll, 5);
        } else {
          if (sync) {
            gl.deleteSync(sync);
            if (this.pendingGlSync === sync) this.pendingGlSync = null;
          }
          this.frameHandleKind = 'timeout';
          this.frameHandle = window.setTimeout(() => this.tick(), 80);
        }
      };
      this.frameHandleKind = 'timeout';
      this.frameHandle = window.setTimeout(poll, 5);
    } else {
      this.frameHandleKind = 'raf';
      this.frameHandle = requestAnimationFrame(() => this.tick());
    }
  }

  private tick(): void {
    this.frameHandle = 0;
    this.frameHandleKind = 'none';
    if (this.destroyed) return;
    const now = performance.now();
    const rawDt = Math.max(0.001, (now - this.lastFrameTime) / 1000);
    this.lastFrameTime = now;
    const dt = Math.min(rawDt, 0.05);
    this.elapsedRealSec += dt;

    const instantFps = 1 / rawDt;
    this.fpsSmooth = this.fpsSmooth * 0.9 + instantFps * 0.1;
    this.frameMsSmooth = this.frameMsSmooth * 0.9 + rawDt * 1000 * 0.1;

    if (this.toastMessage && this.elapsedRealSec > this.toastUntilSec) {
      this.toastMessage = null;
      this.emitHud(true);
    }

    // Frame-paced chunk installation: install at most 1 queued chunk per frame to eliminate hitching
    this.drainOnePendingChunkInstall();

    if (this.phase === 'playing' && this.activeModal === 'none') {
      // Never freeze player locomotion during micro-hitstop so walking & tunnel-mining stay silky-smooth
      this.stepPlayerMovement(dt);

      if (this.hitstopSec > 0) {
        this.hitstopSec = Math.max(0, this.hitstopSec - dt);
      } else {
        // Fixed 20Hz world/AI simulation (local mode only; online mode is server-authoritative)
        if (this.playMode === 'local') {
          this.logicAccum += dt * this.timeScale;
          const maxSteps = this.timeScale > 1 ? Math.min(20, Math.ceil(this.timeScale)) : 6;
          let steps = 0;
          while (this.logicAccum >= LOGIC_DT && steps < maxSteps) {
            this.combat.snapshotEnemyPositions();
            this.stepSimulation(LOGIC_DT);
            this.logicAccum -= LOGIC_DT;
            steps++;
          }
          if (this.logicAccum > LOGIC_DT * 1.5) {
            this.logicAccum = LOGIC_DT * 1.5;
          }
        } else {
          this.simTimeSec += dt;
          if (this.player.activeFoodBuff) {
            this.player.activeFoodBuff.remainingSec -= dt;
            if (this.player.activeFoodBuff.remainingSec <= 0) {
              this.player.activeFoodBuff = null;
              this.invalidatePlayerStats();
              this.emitHud(false);
            }
          }
        }
      }
      this.handlePointerAimAndActions(dt);
    } else {
      this.player.vx = 0;
      this.player.vy = 0;
      this.onlineVisualVx = 0;
      this.onlineVisualVy = 0;
      this.player.blocking = false;
      if (this.playMode === 'online' && this.onlineStatus === 'connected') {
        const flushed = this.onlineMoveAccum.flush();
        if (flushed) {
          this.commitOnlineMovePacket(flushed);
        }
        const decay = Math.exp(-28 * dt);
        this.onlineVisualErrorX *= decay;
        this.onlineVisualErrorY *= decay;
        if (Math.abs(this.onlineVisualErrorX) < 0.0005) this.onlineVisualErrorX = 0;
        if (Math.abs(this.onlineVisualErrorY) < 0.0005) this.onlineVisualErrorY = 0;
        const clampedPaused = clampWalkableVisualOffset(
          this.onlineLogicX,
          this.onlineLogicY,
          this.onlineVisualErrorX,
          this.onlineVisualErrorY,
          (tx, ty) => this.getLoadedTileFast(tx, ty),
          ONLINE_PLAYER_RADIUS,
          () => true,
        );
        if (clampedPaused.clampedX) this.onlineVisualErrorX = clampedPaused.x - this.onlineLogicX;
        if (clampedPaused.clampedY) this.onlineVisualErrorY = clampedPaused.y - this.onlineLogicY;
        this.player.x = clampedPaused.x;
        this.player.y = clampedPaused.y;
      }
      this.renderer.updateHoverCursor(null, null, false, false);
    }

    for (const chunk of this.chunks.values()) {
      if (chunk.dirtyMesh) {
        this.renderer.syncChunk(chunk, this.getLoadedTileFastBound);
        this.staticLightsDirty = true;
        this.renderer.lighting.markDirty();
      }
    }

    if (this.playMode === 'online') {
      const wantsBlock =
        this.phase === 'playing' &&
        this.activeModal === 'none' &&
        !this.onlineSelfDead &&
        this.input.isBlockHeld();
      if (wantsBlock !== this.onlineLastBlockSent) {
        this.onlineLastBlockSent = wantsBlock;
        if (this.onlineStatus === 'connected') {
          this.netClient.send({ type: 'block', active: wantsBlock });
        }
      }
    }

    const focusX = this.phase === 'title' ? 0.5 : this.player.x;
    const focusY = this.phase === 'title' ? 0.5 : this.player.y;
    const ftx = Math.floor(focusX);
    const fty = Math.floor(focusY);
    const biomeKey = `${ftx},${fty},${this.worldConfig.seed},${this.worldConfig.biomeChaos}`;
    let biome = this.lastTickBiome;
    if (!biome || biomeKey !== this.lastTickBiomeKey) {
      biome = getBiomeAt(ftx, fty, this.worldConfig);
      this.lastTickBiomeKey = biomeKey;
      this.lastTickBiome = biome;
    }
    const activeBossForMusic =
      this.playMode === 'online' ? this.onlineActiveBoss : this.combat.getActiveBossHud();
    const isBossActive = this.phase === 'playing' && activeBossForMusic !== null;
    this.audio.setMusicContext(biome.id, isBossActive);
    this.renderer.setBossFightVisuals(isBossActive);
    this.collectVisibleLights(focusX, focusY);

    const interpAlpha = Math.max(0, Math.min(1, this.logicAccum / LOGIC_DT));
    const onlineEnemyAlpha = Math.max(0, Math.min(1, (now - this.onlineLastSnapMs) / 50));
    this.renderer.updateDroppedItems(
      this.playMode === 'online' ? this.onlineDrops : this.droppedItems,
      this.elapsedRealSec,
      this.playMode === 'online' ? onlineEnemyAlpha : interpAlpha,
    );
    this.renderer.updateEnemies(
      this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
      this.elapsedRealSec,
      dt,
      this.playMode === 'online' ? this.onlineEnemyPrevPos : this.combat.enemyPrevPos,
      this.playMode === 'online' ? onlineEnemyAlpha : interpAlpha,
    );
    this.renderer.updateProjectiles(
      this.playMode === 'online' ? this.onlineProjectiles : this.combat.projectiles,
      this.playMode === 'online' ? onlineEnemyAlpha : interpAlpha,
      dt,
    );
    this.renderer.updateAutomation(
      this.automation.devices,
      this.automation.boulders,
      this.elapsedRealSec,
      dt,
      this.automation.visualVersion,
      focusX,
      focusY,
    );
    this.renderer.updateCattleAndBombs(
      this.cattleData.cattle,
      this.combat.activeBombs,
      this.elapsedRealSec,
      dt,
      focusX,
      focusY,
    );
    this.renderer.updateCoreRelics(
      this.socketedCoreIds,
      this.greatBarrierUnlocked,
      this.elapsedRealSec,
    );
    if (this.playMode === 'online') {
      this.renderer.updateRemotePlayers(this.remotePlayers, this.elapsedRealSec, dt);
    }
    this.renderer.setAmbientBiome(biome.id);
    const footCell = this.getLoadedTileFast(ftx, fty);
    const footGroundId = getGroundId(footCell);
    const footOverlayId = getOverlayId(footCell);
    const footKey = (footGroundId << 8) | footOverlayId;
    if (footKey !== this.lastFootstepSurfaceKey) {
      this.lastFootstepSurfaceKey = footKey;
      if (footOverlayId === OverlayId.WoodBridge) {
        this.renderer.setFootstepTint('#b8895a');
      } else {
        const gDef = getGroundDef(footGroundId);
        this.renderer.setFootstepTint(gDef.isChasm || gDef.isWater ? null : gDef.accentHex);
      }
    }
    if (
      this.hudInventoryVersion !== this.lastAppearanceInvVersion ||
      this.player.selectedHotbarIndex !== this.lastAppearanceHotbarIdx ||
      this.player.activeLoadoutIndex !== this.lastAppearanceLoadoutIdx
    ) {
      this.lastAppearanceInvVersion = this.hudInventoryVersion;
      this.lastAppearanceHotbarIdx = this.player.selectedHotbarIndex;
      this.lastAppearanceLoadoutIdx = this.player.activeLoadoutIndex;
      this.renderer.updatePlayerAppearance(
        extractPlayerAppearance(
          this.player.hotbar,
          this.player.selectedHotbarIndex,
          this.player.loadouts,
          this.player.activeLoadoutIndex,
        ),
      );
    }
    this.renderer.updateVisuals(
      this.phase,
      this.player,
      biome.ambientLight,
      this.lightsCache,
      this.isLightOpaqueBound,
      dt,
      this.elapsedRealSec,
      this.fillLightOpacityGridBound,
    );

    if (this.worldMap.minimapDirty && now - this.lastMinimapRenderMs > 180) {
      this.worldMap.renderMinimap(
        this.player.x,
        this.player.y,
        this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
        this.playMode === 'online' ? this.onlineAllies : [],
      );
      this.worldMap.minimapDirty = false;
      this.lastMinimapRenderMs = now;
    }

    const hudIntervalMs =
      this.dashState.cooldownTimer > 0
        ? 80
        : this.playMode === 'online' && this.onlineAllies.length > 0
          ? 120
          : 250;
    if (now - this.lastHudEmit > hudIntervalMs) {
      this.emitHud(false);
      this.lastHudEmit = now;
    }
    if (this.debugEnabled && now - this.lastDebugEmit > 250) {
      this.emitDebug();
      this.lastDebugEmit = now;
    }

    const frameWorkMs = performance.now() - now;
    const isHidden = typeof document !== 'undefined' && document.hidden;
    if (!isHidden && rawDt <= 0.1 && this.phase === 'playing') {
      const rawMs = rawDt * 1000;
      const dprSampleMs = rawMs > 18.5 ? rawMs : Math.min(rawMs, frameWorkMs);
      const nextDpr = this.adaptiveDpr.step(dprSampleMs, dt);
      if (nextDpr !== null) {
        this.renderer.setAdaptivePixelRatio(nextDpr);
      }
    }

    this.scheduleNextFrame();
  }

  private stepPlayerMovement(dt: number): void {
    if (this.actionCooldownSec > 0) this.actionCooldownSec = Math.max(0, this.actionCooldownSec - dt);
    if (this.player.swingTimer > 0) this.player.swingTimer = Math.max(0, this.player.swingTimer - dt);
    if (this.player.invulnTimer > 0) this.player.invulnTimer = Math.max(0, this.player.invulnTimer - dt);

    if (this.playMode === 'online') {
      this.stepOnlinePlayerMovement(dt);
      return;
    }

    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);

    // 360-degree Shield Block when holding Space with a shield equipped
    this.player.blocking = this.input.isBlockHeld() && stats.hasShield;

    // Framerate-independent exponential velocity smoothing (silky 60/120/144Hz response)
    const move = this.input.getMoveVector();
    const baseSpeed = PLAYER_SPEED * stats.moveSpeedMultiplier;
    const prevCooldownActive = this.dashState.cooldownTimer > 0;
    const dashStep = stepDash(this.dashState, dt, baseSpeed, DASH_CONFIG);
    if (dashStep.isDashing) {
      this.player.vx = dashStep.vx;
      this.player.vy = dashStep.vy;
      if (dashStep.emitAfterimage) {
        this.renderer.spawnParticles(this.player.x, 0.3, this.player.y, '#cbd5e1', 3, 1.4);
      }
    } else {
      const moveSpeed = this.player.blocking ? baseSpeed * 0.58 : baseSpeed;
      const vel = stepLocomotionVelocityInto(
        this.player.vx,
        this.player.vy,
        move.x,
        move.y,
        moveSpeed,
        dt,
        this.locomotionVelOut,
      );
      this.player.vx = vel.vx;
      this.player.vy = vel.vy;
    }
    if (prevCooldownActive && this.dashState.cooldownTimer <= 0) {
      this.emitHud(false);
    }

    const prevX = this.player.x;
    const prevY = this.player.y;

    const heldSlotForMove = this.player.hotbar[this.player.selectedHotbarIndex];
    const heldDefForMove = heldSlotForMove ? getItemDef(heldSlotForMove.itemId) : undefined;
    const isActivelyMiningWall =
      (this.input.leftDown || this.input.touchPrimaryDown || this.input.worldTouchHolding) &&
      this.player.swingTimer > 0 &&
      heldDefForMove?.category !== 'weapon';

    const moved = stepLocalPositionWithCornerSlide(
      this.player.x,
      this.player.y,
      this.player.vx * dt,
      this.player.vy * dt,
      PLAYER_RADIUS,
      (wx, wy) => this.canEntityOccupy(wx, wy, PLAYER_RADIUS),
      { allowCornerSlide: !isActivelyMiningWall, flushToWall: true },
    );
    this.player.x = moved.x;
    this.player.y = moved.y;
    if (moved.blockedX) this.player.vx = 0;
    if (moved.blockedY) this.player.vy = 0;

    const movedDist = Math.hypot(this.player.x - prevX, this.player.y - prevY);
    if (movedDist > 0.0005) {
      this.markMetaOnlyDirty();
      if (!dashStep.isDashing && this.player.swingTimer <= 0 && Math.hypot(move.x, move.y) > 0.1) {
        this.player.facingX = move.x;
        this.player.facingY = move.y;
      }
      this.footstepAccum += movedDist;
      if (this.footstepAccum >= 1.1) {
        this.footstepAccum = 0;
        const fCell = this.getLoadedTileFast(Math.floor(this.player.x), Math.floor(this.player.y));
        this.audio.playFootstep(classifyFootstepSurface(getGroundId(fCell), getOverlayId(fCell)));
      }
      // Exact Section 5.3 walking hunger drain (-1 per 20 tiles + Running stride talent)
      const drain = stepWalkingHungerDrain(this.player.walkDistanceAccum, movedDist, {
        strideBonus: stats.hungerStrideBonus,
      });
      this.player.walkDistanceAccum = drain.nextWalkAccum;
      if (drain.hungerLost > 0) {
        this.player.hunger = Math.max(0, this.player.hunger - drain.hungerLost);
      }

      // Running skill XP (+1 XP per 3 tiles traversed)
      this.player.runXpDistAccum += movedDist;
      if (this.player.runXpDistAccum >= 3.0) {
        const xpTicks = Math.floor(this.player.runXpDistAccum / 3.0);
        this.player.runXpDistAccum -= xpTicks * 3.0;
        this.grantSkillXp('running', xpTicks);
      }

      // Trigger chunk streaming & fog-of-war only when crossing an integer tile boundary
      const curTileX = Math.floor(this.player.x);
      const curTileY = Math.floor(this.player.y);
      if (curTileX !== this.lastPlayerTileX || curTileY !== this.lastPlayerTileY) {
        this.lastPlayerTileX = curTileX;
        this.lastPlayerTileY = curTileY;
        this.ensureChunksAround(this.player.x, this.player.y, false);
        this.revealExplorationAround(this.player.x, this.player.y, 9);
        this.worldMap.minimapDirty = true;
      }
    }
  }

  private commitOnlineMovePacket(pkt: OnlineMovePacket): boolean {
    const prevStepX = this.onlineLogicX;
    const prevStepY = this.onlineLogicY;
    const predicted = this.predictionBuffer.recordAndPredict(
      this.onlineLogicX,
      this.onlineLogicY,
      pkt.moveX,
      pkt.moveY,
      pkt.dt,
      pkt.speed,
      (tx, ty) => this.getLoadedTileFast(tx, ty),
      () => true,
      this.worldTileMutationVersion,
    );
    const sent = this.netClient.send({
      type: 'input',
      seq: predicted.seq,
      moveX: pkt.moveX,
      moveY: pkt.moveY,
      dt: pkt.dt,
      facingX: pkt.facingX,
      facingY: pkt.facingY,
      dash: pkt.dash || undefined,
      teleportEpoch: this.onlineTeleportEpoch,
    });
    if (!sent) {
      if (pkt.dash) {
        this.dashState.activeTimer = 0;
        this.dashState.cooldownTimer = 0;
        if (this.onlineDashPreInvuln !== null) {
          this.player.invulnTimer = this.onlineDashPreInvuln;
          this.onlineDashPreInvuln = null;
        }
        this.emitHud(false);
      }
      this.onlineMoveAccum.reset();
      this.predictionBuffer.clearPending();
      return false;
    }
    if (pkt.dash) {
      this.onlineDashPreInvuln = null;
    }
    this.onlineLogicX = predicted.x;
    this.onlineLogicY = predicted.y;

    const movedDist = Math.hypot(this.onlineLogicX - prevStepX, this.onlineLogicY - prevStepY);
    if (movedDist > 0.001) {
      this.footstepAccum += movedDist;
      if (this.footstepAccum >= 1.1) {
        this.footstepAccum = 0;
        const fCell = this.getLoadedTileFast(
          Math.floor(this.onlineLogicX),
          Math.floor(this.onlineLogicY),
        );
        this.audio.playFootstep(classifyFootstepSurface(getGroundId(fCell), getOverlayId(fCell)));
      }
      const curTileX = Math.floor(this.onlineLogicX);
      const curTileY = Math.floor(this.onlineLogicY);
      if (curTileX !== this.lastPlayerTileX || curTileY !== this.lastPlayerTileY) {
        this.lastPlayerTileX = curTileX;
        this.lastPlayerTileY = curTileY;
        this.worldMap.minimapDirty = true;
      }
    }
    return true;
  }

  private stepOnlinePlayerMovement(dt: number): void {
    if (this.onlineStatus !== 'connected' || !this.onlinePlayerId) {
      this.player.vx = 0;
      this.player.vy = 0;
      this.onlineMoveAccum.reset();
      this.pendingOnlineDash = false;
      this.onlineDashPreInvuln = null;
      return;
    }

    // Sync shield block state BEFORE emitting movement packets so WebSocket FIFO order
    // guarantees server applies block speed multiplier on the exact same input sequence.
    const wantsBlock = !this.onlineSelfDead && this.input.isBlockHeld();
    if (wantsBlock !== this.onlineLastBlockSent) {
      this.onlineLastBlockSent = wantsBlock;
      this.netClient.send({ type: 'block', active: wantsBlock });
    }
    const hasShield =
      this.onlineSelfBlockReduction !== null
        ? this.onlineSelfBlockReduction > 0
        : this.getPlayerStats().hasShield;
    this.player.blocking = wantsBlock && hasShield;

    const move = this.input.getMoveVector();
    const prevCooldownActive = this.dashState.cooldownTimer > 0;
    const baseOnlineSpeed = ONLINE_PLAYER_SPEED * this.onlineSelfMoveSpeedMult;
    const dashStep = stepDash(this.dashState, dt, baseOnlineSpeed, DASH_CONFIG);
    if (dashStep.isDashing && dashStep.emitAfterimage) {
      this.renderer.spawnParticles(this.player.x, 0.3, this.player.y, '#cbd5e1', 3, 1.4);
    }
    if (prevCooldownActive && this.dashState.cooldownTimer <= 0) {
      this.emitHud(false);
    }

    const prevRenderX = this.player.x;
    const prevRenderY = this.player.y;
    const activeMoveX = dashStep.isDashing ? this.dashState.dirX : move.x;
    const activeMoveY = dashStep.isDashing ? this.dashState.dirY : move.y;
    const stepSpeed = dashStep.isDashing
      ? baseOnlineSpeed * ONLINE_DASH_SPEED_MULTIPLIER
      : this.player.blocking
        ? baseOnlineSpeed * ONLINE_BLOCK_SPEED_MULTIPLIER
        : baseOnlineSpeed;

    if (this.player.swingTimer <= 0 && Math.hypot(activeMoveX, activeMoveY) > 0.05) {
      this.player.facingX = activeMoveX;
      this.player.facingY = activeMoveY;
    }

    const sendDash = this.pendingOnlineDash;
    this.pendingOnlineDash = false;
    const dashJustEnded = dashStep.isDashing && this.dashState.activeTimer <= 0;

    const packets = this.onlineMoveAccum.stepFrame({
      frameDt: dt,
      moveX: activeMoveX,
      moveY: activeMoveY,
      speed: stepSpeed,
      facingX: this.player.facingX,
      facingY: this.player.facingY,
      dashStart: sendDash,
      forceFlushAfterStep: dashJustEnded,
    });
    for (let i = 0; i < packets.length; i++) {
      if (!this.commitOnlineMovePacket(packets[i])) {
        break;
      }
    }

    // Immediate 60-144Hz visual projection (0ms start/stop lag) + fast minor error decay
    const decay = Math.exp(-28 * dt);
    this.onlineVisualErrorX *= decay;
    this.onlineVisualErrorY *= decay;
    if (Math.abs(this.onlineVisualErrorX) < 0.0005) this.onlineVisualErrorX = 0;
    if (Math.abs(this.onlineVisualErrorY) < 0.0005) this.onlineVisualErrorY = 0;

    const preview = this.onlineMoveAccum.previewPosition(
      this.onlineLogicX,
      this.onlineLogicY,
      (tx, ty) => this.getLoadedTileFast(tx, ty),
      () => true,
    );
    const clampedVis = clampWalkableVisualOffset(
      preview.x,
      preview.y,
      this.onlineVisualErrorX,
      this.onlineVisualErrorY,
      (tx, ty) => this.getLoadedTileFast(tx, ty),
      ONLINE_PLAYER_RADIUS,
      () => true,
    );
    if (clampedVis.clampedX) this.onlineVisualErrorX = clampedVis.x - preview.x;
    if (clampedVis.clampedY) this.onlineVisualErrorY = clampedVis.y - preview.y;
    this.player.x = clampedVis.x;
    this.player.y = clampedVis.y;

    const safeDt = Math.max(0.001, dt);
    let instVx = (this.player.x - prevRenderX) / safeDt;
    let instVy = (this.player.y - prevRenderY) / safeDt;
    const instSpeed = Math.hypot(instVx, instVy);
    if (instSpeed > 25) {
      instVx = 0;
      instVy = 0;
    }
    this.onlineVisualVx = dampScalar(this.onlineVisualVx, instVx, 18, dt);
    this.onlineVisualVy = dampScalar(this.onlineVisualVy, instVy, 18, dt);
    if (Math.hypot(this.onlineVisualVx, this.onlineVisualVy) < 0.02) {
      this.onlineVisualVx = 0;
      this.onlineVisualVy = 0;
    }
    this.player.vx = this.onlineVisualVx;
    this.player.vy = this.onlineVisualVy;
  }

  private stepSimulation(dt: number): void {
    this.simTimeSec += dt;
    this.playTimeSec += dt;

    // Tick active cooked food buff timer
    if (this.player.activeFoodBuff) {
      this.player.activeFoodBuff.remainingSec -= dt;
      if (this.player.activeFoodBuff.remainingSec <= 0) {
        this.player.activeFoodBuff = null;
        const nextStats = this.getPlayerStats();
        this.player.maxHp = nextStats.maxHp;
        this.player.hp = Math.min(this.player.hp, nextStats.maxHp);
        this.emitHud(true);
      }
    }

    // Combined HP regeneration (Well-Fed passive + Vitality talent + Food Buff + Titan Soul regen)
    const stats = this.getPlayerStats();
    const wellFedPassive = this.player.hunger >= stats.wellFedThreshold ? 0.35 : 0;
    const totalRegen = stats.hpRegenPerSec + wellFedPassive;
    if (totalRegen > 0 && this.player.hp < this.player.maxHp) {
      this.regenCarry += totalRegen * dt;
      if (this.regenCarry >= 1) {
        const whole = Math.floor(this.regenCarry);
        this.regenCarry -= whole;
        this.player.hp = Math.min(this.player.maxHp, this.player.hp + whole);
      }
    }

    // Armor-ignoring lava hazard check (bridged lava is safe; unified with online damage & interval)
    const standingCell = this.getLoadedTileFast(Math.floor(this.player.x), Math.floor(this.player.y));
    if (isLavaHazardCell(standingCell)) {
      this.envDamageAccum += dt;
      if (this.envDamageAccum >= LAVA_DAMAGE_INTERVAL_SEC) {
        this.envDamageAccum = 0;
        this.combat.applyDamageToPlayer(LAVA_DAMAGE_PER_TICK, true, false);
      }
    } else {
      this.envDamageAccum = 0;
    }

    // 2. Wall & facility overlay 5.0-second self-regeneration
    const healed = tickWallRegeneration(this.wallDamage, this.simTimeSec);
    for (const pos of healed) {
      const cell = this.getLoadedTileFast(pos.tx, pos.ty);
      if (cell !== 0 && (getWallId(cell) !== WallId.None || getOverlayId(cell) !== OverlayId.None)) {
        this.setTile(pos.tx, pos.ty, setCellDamageStage(cell, 0));
      }
    }

    // 3. Mob Spawn Grid (loaded-chunk-safe 56-tile radius, 1200s cycle) & Boss check
    this.combat.evaluateSpawnsIfDue();

    // 4. Step Enemies & Projectiles
    this.combat.stepEnemies(dt);
    this.combat.stepProjectiles(dt);

    // 4.5 Step Phase 4 Electrical Automation, Drills, Conveyors, Auto-Furnaces & Robot Arms
    this.automation.tick(dt, this.getAutomationTickContext());

    // 4.6 Step Phase 5 Cattle Ranching & Active Bombs
    this.combat.stepActiveBombs(dt);
    if (this.cattleData.cattle.length > 0) {
      const ranchRes = stepCattleSimulation(this.cattleData, dt, {
        consumeGroundFood: (cx, cy, acceptedIds, radius) => {
          for (let i = this.droppedItems.length - 1; i >= 0; i--) {
            const drop = this.droppedItems[i];
            if (!acceptedIds.includes(drop.itemId)) continue;
            if (Math.hypot(drop.x - cx, drop.y - cy) <= radius) {
              const id = drop.itemId;
              drop.count -= 1;
              if (drop.count <= 0) this.droppedItems.splice(i, 1);
              return id;
            }
          }
          return null;
        },
        isWalkable: (tx, ty) => {
          const cell = this.getLoadedTileFast(tx, ty);
          return cell !== 0 && isTileWalkable(cell) && !this.automation.isDoorBlocking(tx, ty);
        },
      });
      for (const prod of ranchRes.produced) {
        this.pushLocalDrop({
          id: this.nextDropId++,
          itemId: prod.itemId,
          count: prod.count,
          x: prod.x,
          y: prod.y,
          vx: (Math.random() - 0.5) * 1.2,
          vy: (Math.random() - 0.5) * 1.2,
          age: 0.25,
        });
      }
      for (const sapKey of ranchRes.consumedSapKeys) {
        const [sx, sy] = sapKey.split(',').map(Number);
        const cell = this.getTile(sx, sy);
        if (getOverlayId(cell) === OverlayId.HardenedSap) {
          const flags = (cell >>> 28) & 0x0f;
          this.setTile(sx, sy, packCell(getGroundId(cell), WallId.None, OverlayId.None, 0, flags));
        }
      }
      if (ranchRes.bornBabies.length > 0) {
        this.showToast(`牧場で新しい子家畜が誕生しました!`);
      } else if (ranchRes.grownIds.length > 0) {
        this.showToast(`子家畜が成体へ成長しました!`);
      }
    }

    // Refresh lighting O(1) via AutomationSystem lightingDirtyVersion counter
    if (this.automation.lightingDirtyVersion !== this.lastAutomationLightingVersion) {
      this.lastAutomationLightingVersion = this.automation.lightingDirtyVersion;
      this.renderer.lighting.markDirty();
    }

    // 5. Dropped item physics & magnetic pickup (avoid pulling items actively riding conveyors)
    for (let i = this.droppedItems.length - 1; i >= 0; i--) {
      const item = this.droppedItems[i];
      item.age += dt;
      item.x += item.vx * dt;
      item.y += item.vy * dt;
      item.vx *= 0.84;
      item.vy *= 0.84;

      const onBelt = this.automation.getDevice(Math.floor(item.x), Math.floor(item.y))?.kind === 'conveyor';
      const dx = this.player.x - item.x;
      const dy = this.player.y - item.y;
      const dist = Math.hypot(dx, dy);
      if (!onBelt && item.age > 0.18 && dist < 2.3) {
        const pull = (1 - dist / 2.3) * 9.5;
        item.x += (dx / Math.max(0.05, dist)) * pull * dt;
        item.y += (dy / Math.max(0.05, dist)) * pull * dt;
      }
      const pickupRadius = onBelt ? 0.35 : 0.6;
      if (item.age > 0.15 && dist < pickupRadius) {
        let remaining = item.count;
        const hasMetadata = Boolean(
          item.cookedData ||
            item.durability !== undefined ||
            item.maxDurability !== undefined ||
            item.reinforced,
        );
        if (hasMetadata) {
          const metaSlot: InventorySlot = {
            itemId: item.itemId,
            count: item.count,
            ...(item.durability !== undefined ? { durability: item.durability } : {}),
            ...(item.maxDurability !== undefined ? { maxDurability: item.maxDurability } : {}),
            ...(item.reinforced ? { reinforced: true } : {}),
            ...(item.cookedData
              ? {
                  cookedData: {
                    ...item.cookedData,
                    ingredientIds: [...item.cookedData.ingredientIds] as [string, string],
                    permanentHpSourceIds: [...item.cookedData.permanentHpSourceIds],
                    buffs: { ...item.cookedData.buffs },
                  },
                }
              : {}),
          };
          remaining = transferSlotToSlots(this.player.hotbar, metaSlot);
          if (remaining > 0) {
            metaSlot.count = remaining;
            remaining = transferSlotToSlots(this.player.inventory, metaSlot);
          }
        } else {
          // Route overflow cleanly to pouches, preserving any leftover count on the ground
          remaining = addItemToPlayerRemaining(this.player, item.itemId, item.count);
          if (remaining > 0) {
            remaining = addItemToPouches(this.pouches, item.itemId, remaining);
          }
        }
        if (remaining < item.count) {
          this.markMetaDirty();
          this.audio.playPickup();
          if (remaining <= 0) {
            this.droppedItems.splice(i, 1);
          } else {
            item.count = remaining;
          }
          this.emitHud(true);
        }
      }
    }
    pruneExpiredLocalDrops(this.droppedItems, 0);

    // 6. Periodic auto-save every 20s
    if (this.simTimeSec - this.lastAutoSaveSec >= 20) {
      this.lastAutoSaveSec = this.simTimeSec;
      void this.saveAll(false);
    }
  }

  private createReusableAutomationTickContext(): AutomationTickContext {
    return {
      droppedItems: this.droppedItems,
      chests: this.chests,
      actors: this.automationActorsBuffer,
      spawnDrop: (itemId, count, x, y) => {
        const existing = this.droppedItems.find(
          (d) =>
            d.itemId === itemId &&
            !hasItemMetadata(d) &&
            Math.floor(d.x) === Math.floor(x) &&
            Math.floor(d.y) === Math.floor(y),
        );
        if (existing) {
          existing.count += count;
          return;
        }
        this.pushLocalDrop({
          id: this.nextDropId++,
          itemId,
          count,
          x,
          y,
          vx: 0,
          vy: 0,
          age: 0.25,
        });
      },
      insertIntoChest: (chest, itemId, count) => addItemToSlots(chest.slots, itemId, count),
      extractFromChest: (chest, filterItemId) => extractPlainItemFromChest(chest, filterItemId),
      getWallAt: (tx, ty) => getWallId(this.getTile(tx, ty)),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      breakWallAt: (tx, ty) => {
        const cell = this.getTile(tx, ty);
        const wId = getWallId(cell);
        const wallDef = getWallDef(wId);
        if (!wallDef || wallDef.indestructible || (wId === WallId.GreatBarrier && !this.greatBarrierUnlocked)) {
          return;
        }
        const ovId = getOverlayId(cell);
        const gId = getGroundId(cell);
        const flags = (cell >>> 28) & 0x0f;
        this.setTile(tx, ty, packCell(gId, WallId.None, OverlayId.None, 0, flags));
        if (wallDef.dropItemId) {
          this.pushLocalDrop({
            id: this.nextDropId++,
            itemId: wallDef.dropItemId,
            count: 1,
            x: tx + 0.5,
            y: ty + 0.5,
            vx: 0,
            vy: 0,
            age: 0.25,
          });
        }
        if (ovId !== OverlayId.None) {
          const ovDef = getOverlayDef(ovId);
          if (ovDef?.dropItemId) {
            this.pushLocalDrop({
              id: this.nextDropId++,
              itemId: ovDef.dropItemId,
              count: 1,
              x: tx + 0.5,
              y: ty + 0.5,
              vx: 0,
              vy: 0,
              age: 0.25,
            });
          }
        }
        this.renderer.spawnParticles(tx + 0.5, 0.45, ty + 0.5, wallDef.baseHex, 10, 2.8);
      },
      onBoulderDepleted: (tx, ty) => {
        const cx = worldToChunkCoord(tx);
        const cy = worldToChunkCoord(ty);
        const chunk = this.getChunk(cx, cy);
        if (chunk) {
          const cell = chunk.cells[localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty))];
          const gId = getGroundId(cell);
          const flags = (cell >>> 28) & 0x0f;
          this.setTile(tx, ty, packCell(gId, WallId.None, OverlayId.None, 0, flags));
        } else {
          // Record for deferred cleanup the next time that chunk loads
          this.depletedBoulderTiles.add(tileKey(tx, ty));
        }
        this.showToast('巨大鉱石塊 (1,800) を完全に採掘し尽くしました!');
      },
    };
  }

  private getAutomationTickContext(): AutomationTickContext {
    let count = 0;
    const setActor = (x: number, y: number) => {
      let entry = this.automationActorPool[count];
      if (!entry) {
        entry = { x, y };
        this.automationActorPool[count] = entry;
      } else {
        entry.x = x;
        entry.y = y;
      }
      this.automationActorsBuffer[count] = entry;
      count++;
    };
    setActor(this.player.x, this.player.y);
    for (let i = 0; i < this.combat.enemies.length; i++) {
      const e = this.combat.enemies[i];
      if (e.state !== 'dying') {
        setActor(e.x, e.y);
      }
    }
    this.automationActorsBuffer.length = count;
    this.automationTickContext.droppedItems = this.droppedItems;
    this.automationTickContext.chests = this.chests;
    this.automationTickContext.greatBarrierUnlocked = this.greatBarrierUnlocked;
    return this.automationTickContext;
  }

  private canEntityOccupy(wx: number, wy: number, r: number): boolean {
    const minTx = Math.floor(wx - r);
    const maxTx = Math.floor(wx + r);
    const minTy = Math.floor(wy - r);
    const maxTy = Math.floor(wy + r);
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const cell = this.getTile(tx, ty);
        if (!isTileWalkable(cell) || this.automation.isDoorBlocking(tx, ty)) {
          return false;
        }
      }
    }
    return true;
  }

  public setTouchModeActive(active: boolean): void {
    this.touchModeActive = active;
  }

  public setTouchMove(x: number, y: number): void {
    this.input.setTouchMove(x, y);
  }

  public setTouchPrimary(down: boolean, aimX?: number, aimY?: number): void {
    this.input.setTouchPrimary(down, aimX, aimY);
  }

  public setTouchSecondary(down: boolean, aimX?: number, aimY?: number): void {
    this.input.setTouchSecondary(down, aimX, aimY);
    if (!down) {
      this.touchHoldLastPlace = null;
    }
  }

  public triggerTouchSecondary(): void {
    this.input.triggerTouchSecondary();
  }

  public setTouchBlock(down: boolean): void {
    this.input.setTouchBlock(down);
  }

  public cycleLoadout(): void {
    this.switchLoadout((this.player.activeLoadoutIndex + 1) % 3);
  }

  private findNearestInteractableTile(): {
    tx: number;
    ty: number;
    kind: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough';
  } | null {
    const ptx = Math.floor(this.player.x);
    const pty = Math.floor(this.player.y);
    const qx = Math.floor(this.player.x * 4);
    const qy = Math.floor(this.player.y * 4);
    const cacheKey = `${qx},${qy},${this.worldTileMutationVersion}`;
    if (cacheKey === this.cachedInteractableKey) {
      return this.cachedInteractable;
    }
    let best: {
      tx: number;
      ty: number;
      kind: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough';
      dist: number;
    } | null = null;

    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const tx = ptx + dx;
        const ty = pty + dy;
        const dist = Math.hypot(tx + 0.5 - this.player.x, ty + 0.5 - this.player.y);
        if (dist > 2.45) continue;
        const ovId = getOverlayId(this.getTile(tx, ty));
        if (ovId === OverlayId.None) continue;

        let kind: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough' | null = null;
        if (ovId === OverlayId.CorePedestal) kind = 'core';
        else if (ovId === OverlayId.WoodenChest) kind = 'chest';
        else if (ovId === OverlayId.CookingPot) kind = 'cooking';
        else if (ovId === OverlayId.Lever) kind = 'lever';
        else if (ovId === OverlayId.RobotArm) kind = 'arm';
        else if (ovId === OverlayId.FeedingTrough) kind = 'trough';
        else {
          const ovDef = getOverlayDef(ovId);
          if (ovDef?.isStation && ovDef.stationKind) kind = 'station';
        }

        if (kind && (!best || dist < best.dist)) {
          best = { tx, ty, kind, dist };
        }
      }
    }
    const result = best ? { tx: best.tx, ty: best.ty, kind: best.kind } : null;
    this.cachedInteractableKey = cacheKey;
    this.cachedInteractable = result;
    return result;
  }

  private handlePointerAimAndActions(_dt: number): void {
    const edges = this.input.consumeEdges();

    const heldSlot = this.player.hotbar[this.player.selectedHotbarIndex];
    const heldItem = heldSlot ? getItemDef(heldSlot.itemId) : undefined;

    const classifyPlaceKind = (
      item: ReturnType<typeof getItemDef> | undefined,
    ): MobilePlaceKind | null => {
      if (!item) return null;
      if (item.category === 'bomb') return 'bomb';
      if (item.category === 'bridge') return 'bridge';
      if (item.category === 'block') return 'block';
      if (item.category === 'light') return 'light';
      if (item.category === 'station' || item.category === 'chest') return 'blocking_object';
      if (item.category === 'automation' || item.category === 'ranch') {
        const ovDef = item.placeOverlayId ? getOverlayDef(item.placeOverlayId) : undefined;
        return ovDef?.blocksMovement ? 'blocking_object' : 'walkable_overlay';
      }
      return null;
    };

    const heldPlaceKind = classifyPlaceKind(heldItem);
    const moveVec = this.input.getMoveVector();

    const isPlayerOccupyingTile = (cx: number, cy: number): boolean =>
      Math.floor(this.player.x - PLAYER_RADIUS) <= cx &&
      Math.floor(this.player.x + PLAYER_RADIUS) >= cx &&
      Math.floor(this.player.y - PLAYER_RADIUS) <= cy &&
      Math.floor(this.player.y + PLAYER_RADIUS) >= cy;

    const isTileValidForHeldPlace = (cx: number, cy: number): boolean => {
      if (!heldItem) return false;
      const c = this.getTile(cx, cy);
      const gDef = getGroundDef(getGroundId(c));
      if (heldItem.category === 'bomb') {
        return getWallId(c) === WallId.None && Boolean(gDef.walkable);
      }
      if (getWallId(c) !== WallId.None || getOverlayId(c) !== OverlayId.None) return false;
      if (heldItem.category === 'bridge') {
        return Boolean(gDef.isChasm || gDef.isWater);
      }
      if (heldItem.category === 'block') {
        if (gDef.isChasm || gDef.isWater) return true;
        return Boolean(gDef.walkable) && !isPlayerOccupyingTile(cx, cy);
      }
      if (heldItem.placeOverlayId === OverlayId.FishTrap) {
        return Boolean(gDef.walkable || gDef.isWater);
      }
      const ovDef = heldItem.placeOverlayId ? getOverlayDef(heldItem.placeOverlayId) : undefined;
      if (ovDef?.blocksMovement && isPlayerOccupyingTile(cx, cy)) return false;
      return Boolean(gDef.walkable);
    };

    const isTileChasmOrWater = (cx: number, cy: number): boolean => {
      const gDef = getGroundDef(getGroundId(this.getTile(cx, cy)));
      return Boolean(gDef.isChasm || gDef.isWater);
    };

    const resolveMobilePlace = (mode: 'tap' | 'hold') => {
      if (!heldPlaceKind) {
        return {
          tx: Math.floor(this.player.x + this.player.facingX * 1.15),
          ty: Math.floor(this.player.y + this.player.facingY * 1.15),
          valid: false,
        };
      }
      return resolveMobilePlacementTarget({
        playerX: this.player.x,
        playerY: this.player.y,
        facingX: this.player.facingX,
        facingY: this.player.facingY,
        moveX: moveVec.x,
        moveY: moveVec.y,
        aimActive: this.input.touchSecondaryAimActive,
        aimX: this.input.touchSecondaryAimX,
        aimY: this.input.touchSecondaryAimY,
        mode,
        placeKind: heldPlaceKind,
        isTileValid: isTileValidForHeldPlace,
        isTileChasmOrWater,
        isPlayerOnTile: isPlayerOccupyingTile,
      });
    };

    // 1. Direct canvas short tap (Stardew / Core Keeper Touch style)
    if (edges.worldTouchTap) {
      const tapPt = this.renderer.screenToWorldTile(edges.worldTouchTap.x, edges.worldTouchTap.y);
      const tapDist = Math.hypot(tapPt.tx + 0.5 - this.player.x, tapPt.ty + 0.5 - this.player.y);
      const tapInReach = tapDist <= MINING_CONFIG.baseMiningReachTiles;
      const tapCell = this.getTile(tapPt.tx, tapPt.ty);
      const tapOvId = getOverlayId(tapCell);
      const tapOvDef = getOverlayDef(tapOvId);
      const isTapInteractive =
        tapOvId === OverlayId.CorePedestal ||
        tapOvId === OverlayId.WoodenChest ||
        tapOvId === OverlayId.CookingPot ||
        tapOvId === OverlayId.Lever ||
        tapOvId === OverlayId.RobotArm ||
        tapOvId === OverlayId.FeedingTrough ||
        tapOvId === OverlayId.FishTrap ||
        Boolean(tapOvDef?.isStation && tapOvDef.stationKind);

      if (tapInReach && isTapInteractive) {
        this.performInteractOrPlaceAt(tapPt.tx, tapPt.ty);
        return;
      }

      if (tapInReach && heldPlaceKind && isTileValidForHeldPlace(tapPt.tx, tapPt.ty)) {
        this.performInteractOrPlaceAt(tapPt.tx, tapPt.ty);
        return;
      }

      if (this.actionCooldownSec <= 0) {
        const isTileBlockingSight = (mx: number, my: number): boolean =>
          getWallId(this.getLoadedTileFast(mx, my)) !== WallId.None;
        const tapHasMineable =
          tapInReach &&
          (getWallId(tapCell) !== WallId.None ||
            (tapOvId !== OverlayId.None && tapOvId !== OverlayId.CorePedestal));
        const isHoldingWeapon = heldItem?.category === 'weapon';
        const isHoldingBomb = heldItem?.category === 'bomb';
        const isHoldingMiningTool =
          heldItem?.category === 'tool' &&
          typeof heldItem.miningDamage === 'number' &&
          !(heldSlot?.durability !== undefined && heldSlot.durability <= 0);
        const shouldAttackOnTap = shouldInterceptMiningForEnemy({
          playerX: this.player.x,
          playerY: this.player.y,
          aimX: tapPt.wx,
          aimY: tapPt.wz,
          isHoldingWeapon,
          isHoldingBomb,
          isHoldingMiningTool,
          hasMineableTargetInReach: tapHasMineable,
          targetTileX: tapPt.tx,
          targetTileY: tapPt.ty,
          enemies: this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
          isTileBlockingSight,
        });
        if (this.playMode === 'online') {
          if (!this.onlineSelfDead) {
            if (shouldAttackOnTap) {
              this.netClient.send({
                type: 'attack',
                aimX: tapPt.wx,
                aimY: tapPt.wz,
                itemId: heldItem?.id,
              });
              this.actionCooldownSec = Math.max(
                0.18,
                (heldItem?.attackCooldownMs ?? 340) / 1000,
              );
              this.player.swingDuration = 0.22;
              this.player.swingTimer = 0.22;
            } else if (tapInReach) {
              this.performMiningAt(tapPt.tx, tapPt.ty);
            }
          }
        } else {
          const attacked = shouldAttackOnTap
            ? this.combat.tryPerformCombatAttack(tapPt.wx, tapPt.wz)
            : false;
          if (!attacked && tapInReach) {
            this.performMiningAt(tapPt.tx, tapPt.ty);
          }
        }
      }
      return;
    }

    // 2. Resolve active aim point: Direct canvas touch-hold -> Touch Smart Auto-Aim (facing or aim-stick) -> Mouse -> Smart Auto-Aim
    let wx: number;
    let wz: number;
    let tx: number;
    let ty: number;

    const isMineableTarget = (mx: number, my: number): boolean => {
      const wId = getWallId(this.getTile(mx, my));
      if (wId === WallId.None) return false;
      if (wId === WallId.Obsidian) return false;
      if (wId === WallId.GreatBarrier && !this.greatBarrierUnlocked) return false;
      return true;
    };

    const resolveSmartAim = (fx: number, fy: number) => {
      const isWeapon = heldItem?.category === 'weapon';
      return selectSmartMobileTarget({
        playerX: this.player.x,
        playerY: this.player.y,
        facingX: fx,
        facingY: fy,
        aimRange: heldItem?.isRanged ? 10.5 : (heldItem?.attackRange ?? 2.4),
        miningReach: MINING_CONFIG.baseMiningReachTiles,
        preferCombat: isWeapon,
        enemies: this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
        isMineableWallAt: isMineableTarget,
      });
    };

    if (this.input.touchAimActive) {
      this.player.facingX = this.input.touchAimX;
      this.player.facingY = this.input.touchAimY;
      const smart = resolveSmartAim(this.input.touchAimX, this.input.touchAimY);
      wx = smart.wx;
      wz = smart.wz;
      tx = smart.tx;
      ty = smart.ty;
    } else if (this.input.worldTouchHolding && this.input.worldTouchActive) {
      const holdPt = this.renderer.screenToWorldTile(this.input.worldTouchX, this.input.worldTouchY);
      wx = holdPt.wx;
      wz = holdPt.wz;
      tx = holdPt.tx;
      ty = holdPt.ty;
    } else if (!this.touchModeActive && this.input.pointerInside) {
      const worldPt = this.renderer.screenToWorldTile(this.input.pointerX, this.input.pointerY);
      const ptrDist = Math.hypot(worldPt.tx + 0.5 - this.player.x, worldPt.ty + 0.5 - this.player.y);
      const ptrInReach = ptrDist <= MINING_CONFIG.baseMiningReachTiles;
      const ptrCell = this.getTile(worldPt.tx, worldPt.ty);
      const ptrOv = getOverlayId(ptrCell);
      const isHoldingPlaceable =
        heldItem &&
        (heldItem.category === 'block' ||
          heldItem.category === 'light' ||
          heldItem.category === 'bridge' ||
          heldItem.category === 'station' ||
          heldItem.category === 'chest' ||
          heldItem.category === 'automation' ||
          heldItem.category === 'ranch' ||
          heldItem.category === 'bomb' ||
          heldItem.category === 'seed');
      const isHoldingWeapon = heldItem?.category === 'weapon';
      const ptrOvDef = getOverlayDef(ptrOv);
      const pointerTargetsExplicitBlock = ptrInReach && isMineableTarget(worldPt.tx, worldPt.ty);
      const pointerTargetsInteractable =
        ptrInReach &&
        (ptrOv === OverlayId.CorePedestal ||
          ptrOv === OverlayId.WoodenChest ||
          ptrOv === OverlayId.CookingPot ||
          ptrOv === OverlayId.Lever ||
          ptrOv === OverlayId.RobotArm ||
          ptrOv === OverlayId.FeedingTrough ||
          ptrOv === OverlayId.FishTrap ||
          ptrOv === OverlayId.HardenedSap ||
          Boolean(ptrOvDef?.isStation && ptrOvDef.stationKind));

      if (!isHoldingPlaceable && !isHoldingWeapon && !pointerTargetsExplicitBlock && !pointerTargetsInteractable) {
        const ptrVecX = worldPt.wx - this.player.x;
        const ptrVecY = worldPt.wz - this.player.y;
        const ptrVecLen = Math.hypot(ptrVecX, ptrVecY);
        const moveLen = Math.hypot(moveVec.x, moveVec.y);
        // Prefer the player's active pointer direction (or movement direction if pointer sits on the player)
        // so pushing straight through a tunnel never snaps sideways onto adjacent tunnel walls.
        const intentX =
          ptrVecLen > 0.35 ? ptrVecX : moveLen > 0.1 ? moveVec.x : this.player.facingX;
        const intentY =
          ptrVecLen > 0.35 ? ptrVecY : moveLen > 0.1 ? moveVec.y : this.player.facingY;
        const dirWall = resolveDirectionalMiningWall({
          playerX: this.player.x,
          playerY: this.player.y,
          dirX: intentX,
          dirY: intentY,
          miningReach: MINING_CONFIG.baseMiningReachTiles,
          isMineableWallAt: isMineableTarget,
        });
        if (dirWall) {
          wx = dirWall.wx;
          wz = dirWall.wz;
          tx = dirWall.tx;
          ty = dirWall.ty;
        } else {
          wx = worldPt.wx;
          wz = worldPt.wz;
          tx = worldPt.tx;
          ty = worldPt.ty;
        }
      } else {
        wx = worldPt.wx;
        wz = worldPt.wz;
        tx = worldPt.tx;
        ty = worldPt.ty;
      }
    } else if (
      this.touchModeActive &&
      heldPlaceKind &&
      !this.input.touchPrimaryDown &&
      !edges.touchPrimary
    ) {
      // On mobile while holding a placeable item (and not actively mining),
      // show the live placement preview cursor on the exact tile where it will be placed!
      const preview = resolveMobilePlace(this.input.touchSecondaryDown ? 'hold' : 'tap');
      tx = preview.tx;
      ty = preview.ty;
      wx = tx + 0.5;
      wz = ty + 0.5;
    } else {
      const smart = resolveSmartAim(this.player.facingX, this.player.facingY);
      wx = smart.wx;
      wz = smart.wz;
      tx = smart.tx;
      ty = smart.ty;
    }

    this.hoveredTile = { x: tx, y: ty };
    const dist = Math.hypot(tx + 0.5 - this.player.x, ty + 0.5 - this.player.y);
    const inReach = dist <= MINING_CONFIG.baseMiningReachTiles;
    const cell = this.getTile(tx, ty);
    const hasWall = getWallId(cell) !== WallId.None;

    this.renderer.updateHoverCursor(tx, ty, inReach, hasWall);

    // 2.5 Direct canvas drag-to-place while holding a placeable item over valid empty/water/chasm tiles
    let worldTouchConsumedByPlacement = false;
    if (
      this.input.worldTouchHolding &&
      this.input.worldTouchActive &&
      heldPlaceKind &&
      heldItem &&
      inReach &&
      isTileValidForHeldPlace(tx, ty)
    ) {
      worldTouchConsumedByPlacement = true;
      if (
        shouldAutoPlaceDuringHold({
          placeKind: heldPlaceKind,
          targetTx: tx,
          targetTy: ty,
          itemId: heldItem.id,
          nowSec: this.simTimeSec,
          lastPlaced: this.touchHoldLastPlace,
        })
      ) {
        const placed = this.performInteractOrPlaceAt(tx, ty, {
          silentFail: true,
          placeOnly: true,
        });
        if (placed) {
          this.touchHoldLastPlace = { tx, ty, timeSec: this.simTimeSec, itemId: heldItem.id };
        }
      }
    }

    // Reset continuous hold memory when neither secondary button nor canvas drag is held
    if (!this.input.touchSecondaryDown && !this.input.worldTouchHolding) {
      this.touchHoldLastPlace = null;
    }
    if (!this.input.leftDown && !this.input.rightDown) {
      this.desktopHoldLastPlace = null;
    }

    // 3. Primary action: Left-click / hold, Touch Primary button, or Direct canvas hold (when not placing)
    const nowGuardMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const postModalClickGuarded = nowGuardMs < this.postModalClickGuardUntilMs;
    const effectiveLeftDown = !postModalClickGuarded && this.input.leftDown;
    const effectiveLeftEdge = !postModalClickGuarded && edges.left;
    const wantsPrimary =
      effectiveLeftDown ||
      effectiveLeftEdge ||
      this.input.touchPrimaryDown ||
      edges.touchPrimary ||
      (this.input.worldTouchHolding && !worldTouchConsumedByPlacement);

    const canDesktopLeftPlace =
      !this.touchModeActive &&
      Boolean(heldPlaceKind && heldPlaceKind !== 'bomb' && heldItem) &&
      inReach &&
      !hasWall &&
      isTileValidForHeldPlace(tx, ty) &&
      (effectiveLeftEdge || (effectiveLeftDown && this.desktopHoldLastPlace !== null));

    const isDesktopLeftPlaceHold =
      !this.touchModeActive &&
      effectiveLeftDown &&
      this.desktopHoldLastPlace !== null &&
      !this.input.rightDown;
    let primaryHandledByPlacement = isDesktopLeftPlaceHold;
    if (canDesktopLeftPlace && heldPlaceKind && heldItem) {
      const nearEnemy = (this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies).some(
        (e) =>
          e.state !== 'dying' &&
          (Math.hypot(e.x - wx, e.y - wz) <= e.radius + 1.2 ||
            Math.hypot(e.x - this.player.x, e.y - this.player.y) <= e.radius + 1.6),
      );
      if (!nearEnemy) {
        primaryHandledByPlacement = true;
        if (
          edges.left ||
          shouldAutoPlaceDuringHold({
            placeKind: heldPlaceKind,
            targetTx: tx,
            targetTy: ty,
            itemId: heldItem.id,
            nowSec: this.simTimeSec,
            lastPlaced: this.desktopHoldLastPlace,
          })
        ) {
          const placed = this.performInteractOrPlaceAt(tx, ty, {
            silentFail: !edges.left,
            placeOnly: true,
          });
          if (placed) {
            this.desktopHoldLastPlace = {
              tx,
              ty,
              timeSec: this.simTimeSec,
              itemId: heldItem.id,
            };
          }
        }
      }
    }

    const cellOvId = getOverlayId(cell);
    const hasMineableInReach =
      inReach && (hasWall || (cellOvId !== OverlayId.None && cellOvId !== OverlayId.CorePedestal));

    if (wantsPrimary && !primaryHandledByPlacement && hasMineableInReach) {
      const aimDx = tx + 0.5 - this.player.x;
      const aimDy = ty + 0.5 - this.player.y;
      const aimLen = Math.hypot(aimDx, aimDy);
      if (aimLen > 0.05) {
        this.player.facingX = aimDx / aimLen;
        this.player.facingY = aimDy / aimLen;
      }
    }

    if (wantsPrimary && !primaryHandledByPlacement && this.actionCooldownSec <= 0) {
      const isTileBlockingSight = (mx: number, my: number): boolean =>
        getWallId(this.getLoadedTileFast(mx, my)) !== WallId.None;
      const isHoldingWeapon = heldItem?.category === 'weapon';
      const isHoldingBomb = heldItem?.category === 'bomb';
      const isHoldingMiningTool =
        heldItem?.category === 'tool' &&
        typeof heldItem.miningDamage === 'number' &&
        !(heldSlot?.durability !== undefined && heldSlot.durability <= 0);
      const shouldAttack = shouldInterceptMiningForEnemy({
        playerX: this.player.x,
        playerY: this.player.y,
        aimX: wx,
        aimY: wz,
        isHoldingWeapon,
        isHoldingBomb,
        isHoldingMiningTool,
        hasMineableTargetInReach: hasMineableInReach,
        targetTileX: tx,
        targetTileY: ty,
        enemies: this.playMode === 'online' ? this.onlineEnemies : this.combat.enemies,
        isTileBlockingSight,
      });

      if (this.playMode === 'online') {
        if (!this.onlineSelfDead) {
          if (isHoldingBomb) {
            this.showToast('オンラインモードでは爆弾は現在利用できません');
            this.actionCooldownSec = 0.4;
          } else if (shouldAttack) {
            this.netClient.send({
              type: 'attack',
              aimX: wx,
              aimY: wz,
              itemId: heldItem?.id,
            });
            this.actionCooldownSec = Math.max(
              0.18,
              (heldItem?.attackCooldownMs ?? 340) / 1000,
            );
            this.player.swingDuration = 0.22;
            this.player.swingTimer = 0.22;
          } else if (inReach) {
            this.performMiningAt(tx, ty);
          }
        }
      } else {
        const attacked = shouldAttack ? this.combat.tryPerformCombatAttack(wx, wz) : false;
        if (!attacked && inReach) {
          this.performMiningAt(tx, ty);
        }
      }
    }

    // 4. Secondary action: Mobile Secondary Tap/Hold-to-Place, Desktop Right-click/drag, or E key
    if (edges.touchSecondary) {
      if (heldPlaceKind && heldItem) {
        const target = resolveMobilePlace('tap');
        const placed = this.performInteractOrPlaceAt(target.tx, target.ty);
        if (placed) {
          this.touchHoldLastPlace = {
            tx: target.tx,
            ty: target.ty,
            timeSec: this.simTimeSec,
            itemId: heldItem.id,
          };
        }
      } else {
        const nearby = this.findNearestInteractableTile();
        if (nearby) {
          this.performInteractOrPlaceAt(nearby.tx, nearby.ty);
        } else {
          const placeTx = Math.floor(this.player.x + this.player.facingX * 1.15);
          const placeTy = Math.floor(this.player.y + this.player.facingY * 1.15);
          this.performInteractOrPlaceAt(placeTx, placeTy);
        }
      }
    } else if (this.input.touchSecondaryDown && heldPlaceKind && heldItem) {
      // Continuous smooth placement while holding the mobile "設置" button (even while sprinting!)
      const target = resolveMobilePlace('hold');
      if (
        target.valid &&
        shouldAutoPlaceDuringHold({
          placeKind: heldPlaceKind,
          targetTx: target.tx,
          targetTy: target.ty,
          itemId: heldItem.id,
          nowSec: this.simTimeSec,
          lastPlaced: this.touchHoldLastPlace,
        })
      ) {
        const placed = this.performInteractOrPlaceAt(target.tx, target.ty, {
          silentFail: true,
          placeOnly: true,
        });
        if (placed) {
          this.touchHoldLastPlace = {
            tx: target.tx,
            ty: target.ty,
            timeSec: this.simTimeSec,
            itemId: heldItem.id,
          };
        }
      }
    } else if (edges.keyE) {
      const ovAtCursor = getOverlayId(cell);
      const ovAtCursorDef = getOverlayDef(ovAtCursor);
      const cursorIsInteractable =
        inReach &&
        (ovAtCursor === OverlayId.CorePedestal ||
          ovAtCursor === OverlayId.WoodenChest ||
          ovAtCursor === OverlayId.CookingPot ||
          ovAtCursor === OverlayId.Lever ||
          ovAtCursor === OverlayId.KineticDynamo ||
          ovAtCursor === OverlayId.RobotArm ||
          ovAtCursor === OverlayId.FeedingTrough ||
          ovAtCursor === OverlayId.FishTrap ||
          Boolean(ovAtCursorDef?.isStation && ovAtCursorDef.stationKind));
      if (cursorIsInteractable || (inReach && heldPlaceKind && isTileValidForHeldPlace(tx, ty))) {
        const placed = this.performInteractOrPlaceAt(tx, ty);
        if (placed && heldItem) {
          this.desktopHoldLastPlace = { tx, ty, timeSec: this.simTimeSec, itemId: heldItem.id };
        }
      } else if (heldPlaceKind && heldItem) {
        const target = resolveMobilePlace('tap');
        const placed = this.performInteractOrPlaceAt(target.tx, target.ty);
        if (placed) {
          this.desktopHoldLastPlace = {
            tx: target.tx,
            ty: target.ty,
            timeSec: this.simTimeSec,
            itemId: heldItem.id,
          };
        }
      } else {
        const nearby = this.findNearestInteractableTile();
        if (nearby) {
          this.performInteractOrPlaceAt(nearby.tx, nearby.ty);
        } else if (inReach) {
          this.performInteractOrPlaceAt(tx, ty);
        }
      }
    } else if (edges.right && inReach) {
      const placed = this.performInteractOrPlaceAt(tx, ty);
      if (placed && heldItem) {
        this.desktopHoldLastPlace = { tx, ty, timeSec: this.simTimeSec, itemId: heldItem.id };
      }
    } else if (this.input.rightDown && !this.touchModeActive && heldPlaceKind && heldItem && inReach && isTileValidForHeldPlace(tx, ty)) {
      if (
        shouldAutoPlaceDuringHold({
          placeKind: heldPlaceKind,
          targetTx: tx,
          targetTy: ty,
          itemId: heldItem.id,
          nowSec: this.simTimeSec,
          lastPlaced: this.desktopHoldLastPlace,
        })
      ) {
        const placed = this.performInteractOrPlaceAt(tx, ty, {
          silentFail: true,
          placeOnly: true,
        });
        if (placed) {
          this.desktopHoldLastPlace = { tx, ty, timeSec: this.simTimeSec, itemId: heldItem.id };
        }
      }
    } else if (edges.right) {
      const selSlot = this.player.hotbar[this.player.selectedHotbarIndex];
      const selDef = selSlot ? getItemDef(selSlot.itemId) : undefined;
      if (
        selSlot &&
        selDef &&
        (selSlot.cookedData ||
          selDef.permanentMaxHpOnce ||
          (selDef.hpRestore && this.player.hp < this.player.maxHp) ||
          (selDef.hungerRestore && this.player.hunger < this.player.maxHunger))
      ) {
        this.consumeItemSlot({ container: 'hotbar', index: this.player.selectedHotbarIndex }, selDef);
      } else if (heldPlaceKind) {
        this.showToast('届きません（もう少し近づいてください）');
      }
    }
  }

  private handleOverlayDestroyed(tx: number, ty: number, prevOvId: OverlayId): void {
    if (prevOvId === OverlayId.None) return;
    const skillBonuses = computeSkillBonuses(this.player.skills);

    // Remove Phase 4 automation device, auto-furnace, or Phase 5 ranch furniture — spilling stored items safely
    if (overlayToDeviceKind(prevOvId)) {
      const dev = this.automation.getDevice(tx, ty);
      if (dev?.kind === 'fish_trap' && dev.trapStorage) {
        let totalFishQty = 0;
        for (const [storedItemId, qty] of Object.entries(dev.trapStorage)) {
          if (qty > 0) {
            totalFishQty += qty;
            this.pushLocalDrop({
              id: this.nextDropId++,
              itemId: storedItemId,
              count: qty,
              x: tx + 0.5,
              y: ty + 0.5,
              vx: (Math.random() - 0.5) * 1.8,
              vy: (Math.random() - 0.5) * 1.8,
              age: 0,
            });
          }
        }
        if (totalFishQty > 0) {
          this.grantSkillXp('fishing', totalFishQty * 3);
          const rareFish = rollRareFishBonus(skillBonuses.rareFishChance);
          if (rareFish) {
            this.pushLocalDrop({
              id: this.nextDropId++,
              itemId: rareFish.itemId,
              count: rareFish.count,
              x: tx + 0.5,
              y: ty + 0.5,
              vx: (Math.random() - 0.5) * 1.8,
              vy: (Math.random() - 0.5) * 1.8,
              age: 0,
            });
          }
        }
      }
      this.automation.removeDevice(tx, ty);
    } else if (prevOvId === OverlayId.Furnace) {
      const furnace = this.automation.furnaces.get(tileKey(tx, ty));
      if (furnace) {
        if (furnace.inputOreId && furnace.inputCount > 0) {
          this.pushLocalDrop({
            id: this.nextDropId++,
            itemId: furnace.inputOreId,
            count: furnace.inputCount,
            x: tx + 0.5,
            y: ty + 0.5,
            vx: (Math.random() - 0.5) * 1.8,
            vy: (Math.random() - 0.5) * 1.8,
            age: 0,
          });
        }
        if (furnace.outputIngotId && furnace.outputCount > 0) {
          this.pushLocalDrop({
            id: this.nextDropId++,
            itemId: furnace.outputIngotId,
            count: furnace.outputCount,
            x: tx + 0.5,
            y: ty + 0.5,
            vx: (Math.random() - 0.5) * 1.8,
            vy: (Math.random() - 0.5) * 1.8,
            age: 0,
          });
        }
      }
      this.automation.unregisterFurnace(tx, ty);
    } else if (prevOvId === OverlayId.FeedingTrough) {
      const brokenTrough = this.cattleData.troughs.find((t) => t.tx === tx && t.ty === ty);
      if (brokenTrough && brokenTrough.feedItemId && brokenTrough.count > 0) {
        this.pushLocalDrop({
          id: this.nextDropId++,
          itemId: brokenTrough.feedItemId,
          count: brokenTrough.count,
          x: tx + 0.5,
          y: ty + 0.5,
          vx: (Math.random() - 0.5) * 1.8,
          vy: (Math.random() - 0.5) * 1.8,
          age: 0,
        });
      }
      this.cattleData.troughs = this.cattleData.troughs.filter((t) => !(t.tx === tx && t.ty === ty));
    } else if (prevOvId === OverlayId.HardenedSap) {
      this.cattleData.saps = this.cattleData.saps.filter((s) => !(s.tx === tx && s.ty === ty));
    }

    // If breaking a placed Wooden Chest, spill its stored contents with full metadata intact!
    if (prevOvId === OverlayId.WoodenChest) {
      const chestId = `chest_${tx}_${ty}`;
      const chest = this.chests.get(chestId);
      if (chest) {
        for (const cSlot of chest.slots) {
          if (cSlot) {
            this.pushLocalDrop({
              id: this.nextDropId++,
              itemId: cSlot.itemId,
              count: cSlot.count,
              x: tx + 0.5,
              y: ty + 0.5,
              vx: (Math.random() - 0.5) * 2.0,
              vy: (Math.random() - 0.5) * 2.0,
              age: 0,
              ...(cSlot.durability !== undefined ? { durability: cSlot.durability } : {}),
              ...(cSlot.maxDurability !== undefined ? { maxDurability: cSlot.maxDurability } : {}),
              ...(cSlot.reinforced ? { reinforced: true } : {}),
              ...(cSlot.cookedData
                ? {
                    cookedData: {
                      ...cSlot.cookedData,
                      ingredientIds: [...cSlot.cookedData.ingredientIds] as [string, string],
                      permanentHpSourceIds: [...cSlot.cookedData.permanentHpSourceIds],
                      buffs: { ...cSlot.cookedData.buffs },
                    },
                  }
                : {}),
            });
          }
        }
        if (this.openChestId === chestId) this.openChestId = null;
        this.chests.delete(chestId);
      }
    }
  }

  private performMiningAt(tx: number, ty: number): void {
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    const item = slot ? getItemDef(slot.itemId) : undefined;
    const isTool = item?.category === 'tool' && typeof item.miningDamage === 'number';
    const isBroken = slot?.durability !== undefined && slot.durability <= 0;
    const isBareHand = !isTool || isBroken;

    const dx = tx + 0.5 - this.player.x;
    const dy = ty + 0.5 - this.player.y;
    const len = Math.hypot(dx, dy);
    if (len > 0.05) {
      this.player.facingX = dx / len;
      this.player.facingY = dy / len;
    }

    const bareHandCooldownMs =
      this.playMode === 'online' ? ONLINE_DEFAULT_MINE_COOLDOWN_MS : 280;
    const cooldownSec =
      (!isBareHand && item?.attackCooldownMs ? item.attackCooldownMs : bareHandCooldownMs) / 1000;
    this.actionCooldownSec = cooldownSec;
    this.player.swingDuration = cooldownSec * 0.85;
    this.player.swingTimer = this.player.swingDuration;

    const stats = this.getPlayerStats();
    const reinforceMult = slot?.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1;
    const miningDmg = computeMiningDamage({
      toolDamage: Math.round((item?.miningDamage ?? 0) * reinforceMult),
      flatBonus: stats.miningFlatBonus,
      miningLevel: this.player.miningLevel,
      percentBonuses: [stats.miningPercentBonus],
      isBareHand,
    });

    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') return;
      const loadedCell = this.getLoadedTileFast(tx, ty);
      const loadedWall = getWallId(loadedCell);
      const loadedOv = getOverlayId(loadedCell);
      if (loadedWall === WallId.None && (loadedOv === OverlayId.None || loadedOv === OverlayId.CorePedestal)) {
        return;
      }
      if (
        isBridgeBlockedByPlayers(
          loadedCell,
          tx,
          ty,
          [
            { x: this.player.x, y: this.player.y, hp: this.player.hp },
            ...this.remotePlayers.map((p) => ({ x: p.x, y: p.y })),
          ],
          ONLINE_PLAYER_RADIUS,
        )
      ) {
        this.showToast('プレイヤーが乗っている橋は破壊できません');
        return;
      }
      const nowMs = performance.now();
      pruneExpiredMineTools(this.pendingOnlineMineTools, nowMs);
      const actionSeq = this.nextOnlineMineActionSeq++;
      if (!isBareHand && slot) {
        if (this.pendingOnlineMineTools.length >= 16) {
          this.pendingOnlineMineTools.shift();
        }
        this.pendingOnlineMineTools.push({
          actionSeq,
          tx,
          ty,
          itemId: slot.itemId,
          hotbarIndex: this.player.selectedHotbarIndex,
          sentAtMs: nowMs,
        });
      }
      this.netClient.send({
        type: 'mine',
        tx,
        ty,
        power: miningDmg,
        bareHand: isBareHand,
        actionSeq,
      });
      return;
    }

    const cell = this.getTile(tx, ty);
    const wallDef = getWallDef(getWallId(cell));
    const prevOvId = getOverlayId(cell);

    if (isBridgeBlockedByPlayers(cell, tx, ty, [this.player], ONLINE_PLAYER_RADIUS)) {
      this.showToast('乗っている橋は破壊できません');
      return;
    }

    // Kinetic Dynamo strike emits 1.0s pulse instead of breaking immediately when hit with weapon
    if (prevOvId === OverlayId.KineticDynamo && item?.category === 'weapon') {
      if (this.automation.triggerKineticDynamo(tx, ty)) {
        this.audio.playCraftChime();
        this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#fde047', 10, 2.6);
        this.showToast('キネティック・ダイナモ起動! (1.0秒パルス · 強度15)');
        return;
      }
    }

    const result = applyMiningHit(
      tx,
      ty,
      cell,
      this.wallDamage,
      miningDmg,
      isBareHand,
      this.simTimeSec,
      this.greatBarrierUnlocked,
    );

    if (!result.hit) return;

    this.setTile(tx, ty, result.newCell);

    if (result.resisted) {
      this.audio.playMineHit(result.soundPitch, true, dx, dy);
      this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#94a3b8', 4, 2.2);
      this.renderer.spawnFloatingText(tx + 0.5, 1.1, ty + 0.5, '弾かれた', 'resisted');
      const ovDef = getOverlayDef(prevOvId);
      if (isBroken && item) {
        this.showToast(`${item.name}が破損しているため採掘できません`);
      } else if (ovDef?.isBoulder) {
        this.showToast('巨大鉱石塊はツルハシで破壊できません (自動ドリルを設置し通電してください)');
      } else {
        this.showToast(`採掘耐性が高く歯が立ちません (必要採掘力 > ${wallDef?.miningResistance ?? 0})`);
      }
      return;
    }

    if (!isBareHand && slot) {
      const prevDur = slot.durability;
      consumeSlotDurability(slot, 1);
      if (prevDur !== undefined && prevDur > 0 && slot.durability !== undefined && slot.durability <= 0) {
        this.showToast(
          `${item?.name ?? 'ツール'}の耐久が0になりました! 修理するか別のツールに切替えてください`,
        );
      }
    }

    if (result.xpGained > 0) {
      this.grantSkillXp('mining', result.xpGained);
    }
    const naturalGlowMushroom = isNaturalGlowMushroomHarvest(cell);
    if (result.destroyed && naturalGlowMushroom) {
      this.grantSkillXp('farming', 2);
    }

    const chipHex = wallDef?.baseHex ?? '#d97706';
    const isOre = Boolean(getOverlayDef(prevOvId)?.isOre || wallDef?.dropItemId?.endsWith('_ore') || wallDef?.key.endsWith('_ore'));
    if (result.destroyed) {
      const skillBonuses = computeSkillBonuses(this.player.skills);
      this.handleOverlayDestroyed(tx, ty, prevOvId);

      this.player.tilesMined += 1;
      this.audio.setMineAudioHint(1, isOre);
      this.audio.playWallBreak(result.soundPitch, dx, dy);
      this.renderer.pulseHoverCursor(1.2);
      this.renderer.spawnParticles(tx + 0.5, 0.45, ty + 0.5, chipHex, 16, 3.6);
      if (isOre) {
        this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#fde047', 8, 4.0);
      }
      this.renderer.addCameraTrauma(0.32);
      this.hitstopSec = 0.032;

      const extraOres = rollExtraOreDrops(result.drops, skillBonuses.extraOreChance);
      const harvestBonus = naturalGlowMushroom
        ? rollHarvestBonusDrops(
            'glow_mushroom',
            skillBonuses.extraHarvestChance,
            skillBonuses.rareHarvestChance,
          )
        : [];

      for (const drop of [...result.drops, ...extraOres, ...harvestBonus]) {
        const ang = Math.random() * Math.PI * 2;
        this.pushLocalDrop({
          id: this.nextDropId++,
          itemId: drop.itemId,
          count: drop.count,
          x: tx + 0.5,
          y: ty + 0.5,
          vx: Math.cos(ang) * 1.4,
          vy: Math.sin(ang) * 1.4,
          age: 0,
        });
      }
      this.worldMap.minimapDirty = true;
      this.emitHud(true);
    } else {
      const dmgEntry = this.wallDamage.get(tileKey(tx, ty));
      const damageStage =
        dmgEntry && dmgEntry.maxHp > 0
          ? Math.max(0, Math.min(1, (dmgEntry.maxHp - dmgEntry.currentHp) / dmgEntry.maxHp))
          : 0;
      this.audio.setMineAudioHint(damageStage, isOre);
      this.audio.playMineHit(result.soundPitch, false, dx, dy);
      this.renderer.pulseHoverCursor(0.9);
      this.renderer.spawnParticles(tx + 0.5, 0.5, ty + 0.5, chipHex, 6, 2.4);
      if (isOre) {
        this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#fde047', 3, 2.8);
      }
      this.renderer.addCameraTrauma(0.11);
      this.emitHud(true);
    }
  }

  private performInteractOrPlaceAt(
    tx: number,
    ty: number,
    options: { silentFail?: boolean; placeOnly?: boolean } = {},
  ): boolean {
    const cell = this.getTile(tx, ty);
    const ovId = getOverlayId(cell);
    const ovDef = getOverlayDef(ovId);

    if (!options.placeOnly) {
      // 1. Interact with Core Pedestal
      if (ovId === OverlayId.CorePedestal) {
        this.setActiveModal('core');
        return true;
      }

      // 2. Interact with placed Chest
      if (ovId === OverlayId.WoodenChest) {
        const chestId = `chest_${tx}_${ty}`;
        if (!this.chests.has(chestId)) {
          this.chests.set(chestId, createChestEntity(tx, ty));
        }
        this.openChest(chestId);
        return true;
      }

      // 2.5–2.7 Local-only facilities (Cooking Pot, Automation, Fish Trap, Ranching)
      if (
        this.playMode === 'online' &&
        (ovId === OverlayId.CookingPot ||
          ovId === OverlayId.Lever ||
          ovId === OverlayId.KineticDynamo ||
          ovId === OverlayId.RobotArm ||
          ovId === OverlayId.FishTrap ||
          ovId === OverlayId.FeedingTrough)
      ) {
        if (!options.silentFail) {
          this.showToast('この設備の操作は現在ソロプレイ専用です');
        }
        return true;
      }

      // 2.5 Interact with Cooking Pot (Phase 3)
      if (ovId === OverlayId.CookingPot) {
        this.setActiveModal('cooking');
        return true;
      }

      // 2.6 Interact with Phase 4 Automation devices (Lever toggle / Kinetic Dynamo pulse / Robot Arm filter)
      if (ovId === OverlayId.Lever) {
        const isOn = this.automation.toggleLever(tx, ty);
        if (isOn !== null) {
          this.audio.playPlaceBlock(false, tx + 0.5 - this.player.x, ty + 0.5 - this.player.y);
          this.renderer.lighting.markDirty();
          this.showToast(`レバー: ${isOn ? 'ON (信号強度 11)' : 'OFF'}`);
          this.emitHud(true);
          return true;
        }
      }
      if (ovId === OverlayId.KineticDynamo) {
        if (this.automation.triggerKineticDynamo(tx, ty)) {
          this.audio.playCraftChime();
          this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#fde047', 10, 2.6);
          this.showToast('キネティック・ダイナモ起動! (1.0秒パルス · 強度15)');
          this.emitHud(true);
          return true;
        }
      }
      if (ovId === OverlayId.RobotArm) {
        this.setActiveModal('automation');
        return true;
      }

      // 2.65 Interact with Fish Trap -> harvest stored catches + roll rare fish + award fishing XP
      if (ovId === OverlayId.FishTrap) {
        const dev = this.automation.getDevice(tx, ty);
        if (dev?.kind === 'fish_trap' && dev.trapStorage) {
          const entries = Object.entries(dev.trapStorage).filter(([, qty]) => qty > 0);
          if (entries.length === 0) {
            if (!options.silentFail) {
              this.showToast('魚トラップは空です（水辺に設置すると自動で捕獲します）');
            }
            return false;
          }
          const skillBonuses = computeSkillBonuses(this.player.skills);
          let totalCaught = 0;
          let rareBonusCount = 0;
          const collectItem = (itemId: string, count: number) => {
            const remPouch = addItemToPouches(this.pouches, itemId, count);
            if (remPouch > 0) {
              const invRes = addItemToPlayerDetailed(this.player, itemId, remPouch);
              if (invRes.remaining > 0) {
                this.pushLocalDrop({
                  id: this.nextDropId++,
                  itemId,
                  count: invRes.remaining,
                  x: tx + 0.5,
                  y: ty + 0.5,
                  vx: (Math.random() - 0.5) * 1.4,
                  vy: (Math.random() - 0.5) * 1.4,
                  age: 0.15,
                });
              }
            }
          };
          for (const [caughtId, qty] of entries) {
            totalCaught += qty;
            collectItem(caughtId, qty);
            for (let k = 0; k < qty; k++) {
              const rare = rollRareFishBonus(skillBonuses.rareFishChance);
              if (rare) {
                rareBonusCount += rare.count;
                collectItem(rare.itemId, rare.count);
              }
            }
          }
          dev.trapStorage = {};
          this.grantSkillXp('fishing', totalCaught * 4);
          this.audio.playPickup();
          this.renderer.spawnParticles(tx + 0.5, 0.5, ty + 0.5, '#38bdf8', 10, 2.4);
          const rareMsg = rareBonusCount > 0 ? ` (+希少魚 ×${rareBonusCount}!)` : '';
          this.showToast(`魚トラップから ×${totalCaught} を回収しました${rareMsg}`);
          this.emitHud(true);
          return true;
        }
      }

      // 2.7 Interact with Phase 5 Feeding Trough -> open Ranching Hub
      if (ovId === OverlayId.FeedingTrough) {
        this.setActiveModal('ranch');
        return true;
      }

      // 3. Interact with placed Station (Workbench Tier 1..8, Furnace, Reinforce Bench)
      if (ovDef?.isStation && ovDef.stationKind && ovDef.stationKind !== 'cooking') {
        this.openStationCrafting(ovDef.stationKind, ovDef.workbenchTier ?? 0, { x: tx, y: ty });
        return true;
      }
    }

    // 4. Otherwise place or consume held hotbar item
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    if (!slot) return false;
    const item = getItemDef(slot.itemId);
    if (!item) return false;

    // Bomb deployment via right-click / secondary button as well (blocked inside solid walls)
    if (item.category === 'bomb' && item.bombRadius) {
      if (this.playMode === 'online') {
        if (!options.silentFail) {
          this.showToast('オンラインモードでは爆弾は現在利用できません');
        }
        return false;
      }
      if (getWallId(cell) !== WallId.None) {
        if (!options.silentFail) {
          this.showToast('壁の中には爆弾を設置できません');
        }
        return false;
      }
      this.combat.deployBomb(item, tx + 0.5, ty + 0.5);
      this.consumeSelectedHotbar(1);
      this.audio.playPlaceBlock(true, tx + 0.5 - this.player.x, ty + 0.5 - this.player.y);
      this.showToast(`${item.name}を設置! 退避してください!`);
      this.emitHud(true);
      return true;
    }

    const isPlayerOnTile =
      Math.floor(this.player.x - ONLINE_PLAYER_RADIUS) <= tx &&
      Math.floor(this.player.x + ONLINE_PLAYER_RADIUS) >= tx &&
      Math.floor(this.player.y - ONLINE_PLAYER_RADIUS) <= ty &&
      Math.floor(this.player.y + ONLINE_PLAYER_RADIUS) >= ty;

    if (this.playMode === 'online') {
      if (this.onlineStatus !== 'connected') {
        if (!options.silentFail) this.showToast('サーバーへ接続中です');
        return false;
      }
      const unsupportedCheck = isUnsupportedOnlinePlaceable(item.id);
      if (unsupportedCheck.unsupported) {
        if (!options.silentFail) {
          this.showToast(unsupportedCheck.reason ?? `${item.name}はオンラインモードでは現在配置できません`);
        }
        return false;
      }
      const nowMs = performance.now();
      if (nowMs < this.onlinePlaceCooldownUntilMs) {
        return false;
      }
      const check = tryPlaceItemAt(cell, item.id, isPlayerOnTile);
      if (check.placed) {
        if (isBlockingPlaceableItem(item.id, cell) && isSpawnProtectedTile(tx, ty)) {
          if (!options.silentFail) {
            this.showToast('リスポーン地点の周辺(1マス以内)は保護されています。少し離れてから設置してください');
          }
          return false;
        }
        const sent = this.netClient.send({
          type: 'place',
          tx,
          ty,
          itemId: item.id,
          dir: this.placementDir,
        });
        if (sent) {
          this.onlinePlaceCooldownUntilMs = nowMs + 80;
        }
        return sent;
      }
      if (
        !options.placeOnly &&
        (slot.cookedData ||
          item.permanentMaxHpOnce ||
          (item.hpRestore && this.player.hp < this.player.maxHp) ||
          (item.hungerRestore && this.player.hunger < this.player.maxHunger))
      ) {
        this.consumeItemSlot({ container: 'hotbar', index: this.player.selectedHotbarIndex }, item);
        this.onlinePlaceCooldownUntilMs = nowMs + 160;
        return true;
      }
      if (check.reason && !options.silentFail) {
        this.showToast(check.reason);
      }
      return false;
    }

    const res = tryPlaceItemAt(cell, item.id, isPlayerOnTile);
    if (res.placed) {
      if (res.kind === 'chest') {
        const chest = createChestEntity(tx, ty);
        this.chests.set(chest.id, chest);
      } else if (res.kind === 'station' && item.placeOverlayId === OverlayId.Furnace) {
        this.automation.registerFurnace(tx, ty);
      } else if (res.kind === 'automation' && item.placeOverlayId) {
        const devKind = overlayToDeviceKind(item.placeOverlayId);
        if (devKind) {
          this.automation.addDevice(tx, ty, devKind, this.placementDir);
        }
      } else if (item.placeOverlayId === OverlayId.FeedingTrough) {
        const key = tileKey(tx, ty);
        if (!this.cattleData.troughs.some((t) => t.key === key)) {
          this.cattleData.troughs.push({ key, tx, ty, feedItemId: null, count: 0 });
        }
      } else if (item.placeOverlayId === OverlayId.HardenedSap) {
        const key = tileKey(tx, ty);
        if (!this.cattleData.saps.some((s) => s.key === key)) {
          this.cattleData.saps.push({
            key,
            tx,
            ty,
            charges: CATTLE_CONFIG.sapInitialCharges,
            bugTimerSec: 0,
          });
        }
      }
      this.setTile(tx, ty, res.newCell);
      this.consumeSelectedHotbar(1);
      this.player.blocksPlaced += 1;
      const dx = tx + 0.5 - this.player.x;
      const dy = ty + 0.5 - this.player.y;
      this.audio.playPlaceBlock(item.category === 'light' || item.id === 'electric_lamp', dx, dy);
      this.renderer.spawnParticles(tx + 0.5, 0.28, ty + 0.5, item.accentHex, 8, 1.8);
      this.worldMap.minimapDirty = true;
      this.emitHud(true);
      return true;
    }

    // Consume food / cooked meal / healing potion / permanent HP fruit if holding consumable
    if (
      !options.placeOnly &&
      (slot.cookedData ||
        item.permanentMaxHpOnce ||
        (item.hpRestore && this.player.hp < this.player.maxHp) ||
        (item.hungerRestore && this.player.hunger < this.player.maxHunger))
    ) {
      this.consumeItemSlot({ container: 'hotbar', index: this.player.selectedHotbarIndex }, item);
      return true;
    } else if (res.reason && !options.silentFail) {
      this.showToast(res.reason);
    }
    return false;
  }

  private getLoadedTileFast(tx: number, ty: number): number {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    let chunk =
      cx === this.lastChunkCx && cy === this.lastChunkCy && this.lastChunkRef
        ? this.lastChunkRef
        : undefined;
    if (!chunk) {
      chunk = this.chunks.get(chunkKey(cx, cy));
      if (!chunk) return 0;
      this.lastChunkCx = cx;
      this.lastChunkCy = cy;
      this.lastChunkRef = chunk;
    }
    return chunk.cells[localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty))];
  }

  private acquireLightSource(
    index: number,
    x: number,
    y: number,
    radius: number,
    intensity: number,
    color: [number, number, number],
    flicker: number,
  ): LightSource {
    let slot = this.lightsPool[index];
    if (!slot) {
      slot = { x, y, radius, intensity, color, flicker };
      this.lightsPool[index] = slot;
    } else {
      slot.x = x;
      slot.y = y;
      slot.radius = radius;
      slot.intensity = intensity;
      slot.color = color;
      slot.flicker = flicker;
    }
    return slot;
  }

  private pushLightCandidate(
    x: number,
    y: number,
    radius: number,
    intensity: number,
    color: [number, number, number],
    flicker: number,
    priority: number,
    distSq: number,
  ): void {
    const idx = this.lightCandidatesBuffer.length;
    let slot = this.lightCandidatesPool[idx];
    if (!slot) {
      slot = { x, y, radius, intensity, color, flicker, priority, distSq };
      this.lightCandidatesPool[idx] = slot;
    } else {
      slot.x = x;
      slot.y = y;
      slot.radius = radius;
      slot.intensity = intensity;
      slot.color = color;
      slot.flicker = flicker;
      slot.priority = priority;
      slot.distSq = distSq;
    }
    this.lightCandidatesBuffer.push(slot);
  }

  private collectVisibleLights(focusX: number, focusY: number): void {
    this.lightsCache.length = 0;

    const heldItemId = this.player.hotbar[this.player.selectedHotbarIndex]?.itemId;
    const heldKind = resolveHeldVisualKind(heldItemId);
    if (heldKind === 'torch') {
      this.lightsCache.push(
        this.acquireLightSource(0, this.player.x, this.player.y, 16.0, 1.72, PLAYER_TORCH_COLOR, 0.09),
      );
    } else if (heldKind === 'staff') {
      this.lightsCache.push(
        this.acquireLightSource(0, this.player.x, this.player.y, 8.2, 1.18, PLAYER_STAFF_COLOR, 0.04),
      );
    } else {
      this.lightsCache.push(
        this.acquireLightSource(0, this.player.x, this.player.y, 6.0, 0.78, PLAYER_AMBIENT_COLOR, 0),
      );
    }

    // Only rescan the 41x41 tile neighborhood when the focus tile or world cells change
    const ftx = Math.floor(focusX);
    const fty = Math.floor(focusY);
    if (
      this.staticLightsDirty ||
      ftx !== this.lastLightScanTileX ||
      fty !== this.lastLightScanTileY
    ) {
      this.staticLightsCache.length = 0;
      const scanR = 24;
      const minX = ftx - scanR;
      const maxX = ftx + scanR;
      const minY = fty - scanR;
      const maxY = fty + scanR;

      const minCx = worldToChunkCoord(minX);
      const maxCx = worldToChunkCoord(maxX);
      const minCy = worldToChunkCoord(minY);
      const maxCy = worldToChunkCoord(maxY);

      for (let cy = minCy; cy <= maxCy; cy++) {
        const chunkBaseY = cy * CHUNK_SIZE;
        const startLy = Math.max(0, minY - chunkBaseY);
        const endLy = Math.min(CHUNK_SIZE - 1, maxY - chunkBaseY);
        for (let cx = minCx; cx <= maxCx; cx++) {
          const chunk = this.chunks.get(chunkKey(cx, cy));
          if (!chunk) continue;
          const cells = chunk.cells;
          const chunkBaseX = cx * CHUNK_SIZE;
          const startLx = Math.max(0, minX - chunkBaseX);
          const endLx = Math.min(CHUNK_SIZE - 1, maxX - chunkBaseX);

          for (let ly = startLy; ly <= endLy; ly++) {
            const ty = chunkBaseY + ly;
            const rowOffset = ly * CHUNK_SIZE;
            for (let lx = startLx; lx <= endLx; lx++) {
              const tx = chunkBaseX + lx;
              const cell = cells[rowOffset + lx];
              const ovId = getOverlayId(cell);
              if (ovId !== OverlayId.None) {
                const ovDef = getOverlayDef(ovId);
                if (ovDef && ovDef.lightEmission > 0) {
                  // Exclude completely buried ore veins (all 4 orthogonal neighbors are solid walls)
                  if (ovDef.isOre) {
                    const exposed =
                      getWallId(lx > 0 ? cells[rowOffset + lx - 1] : this.getLoadedTileFast(tx - 1, ty)) === WallId.None ||
                      getWallId(lx < CHUNK_SIZE - 1 ? cells[rowOffset + lx + 1] : this.getLoadedTileFast(tx + 1, ty)) === WallId.None ||
                      getWallId(ly > 0 ? cells[rowOffset - CHUNK_SIZE + lx] : this.getLoadedTileFast(tx, ty - 1)) === WallId.None ||
                      getWallId(ly < CHUNK_SIZE - 1 ? cells[rowOffset + CHUNK_SIZE + lx] : this.getLoadedTileFast(tx, ty + 1)) === WallId.None;
                    if (!exposed) continue;
                  }
                  const isPriorityLight =
                    ovId === OverlayId.CorePedestal ||
                    ovId === OverlayId.Torch ||
                    ovId === OverlayId.Furnace ||
                    ovId === OverlayId.CookingPot;
                  this.staticLightsCache.push({
                    tx,
                    ty,
                    ovId,
                    radius: ovDef.lightEmission,
                    intensity:
                      ovId === OverlayId.CorePedestal
                        ? 1.5
                        : ovId === OverlayId.Torch
                          ? 1.48
                          : ovDef.isOre
                            ? 0.45
                            : 1.15,
                    color: ovDef.lightColor,
                    priority: isPriorityLight ? 0 : ovDef.isOre ? 2 : 1,
                    flickers: isPriorityLight,
                  });
                }
              }
              const gId = getGroundId(cell);
              if (gId === GroundId.Lava) {
                const gDef = getGroundDef(gId);
                if (gDef.lightEmission && gDef.lightColor) {
                  this.staticLightsCache.push({
                    tx,
                    ty,
                    ovId: OverlayId.None,
                    radius: gDef.lightEmission,
                    intensity: 0.9,
                    color: gDef.lightColor,
                    priority: 1,
                    flickers: false,
                  });
                }
              }
            }
          }
        }
      }
      this.lastLightScanTileX = ftx;
      this.lastLightScanTileY = fty;
      this.staticLightsDirty = false;
    }

    this.lightCandidatesBuffer.length = 0;

    for (let i = 0; i < this.staticLightsCache.length; i++) {
      const s = this.staticLightsCache[i];
      const lx = s.tx + 0.5;
      const ly = s.ty + 0.5;
      const flickerScale =
        s.ovId === OverlayId.Torch ||
        s.ovId === OverlayId.Furnace ||
        s.ovId === OverlayId.CookingPot
          ? 0.94 + Math.sin(this.elapsedRealSec * 9.5 + s.tx * 2.1 + s.ty * 3.7) * 0.06
          : s.ovId === OverlayId.CorePedestal
            ? 0.96 + Math.sin(this.elapsedRealSec * 2.6) * 0.08
            : 1.0;
      const ddx = lx - focusX;
      const ddy = ly - focusY;
      this.pushLightCandidate(
        lx,
        ly,
        s.radius * flickerScale,
        s.intensity,
        s.color,
        s.flickers ? 1 : 0,
        s.priority,
        ddx * ddx + ddy * ddy,
      );
    }

    // Phase 4 dynamic electric lamp lights (priority 0, steady)
    for (const dev of this.automation.devices.values()) {
      if (dev.kind !== 'electric_lamp' || dev.power <= 0) continue;
      if (Math.abs(dev.tx - focusX) > 24 || Math.abs(dev.ty - focusY) > 24) continue;
      const factor = getLampLightFactor(dev.power);
      const lx = dev.tx + 0.5;
      const ly = dev.ty + 0.5;
      const ddx = lx - focusX;
      const ddy = ly - focusY;
      this.pushLightCandidate(
        lx,
        ly,
        14.5 * (0.45 + 0.55 * factor),
        1.42 * factor,
        LAMP_LIGHT_COLOR,
        0,
        0,
        ddx * ddx + ddy * ddy,
      );
    }

    const maxExtra = MAX_VISIBLE_LIGHTS - this.lightsCache.length;
    if (this.lightCandidatesBuffer.length > maxExtra) {
      this.lightCandidatesBuffer.sort((a, b) => a.priority - b.priority || a.distSq - b.distSq);
    }
    const take = Math.min(maxExtra, this.lightCandidatesBuffer.length);
    for (let i = 0; i < take; i++) {
      const c = this.lightCandidatesBuffer[i];
      this.lightsCache.push(
        this.acquireLightSource(
          i + 1,
          c.x,
          c.y,
          c.radius,
          c.intensity,
          c.color,
          c.flicker,
        ),
      );
    }
  }

  private emitHud(force: boolean): void {
    const biome = getBiomeAt(Math.floor(this.player.x), Math.floor(this.player.y), this.worldConfig);
    const stats = this.getPlayerStats();
    const held = this.player.hotbar[this.player.selectedHotbarIndex];
    const heldBroken = Boolean(held && held.durability !== undefined && held.durability <= 0);
    const heldDef = held && !heldBroken ? getItemDef(held.itemId) : undefined;
    const isValidMiningTool = Boolean(
      heldDef?.category === 'tool' && typeof heldDef.miningDamage === 'number',
    );
    const reinforceMult =
      held && !heldBroken && isValidMiningTool && held.reinforced
        ? 1 + MINING_CONFIG.reinforceStatBonus
        : 1;
    let onlineMiningFlatBonus = 0;
    if (this.playMode === 'online') {
      const activeLoadout = getActiveLoadout(this.player);
      for (const eqSlot of Object.values(activeLoadout)) {
        if (!eqSlot || eqSlot.count <= 0) continue;
        if (eqSlot.durability !== undefined && eqSlot.durability <= 0) continue;
        const eqDef = getItemDef(eqSlot.itemId);
        if (!eqDef || typeof eqDef.miningFlatBonus !== 'number' || eqDef.miningFlatBonus <= 0) {
          continue;
        }
        const eqMult = eqSlot.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1;
        onlineMiningFlatBonus += Math.round(eqDef.miningFlatBonus * eqMult);
      }
    }
    const miningPowerTotal =
      this.playMode === 'online'
        ? computeMiningDamage({
            toolDamage: isValidMiningTool
              ? Math.round((heldDef?.miningDamage ?? 0) * reinforceMult)
              : 0,
            flatBonus: onlineMiningFlatBonus,
            miningLevel: 0,
            percentBonuses: [
              Math.max(0, Math.min(2.0, this.player.activeFoodBuff?.buffs.miningPct ?? 0)),
            ],
            isBareHand: !isValidMiningTool,
          })
        : computeMiningDamage({
            toolDamage: isValidMiningTool
              ? Math.round((heldDef?.miningDamage ?? 0) * reinforceMult)
              : 0,
            flatBonus: stats.miningFlatBonus,
            miningLevel: this.player.miningLevel,
            percentBonuses: [stats.miningPercentBonus],
            isBareHand: !isValidMiningTool,
          });

    let hoveredName: string | null = null;
    let hoveredHp: { current: number; max: number } | null = null;
    if (this.hoveredTile && this.phase === 'playing' && this.activeModal === 'none') {
      const cell = this.getLoadedTileFast(this.hoveredTile.x, this.hoveredTile.y);
      const wallId = getWallId(cell);
      const ovId = getOverlayId(cell);
      if (wallId !== WallId.None) {
        const w = getWallDef(wallId);
        const ov = getOverlayDef(ovId);
        hoveredName = ov?.isOre ? `${w?.name ?? '壁'} (${ov.name})` : w?.name ?? null;
        const dmg = this.wallDamage.get(tileDamageKey(this.hoveredTile.x, this.hoveredTile.y));
        if (w) {
          const effectiveMaxHp =
            wallId === WallId.GreatBarrier && this.greatBarrierUnlocked ? 60 : w.maxHp;
          hoveredHp = {
            current: dmg ? Math.min(dmg.currentHp, effectiveMaxHp) : effectiveMaxHp,
            max: effectiveMaxHp,
          };
        }
      } else if (ovId !== OverlayId.None) {
        const ovDef = getOverlayDef(ovId);
        const autoDev = this.automation.getDevice(this.hoveredTile.x, this.hoveredTile.y);
        const boulder = this.automation.getBoulder(this.hoveredTile.x, this.hoveredTile.y);
        if (boulder) {
          hoveredName = `${ovDef?.name ?? '鉱石塊'} [残量: ${boulder.remaining}/${boulder.maxReserve}]`;
        } else if (autoDev) {
          const dirStr = ovDef?.directional ? ` ${DIR_LABELS[autoDev.dir]}` : '';
          const pwrStr =
            autoDev.kind === 'conveyor' || autoDev.kind === 'fish_trap'
              ? ''
              : ` · 電力:${autoDev.power}`;
          hoveredName = `${ovDef?.name ?? autoDev.kind}${dirStr}${pwrStr}`;
        } else {
          hoveredName = ovDef?.name ?? null;
        }
      } else {
        hoveredName = getGroundDef(getGroundId(cell)).name;
      }
    }

    const rebuildHeavy = force;
    if (rebuildHeavy || this.cachedNearbyChestCount === null || this.cachedAncientCoins === null) {
      const nearbyChests = this.getNearbyChestsForCrafting();
      const availableCounts = countAvailableMaterials(
        this.player.hotbar,
        this.player.inventory,
        nearbyChests,
        this.playMode === 'online' ? undefined : this.pouches,
      );
      this.cachedNearbyChestCount = nearbyChests.length;
      this.cachedAncientCoins = availableCounts.get('ancient_coin') ?? 0;
    }

    if (rebuildHeavy || !this.cachedSkillsSnapshot) {
      const clonedSkills = {} as PlayerState['skills'];
      for (const key of Object.keys(this.player.skills) as SkillId[]) {
        const sp = this.player.skills[key];
        clonedSkills[key] = { ...sp, talents: { ...sp.talents } };
      }
      this.cachedSkillsSnapshot = clonedSkills;
    }
    if (rebuildHeavy || !this.cachedPouchesSnapshot) {
      const clonedPouches = {} as PlayerPouchesState;
      for (const pk of POUCH_KINDS) {
        clonedPouches[pk] = {
          ...this.pouches[pk],
          slots: this.pouches[pk].slots.map((s) => (s ? { ...s } : null)),
        };
      }
      this.cachedPouchesSnapshot = clonedPouches;
    }
    if (rebuildHeavy || !this.cachedChestsSnapshot) {
      this.cachedChestsSnapshot = Array.from(this.chests.values()).map((c) => ({
        ...c,
        slots: c.slots.map((s) => (s ? { ...s } : null)),
      }));
    }
    if (rebuildHeavy || !this.cachedBossSummaries) {
      this.cachedBossSummaries = this.combat.buildBossSummaries();
    }
    if (rebuildHeavy || !this.cachedCookingCodexSnapshot) {
      this.cachedCookingCodexSnapshot = this.player.cookingCodex.map((c) => ({ ...c }));
    }
    if (rebuildHeavy || !this.cachedCattleSnapshot) {
      this.cachedCattleSnapshot = this.cattleData.cattle.map((c) => ({ ...c }));
    }
    if (rebuildHeavy || !this.cachedTroughsSnapshot) {
      this.cachedTroughsSnapshot = this.cattleData.troughs.map((t) => ({ ...t }));
    }
    if (rebuildHeavy || !this.cachedSapsSnapshot) {
      this.cachedSapsSnapshot = this.cattleData.saps.map((s) => ({ ...s }));
    }
    if (rebuildHeavy || !this.cachedAutomationSummary) {
      this.cachedAutomationSummary = this.automation.getHudSummary();
    }

    const nearbyStations = this.getNearbyStationFlags();
    this.cb.onHudUpdate({
      phase: this.phase,
      activeModal: this.activeModal,
      openChestId: this.openChestId,
      craftStationKind: this.craftStationKind,
      craftStationTier: this.craftStationTier,
      craftStationCoords: this.craftStationCoords ? { ...this.craftStationCoords } : null,
      nearbyHasFurnace: nearbyStations.hasFurnace,
      nearbyHasReinforce: nearbyStations.hasReinforce,
      nearbyHasCookingPot: nearbyStations.hasCookingPot,
      nearbyChestCount: this.cachedNearbyChestCount,
      hp: Math.round(this.player.hp),
      maxHp: this.playMode === 'online' ? Math.round(this.player.maxHp) : Math.round(stats.maxHp),
      armorTotal:
        this.playMode === 'online' && this.onlineSelfArmor !== null
          ? Math.round(this.onlineSelfArmor)
          : stats.armor,
      attackTotal:
        this.playMode === 'online'
          ? computeOnlineDisplayAttack(
              this.player.hotbar,
              this.player.selectedHotbarIndex,
              this.player.activeFoodBuff,
            )
          : stats.weaponDamage,
      miningPowerTotal,
      blockReductionPct:
        this.playMode === 'online' && this.onlineSelfBlockReduction !== null
          ? Math.round(this.onlineSelfBlockReduction * 100)
          : Math.round(stats.blockReduction * 100),
      blocking: this.player.blocking,
      hunger: Math.round(this.player.hunger),
      maxHunger: Math.round(this.player.maxHunger),
      wellFedThreshold: stats.wellFedThreshold,
      hungerDamagePct: this.playMode === 'online' ? 0 : stats.hungerDamagePct,
      permanentMaxHpBonus: this.player.permanentMaxHpBonus,
      ancientCoins: this.cachedAncientCoins,
      skills: this.cachedSkillsSnapshot,
      activeFoodBuff: this.player.activeFoodBuff
        ? { ...this.player.activeFoodBuff, buffs: { ...this.player.activeFoodBuff.buffs } }
        : null,
      cookingPot: {
        ...this.cookingPot,
        outputDish: this.cookingPot.outputDish ? { ...this.cookingPot.outputDish } : null,
      },
      cookingCodex: this.cachedCookingCodexSnapshot,
      miningLevel: this.player.miningLevel,
      miningXp: this.player.miningXp,
      miningXpNext: this.player.miningXpNext,
      playerX: Math.floor(this.player.x),
      playerY: Math.floor(this.player.y),
      biomeId: biome.id,
      biomeName: biome.name,
      seed: this.worldConfig.seed,
      hardMode: Boolean(this.worldConfig.hardMode),
      selectedHotbarIndex: this.player.selectedHotbarIndex,
      activeLoadoutIndex: this.player.activeLoadoutIndex,
      loadouts: (this.cachedHudLoadouts = reuseVersionedSnapshot(
        this.cachedHudLoadouts,
        this.hudInventoryVersion,
        () => [
          { ...this.player.loadouts[0] },
          { ...this.player.loadouts[1] },
          { ...this.player.loadouts[2] },
        ],
      )).value,
      hotbar: (this.cachedHudHotbar = reuseVersionedSnapshot(
        this.cachedHudHotbar,
        this.hudInventoryVersion,
        () => this.player.hotbar.map((s) => (s ? { ...s } : null)),
      )).value,
      inventory: (this.cachedHudInventory = reuseVersionedSnapshot(
        this.cachedHudInventory,
        this.hudInventoryVersion,
        () => this.player.inventory.map((s) => (s ? { ...s } : null)),
      )).value,
      pouches: this.cachedPouchesSnapshot,
      chests: this.cachedChestsSnapshot,
      cattle: this.cachedCattleSnapshot,
      troughs: this.cachedTroughsSnapshot,
      saps: this.cachedSapsSnapshot,
      unlockedSoulIds: (this.cachedHudUnlockedSouls = reuseVersionedSnapshot(
        this.cachedHudUnlockedSouls,
        this.hudProgressVersion * 1024 + this.unlockedSoulIds.size,
        () => Array.from(this.unlockedSoulIds),
      )).value,
      activeSoulIds: (this.cachedHudActiveSouls = reuseVersionedSnapshot(
        this.cachedHudActiveSouls,
        this.hudProgressVersion * 1024 + this.activeSoulIds.size,
        () => Array.from(this.activeSoulIds),
      )).value,
      hoveredTileName: hoveredName,
      hoveredTileHp: hoveredHp,
      hoveredTileCoords: this.hoveredTile ? { ...this.hoveredTile } : null,
      activeBoss: this.playMode === 'online' ? this.onlineActiveBoss : this.combat.getActiveBossHud(),
      bossSummaries: this.cachedBossSummaries,
      socketedCores: (this.cachedHudSocketedCores = reuseVersionedSnapshot(
        this.cachedHudSocketedCores,
        this.hudProgressVersion * 1024 + this.socketedCoreIds.size,
        () => Array.from(this.socketedCoreIds),
      )).value,
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      tilesMined: this.player.tilesMined,
      blocksPlaced: this.player.blocksPlaced,
      enemiesDefeated: this.player.enemiesDefeated,
      muted: this.audio.isMuted(),
      hasExistingSave: this.hasExistingSave,
      lastSavedAt: this.lastSavedAt,
      toastMessage: this.toastMessage,
      nearbyInteractKind: this.findNearestInteractableTile()?.kind ?? null,
      placementDir: this.placementDir,
      automationSummary: this.cachedAutomationSummary,
      dashCooldownRatio: getDashCooldownRatio(this.dashState, DASH_CONFIG),
      playMode: this.playMode,
      onlineStatus: this.onlineStatus,
      onlinePlayerCount: this.onlinePlayerCount,
      onlineNickname: this.onlineNickname,
      onlineProfile: this.netClient.getProfile(),
      onlineAllies: this.playMode === 'online' ? this.onlineAllies : undefined,
      chatMessages: this.playMode === 'online' ? this.chatMessages : undefined,
      chatOpenSignal: this.playMode === 'online' ? this.chatOpenSignal : undefined,
    });
  }

  private emitDebug(): void {
    const biome = getBiomeAt(Math.floor(this.player.x), Math.floor(this.player.y), this.worldConfig);
    const instStats = this.renderer.getChunkInstanceStats(this.chunkStatsScratch);
    this.cb.onDebugUpdate({
      fps: Math.round(this.fpsSmooth),
      frameMs: Number(this.frameMsSmooth.toFixed(1)),
      drawCalls: this.renderer.getDrawCalls(),
      loadedChunks: this.chunks.size,
      playerX: Number(this.player.x.toFixed(1)),
      playerY: Number(this.player.y.toFixed(1)),
      biomeId: biome.id,
      biomeName: biome.name,
      storageUsedKb: this.storageUsedKb,
      workerQueueMs: Number(this.lastWorkerMs.toFixed(1)),
      timeScale: this.timeScale,
      isSoftwareGl: this.renderer.isSoftwareGl,
      activeEnemies:
        this.playMode === 'online'
          ? this.onlineEnemies.filter((e) => e.state !== 'dying').length
          : this.combat.getActiveEnemyCount(),
      dpr: Number(this.renderer.getPixelRatio().toFixed(2)),
      renderedGroundInstances: instStats.groundInstances,
      renderedWallInstances: instStats.wallInstances,
    });
  }

  private pushLocalDrop(drop: DroppedItem): void {
    addLocalDroppedItem(this.droppedItems, drop);
  }

  public dispose(): void {
    this.destroyed = true;
    this.netClient.disconnect();
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    window.removeEventListener('pagehide', this.handlePageHide);
    this.cancelScheduledFrame();
    for (const pendingReq of this.pendingWorkerRequests.values()) {
      pendingReq.reject(new Error('GameEngine disposed'));
    }
    this.pendingWorkerRequests.clear();
    if (this.pendingGlSync) {
      try {
        const gl = this.renderer.renderer.getContext() as WebGL2RenderingContext;
        gl.deleteSync(this.pendingGlSync);
      } catch {
        // Ignore GL context already lost during disposal
      }
      this.pendingGlSync = null;
    }
    this.persistence.dispose();
    this.input.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
