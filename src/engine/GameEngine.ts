import {
  ALL_BOSSES,
  CATTLE_CONFIG,
  MINING_CONFIG,
  RECIPE_DEFS,
  SKILL_CONFIG,
  SOUL_BOSS_DEFS,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getBiomeDef,
  getCattleSpeciesDef,
  getEnemyDef,
  getGroundDef,
  getItemDef,
  getOverlayDef,
  getSkillDef,
  getWallDef,
} from '../data/registry';
import { SceneRenderer } from '../renderer/SceneRenderer';
import {
  AutomationSystem,
  AutomationTickContext,
  DIR_LABELS,
  getLampLightFactor,
  oreToBoulderOverlay,
  overlayToDeviceKind,
  rotateDirCW,
  tileKey,
} from '../simulation/AutomationSystem';
import {
  createDemoRanchState,
  feedCattle,
  stepCattleSimulation,
  tryStockTrough,
} from '../simulation/CattleSystem';
import {
  computeIncomingDamage,
  computeOutgoingDamage,
  getScaledEnemyStats,
  rescaleEnemyForHardMode,
  rollEnemyDrops,
  shouldBossLeash,
} from '../simulation/CombatSystem';
import {
  POUCH_KINDS,
  POUCH_LABELS,
  addCookedDishToPlayerDetailed,
  addItemToPlayer,
  addItemToPlayerDetailed,
  addItemToPlayerRemaining,
  addItemToPouches,
  addItemToSlots,
  canMergeSlots,
  classifyItemToPouch,
  computePlayerStats,
  consumeItemAcrossSources,
  consumeSlotDurability,
  countAvailableMaterials,
  craftRecipe,
  createChestEntity,
  createInitialPouches,
  createInventorySlot,
  findNearbyEligibleChests,
  getActiveLoadout,
  isRecipeAllowedAtStation,
  isValidArc1BossCoreId,
  normalizePouches,
  reinforceEquipmentSlot,
  storeMatchingItemsToPouches,
  transferSlotToSlots,
  upgradePouchTier,
} from '../simulation/InventorySystem';
import {
  applyMiningHit,
  computeMiningDamage,
  tickWallRegeneration,
  tileDamageKey,
  tryPlaceItemAt,
} from '../simulation/MiningSystem';
import { MobSpawnSystem } from '../simulation/MobSpawnSystem';
import {
  addSkillXp,
  allocateTalentPoint,
  applyPermanentHpSources,
  computeSkillBonuses,
  createActiveFoodBuff,
  createInitialSkillsState,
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
import { selectSmartMobileTarget } from '../simulation/TouchControlMath';
import {
  DEFAULT_WORLD_CONFIG,
  doesTileBlockLight,
  generateChunkCells,
  getBiomeAt,
  getBossSpawnAnchorForConfig,
  isTileWalkable,
} from '../simulation/WorldGenerator';
import { parseImportedSaveFile, serializeSaveBundleToGzip, triggerFileDownload } from '../storage/ExportImport';
import { SaveManager } from '../storage/SaveManager';
import {
  ActiveBomb,
  ActiveBossHud,
  ActiveModal,
  BossStatusSummary,
  CookingPotState,
  DebugMetrics,
  DroppedItem,
  EnemyDef,
  EnemyInstance,
  GamePhase,
  HudSnapshot,
  PlayerState,
  ProjectileInstance,
  SavedCattleData,
  SkillId,
  WorldMapMarker,
} from '../types/entity';
import {
  ChestEntity,
  EquipSlotKey,
  EquipmentLoadout,
  InventorySlot,
  PlayerPouchesState,
  PouchKind,
} from '../types/item';
import { SavedExploredMapChunk, SavedWorldMeta } from '../types/save';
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
import { InputManager } from './InputManager';

const LOGIC_DT = 1 / 20; // Fixed 20Hz simulation step (50ms)
const PLAYER_SPEED = 5.4;
const PLAYER_RADIUS = 0.28;
const WORLD_ID = 'default';
const MAX_ATTACK_TOKENS = 3;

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

const BOSS_CORE_BY_ID: Record<string, string> = {
  boss_glurch_slime: 'core_slime',
  boss_ghorm_worm: 'core_worm',
  boss_malugaz_mage: 'core_mage',
};

const MAX_VISIBLE_LIGHTS = 28;
const EXPLORED_BIT_MASK = 1 << 28;
const MINIMAP_BG_ABGR = 0xff100b09; // #090b10 in little-endian ABGR

function hexToPackedAbgr(hex: string): number {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = parseInt(clean, 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

const GROUND_MAP_COLOR_LUT = new Uint32Array(32);
const WALL_MAP_COLOR_LUT = new Uint32Array(32);
const OVERLAY_MAP_COLOR_LUT = new Uint32Array(128);
let mapColorLutsInitialized = false;

function ensureMapColorLuts(): void {
  if (mapColorLutsInitialized) return;
  mapColorLutsInitialized = true;
  const defaultWall = hexToPackedAbgr('#6b7280');
  const defaultGround = hexToPackedAbgr('#2a241e');
  GROUND_MAP_COLOR_LUT.fill(defaultGround);
  WALL_MAP_COLOR_LUT.fill(defaultWall);

  for (let gId = 0; gId < GROUND_MAP_COLOR_LUT.length; gId++) {
    const g = getGroundDef(gId as GroundId);
    if (g?.accentHex) GROUND_MAP_COLOR_LUT[gId] = hexToPackedAbgr(g.accentHex);
  }
  for (let wId = 1; wId < WALL_MAP_COLOR_LUT.length; wId++) {
    const w = getWallDef(wId as WallId);
    if (w?.baseHex) WALL_MAP_COLOR_LUT[wId] = hexToPackedAbgr(w.baseHex);
  }

  OVERLAY_MAP_COLOR_LUT[OverlayId.CorePedestal] = hexToPackedAbgr('#38bdf8');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Torch] = hexToPackedAbgr('#fbbf24');
  OVERLAY_MAP_COLOR_LUT[OverlayId.WoodenChest] = hexToPackedAbgr('#d97706');
  OVERLAY_MAP_COLOR_LUT[OverlayId.CookingPot] = hexToPackedAbgr('#fb923c');
  OVERLAY_MAP_COLOR_LUT[OverlayId.WoodBridge] = hexToPackedAbgr('#a17244');
  OVERLAY_MAP_COLOR_LUT[OverlayId.FeedingTrough] = hexToPackedAbgr('#d9a841');
  for (let ov = OverlayId.Furnace; ov <= OverlayId.WorkbenchSolar; ov++) {
    OVERLAY_MAP_COLOR_LUT[ov] = hexToPackedAbgr('#34d399');
  }
}

function encodeUint32ToBase64(arr: Uint32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function decodeBase64ToUint32(b64: string, expectedLen: number): Uint32Array | null {
  try {
    const binary = atob(b64);
    if (binary.length !== expectedLen * 4) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Uint32Array(bytes.buffer);
  } catch {
    return null;
  }
}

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
  private saveManager: SaveManager;
  private mobSpawner: MobSpawnSystem;
  private cb: EngineCallbacks;

  private worker: Worker | null = null;
  private workerRequestId = 0;
  private pendingChunks = new Map<string, { cx: number; cy: number; requestedAt: number; requestId: number }>();
  private pendingChunkInstallQueue: Array<{
    cx: number;
    cy: number;
    cells: Uint32Array;
    dirtySave: boolean;
  }> = [];
  private pendingInstallKeys = new Set<string>();
  private pendingWorkerRequests = new Map<
    number,
    { resolve: (res: WorkerResponse) => void; reject: (err: Error) => void }
  >();
  private lastWorkerMs = 0;
  private opfsAvailable = false;
  private bootstrapDone = false;
  private userRequestedStart = false;

  private phase: GamePhase = 'title';
  private activeModal: ActiveModal = 'none';
  private openChestId: string | null = null;
  private craftStationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce' = 'hand';
  private craftStationTier = 0;
  private craftStationCoords: { x: number; y: number } | null = null;

  private worldConfig: WorldConfig = { ...DEFAULT_WORLD_CONFIG, hardMode: false };
  private chunks = new Map<string, ChunkData>();
  private depletedBoulderTiles = new Set<string>();
  private wallDamage = new Map<string, ActiveWallDamage>();
  private chests = new Map<string, ChestEntity>();
  private droppedItems: DroppedItem[] = [];
  private enemies: EnemyInstance[] = [];
  private projectiles: ProjectileInstance[] = [];
  private defeatedBossIds = new Set<string>();
  private socketedCoreIds = new Set<string>();
  private greatBarrierUnlocked = false;

  private nextDropId = 1;
  private nextEnemyUid = 1;
  private nextProjectileUid = 1;

  private player: PlayerState;
  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapOffscreen: HTMLCanvasElement | null = null;
  private minimapOffCtx: CanvasRenderingContext2D | null = null;
  private minimapImageData: ImageData | null = null;
  private minimapPixels32: Uint32Array | null = null;

  private frameHandle = 0;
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
  private lastSpawnEvalSec = -5;
  private envDamageAccum = 0;
  private hpRegenAccum = 0;

  private hoveredTile: { x: number; y: number } | null = null;
  private lastHudEmit = 0;
  private lastDebugEmit = 0;
  private lastAutoSaveSec = 0;
  private lastSavedAt: number | null = null;
  private storageUsedKb = 0;
  private fpsSmooth = 60;
  private frameMsSmooth = 16;

  private toastMessage: string | null = null;
  private toastUntilSec = 0;

  private lightsCache: LightSource[] = [];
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
  private lastLightScanTileX = Number.NaN;
  private lastLightScanTileY = Number.NaN;
  private staticLightsDirty = true;

  private lastPlayerTileX = Number.NaN;
  private lastPlayerTileY = Number.NaN;
  private minimapDirty = true;
  private lastMinimapRenderMs = 0;
  private enemyPrevPos = new Map<number, { x: number; y: number }>();
  private hasExistingSave = false;

  // Phase 3: 2-Slot Cooking Pot & persistent World Map explored cache
  private cookingPot: CookingPotState = {
    input1: null,
    input2: null,
    outputDish: null,
    outputCount: 0,
    xpAwarded: false,
  };
  private exploredMapChunks = new Map<
    string,
    { cx: number; cy: number; colors: Uint32Array; revision: number }
  >();
  private mapMarkers = new Map<string, WorldMapMarker>();
  private worldMapRevision = 0;
  private regenCarry = 0;

  // Phase 4: Electrical Automation, Logic Circuits, Ore Boulders & Logistics
  private automation = new AutomationSystem();
  private placementDir: Direction = 1;
  private lastAutomationLightingVersion = -1;
  private automationActorsBuffer: Array<{ x: number; y: number }> = [];
  private automationTickContext: AutomationTickContext;
  private touchModeActive = false;

  // Cached HUD snapshots to reduce GC when modal is closed
  private cachedBossSummaries: BossStatusSummary[] | null = null;
  private cachedChestsSnapshot: ChestEntity[] | null = null;
  private cachedSkillsSnapshot: PlayerState['skills'] | null = null;
  private cachedPouchesSnapshot: PlayerPouchesState | null = null;

  // Phase 5: 7-Species Cattle Ranching, 4 Scrollable Pouches, Bombs & Toggleable Boss Souls
  private pouches: PlayerPouchesState = createInitialPouches('small');
  private cattleData: SavedCattleData = { cattle: [], troughs: [], saps: [] };
  private activeBombs: ActiveBomb[] = [];
  private nextBombUid = 1;
  private unlockedSoulIds = new Set<string>();
  private activeSoulIds = new Set<string>();

  constructor(container: HTMLElement, callbacks: EngineCallbacks, autoStart = false) {
    ensureMapColorLuts();
    this.cb = callbacks;
    this.saveManager = new SaveManager();
    this.mobSpawner = new MobSpawnSystem();
    this.audio = new AudioEngine();
    this.renderer = new SceneRenderer(container);

    const settings = this.saveManager.loadSettings();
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
      onToggleDebug: () => this.cb.onToggleDebug(),
      onToggleMute: () => this.toggleMute(),
      onQuickSave: () => void this.saveAll(true),
      onTitleStart: () => {
        if (this.phase === 'title') this.startGame();
      },
      onUserGesture: () => this.audio.unlock(),
    });

    this.initWorker();
    void this.bootstrapPersistence(autoStart);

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
        } else if (msg.type === 'CHUNK_DATA') {
          const key = chunkKey(msg.cx, msg.cy);
          this.pendingChunks.delete(key);
          this.lastWorkerMs = msg.elapsedMs;
          // If this chunk was explicitly awaited via sendWorkerRequest, let the caller install it directly
          if (msg.requestId !== undefined && this.pendingWorkerRequests.has(msg.requestId)) {
            const pendingReq = this.pendingWorkerRequests.get(msg.requestId)!;
            this.pendingWorkerRequests.delete(msg.requestId);
            pendingReq.resolve(msg);
            return;
          }
          const cells = new Uint32Array(msg.buffer);
          this.enqueueChunkInstall(msg.cx, msg.cy, cells, false);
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
        for (const pendingReq of this.pendingWorkerRequests.values()) {
          pendingReq.reject(new Error('World worker crashed'));
        }
        this.pendingWorkerRequests.clear();
        this.flushPendingChunksSync();
      };
    } catch {
      this.worker = null;
    }
  }

  private enqueueChunkInstall(cx: number, cy: number, cells: Uint32Array, dirtySave: boolean): void {
    const key = chunkKey(cx, cy);
    if (this.chunks.has(key) || this.pendingInstallKeys.has(key)) return;
    this.pendingInstallKeys.add(key);
    this.pendingChunkInstallQueue.push({ cx, cy, cells, dirtySave });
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
    this.installChunk(item.cx, item.cy, item.cells, item.dirtySave);
  }

  private flushPendingChunksSync(minAgeMs = 0): void {
    if (this.pendingChunks.size === 0) return;
    const now = performance.now();
    for (const [key, req] of Array.from(this.pendingChunks.entries())) {
      if (minAgeMs > 0 && now - req.requestedAt < minAgeMs) continue;
      this.pendingChunks.delete(key);
      if (this.chunks.has(key) || this.pendingInstallKeys.has(key)) continue;
      this.generateAndInstallChunkWithFallback(req.cx, req.cy, false);
    }
  }

  private generateAndInstallChunkWithFallback(cx: number, cy: number, immediate = true): void {
    const key = chunkKey(cx, cy);
    if (this.chunks.has(key)) return;
    const cells = generateChunkCells(cx, cy, this.worldConfig);
    if (immediate) {
      this.installChunk(cx, cy, cells, false);
    } else {
      this.enqueueChunkInstall(cx, cy, cells, false);
    }
    // Asynchronously apply any IndexedDB-persisted edits for this chunk without losing explored bits
    void this.saveManager.loadChunkFallback(WORLD_ID, cx, cy).then((savedCells) => {
      if (!savedCells || this.destroyed) return;
      const current = this.chunks.get(key);
      if (current) {
        if (!current.dirtyTerrain) {
          for (let i = 0; i < savedCells.length; i++) {
            savedCells[i] = (savedCells[i] | (current.cells[i] & EXPLORED_BIT_MASK)) >>> 0;
          }
          current.cells = savedCells;
          this.applyDepletedBouldersToChunk(current);
          current.dirtyMesh = true;
          current.dirtySectorMask = 0xffff;
          this.syncChunkToWorldMapCache(current);
          this.minimapDirty = true;
          this.staticLightsDirty = true;
          this.renderer.lighting.markDirty();
        }
        return;
      }
      // If still waiting in the frame-paced install queue, replace its cells before installation
      for (let q = 0; q < this.pendingChunkInstallQueue.length; q++) {
        const entry = this.pendingChunkInstallQueue[q];
        if (entry.cx === cx && entry.cy === cy) {
          entry.cells = savedCells;
          break;
        }
      }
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
    const info = await this.saveManager.requestPersistentStorage();
    this.storageUsedKb = info.usedKb;

    const saved = await this.saveManager.loadWorldMeta(WORLD_ID);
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
      this.greatBarrierUnlocked = Boolean(saved.greatBarrierUnlocked);
      this.pouches = normalizePouches(saved.player.pouches);
      const restoredStats = this.getPlayerStats();
      this.player.maxHp = restoredStats.maxHp;
      this.player.hp = Math.min(this.player.hp, restoredStats.maxHp);
      if (saved.cattle) {
        this.cattleData = {
          cattle: (saved.cattle.cattle ?? []).map((c) => ({ ...c })),
          troughs: (saved.cattle.troughs ?? []).map((t) => ({ ...t })),
          saps: (saved.cattle.saps ?? []).map((s) => ({ ...s })),
        };
      }
      const restoredWithSouls = this.getPlayerStats();
      this.player.maxHp = restoredWithSouls.maxHp;
      this.player.hp = Math.min(this.player.hp, restoredWithSouls.maxHp);
      if (saved.cookingPot) {
        this.cookingPot = {
          input1: saved.cookingPot.input1 ?? null,
          input2: saved.cookingPot.input2 ?? null,
          outputDish: saved.cookingPot.outputDish ?? null,
          outputCount: saved.cookingPot.outputCount ?? 0,
          xpAwarded: Boolean(saved.cookingPot.xpAwarded),
        };
      }
      if (saved.automation) {
        this.automation.deserialize(saved.automation);
      }
      this.depletedBoulderTiles = new Set(saved.depletedBoulderTiles ?? []);
      this.restorePersistedWorldMap(saved);
    }

    this.postWorker({
      type: 'INIT_WORLD',
      worldId: WORLD_ID,
      config: this.worldConfig,
    });

    await this.ensureSurroundingChunksImmediate();
    this.ensureChunksAround(this.player.x, this.player.y, false);
    if (!saved?.automation) {
      this.seedStarterOreBoulders();
    }
    this.revealExplorationAround(this.player.x, this.player.y, 9);
    this.seedInitialCavernSlimes();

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

  private seedInitialCavernSlimes(): void {
    const slimeDef = getEnemyDef('slime_ling');
    if (!slimeDef) return;
    const spots: [number, number][] = [
      [14, 10],
      [-14, 12],
      [8, -16],
    ];
    for (const [sx, sy] of spots) {
      if (isTileWalkable(this.getTile(sx, sy))) {
        this.spawnEnemy(slimeDef, sx + 0.5, sy + 0.5);
      }
    }
  }

  private async ensureSurroundingChunksImmediate(): Promise<void> {
    const pcx = worldToChunkCoord(Math.floor(this.player.x));
    const pcy = worldToChunkCoord(Math.floor(this.player.y));
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const cx = pcx + dx;
        const cy = pcy + dy;
        const key = chunkKey(cx, cy);
        if (this.chunks.has(key)) continue;

        let cells: Uint32Array | null = null;
        if (this.worker) {
          try {
            const res = await this.sendWorkerRequest(
              {
                type: 'LOAD_OR_GENERATE_CHUNK',
                requestId: ++this.workerRequestId,
                cx,
                cy,
              },
              undefined,
              2500,
            );
            if (res && res.type === 'CHUNK_DATA') {
              if (res.fromStorage) {
                cells = new Uint32Array(res.buffer);
              } else {
                // Worker generated fresh; check legacy IDB fallback in case OPFS had no file
                const idbCells = await this.saveManager.loadChunkFallback(WORLD_ID, cx, cy);
                cells = idbCells ?? new Uint32Array(res.buffer);
              }
            }
          } catch {
            cells = null;
          }
        }
        if (!cells) {
          const fallback = await this.saveManager.loadChunkFallback(WORLD_ID, cx, cy);
          cells = fallback ?? generateChunkCells(cx, cy, this.worldConfig);
        }
        this.installChunk(cx, cy, cells, false);
      }
    }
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

  private installChunk(cx: number, cy: number, cells: Uint32Array, dirtySave: boolean): void {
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
      generatedAt: performance.now(),
    };
    this.applyDepletedBouldersToChunk(chunk);
    this.chunks.set(key, chunk);
    this.syncChunkToWorldMapCache(chunk);
    this.renderer.syncChunk(chunk);
    this.minimapDirty = true;
    this.staticLightsDirty = true;
  }

  public setMinimapCanvas(canvas: HTMLCanvasElement | null): void {
    this.minimapCanvas = canvas;
    this.minimapDirty = true;
    this.renderMinimap();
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
      if (phase === 'paused') void this.saveAll(false);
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
      enemies: this.enemies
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
        const ovId = getOverlayId(this.getTile(tx, ty));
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

  public openChest(chestId: string): void {
    if (!this.chests.has(chestId)) return;
    this.openChestId = chestId;
    this.setActiveModal('inventory');
  }

  public startGame(newSeed?: number): void {
    this.userRequestedStart = true;
    this.audio.unlock();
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
    this.setPhase('playing');
  }

  public async resetWorldWithSeed(seed: number, enterPlaying = true): Promise<void> {
    this.audio.unlock();
    this.worldConfig = {
      ...DEFAULT_WORLD_CONFIG,
      seed: Math.floor(Math.abs(seed)) || 20260417,
      hardMode: this.worldConfig.hardMode ?? false,
    };
    this.saveManager.saveSettings({ muted: this.audio.isMuted(), lastSeed: this.worldConfig.seed });

    await this.saveManager.clearWorld(WORLD_ID);
    this.postWorker({ type: 'CLEAR_WORLD', requestId: ++this.workerRequestId });
    this.postWorker({ type: 'INIT_WORLD', worldId: WORLD_ID, config: this.worldConfig });

    this.chunks.clear();
    this.depletedBoulderTiles.clear();
    this.exploredMapChunks.clear();
    this.mapMarkers.clear();
    this.worldMapRevision += 1;
    this.pendingChunks.clear();
    this.pendingChunkInstallQueue = [];
    this.pendingInstallKeys.clear();
    this.wallDamage.clear();
    this.chests.clear();
    this.droppedItems = [];
    this.enemies = [];
    this.projectiles = [];
    this.defeatedBossIds.clear();
    this.socketedCoreIds.clear();
    this.unlockedSoulIds.clear();
    this.activeSoulIds.clear();
    this.greatBarrierUnlocked = false;
    this.cookingPot = { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
    this.automation.clear();
    this.pouches = createInitialPouches('small');
    this.cattleData = { cattle: [], troughs: [], saps: [] };
    this.activeBombs = [];
    this.mobSpawner.reset();
    this.renderer.clearChunks();
    this.player = this.createDefaultPlayer();
    this.playTimeSec = 0;
    this.hasExistingSave = false;
    this.activeModal = 'none';
    this.openChestId = null;
    this.input.setModalOpen(false);

    await this.ensureSurroundingChunksImmediate();
    this.seedStarterOreBoulders();
    this.revealExplorationAround(this.player.x, this.player.y, 9);
    this.seedInitialCavernSlimes();
    await this.saveAll(false);
    this.showToast(`新規ワールド生成 (Seed: ${this.worldConfig.seed})`);
    if (enterPlaying) {
      this.setPhase('playing');
    } else {
      this.emitHud(true);
    }
  }

  public async respawnAtCore(): Promise<void> {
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
    this.projectiles = [];
    // Despawn non-boss enemies crowding the sanctuary
    this.enemies = this.enemies.filter((e) => e.isBoss || Math.hypot(e.x, e.y) > 14);
    await this.ensureSurroundingChunksImmediate();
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
    this.saveManager.saveSettings({ muted: next, lastSeed: this.worldConfig.seed });
    this.emitHud(true);
  }

  public toggleHardMode(): void {
    this.worldConfig.hardMode = !this.worldConfig.hardMode;
    const isHard = Boolean(this.worldConfig.hardMode);
    for (const e of this.enemies) {
      if (e.state === 'dying') continue;
      const def = getEnemyDef(e.defId);
      if (def) {
        rescaleEnemyForHardMode(e, def, isHard);
      }
    }
    this.showToast(
      isHard
        ? 'ハードモード有効化 (敵HP/攻撃 2.0x · ボスドロップ 1.5x)'
        : '通常モードへ切替',
    );
    this.emitHud(true);
  }

  public selectHotbar(index: number): void {
    if (index < 0 || index >= 10) return;
    this.player.selectedHotbarIndex = index;
    this.emitHud(true);
  }

  public switchLoadout(index: number): void {
    if (index < 0 || index > 2) return;
    this.player.activeLoadoutIndex = index;
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.showToast(`装備セット ${index + 1} に切替`);
    this.emitHud(true);
  }

  private getPlayerStats() {
    return computePlayerStats(this.player, Array.from(this.activeSoulIds));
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

  public swapSlots(a: SlotLocationRef, b: SlotLocationRef): void {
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
      const def = getItemDef(slotA.itemId);
      if (!def?.equipSlot || (def.equipSlot !== b.slotKey && !(def.category === 'ring' && (b.slotKey === 'ring1' || b.slotKey === 'ring2')))) {
        this.showToast('その部位には装備できません');
        return;
      }
    }
    if (a.container === 'equip' && slotB) {
      const def = getItemDef(slotB.itemId);
      if (!def?.equipSlot || (def.equipSlot !== a.slotKey && !(def.category === 'ring' && (a.slotKey === 'ring1' || a.slotKey === 'ring2')))) {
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
        this.emitHud(true);
        return;
      }
    }

    this.writeSlot(a, slotB);
    this.writeSlot(b, slotA);
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.emitHud(true);
  }

  public quickEquipOrTransfer(ref: SlotLocationRef): void {
    const slot = this.readSlot(ref);
    if (!slot) return;
    const def = getItemDef(slot.itemId);
    if (!def) return;

    // 1. If clicking an equipped slot, move back to bag/hotbar preserving exact durability & reinforcement
    if (ref.container === 'equip') {
      let rem = transferSlotToSlots(this.player.inventory, slot);
      if (rem > 0) {
        rem = transferSlotToSlots(this.player.hotbar, { ...slot, count: rem });
      }
      if (rem === 0) {
        this.writeSlot(ref, null);
        const stats = this.getPlayerStats();
        this.player.maxHp = stats.maxHp;
        this.player.hp = Math.min(this.player.hp, stats.maxHp);
        this.emitHud(true);
      } else {
        this.showToast('インベントリに空きがありません');
      }
      return;
    }

    // 1.5 If clicking a pouch slot, move back to inventory/hotbar
    if (ref.container === 'pouch') {
      let rem = transferSlotToSlots(this.player.inventory, slot);
      if (rem > 0) rem = transferSlotToSlots(this.player.hotbar, { ...slot, count: rem });
      if (rem === 0) this.writeSlot(ref, null);
      else slot.count = rem;
      this.audio.playPickup();
      this.emitHud(true);
      return;
    }

    // 2. If chest is open and item is in bag/hotbar -> move to chest (or chest -> bag), preserving metadata
    if (this.openChestId) {
      const chest = this.chests.get(this.openChestId);
      if (chest) {
        if (ref.container === 'chest') {
          const rem = transferSlotToSlots(this.player.inventory, slot);
          if (rem === 0) this.writeSlot(ref, null);
          else slot.count = rem;
          this.emitHud(true);
          return;
        }
        if (!def.equipSlot) {
          const rem = transferSlotToSlots(chest.slots, slot);
          if (rem === 0) this.writeSlot(ref, null);
          else slot.count = rem;
          this.emitHud(true);
          return;
        }
      }
    }

    // 3. Equip armor / shield / ring directly into active loadout
    if (def.equipSlot) {
      const loadout = getActiveLoadout(this.player);
      let targetKey: EquipSlotKey = def.equipSlot;
      if (def.category === 'ring' && loadout.ring1 && !loadout.ring2) {
        targetKey = 'ring2';
      }
      const prev = loadout[targetKey];
      loadout[targetKey] = slot;
      this.writeSlot(ref, prev);
      const stats = this.getPlayerStats();
      this.player.maxHp = stats.maxHp;
      this.player.hp = Math.min(this.player.hp, stats.maxHp);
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
    if (amount <= 0) return;
    const res = addSkillXp(this.player.skills, skillId, amount);
    // Sync legacy mining/melee mirrors for HUD & saves
    this.player.miningLevel = this.player.skills.mining.level;
    this.player.miningXp = this.player.skills.mining.xp;
    this.player.miningXpNext = this.player.skills.mining.xpNext;
    this.player.meleeLevel = this.player.skills.melee.level;
    this.player.meleeXp = this.player.skills.melee.xp;

    if (res.leveledUp) {
      const def = getSkillDef(skillId);
      const stats = this.getPlayerStats();
      this.player.maxHp = stats.maxHp;
      this.audio.playCraftChime();
      const ptSuffix = res.newTalentPoints > 0 ? ` (+${res.newTalentPoints} タレントP)` : '';
      this.showToast(`${def.name}スキル Lv.${res.newLevel} に上昇!${ptSuffix}`);
    }
  }

  public allocateTalent(skillId: SkillId, talentId: string): void {
    const res = allocateTalentPoint(this.player.skills, skillId, talentId);
    if (!res.ok) {
      if (res.reason) this.showToast(res.reason);
      return;
    }
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.audio.playPickup();
    this.emitHud(true);
  }

  public resetSkillTalentsWithCoins(skillId: SkillId): void {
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
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.audio.playCraftChime();
    const def = getSkillDef(skillId);
    this.showToast(
      `${def.name}のタレントをリセット (${res.coinsSpent}古代コイン消費 / ${res.refundedPoints}P返還)`,
    );
    this.emitHud(true);
  }

  public setCookingInput(slotIndex: 1 | 2, itemId: string | null): void {
    if (itemId !== null) {
      const def = getItemDef(itemId);
      if (!def || !def.isCookable) return;
    }
    if (slotIndex === 1) this.cookingPot.input1 = itemId;
    else this.cookingPot.input2 = itemId;
    this.emitHud(true);
  }

  public cookInPot(): void {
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

    this.audio.playCraftChime();
    this.showToast(
      `${dish.dishName} ×${count} が完成! 手動で取り出すと調理XP +1`,
    );
    this.emitHud(true);
  }

  public takeCookedDish(): void {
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
    this.audio.playPickup();
    const xpSuffix = grantXpNow ? ' / 調理XP +1' : '';
    this.showToast(
      remaining > 0
        ? `${dish.dishName} ×${added} を取り出しました (残 ${remaining}個${xpSuffix})`
        : `${dish.dishName} ×${added} を取り出しました${grantXpNow ? ' (調理XP +1)' : ''}`,
    );
    this.emitHud(true);
  }

  public getWorldMapRevision(): number {
    return this.worldMapRevision;
  }

  public getWorldMapData(): {
    revision: number;
    exploredChunks: Array<{ cx: number; cy: number; colors: Uint32Array; revision: number }>;
    markers: WorldMapMarker[];
    playerX: number;
    playerY: number;
    bossSummaries: BossStatusSummary[];
    seed: number;
    worldConfig: WorldConfig;
  } {
    return {
      revision: this.worldMapRevision,
      exploredChunks: Array.from(this.exploredMapChunks.values()),
      markers: Array.from(this.mapMarkers.values()),
      playerX: this.player.x,
      playerY: this.player.y,
      bossSummaries: this.buildBossSummaries(),
      seed: this.worldConfig.seed,
      worldConfig: this.worldConfig,
    };
  }

  private serializeExploredMapChunks(): SavedExploredMapChunk[] {
    const out: SavedExploredMapChunk[] = [];
    for (const entry of this.exploredMapChunks.values()) {
      let hasAny = false;
      for (let i = 0; i < entry.colors.length; i++) {
        if (entry.colors[i] !== 0) {
          hasAny = true;
          break;
        }
      }
      if (!hasAny) continue;
      out.push({
        cx: entry.cx,
        cy: entry.cy,
        base64: encodeUint32ToBase64(entry.colors),
      });
    }
    return out;
  }

  private restorePersistedWorldMap(saved: SavedWorldMeta): void {
    this.exploredMapChunks.clear();
    this.mapMarkers.clear();
    if (saved.exploredMapChunks) {
      for (const entry of saved.exploredMapChunks) {
        const colors = decodeBase64ToUint32(entry.base64, CHUNK_SIZE * CHUNK_SIZE);
        if (!colors) continue;
        this.exploredMapChunks.set(chunkKey(entry.cx, entry.cy), {
          cx: entry.cx,
          cy: entry.cy,
          colors,
          revision: 1,
        });
      }
    }
    if (saved.mapMarkers) {
      for (const m of saved.mapMarkers) {
        this.mapMarkers.set(`${m.tx},${m.ty}`, { ...m });
      }
    }
    // Reconstruct key base markers from persisted entities in case older saves omitted mapMarkers
    for (const chest of this.chests.values()) {
      this.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest);
    }
    for (const trough of this.cattleData.troughs) {
      this.syncMarkerAt(trough.tx, trough.ty, OverlayId.FeedingTrough);
    }
    for (const furn of this.automation.furnaces.values()) {
      this.syncMarkerAt(furn.tx, furn.ty, OverlayId.Furnace);
    }
    this.worldMapRevision += 1;
  }

  private cellToPackedMapColor(cell: number): number {
    if (!isCellExplored(cell)) return 0;
    const ovId = getOverlayId(cell);
    if (ovId !== OverlayId.None) {
      const ovCol = OVERLAY_MAP_COLOR_LUT[ovId];
      if (ovCol !== 0) return ovCol;
    }
    const wallId = getWallId(cell);
    if (wallId !== WallId.None) {
      return WALL_MAP_COLOR_LUT[wallId] || WALL_MAP_COLOR_LUT[1];
    }
    return GROUND_MAP_COLOR_LUT[getGroundId(cell)] || GROUND_MAP_COLOR_LUT[0];
  }

  private syncMarkerAt(tx: number, ty: number, ovId: OverlayId): void {
    const key = `${tx},${ty}`;
    if (ovId === OverlayId.WoodenChest) {
      const chest = this.chests.get(`chest_${tx}_${ty}`);
      this.mapMarkers.set(key, {
        kind: 'chest',
        tx,
        ty,
        label: chest?.label ?? 'チェスト',
      });
    } else if (ovId === OverlayId.CookingPot) {
      this.mapMarkers.set(key, {
        kind: 'cooking_pot',
        tx,
        ty,
        label: '調理鍋',
      });
    } else if (ovId >= OverlayId.Furnace && ovId <= OverlayId.WorkbenchSolar) {
      const def = getOverlayDef(ovId);
      this.mapMarkers.set(key, {
        kind: 'station',
        tx,
        ty,
        label: def?.name ?? '作業台',
      });
    } else if (ovId === OverlayId.FeedingTrough) {
      this.mapMarkers.set(key, {
        kind: 'ranch',
        tx,
        ty,
        label: '牧場（餌箱）',
      });
    } else {
      this.mapMarkers.delete(key);
    }
  }

  private syncChunkToWorldMapCache(chunk: ChunkData): void {
    let entry = this.exploredMapChunks.get(chunk.key);
    if (!entry) {
      entry = {
        cx: chunk.cx,
        cy: chunk.cy,
        colors: new Uint32Array(CHUNK_SIZE * CHUNK_SIZE),
        revision: 0,
      };
      this.exploredMapChunks.set(chunk.key, entry);
    }
    const baseTx = chunk.cx * CHUNK_SIZE;
    const baseTy = chunk.cy * CHUNK_SIZE;
    let anyChanged = false;
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = localIndex(lx, ly);
        const cell = chunk.cells[idx];
        const col = this.cellToPackedMapColor(cell);
        if (entry.colors[idx] !== col) {
          entry.colors[idx] = col;
          anyChanged = true;
        }
        const ovId = getOverlayId(cell);
        if (
          ovId === OverlayId.WoodenChest ||
          ovId === OverlayId.CookingPot ||
          ovId === OverlayId.FeedingTrough ||
          (ovId >= OverlayId.Furnace && ovId <= OverlayId.WorkbenchSolar)
        ) {
          this.syncMarkerAt(baseTx + lx, baseTy + ly, ovId);
        }
      }
    }
    if (anyChanged || entry.revision === 0) {
      entry.revision += 1;
      this.worldMapRevision += 1;
    }
  }

  private updateWorldMapTile(tx: number, ty: number, cell: number, bumpGlobalRevision = true): void {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    const key = chunkKey(cx, cy);
    let entry = this.exploredMapChunks.get(key);
    if (!entry) {
      entry = { cx, cy, colors: new Uint32Array(CHUNK_SIZE * CHUNK_SIZE), revision: 0 };
      this.exploredMapChunks.set(key, entry);
    }
    const idx = localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty));
    const nextColor = this.cellToPackedMapColor(cell);
    if (entry.colors[idx] !== nextColor) {
      entry.colors[idx] = nextColor;
      entry.revision += 1;
    }
    this.syncMarkerAt(tx, ty, getOverlayId(cell));
    if (bumpGlobalRevision) {
      this.worldMapRevision += 1;
    }
  }

  private consumeItemSlot(ref: SlotLocationRef, def: NonNullable<ReturnType<typeof getItemDef>>): void {
    const slot = this.readSlot(ref);
    if (!slot) return;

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
      this.audio.playPickup();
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
    this.audio.playPickup();
    const permMsg = permGained > 0 ? ` / 永続最大HP +${permGained}` : '';
    this.showToast(`${def.name}を使用 (HP +${hpHeal} / 満腹 +${hungerGain}${permMsg})`);
    this.emitHud(true);
  }

  public renameChest(chestId: string, label: string): void {
    const chest = this.chests.get(chestId);
    if (!chest) return;
    chest.label = label.trim().slice(0, 20) || '木製チェスト';
    this.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest);
    this.emitHud(true);
  }

  public depositAllToOpenChest(): void {
    if (!this.openChestId) return;
    const chest = this.chests.get(this.openChestId);
    if (!chest) return;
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
      this.audio.playPickup();
      this.showToast(`${moved}枠をチェストへ格納しました`);
      this.emitHud(true);
    }
  }

  private getCraftingOrigin(): { x: number; y: number } {
    return this.craftStationCoords ?? { x: Math.floor(this.player.x), y: Math.floor(this.player.y) };
  }

  public getNearbyChestsForCrafting(): ChestEntity[] {
    const origin = this.getCraftingOrigin();
    return findNearbyEligibleChests(origin.x, origin.y, Array.from(this.chests.values()));
  }

  public craftById(recipeId: string): void {
    const recipe = RECIPE_DEFS.get(recipeId);
    if (!recipe) return;
    if (!isRecipeAllowedAtStation(recipe, this.craftStationKind, this.craftStationTier)) {
      this.showToast('現在の作業台ではこのレシピを製作できません');
      return;
    }
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = craftRecipe(recipe, this.player, nearbyChests, this.pouches);
    if (res.ok) {
      this.grantSkillXp('crafting', 3);
      const outName = getItemDef(recipe.outputItemId)?.name ?? recipe.outputItemId;
      this.audio.playCraftChime();
      this.showToast(`${outName} ×${recipe.outputCount} を製作しました`);
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public reinforceByRef(ref: SlotLocationRef): void {
    const slot = this.readSlot(ref);
    if (!slot) return;
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = reinforceEquipmentSlot(slot, this.player, nearbyChests, this.pouches);
    if (res.ok) {
      this.grantSkillXp('crafting', 5);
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
    if (this.automation.setArmFilter(armKey, filterItemId)) {
      const label = filterItemId ? (getItemDef(filterItemId)?.name ?? filterItemId) : '全アイテム許可';
      this.showToast(`ロボットアームのフィルタを設定: ${label}`);
      this.emitHud(true);
    }
  }

  public grantAutomationKit(): void {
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
    this.audio.playCraftChime();
    this.showToast('Phase 4 自動化・論理回路キット一式を付与しました (Rキーで回転)');
    this.emitHud(true);
  }

  public buildDemoFactory(): void {
    // Build a complete live automated mining -> smelting -> chest factory beside the Sanctuary (x=6..13, y=-5..-2)
    this.ensureChunksAround(9, -4, true);
    const clearFloor = (tx: number, ty: number) => {
      const cell = this.getTile(tx, ty);
      const flags = (cell >>> 28) & 0x0f;
      this.automation.removeDevice(tx, ty);
      this.automation.unregisterFurnace(tx, ty);
      const oldChestId = `chest_${tx}_${ty}`;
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
    this.droppedItems.push({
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
    this.audio.playCoreAwaken();
    this.showToast('聖域横に完全自動精錬工場を構築しました!');
    this.emitHud(true);
  }

  public simulateAutomationOffline(hours = 1): void {
    const dtSec = Math.max(60, hours * 3600);
    this.automation.settleElapsedTime(dtSec, this.getAutomationTickContext());
    this.playTimeSec += dtSec;
    this.audio.playCraftChime();
    this.showToast(`オフライン精算完了 (+${hours}時間分の自動採掘・搬送・精錬を反映)`);
    this.emitHud(true);
  }

  // ===== PHASE 5 PUBLIC APIs: Pouches, 7-Species Ranching, Bombs & Boss Souls =====

  public storeToPouches(): void {
    const moved = storeMatchingItemsToPouches(this.player, this.pouches);
    if (moved > 0) {
      this.audio.playPickup();
      this.showToast(`${moved}枠を専用ポーチへ自動収納しました`);
      this.emitHud(true);
    } else {
      this.showToast('収納対象の鉱石・種・魚・貴重品がありません');
    }
  }

  public upgradePouch(kind: PouchKind): void {
    const nearbyChests = this.getNearbyChestsForCrafting();
    const res = upgradePouchTier(this.pouches, kind, this.player, nearbyChests);
    if (res.ok && res.nextTier) {
      const tierLabel = res.nextTier === 'large' ? '大 (10枠)' : '中 (8枠)';
      this.audio.playCraftChime();
      this.showToast(`${POUCH_LABELS[kind].name}を${tierLabel}に拡張しました!`);
      this.emitHud(true);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  public toggleBossSoul(soulId: string): void {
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
    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);
    this.audio.playPickup();
    this.emitHud(true);
  }

  public grantPhase5Kit(): void {
    addItemToPlayer(this.player, 'bomb_basic', 8);
    addItemToPlayer(this.player, 'bomb_large', 4);
    addItemToPlayer(this.player, 'bomb_void', 2);
    addItemToPlayer(this.player, 'feeding_trough', 2);
    addItemToPlayer(this.player, 'hardened_sap', 2);
    addItemToPlayer(this.player, 'live_bug', 12);
    addItemToPlayer(this.player, 'glow_kelp', 12);
    addItemToPlayer(this.player, 'cave_berry_seed', 6);
    addItemToPlayer(this.player, 'glow_kelp_seed', 6);
    addItemToPlayer(this.player, 'abyssal_fish', 3);
    addItemToPlayer(this.player, 'ancient_gem', 4);
    addItemToPlayer(this.player, 'ranch_wool', 6);
    this.audio.playCraftChime();
    this.showToast('Phase 5 牧場・爆弾・ポーチ収納アイテム一式を付与しました!');
    this.emitHud(true);
  }

  public buildDemoRanchBesideSanctuary(): void {
    const anchorX = -8;
    const anchorY = 7;
    this.ensureChunksAround(anchorX, anchorY, true);

    const inDemoZone = (x: number, y: number): boolean =>
      x >= anchorX - 4 && x <= anchorX + 4.99 && y >= anchorY - 3 && y <= anchorY + 3.99;

    // Clean up any legacy ranch_* marker keys so syncMarkerAt owns all FeedingTrough markers
    for (const key of Array.from(this.mapMarkers.keys())) {
      if (key.startsWith('ranch_')) {
        this.mapMarkers.delete(key);
      }
    }

    for (let ty = anchorY - 3; ty <= anchorY + 3; ty++) {
      for (let tx = anchorX - 4; tx <= anchorX + 4; tx++) {
        const prevCell = this.getTile(tx, ty);
        const prevOv = getOverlayId(prevCell);
        this.automation.boulders.delete(tileKey(tx, ty));
        if (overlayToDeviceKind(prevOv)) {
          this.automation.removeDevice(tx, ty);
        } else if (prevOv === OverlayId.Furnace) {
          this.automation.unregisterFurnace(tx, ty);
        } else if (prevOv === OverlayId.WoodenChest) {
          const cid = `chest_${tx}_${ty}`;
          if (this.openChestId === cid) this.openChestId = null;
          this.chests.delete(cid);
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
    this.audio.playCoreAwaken();
    this.showToast('聖域南西に全7種家畜牧場を構築しました!');
    this.emitHud(true);
  }

  public handFeedCattle(cattleId: string): void {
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
    this.audio.playPickup();
    this.renderer.spawnParticles(c.x, 0.55, c.y, '#4ade80', 8, 2.2);
    this.showToast(`${c.name}に${getItemDef(availableFeed)?.name ?? '餌'}を与えました!`);
    this.emitHud(true);
  }

  public toggleCattleBreeding(cattleId: string): void {
    const c = this.cattleData.cattle.find((x) => x.id === cattleId);
    if (!c) return;
    c.breedingEnabled = !c.breedingEnabled;
    this.showToast(`${c.name}の繁殖フラグ: ${c.breedingEnabled ? 'ON' : 'OFF'}`);
    this.emitHud(true);
  }

  public stockTrough(troughKey: string, itemId: string, amount = 5): void {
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
    this.audio.playPickup();
    this.showToast(`餌箱に${getItemDef(itemId)?.name ?? itemId} ×${stockRes.added} を補充しました`);
    this.emitHud(true);
  }

  public simulateRanchTime(minutes = 20): void {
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
          this.droppedItems.push({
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

    this.audio.playCraftChime();
    const parts: string[] = [`+${minutes}分精算`];
    if (totalItems > 0) parts.push(`産物 ×${totalItems}`);
    if (res.bornBabies.length > 0) parts.push(`子家畜誕生 ×${res.bornBabies.length}`);
    if (res.grownIds.length > 0) parts.push(`成体成長 ×${res.grownIds.length}`);
    this.showToast(`牧場精算完了 (${parts.join(' / ')})`);
    this.emitHud(true);
  }

  public setTimeScale(scale: number): void {
    this.timeScale = scale;
    this.logicAccum = 0;
    this.showToast(`時間倍率: ${scale}x`);
  }

  public async teleportTo(
    tx: number,
    ty: number,
    options?: { bypassBarrierLock?: boolean },
  ): Promise<void> {
    if (!options?.bypassBarrierLock && !this.greatBarrierUnlocked && Math.hypot(tx, ty) >= 450) {
      this.showToast('大障壁が封印されているため、外周エリアへは移動できません');
      return;
    }
    this.player.x = tx + 0.5;
    this.player.y = ty + 0.5;
    await this.ensureSurroundingChunksImmediate();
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
    this.ensureNearbyBossesSpawned();
    const biome = getBiomeAt(tx, ty, this.worldConfig);
    this.showToast(`${biome.name} (${tx}, ${ty}) へ移動`);
    this.emitHud(true);
  }

  public async saveAll(notify = true): Promise<void> {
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
      exploredMapChunks: this.serializeExploredMapChunks(),
      mapMarkers: Array.from(this.mapMarkers.values()),
      depletedBoulderTiles: Array.from(this.depletedBoulderTiles),
    };
    const metaSaved = await this.saveManager.saveWorldMeta(meta);
    let chunkSaveFailures = 0;
    const useOpfsSingleWrite = this.opfsAvailable && Boolean(this.worker);

    for (const chunk of this.chunks.values()) {
      if (!chunk.dirtySave) continue;
      if (useOpfsSingleWrite) {
        const workerCopy = chunk.cells.slice();
        this.postWorker(
          { type: 'SAVE_CHUNK', cx: chunk.cx, cy: chunk.cy, buffer: workerCopy.buffer as ArrayBuffer },
          [workerCopy.buffer as ArrayBuffer],
        );
        chunk.dirtySave = false;
      } else {
        const idbCopy = chunk.cells.slice();
        const chunkSaved = await this.saveManager.saveChunkFallback(WORLD_ID, chunk.cx, chunk.cy, idbCopy);
        if (chunkSaved) {
          chunk.dirtySave = false;
        } else {
          chunkSaveFailures++;
        }
      }
    }

    if (metaSaved) {
      this.hasExistingSave = true;
      this.lastSavedAt = now;
    }
    this.storageUsedKb = await this.saveManager.getStorageUsageKb();
    if (!metaSaved || chunkSaveFailures > 0) {
      this.showToast('一部データの保存に失敗しました（ストレージ容量を確認してください）');
    } else if (notify) {
      this.showToast('ワールドを保存しました');
    }
    this.emitHud(true);
  }

  public async exportSaveFile(): Promise<void> {
    await this.saveAll(false);
    const meta = await this.saveManager.loadWorldMeta(WORLD_ID);
    if (!meta) return;

    const map = new Map<string, { cx: number; cy: number; buffer: ArrayBuffer }>();

    // Fetch OPFS-persisted chunks from worker when available
    if (this.opfsAvailable && this.worker) {
      try {
        const res = await this.sendWorkerRequest(
          { type: 'EXPORT_ALL_CHUNKS', requestId: ++this.workerRequestId },
          undefined,
          8000,
        );
        if (res && res.type === 'ALL_CHUNKS_EXPORTED') {
          for (const c of res.chunks) {
            map.set(chunkKey(c.cx, c.cy), c);
          }
        }
      } catch {
        // Fall through to IDB + in-memory chunks
      }
    }

    const storedChunks = await this.saveManager.listAllFallbackChunks(WORLD_ID);
    for (const c of storedChunks) {
      const k = chunkKey(c.cx, c.cy);
      if (!map.has(k)) {
        map.set(k, c);
      }
    }
    for (const c of this.chunks.values()) {
      map.set(c.key, { cx: c.cx, cy: c.cy, buffer: c.cells.slice().buffer as ArrayBuffer });
    }

    const blob = await serializeSaveBundleToGzip(meta, Array.from(map.values()));
    triggerFileDownload(blob, `abyssal-core-${this.worldConfig.seed}.abyssal.gzip`);
    this.showToast('セーブデータを書き出しました');
  }

  public async importSaveFile(file: File): Promise<void> {
    try {
      const { meta, chunks } = await parseImportedSaveFile(file);
      await this.saveManager.clearWorld(WORLD_ID);
      await this.saveManager.saveWorldMeta(meta);

      this.worldConfig = { ...DEFAULT_WORLD_CONFIG, hardMode: false, ...meta.config };
      this.postWorker({ type: 'CLEAR_WORLD', requestId: ++this.workerRequestId });
      this.postWorker({ type: 'INIT_WORLD', worldId: WORLD_ID, config: this.worldConfig });

      const base = this.createDefaultPlayer();
      const restoredSkills = normalizeSkillsState(meta.player.skills);
      this.player = {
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
      };
      this.chests.clear();
      for (const c of meta.chests ?? []) this.chests.set(c.id, c);
      this.defeatedBossIds = new Set(meta.defeatedBossIds ?? []);
      this.socketedCoreIds = new Set(meta.socketedCoreIds ?? []);
      this.unlockedSoulIds = new Set(meta.unlockedSoulIds ?? []);
      this.activeSoulIds = new Set(meta.activeSoulIds ?? []);
      this.greatBarrierUnlocked = Boolean(meta.greatBarrierUnlocked);
      this.pouches = normalizePouches(meta.player.pouches);
      const importedStats = this.getPlayerStats();
      this.player.maxHp = importedStats.maxHp;
      this.player.hp = Math.min(this.player.hp, importedStats.maxHp);
      this.cattleData = meta.cattle
        ? {
            cattle: (meta.cattle.cattle ?? []).map((c) => ({ ...c })),
            troughs: (meta.cattle.troughs ?? []).map((t) => ({ ...t })),
            saps: (meta.cattle.saps ?? []).map((s) => ({ ...s })),
          }
        : { cattle: [], troughs: [], saps: [] };
      this.activeBombs = [];
      const importedSoulStats = this.getPlayerStats();
      this.player.maxHp = importedSoulStats.maxHp;
      this.player.hp = Math.min(this.player.hp, importedSoulStats.maxHp);
      this.cookingPot = meta.cookingPot
        ? {
            input1: meta.cookingPot.input1 ?? null,
            input2: meta.cookingPot.input2 ?? null,
            outputDish: meta.cookingPot.outputDish ?? null,
            outputCount: meta.cookingPot.outputCount ?? 0,
            xpAwarded: Boolean(meta.cookingPot.xpAwarded),
          }
        : { input1: null, input2: null, outputDish: null, outputCount: 0, xpAwarded: false };
      this.automation.deserialize(meta.automation);
      this.depletedBoulderTiles = new Set(meta.depletedBoulderTiles ?? []);
      this.mobSpawner.reset();
      this.playTimeSec = meta.playTimeSec ?? 0;
      this.hasExistingSave = true;
      this.lastSavedAt = meta.savedAt;
      this.activeModal = 'none';
      this.openChestId = null;
      this.craftStationCoords = null;
      this.input.setModalOpen(false);

      this.chunks.clear();
      this.restorePersistedWorldMap(meta);
      this.pendingChunks.clear();
      this.pendingChunkInstallQueue = [];
      this.pendingInstallKeys.clear();
      this.wallDamage.clear();
      this.droppedItems = [];
      this.enemies = [];
      this.projectiles = [];
      this.renderer.clearChunks();

      const workerImportChunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
      const workerTransfers: Transferable[] = [];
      for (const entry of chunks) {
        const cells = new Uint32Array(entry.buffer);
        await this.saveManager.saveChunkFallback(WORLD_ID, entry.cx, entry.cy, cells.slice());
        const workerBuf = cells.slice().buffer as ArrayBuffer;
        workerImportChunks.push({ cx: entry.cx, cy: entry.cy, buffer: workerBuf });
        workerTransfers.push(workerBuf);
        this.installChunk(entry.cx, entry.cy, cells, false);
      }

      if (this.worker && workerImportChunks.length > 0) {
        try {
          await this.sendWorkerRequest(
            {
              type: 'IMPORT_CHUNKS',
              requestId: ++this.workerRequestId,
              chunks: workerImportChunks,
            },
            workerTransfers,
          );
        } catch {
          // IndexedDB fallback already persisted every imported chunk
        }
      }

      await this.ensureSurroundingChunksImmediate();
      this.revealExplorationAround(this.player.x, this.player.y, 9);
      this.showToast('セーブデータを復元しました');
      this.setPhase('playing');
    } catch (err) {
      this.showToast(err instanceof Error ? err.message : 'インポートに失敗しました');
    }
  }

  private showToast(msg: string): void {
    this.toastMessage = msg;
    this.toastUntilSec = this.elapsedRealSec + 2.8;
    this.emitHud(true);
  }

  private getChunk(cx: number, cy: number): ChunkData | undefined {
    return this.chunks.get(chunkKey(cx, cy));
  }

  public getTile(tx: number, ty: number): number {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    let chunk = this.getChunk(cx, cy);
    if (!chunk) {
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
    chunk.cells[localIndex(lx, ly)] = cell;
    chunk.dirtyMesh = true;
    chunk.dirtySave = true;
    chunk.dirtyTerrain = true;
    chunk.dirtySectorMask = (chunk.dirtySectorMask ?? 0) | (1 << ((ly >> 4) * 4 + (lx >> 4)));
    this.updateWorldMapTile(tx, ty, cell, true);
    this.staticLightsDirty = true;
    this.renderer.lighting.markDirty();
  }

  private ensureChunksAround(wx: number, wy: number, syncImmediate = false): void {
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
          this.pendingChunks.delete(key);
          this.generateAndInstallChunkWithFallback(cx, cy, true);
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
          });
        }
      }
    }

    const useOpfsSingleWrite = this.opfsAvailable && Boolean(this.worker);
    for (const [key, chunk] of this.chunks.entries()) {
      if (Math.abs(chunk.cx - pcx) > 3 || Math.abs(chunk.cy - pcy) > 3) {
        if (chunk.dirtySave) {
          if (useOpfsSingleWrite) {
            const workerCopy = chunk.cells.slice();
            this.postWorker(
              { type: 'SAVE_CHUNK', cx: chunk.cx, cy: chunk.cy, buffer: workerCopy.buffer as ArrayBuffer },
              [workerCopy.buffer as ArrayBuffer],
            );
          } else {
            const idbCopy = chunk.cells.slice();
            void this.saveManager.saveChunkFallback(WORLD_ID, chunk.cx, chunk.cy, idbCopy);
          }
        }
        this.renderer.removeChunk(key);
        this.chunks.delete(key);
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
          this.updateWorldMapTile(tx, ty, nextCell, false);
          changed = true;
        }
      }
    }
    if (changed) {
      this.worldMapRevision += 1;
      this.minimapDirty = true;
    }
  }

  private consumeSelectedHotbar(amount = 1): void {
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    if (!slot) return;
    slot.count -= amount;
    if (slot.count <= 0) {
      this.player.hotbar[this.player.selectedHotbarIndex] = null;
    }
  }

  private spawnEnemy(def: EnemyDef, x: number, y: number): EnemyInstance {
    const scaled = getScaledEnemyStats(def, Boolean(this.worldConfig.hardMode));
    const inst: EnemyInstance = {
      uid: this.nextEnemyUid++,
      defId: def.id,
      name: def.name,
      isBoss: def.isBoss,
      policy: def.policy,
      x,
      y,
      homeX: x,
      homeY: y,
      vx: 0,
      vy: 0,
      hp: scaled.maxHp,
      maxHp: scaled.maxHp,
      damage: scaled.damage,
      armor: def.armor,
      speed: def.speed,
      radius: def.radius,
      state: 'idle',
      stateTimer: 0,
      cooldownTimer: 0.6,
      hitFlashTimer: 0,
      dyingTimer: 0,
      telegraphX: x,
      telegraphY: y,
      telegraphRadius: 0,
      orbitAngle: Math.random() * Math.PI * 2,
    };
    this.enemies.push(inst);
    return inst;
  }

  private ensureNearbyBossesSpawned(): void {
    for (const bossDef of ALL_BOSSES) {
      if (this.defeatedBossIds.has(bossDef.id)) continue;
      if (this.enemies.some((e) => e.defId === bossDef.id)) continue;
      const anchor = getBossSpawnAnchorForConfig(bossDef.id, this.worldConfig) ?? bossDef.spawnAnchor;
      if (!anchor) continue;
      const dist = Math.hypot(this.player.x - anchor.x, this.player.y - anchor.y);
      if (dist <= 28) {
        this.spawnEnemy(bossDef, anchor.x + 0.5, anchor.y + 0.5);
        this.audio.playBossRoar();
        this.showToast(`強敵出現: ${bossDef.name}!`);
      }
    }
  }

  private scheduleNextFrame(): void {
    if (this.destroyed) return;
    if (this.renderer.isSoftwareGl) {
      const gl = this.renderer.renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (this.destroyed) return;
        const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
        if (status === gl.UNSIGNALED) {
          this.frameHandle = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          this.frameHandle = window.setTimeout(() => this.tick(), 65);
        }
      };
      this.frameHandle = window.setTimeout(poll, 5);
    } else {
      this.frameHandle = requestAnimationFrame(() => this.tick());
    }
  }

  private tick(): void {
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
      if (this.hitstopSec > 0) {
        this.hitstopSec = Math.max(0, this.hitstopSec - dt);
      } else {
        // Silky native-framerate (60/120/144Hz) player locomotion & smooth timers
        this.stepPlayerMovement(dt);

        // Fixed 20Hz world/AI simulation with prev-position snapshots for smooth interpolation
        this.logicAccum += dt * this.timeScale;
        const maxSteps = this.timeScale > 1 ? Math.min(20, Math.ceil(this.timeScale)) : 6;
        let steps = 0;
        while (this.logicAccum >= LOGIC_DT && steps < maxSteps) {
          this.snapshotEnemyPositions();
          this.stepSimulation(LOGIC_DT);
          this.logicAccum -= LOGIC_DT;
          steps++;
        }
        if (this.logicAccum > LOGIC_DT * 1.5) {
          this.logicAccum = LOGIC_DT * 1.5;
        }
      }
      this.handlePointerAimAndActions(dt);
    } else {
      this.player.vx = 0;
      this.player.vy = 0;
      this.player.blocking = false;
      this.renderer.updateHoverCursor(null, null, false, false);
    }

    for (const chunk of this.chunks.values()) {
      if (chunk.dirtyMesh) {
        this.renderer.syncChunk(chunk);
        this.staticLightsDirty = true;
        this.renderer.lighting.markDirty();
      }
    }

    const focusX = this.phase === 'title' ? 0.5 : this.player.x;
    const focusY = this.phase === 'title' ? 0.5 : this.player.y;
    const biome = getBiomeAt(Math.floor(focusX), Math.floor(focusY), this.worldConfig);
    this.collectVisibleLights(focusX, focusY);

    const interpAlpha = Math.max(0, Math.min(1, this.logicAccum / LOGIC_DT));
    this.renderer.updateDroppedItems(this.droppedItems, this.elapsedRealSec, interpAlpha);
    this.renderer.updateEnemies(
      this.enemies,
      this.elapsedRealSec,
      dt,
      this.enemyPrevPos,
      interpAlpha,
    );
    this.renderer.updateProjectiles(this.projectiles, interpAlpha);
    this.renderer.updateAutomation(
      this.automation.devices,
      this.automation.boulders,
      this.elapsedRealSec,
      dt,
    );
    this.renderer.updateCattleAndBombs(
      this.cattleData.cattle,
      this.activeBombs,
      this.elapsedRealSec,
    );
    this.renderer.updateCoreRelics(
      Array.from(this.socketedCoreIds),
      this.greatBarrierUnlocked,
      this.elapsedRealSec,
    );
    this.renderer.updateVisuals(
      this.phase,
      this.player,
      biome.ambientLight,
      this.lightsCache,
      (tx, ty) => doesTileBlockLight(this.getTile(tx, ty)) || this.automation.isDoorBlocking(tx, ty),
      dt,
      this.elapsedRealSec,
    );

    if (this.minimapDirty && now - this.lastMinimapRenderMs > 180) {
      this.renderMinimap();
      this.minimapDirty = false;
      this.lastMinimapRenderMs = now;
    }

    if (now - this.lastHudEmit > 250) {
      this.emitHud(false);
      this.lastHudEmit = now;
    }
    if (now - this.lastDebugEmit > 250) {
      this.emitDebug();
      this.lastDebugEmit = now;
    }

    this.scheduleNextFrame();
  }

  private snapshotEnemyPositions(): void {
    this.enemyPrevPos.clear();
    for (const e of this.enemies) {
      this.enemyPrevPos.set(e.uid, { x: e.x, y: e.y });
    }
  }

  private stepPlayerMovement(dt: number): void {
    if (this.actionCooldownSec > 0) this.actionCooldownSec = Math.max(0, this.actionCooldownSec - dt);
    if (this.player.swingTimer > 0) this.player.swingTimer = Math.max(0, this.player.swingTimer - dt);
    if (this.player.invulnTimer > 0) this.player.invulnTimer = Math.max(0, this.player.invulnTimer - dt);

    const stats = this.getPlayerStats();
    this.player.maxHp = stats.maxHp;
    this.player.hp = Math.min(this.player.hp, stats.maxHp);

    // 360-degree Shield Block when holding Space with a shield equipped
    this.player.blocking = this.input.isBlockHeld() && stats.hasShield;

    // Framerate-independent exponential velocity smoothing (silky 60/120/144Hz response)
    const move = this.input.getMoveVector();
    const baseSpeed = PLAYER_SPEED * stats.moveSpeedMultiplier;
    const moveSpeed = this.player.blocking ? baseSpeed * 0.58 : baseSpeed;
    const accelAlpha = 1 - Math.exp(-16 * dt);
    this.player.vx += (move.x * moveSpeed - this.player.vx) * accelAlpha;
    this.player.vy += (move.y * moveSpeed - this.player.vy) * accelAlpha;
    if (Math.abs(this.player.vx) < 0.01) this.player.vx = 0;
    if (Math.abs(this.player.vy) < 0.01) this.player.vy = 0;

    const prevX = this.player.x;
    const prevY = this.player.y;

    const nextX = this.player.x + this.player.vx * dt;
    if (this.canEntityOccupy(nextX, this.player.y, PLAYER_RADIUS)) {
      this.player.x = nextX;
    } else {
      this.player.vx = 0;
    }

    const nextY = this.player.y + this.player.vy * dt;
    if (this.canEntityOccupy(this.player.x, nextY, PLAYER_RADIUS)) {
      this.player.y = nextY;
    } else {
      this.player.vy = 0;
    }

    const movedDist = Math.hypot(this.player.x - prevX, this.player.y - prevY);
    if (movedDist > 0.0005) {
      if (Math.hypot(move.x, move.y) > 0.1) {
        this.player.facingX = move.x;
        this.player.facingY = move.y;
      }
      this.footstepAccum += movedDist;
      if (this.footstepAccum >= 1.1) {
        this.footstepAccum = 0;
        this.audio.playFootstep();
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
        this.minimapDirty = true;
      }
    }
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

    // Armor-ignoring lava hazard check
    const standingGround = getGroundId(this.getTile(Math.floor(this.player.x), Math.floor(this.player.y)));
    if (standingGround === GroundId.Lava) {
      this.envDamageAccum += dt;
      if (this.envDamageAccum >= 0.8) {
        this.envDamageAccum = 0;
        this.applyDamageToPlayer(14, true, false);
      }
    } else {
      this.envDamageAccum = 0;
    }

    // 2. Wall 5.0-second self-regeneration
    const healed = tickWallRegeneration(this.wallDamage, this.simTimeSec);
    for (const pos of healed) {
      const cell = this.getTile(pos.tx, pos.ty);
      if (getWallId(cell) !== WallId.None) {
        this.setTile(pos.tx, pos.ty, setCellDamageStage(cell, 0));
      }
    }

    // 3. Mob Spawn Grid (16x16 cells within 208 tiles, 1200s cycle) & Arc 1 Boss check
    if (this.simTimeSec - this.lastSpawnEvalSec >= 2.5) {
      this.lastSpawnEvalSec = this.simTimeSec;
      this.flushPendingChunksSync(600);
      this.ensureNearbyBossesSpawned();
      const regularCount = this.enemies.filter((e) => !e.isBoss && e.state !== 'dying').length;
      const candidates = this.mobSpawner.evaluateSpawns({
        playerX: this.player.x,
        playerY: this.player.y,
        simTimeSec: this.simTimeSec,
        activeRegularMobCount: regularCount,
        getBiomeId: (tx, ty) => getBiomeAt(tx, ty, this.worldConfig).id,
        isWalkable: (tx, ty) => isTileWalkable(this.getTile(tx, ty)),
      });
      for (const c of candidates) {
        const def = getEnemyDef(c.enemyDefId);
        if (def) this.spawnEnemy(def, c.tx + 0.5, c.ty + 0.5);
      }
    }

    // 4. Step Enemies & Projectiles
    this.stepEnemies(dt);
    this.stepProjectiles(dt);

    // 4.5 Step Phase 4 Electrical Automation, Drills, Conveyors, Auto-Furnaces & Robot Arms
    this.automation.tick(dt, this.getAutomationTickContext());

    // 4.6 Step Phase 5 Cattle Ranching & Active Bombs
    this.stepActiveBombs(dt);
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
        isWalkable: (tx, ty) => isTileWalkable(this.getTile(tx, ty)),
      });
      for (const prod of ranchRes.produced) {
        this.droppedItems.push({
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

    // 6. Periodic auto-save every 20s
    if (this.simTimeSec - this.lastAutoSaveSec >= 20) {
      this.lastAutoSaveSec = this.simTimeSec;
      void this.saveAll(false);
    }
  }

  private stepActiveBombs(dt: number): void {
    for (let i = this.activeBombs.length - 1; i >= 0; i--) {
      const b = this.activeBombs[i];
      b.fuseRemainingSec -= dt;
      if (b.fuseRemainingSec <= 0) {
        this.detonateBomb(b);
        this.activeBombs.splice(i, 1);
      }
    }
  }

  private detonateBomb(bomb: ActiveBomb): void {
    const cx = Math.floor(bomb.x);
    const cy = Math.floor(bomb.y);
    const rCeil = Math.ceil(bomb.radius);
    let brokenWalls = 0;

    const skillBonuses = computeSkillBonuses(this.player.skills);
    const expMult = 1 + skillBonuses.explosiveDamagePct;
    const effectiveWallDamage = Math.round(bomb.wallDamage * expMult);
    const effectiveEntityDamage = Math.round(bomb.entityDamage * expMult);

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const tx = cx + dx;
        const ty = cy + dy;
        const dist = Math.hypot(tx + 0.5 - bomb.x, ty + 0.5 - bomb.y);
        if (dist > bomb.radius) continue;
        const cell = this.getTile(tx, ty);
        const wId = getWallId(cell);
        if (wId === WallId.None) continue;
        const wDef = getWallDef(wId);
        if (!wDef || wDef.indestructible) continue;
        if (wId === WallId.GreatBarrier && !this.greatBarrierUnlocked) continue;
        const hitRes = applyMiningHit(
          tx,
          ty,
          cell,
          this.wallDamage,
          effectiveWallDamage,
          false,
          this.simTimeSec,
          this.greatBarrierUnlocked,
        );
        if (hitRes.hit) {
          this.setTile(tx, ty, hitRes.newCell);
          if (hitRes.destroyed) {
            brokenWalls += 1;
            this.player.tilesMined += 1;
            const extraOres = rollExtraOreDrops(hitRes.drops, skillBonuses.extraOreChance);
            for (const drop of [...hitRes.drops, ...extraOres]) {
              this.droppedItems.push({
                id: this.nextDropId++,
                itemId: drop.itemId,
                count: drop.count,
                x: tx + 0.5,
                y: ty + 0.5,
                vx: (Math.random() - 0.5) * 2.4,
                vy: (Math.random() - 0.5) * 2.4,
                age: 0.1,
              });
            }
          }
        }
      }
    }

    let hitEnemies = 0;
    for (const e of this.enemies) {
      if (e.state === 'dying') continue;
      const dist = Math.hypot(e.x - bomb.x, e.y - bomb.y);
      if (dist <= bomb.radius + e.radius) {
        hitEnemies += 1;
        this.damageEnemy(e, effectiveEntityDamage, false, e.x - bomb.x, e.y - bomb.y);
      }
    }

    const playerDist = Math.hypot(this.player.x - bomb.x, this.player.y - bomb.y);
    if (playerDist <= bomb.radius + PLAYER_RADIUS) {
      this.applyDamageToPlayer(Math.max(1, Math.round(bomb.entityDamage * 0.5)), false, false);
    }

    const expXp = Math.max(3, brokenWalls * 2 + hitEnemies * 6);
    this.grantSkillXp('explosives', expXp);
    this.audio.playWallBreak(0.65, bomb.x - this.player.x);
    this.renderer.spawnParticles(bomb.x, 0.55, bomb.y, bomb.colorHex, 28, 5.2);
    this.renderer.addCameraTrauma(0.55);
    this.minimapDirty = true;
    this.emitHud(true);
  }

  private createReusableAutomationTickContext(): AutomationTickContext {
    return {
      droppedItems: this.droppedItems,
      chests: this.chests,
      actors: this.automationActorsBuffer,
      spawnDrop: (itemId, count, x, y) => {
        const existing = this.droppedItems.find(
          (d) => d.itemId === itemId && Math.floor(d.x) === Math.floor(x) && Math.floor(d.y) === Math.floor(y),
        );
        if (existing) {
          existing.count += count;
          return;
        }
        this.droppedItems.push({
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
      extractFromChest: (chest, filterItemId) => {
        for (let i = 0; i < chest.slots.length; i++) {
          const s = chest.slots[i];
          if (!s || s.count <= 0) continue;
          if (filterItemId && s.itemId !== filterItemId) continue;
          const id = s.itemId;
          s.count--;
          if (s.count <= 0) chest.slots[i] = null;
          return id;
        }
        return null;
      },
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
          this.droppedItems.push({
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
            this.droppedItems.push({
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
    this.automationActorsBuffer.length = 0;
    this.automationActorsBuffer.push({ x: this.player.x, y: this.player.y });
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state !== 'dying') {
        this.automationActorsBuffer.push({ x: e.x, y: e.y });
      }
    }
    this.automationTickContext.droppedItems = this.droppedItems;
    this.automationTickContext.chests = this.chests;
    this.automationTickContext.greatBarrierUnlocked = this.greatBarrierUnlocked;
    return this.automationTickContext;
  }

  private stepEnemies(dt: number): void {
    let activeAttackTokens = this.enemies.filter(
      (e) => e.state === 'windup' || e.state === 'attack',
    ).length;

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      if (e.cooldownTimer > 0) e.cooldownTimer = Math.max(0, e.cooldownTimer - dt);

      if (e.state === 'dying') {
        e.dyingTimer -= dt;
        if (e.dyingTimer <= 0) {
          this.enemies.splice(i, 1);
        }
        continue;
      }

      const def = getEnemyDef(e.defId);
      if (!def) continue;

      const dx = this.player.x - e.x;
      const dy = this.player.y - e.y;
      const dist = Math.hypot(dx, dy);

      // Boss leash: prevent terrain-phasing bosses from drifting infinitely away
      if (e.isBoss && shouldBossLeash(e, this.player.x, this.player.y)) {
        e.x = e.homeX;
        e.y = e.homeY;
        e.vx = 0;
        e.vy = 0;
        e.hp = e.maxHp;
        e.state = 'idle';
        e.stateTimer = 0;
        e.telegraphRadius = 0;
        continue;
      }

      // Despawn far-away regular mobs
      if (!e.isBoss && dist > 68) {
        this.enemies.splice(i, 1);
        continue;
      }

      const nx = dist > 0.01 ? dx / dist : 0;
      const ny = dist > 0.01 ? dy / dist : 1;

      if (e.state === 'windup') {
        e.vx *= 0.8;
        e.vy *= 0.8;
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.state = 'attack';
          this.executeEnemyAttack(e, def, nx, ny);
        }
        continue;
      }

      if (e.state === 'attack') {
        e.stateTimer -= dt;
        const nextX = e.x + e.vx * dt;
        const nextY = e.y + e.vy * dt;
        if (e.policy === 'boss_worm' || this.canEntityOccupy(nextX, nextY, e.radius * 0.7)) {
          e.x = nextX;
          e.y = nextY;
        }
        if (dist <= e.radius + PLAYER_RADIUS + 0.35 && this.player.invulnTimer <= 0) {
          this.applyDamageToPlayer(e.damage, false, e.isBoss);
        }
        if (e.stateTimer <= 0) {
          e.state = 'recover';
          e.stateTimer = 0.35;
          e.cooldownTimer = def.attackCooldownSec;
        }
        continue;
      }

      if (e.state === 'recover') {
        e.vx *= 0.78;
        e.vy *= 0.78;
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) e.state = 'move';
        continue;
      }

      // Idle or Move toward/around player
      if (dist <= def.aggroRange) {
        e.state = 'move';

        // Trigger telegraphed attack if in range & token available
        const canAttack =
          dist <= def.attackRange &&
          e.cooldownTimer <= 0 &&
          (e.isBoss || activeAttackTokens < MAX_ATTACK_TOKENS);

        if (canAttack) {
          e.state = 'windup';
          e.stateTimer = def.windupSec;
          e.telegraphX = e.policy === 'boss_slime' ? this.player.x : e.x + nx * Math.min(dist, 2.2);
          e.telegraphY = e.policy === 'boss_slime' ? this.player.y : e.y + ny * Math.min(dist, 2.2);
          e.telegraphRadius =
            e.policy === 'boss_slime' ? 2.8 : e.policy === 'boss_worm' ? 2.1 : e.isBoss ? 2.2 : 1.15;
          activeAttackTokens++;
          continue;
        }

        // Distinct movement policies per archetype
        let targetVx = nx * e.speed;
        let targetVy = ny * e.speed;

        if (e.policy === 'kiter' || e.policy === 'boss_mage') {
          const desiredDist = e.isBoss ? 6.5 : 5.2;
          if (dist < desiredDist - 1.0) {
            targetVx = -nx * e.speed * 0.9;
            targetVy = -ny * e.speed * 0.9;
          } else {
            // Orbit strafe
            targetVx = -ny * e.speed * 0.85;
            targetVy = nx * e.speed * 0.85;
          }
        } else if (e.policy === 'boss_worm') {
          e.orbitAngle += dt * 1.4;
          targetVx = (nx * 0.75 + Math.cos(e.orbitAngle) * 0.45) * e.speed;
          targetVy = (ny * 0.75 + Math.sin(e.orbitAngle) * 0.45) * e.speed;
        }

        e.vx += (targetVx - e.vx) * 0.25;
        e.vy += (targetVy - e.vy) * 0.25;

        const mx = e.x + e.vx * dt;
        const my = e.y + e.vy * dt;
        if (e.policy === 'boss_worm') {
          e.x = mx;
          e.y = my;
        } else {
          if (this.canEntityOccupy(mx, e.y, e.radius * 0.65)) e.x = mx;
          if (this.canEntityOccupy(e.x, my, e.radius * 0.65)) e.y = my;
        }

        // Contact damage if colliding closely
        if (dist <= e.radius + PLAYER_RADIUS + 0.12 && this.player.invulnTimer <= 0) {
          this.applyDamageToPlayer(Math.round(e.damage * 0.75), false, e.isBoss);
        }
      } else {
        e.state = 'idle';
        e.vx *= 0.8;
        e.vy *= 0.8;
      }
    }
  }

  private executeEnemyAttack(e: EnemyInstance, def: EnemyDef, nx: number, ny: number): void {
    if (e.policy === 'kiter') {
      e.stateTimer = 0.15;
      this.spawnProjectile(false, e.x, e.y, nx * 8.5, ny * 8.5, e.damage, 0.26, def.primaryHex);
    } else if (e.policy === 'boss_mage' || e.policy === 'boss_titan') {
      e.stateTimer = 0.2;
      const baseAngle = Math.atan2(ny, nx);
      const offsets = e.policy === 'boss_titan' ? [-0.52, -0.26, 0, 0.26, 0.52] : [-0.36, 0, 0.36];
      for (const offset of offsets) {
        const a = baseAngle + offset;
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          Math.cos(a) * 9.4,
          Math.sin(a) * 9.4,
          e.damage,
          0.32,
          def.primaryHex,
        );
      }
    } else if (e.policy === 'boss_commander' || e.policy === 'boss_void') {
      e.stateTimer = 0.25;
      const bolts = e.policy === 'boss_void' ? 8 : 6;
      const baseAngle = Math.atan2(ny, nx) + this.simTimeSec * 0.4;
      for (let k = 0; k < bolts; k++) {
        const a = baseAngle + (k * Math.PI * 2) / bolts;
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          Math.cos(a) * 9.8,
          Math.sin(a) * 9.8,
          e.damage,
          0.34,
          def.accentHex,
        );
      }
    } else if (e.policy === 'boss_slime') {
      // Leap slam onto telegraph target, clamped to last walkable position so boss never clips into walls/chasm
      const occR = e.radius * 0.65;
      let landX = e.x;
      let landY = e.y;
      if (this.canEntityOccupy(e.telegraphX, e.telegraphY, occR)) {
        landX = e.telegraphX;
        landY = e.telegraphY;
      } else {
        const steps = 8;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const cx = e.x + (e.telegraphX - e.x) * t;
          const cy = e.y + (e.telegraphY - e.y) * t;
          if (this.canEntityOccupy(cx, cy, occR)) {
            landX = cx;
            landY = cy;
          } else {
            break;
          }
        }
      }
      e.x = landX;
      e.y = landY;
      e.vx = 0;
      e.vy = 0;
      e.stateTimer = 0.22;
      this.renderer.spawnParticles(e.x, 0.3, e.y, def.primaryHex, 18, 4.2);
      this.renderer.addCameraTrauma(0.36);
      const d = Math.hypot(this.player.x - e.x, this.player.y - e.y);
      if (d <= e.telegraphRadius) {
        this.applyDamageToPlayer(e.damage, false, true);
      }
    } else if (e.policy === 'boss_worm' || e.policy === 'boss_dragon' || e.policy === 'charger') {
      const burst = e.policy === 'boss_dragon' ? 12.8 : e.isBoss ? 11.5 : 8.5;
      e.vx = nx * burst;
      e.vy = ny * burst;
      e.stateTimer = e.isBoss ? 0.45 : 0.28;
      if (e.policy === 'boss_dragon') {
        this.spawnProjectile(false, e.x, e.y, nx * 10.5, ny * 10.5, e.damage * 0.85, 0.34, def.accentHex);
      }
    } else {
      // Leaper hop lunge
      e.vx = nx * 7.8;
      e.vy = ny * 7.8;
      e.stateTimer = 0.24;
    }
  }

  private spawnProjectile(
    fromPlayer: boolean,
    x: number,
    y: number,
    vx: number,
    vy: number,
    damage: number,
    radius: number,
    colorHex: string,
    isCrit = false,
  ): void {
    this.projectiles.push({
      uid: this.nextProjectileUid++,
      fromPlayer,
      x,
      y,
      vx,
      vy,
      damage,
      radius,
      life: 1.8,
      colorHex,
      isCrit,
    });
  }

  private stepProjectiles(dt: number): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.life <= 0) {
        this.projectiles.splice(i, 1);
        continue;
      }

      // Wall impact
      if (getWallId(this.getTile(Math.floor(p.x), Math.floor(p.y))) !== WallId.None) {
        this.renderer.spawnParticles(p.x, 0.45, p.y, p.colorHex, 6, 2.0);
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.fromPlayer) {
        let hit = false;
        for (const e of this.enemies) {
          if (e.state === 'dying') continue;
          if (Math.hypot(e.x - p.x, e.y - p.y) <= e.radius + p.radius) {
            this.damageEnemy(e, p.damage, Boolean(p.isCrit), p.vx, p.vy);
            this.grantSkillXp('ranged', 2);
            hit = true;
            break;
          }
        }
        if (hit) this.projectiles.splice(i, 1);
      } else {
        if (Math.hypot(this.player.x - p.x, this.player.y - p.y) <= PLAYER_RADIUS + p.radius) {
          this.applyDamageToPlayer(p.damage, Boolean(p.armorIgnoring), true);
          this.projectiles.splice(i, 1);
        }
      }
    }
  }

  private applyDamageToPlayer(rawDamage: number, armorIgnoring: boolean, _isBossSource: boolean): void {
    if (this.player.invulnTimer > 0 && !armorIgnoring) return;
    const stats = this.getPlayerStats();
    const res = computeIncomingDamage({
      rawDamage,
      armor: stats.armor,
      isBlocking: this.player.blocking,
      shieldBlockReduction: stats.blockReduction,
      bossDamageReduction: 0,
      armorIgnoring,
    });

    this.player.hp = Math.max(0, this.player.hp - res.finalDamage);
    if (!armorIgnoring) {
      this.player.invulnTimer = 0.55;
    }

    if (res.blocked) {
      // Exact Section 5.2 rule: Shield durability consumed ONLY on actual block
      const shieldSlot = getActiveLoadout(this.player).offhand;
      consumeSlotDurability(shieldSlot, 1);
      this.grantSkillXp('vitality', 2);
      this.audio.playShieldBlock();
      this.renderer.spawnParticles(this.player.x, 0.65, this.player.y, '#7dd3fc', 10, 2.8);
      this.showToast(`360° ガード成功! (被ダメ ${res.finalDamage})`);
    } else {
      // Armor durability wear on hit
      const loadout = getActiveLoadout(this.player);
      consumeSlotDurability(loadout.helmet, 1);
      consumeSlotDurability(loadout.chest, 1);
      consumeSlotDurability(loadout.legs, 1);
      this.grantSkillXp('vitality', 1);
      this.audio.playPlayerHurt();
      this.renderer.spawnParticles(this.player.x, 0.55, this.player.y, '#ef4444', 10, 2.6);
      this.renderer.addCameraTrauma(0.32);
    }

    if (this.player.hp <= 0) {
      this.setPhase('gameover');
    } else {
      this.emitHud(true);
    }
  }

  private damageEnemy(
    e: EnemyInstance,
    rawDmg: number,
    isCrit: boolean,
    dirX: number,
    dirY: number,
  ): void {
    const mitigation = computeIncomingDamage({ rawDamage: rawDmg, armor: e.armor });
    e.hp = Math.max(0, e.hp - mitigation.finalDamage);
    e.hitFlashTimer = 0.14;
    const len = Math.max(0.01, Math.hypot(dirX, dirY));
    const kb = e.isBoss ? 1.2 : 3.4;
    e.vx += (dirX / len) * kb;
    e.vy += (dirY / len) * kb;

    this.audio.playEnemyHit(isCrit, e.x - this.player.x);
    this.renderer.spawnParticles(
      e.x,
      0.55,
      e.y,
      isCrit ? '#fef08a' : '#f87171',
      isCrit ? 14 : 8,
      3.2,
    );
    this.renderer.addCameraTrauma(isCrit ? 0.25 : 0.12);

    if (e.hp <= 0 && e.state !== 'dying') {
      e.state = 'dying';
      e.dyingTimer = 0.35;
      this.player.enemiesDefeated += 1;
      this.hitstopSec = e.isBoss ? 0.065 : 0.025;

      const def = getEnemyDef(e.defId);
      if (def) {
        if (def.isBoss) {
          this.defeatedBossIds.add(def.id);
          this.audio.playCoreAwaken();
          if (def.soulId && !this.unlockedSoulIds.has(def.soulId)) {
            this.unlockedSoulIds.add(def.soulId);
            this.activeSoulIds.add(def.soulId);
            this.showToast(`${def.name}を撃破! 「${def.soulName ?? '巨人の魂'}」を解放・有効化!`);
          } else {
            this.showToast(`${def.name} を撃破! 戦利品を回収しました!`);
          }
        }
        const drops = rollEnemyDrops(def, Boolean(this.worldConfig.hardMode));
        // Ancient Coin & Phase 3 ingredient drops
        drops.push({
          itemId: 'ancient_coin',
          count: def.isBoss ? 120 : 8 + Math.floor(Math.random() * 14),
        });
        if (Math.random() < (def.isBoss ? 1.0 : 0.45)) {
          drops.push({
            itemId: def.id.includes('slime') ? 'slime_meat' : 'cave_berry',
            count: def.isBoss ? 3 : 1,
          });
        }
        this.grantSkillXp('vitality', def.isBoss ? 12 : 4);
        if (this.activeSoulIds.size > 0) {
          this.grantSkillXp('summoning', def.isBoss ? 10 : 3);
        }
        for (const d of drops) {
          const ang = Math.random() * Math.PI * 2;
          this.droppedItems.push({
            id: this.nextDropId++,
            itemId: d.itemId,
            count: d.count,
            x: e.x,
            y: e.y,
            vx: Math.cos(ang) * 1.8,
            vy: Math.sin(ang) * 1.8,
            age: 0,
          });
        }
      }
      this.emitHud(true);
    }
  }

  private canEntityOccupy(wx: number, wy: number, r: number): boolean {
    const corners: [number, number][] = [
      [wx - r, wy - r],
      [wx + r, wy - r],
      [wx - r, wy + r],
      [wx + r, wy + r],
    ];
    for (const [cx, cy] of corners) {
      const tx = Math.floor(cx);
      const ty = Math.floor(cy);
      const cell = this.getTile(tx, ty);
      if (!isTileWalkable(cell) || this.automation.isDoorBlocking(tx, ty)) return false;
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
    return best ? { tx: best.tx, ty: best.ty, kind: best.kind } : null;
  }

  private handlePointerAimAndActions(_dt: number): void {
    const edges = this.input.consumeEdges();

    const heldSlot = this.player.hotbar[this.player.selectedHotbarIndex];
    const heldItem = heldSlot ? getItemDef(heldSlot.itemId) : undefined;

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

      const isTapPlaceable =
        heldItem &&
        (heldItem.category === 'block' ||
          heldItem.category === 'light' ||
          heldItem.category === 'bridge' ||
          heldItem.category === 'station' ||
          heldItem.category === 'chest' ||
          heldItem.category === 'automation' ||
          heldItem.category === 'ranch');
      const isTapEmptyTile = getWallId(tapCell) === WallId.None && tapOvId === OverlayId.None;

      if (tapInReach && isTapPlaceable && isTapEmptyTile) {
        this.performInteractOrPlaceAt(tapPt.tx, tapPt.ty);
        return;
      }

      if (this.actionCooldownSec <= 0) {
        const attacked = this.tryPerformCombatAttack(tapPt.wx, tapPt.wz);
        if (!attacked && tapInReach) {
          this.performMiningAt(tapPt.tx, tapPt.ty);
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
        enemies: this.enemies
          .filter((e) => e.state !== 'dying')
          .map((e) => ({ x: e.x, y: e.y, radius: e.radius })),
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
        const smart = resolveSmartAim(this.player.facingX, this.player.facingY);
        if (smart.kind === 'wall') {
          wx = smart.wx;
          wz = smart.wz;
          tx = smart.tx;
          ty = smart.ty;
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

    // 3. Primary action: Left-click / hold, Touch Primary button, or Direct canvas hold
    const wantsPrimary =
      this.input.leftDown ||
      edges.left ||
      this.input.touchPrimaryDown ||
      edges.touchPrimary ||
      this.input.worldTouchHolding;

    if (wantsPrimary && this.actionCooldownSec <= 0) {
      const attacked = this.tryPerformCombatAttack(wx, wz);
      if (!attacked && inReach) {
        this.performMiningAt(tx, ty);
      }
    }

    // 4. Secondary action: Right-click / E key or Mobile Secondary button
    if (edges.touchSecondary) {
      const isHeldPlaceable =
        heldItem &&
        (heldItem.category === 'block' ||
          heldItem.category === 'light' ||
          heldItem.category === 'bridge' ||
          heldItem.category === 'station' ||
          heldItem.category === 'chest' ||
          heldItem.category === 'automation' ||
          heldItem.category === 'ranch' ||
          heldItem.category === 'bomb');
      const placeTx = Math.floor(this.player.x + this.player.facingX * 1.15);
      const placeTy = Math.floor(this.player.y + this.player.facingY * 1.15);

      const isOpenPlacementTile = (cx: number, cy: number): boolean => {
        const c = this.getTile(cx, cy);
        const gDef = getGroundDef(getGroundId(c));
        if (heldItem?.category === 'bomb') {
          return getWallId(c) === WallId.None && Boolean(gDef.walkable);
        }
        if (getWallId(c) !== WallId.None || getOverlayId(c) !== OverlayId.None) return false;
        if (heldItem?.category === 'bridge') {
          return Boolean(gDef.isChasm || gDef.isWater);
        }
        if (heldItem?.placeOverlayId === OverlayId.FishTrap) {
          return Boolean(gDef.walkable || gDef.isWater);
        }
        return Boolean(gDef.walkable);
      };

      if (isHeldPlaceable) {
        if (isOpenPlacementTile(placeTx, placeTy)) {
          this.performInteractOrPlaceAt(placeTx, placeTy);
        } else {
          // Find nearest open floor tile around the player (favoring front direction) so chests/stations always place cleanly
          const ptx = Math.floor(this.player.x);
          const pty = Math.floor(this.player.y);
          const candidates = [
            { tx: ptx + 1, ty: pty },
            { tx: ptx - 1, ty: pty },
            { tx: ptx, ty: pty + 1 },
            { tx: ptx, ty: pty - 1 },
            { tx: ptx + 1, ty: pty + 1 },
            { tx: ptx - 1, ty: pty + 1 },
            { tx: ptx + 1, ty: pty - 1 },
            { tx: ptx - 1, ty: pty - 1 },
          ];
          let bestSpot: { tx: number; ty: number; score: number } | null = null;
          for (const cand of candidates) {
            if (!isOpenPlacementTile(cand.tx, cand.ty)) continue;
            const dx = cand.tx + 0.5 - this.player.x;
            const dy = cand.ty + 0.5 - this.player.y;
            const d = Math.hypot(dx, dy);
            const dot = (dx * this.player.facingX + dy * this.player.facingY) / Math.max(0.01, d);
            const score = d - dot * 0.6;
            if (!bestSpot || score < bestSpot.score) {
              bestSpot = { tx: cand.tx, ty: cand.ty, score };
            }
          }
          if (bestSpot) {
            this.performInteractOrPlaceAt(bestSpot.tx, bestSpot.ty);
          } else {
            this.performInteractOrPlaceAt(placeTx, placeTy);
          }
        }
      } else {
        const nearby = this.findNearestInteractableTile();
        if (nearby) {
          this.performInteractOrPlaceAt(nearby.tx, nearby.ty);
        } else {
          this.performInteractOrPlaceAt(placeTx, placeTy);
        }
      }
    } else if (edges.right && inReach) {
      this.performInteractOrPlaceAt(tx, ty);
    }
  }

  private tryPerformCombatAttack(aimX: number, aimZ: number): boolean {
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    const item = slot ? getItemDef(slot.itemId) : undefined;
    const isWeapon = item?.category === 'weapon';

    // Phase 5 Bomb deployment on primary click/button (prevent placement inside solid walls)
    if (item?.category === 'bomb' && item.bombRadius) {
      const dxB = aimX - this.player.x;
      const dyB = aimZ - this.player.y;
      const distB = Math.hypot(dxB, dyB);
      const throwDist = Math.min(3.5, Math.max(0.8, distB));
      const dirX = dxB / Math.max(0.05, distB);
      const dirY = dyB / Math.max(0.05, distB);
      let bx = this.player.x + dirX * throwDist;
      let by = this.player.y + dirY * throwDist;
      if (getWallId(this.getTile(Math.floor(bx), Math.floor(by))) !== WallId.None) {
        let validFound = false;
        for (let step = 7; step >= 0; step--) {
          const candX = this.player.x + dirX * (throwDist * (step / 8));
          const candY = this.player.y + dirY * (throwDist * (step / 8));
          if (getWallId(this.getTile(Math.floor(candX), Math.floor(candY))) === WallId.None) {
            bx = candX;
            by = candY;
            validFound = true;
            break;
          }
        }
        if (!validFound) {
          this.showToast('壁の中には爆弾を設置できません');
          return true;
        }
      }
      this.activeBombs.push({
        uid: this.nextBombUid++,
        itemId: item.id,
        x: bx,
        y: by,
        fuseRemainingSec: item.bombFuseSec ?? 1.4,
        maxFuseSec: item.bombFuseSec ?? 1.4,
        radius: item.bombRadius,
        wallDamage: item.bombWallDamage ?? 240,
        entityDamage: item.bombEntityDamage ?? 85,
        colorHex: item.accentHex,
      });
      this.consumeSelectedHotbar(1);
      this.actionCooldownSec = 0.45;
      this.audio.playPlaceBlock(true, bx - this.player.x);
      this.showToast(`${item.name}を設置! 退避してください!`);
      this.emitHud(true);
      return true;
    }

    const dx = aimX - this.player.x;
    const dy = aimZ - this.player.y;
    const len = Math.max(0.01, Math.hypot(dx, dy));
    const nx = dx / len;
    const ny = dy / len;

    // Ranged weapon (Arcane Staff) fires projectile even without melee enemy in range
    if (isWeapon && item?.isRanged) {
      const cooldownSec = (item.attackCooldownMs ?? 380) / 1000;
      this.actionCooldownSec = cooldownSec;
      this.player.facingX = nx;
      this.player.facingY = ny;
      this.player.swingDuration = cooldownSec * 0.75;
      this.player.swingTimer = this.player.swingDuration;

      const stats = this.getPlayerStats();
      const roll = computeOutgoingDamage({
        baseDamage: stats.weaponDamage,
        critChance: stats.critChance,
      });
      this.spawnProjectile(
        true,
        this.player.x + nx * 0.5,
        this.player.y + ny * 0.5,
        nx * 13.5,
        ny * 13.5,
        roll.damage,
        0.26,
        item.accentHex,
        roll.isCrit,
      );
      consumeSlotDurability(slot, 1);
      const isMagicWeapon =
        item.damageType === 'magic' ||
        (!item.damageType &&
          (item.id.includes('staff') || item.id.includes('wand') || item.id.includes('arcane')));
      this.grantSkillXp(isMagicWeapon ? 'magic' : 'ranged', 2);
      this.audio.playSwordSwing(nx);
      return true;
    }

    // Check melee cone for enemies
    const reach = item?.attackRange ?? 2.15;
    const targets: EnemyInstance[] = [];
    for (const e of this.enemies) {
      if (e.state === 'dying') continue;
      const ex = e.x - this.player.x;
      const ey = e.y - this.player.y;
      const d = Math.hypot(ex, ey);
      if (d <= reach + e.radius) {
        const dot = (ex * nx + ey * ny) / Math.max(0.01, d);
        if (dot >= 0.15 || d < 1.3) {
          targets.push(e);
        }
      }
    }

    if (targets.length === 0 && !isWeapon) return false;

    const cooldownSec = (item?.attackCooldownMs ?? 320) / 1000;
    this.actionCooldownSec = cooldownSec;
    this.player.facingX = nx;
    this.player.facingY = ny;
    this.player.swingDuration = cooldownSec * 0.8;
    this.player.swingTimer = this.player.swingDuration;

    const yaw = Math.atan2(nx, ny);
    this.renderer.spawnSlashArc(
      this.player.x + nx * 0.55,
      this.player.y + ny * 0.55,
      yaw,
      item?.accentHex ?? '#f59e0b',
    );
    this.audio.playSwordSwing(nx);

    if (targets.length > 0) {
      const stats = this.getPlayerStats();
      for (const e of targets) {
        const roll = computeOutgoingDamage({
          baseDamage: stats.weaponDamage,
          critChance: stats.critChance,
        });
        this.damageEnemy(e, roll.damage, roll.isCrit, e.x - this.player.x, e.y - this.player.y);
      }
      consumeSlotDurability(slot, 1);
      this.grantSkillXp('melee', 2 * targets.length);
    }
    return true;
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

    const cooldownSec = (item?.attackCooldownMs ?? 280) / 1000;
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

    const cell = this.getTile(tx, ty);
    const wallDef = getWallDef(getWallId(cell));
    const prevOvId = getOverlayId(cell);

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
      this.audio.playMineHit(result.soundPitch, true, dx);
      this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#94a3b8', 4, 2.2);
      const ovDef = getOverlayDef(prevOvId);
      if (ovDef?.isBoulder) {
        this.showToast('巨大鉱石塊はツルハシで破壊できません (自動ドリルを設置し通電してください)');
      } else {
        this.showToast(`採掘耐性が高く歯が立ちません (必要採掘力 > ${wallDef?.miningResistance ?? 0})`);
      }
      return;
    }

    if (!isBareHand) consumeSlotDurability(slot, 1);

    if (result.xpGained > 0) {
      this.grantSkillXp('mining', result.xpGained);
    }
    if (result.destroyed && prevOvId === OverlayId.GlowMushroom) {
      this.grantSkillXp('farming', 2);
    }

    const chipHex = wallDef?.baseHex ?? '#d97706';
    if (result.destroyed) {
      const skillBonuses = computeSkillBonuses(this.player.skills);

      // Remove Phase 4 automation device, auto-furnace, or Phase 5 ranch furniture — spilling stored items safely
      if (overlayToDeviceKind(prevOvId)) {
        const dev = this.automation.getDevice(tx, ty);
        if (dev?.kind === 'fish_trap' && dev.trapStorage) {
          let totalFishQty = 0;
          for (const [storedItemId, qty] of Object.entries(dev.trapStorage)) {
            if (qty > 0) {
              totalFishQty += qty;
              this.droppedItems.push({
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
              this.droppedItems.push({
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
            this.droppedItems.push({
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
            this.droppedItems.push({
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
          this.droppedItems.push({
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
              this.droppedItems.push({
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

      this.player.tilesMined += 1;
      this.audio.playWallBreak(result.soundPitch, dx);
      this.renderer.spawnParticles(tx + 0.5, 0.45, ty + 0.5, chipHex, 16, 3.6);
      this.renderer.addCameraTrauma(0.32);
      this.hitstopSec = 0.032;

      const extraOres = rollExtraOreDrops(result.drops, skillBonuses.extraOreChance);
      const harvestBonus =
        prevOvId === OverlayId.GlowMushroom
          ? rollHarvestBonusDrops(
              'glow_mushroom',
              skillBonuses.extraHarvestChance,
              skillBonuses.rareHarvestChance,
            )
          : [];

      for (const drop of [...result.drops, ...extraOres, ...harvestBonus]) {
        const ang = Math.random() * Math.PI * 2;
        this.droppedItems.push({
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
      this.minimapDirty = true;
      this.emitHud(true);
    } else {
      this.audio.playMineHit(result.soundPitch, false, dx);
      this.renderer.spawnParticles(tx + 0.5, 0.5, ty + 0.5, chipHex, 6, 2.4);
      this.renderer.addCameraTrauma(0.11);
      this.emitHud(true);
    }
  }

  private performInteractOrPlaceAt(tx: number, ty: number): void {
    const cell = this.getTile(tx, ty);
    const ovId = getOverlayId(cell);
    const ovDef = getOverlayDef(ovId);

    // 1. Interact with Core Pedestal
    if (ovId === OverlayId.CorePedestal) {
      this.setActiveModal('core');
      return;
    }

    // 2. Interact with placed Chest
    if (ovId === OverlayId.WoodenChest) {
      const chestId = `chest_${tx}_${ty}`;
      if (!this.chests.has(chestId)) {
        this.chests.set(chestId, createChestEntity(tx, ty));
      }
      this.openChest(chestId);
      return;
    }

    // 2.5 Interact with Cooking Pot (Phase 3)
    if (ovId === OverlayId.CookingPot) {
      this.setActiveModal('cooking');
      return;
    }

    // 2.6 Interact with Phase 4 Automation devices (Lever toggle / Kinetic Dynamo pulse / Robot Arm filter)
    if (ovId === OverlayId.Lever) {
      const isOn = this.automation.toggleLever(tx, ty);
      if (isOn !== null) {
        this.audio.playPlaceBlock(false, tx + 0.5 - this.player.x);
        this.renderer.lighting.markDirty();
        this.showToast(`レバー: ${isOn ? 'ON (信号強度 11)' : 'OFF'}`);
        this.emitHud(true);
        return;
      }
    }
    if (ovId === OverlayId.KineticDynamo) {
      if (this.automation.triggerKineticDynamo(tx, ty)) {
        this.audio.playCraftChime();
        this.renderer.spawnParticles(tx + 0.5, 0.55, ty + 0.5, '#fde047', 10, 2.6);
        this.showToast('キネティック・ダイナモ起動! (1.0秒パルス · 強度15)');
        this.emitHud(true);
        return;
      }
    }
    if (ovId === OverlayId.RobotArm) {
      this.setActiveModal('automation');
      return;
    }

    // 2.65 Interact with Fish Trap -> harvest stored catches + roll rare fish + award fishing XP
    if (ovId === OverlayId.FishTrap) {
      const dev = this.automation.getDevice(tx, ty);
      if (dev?.kind === 'fish_trap' && dev.trapStorage) {
        const entries = Object.entries(dev.trapStorage).filter(([, qty]) => qty > 0);
        if (entries.length === 0) {
          this.showToast('魚トラップは空です（水辺に設置すると自動で捕獲します）');
          return;
        }
        const skillBonuses = computeSkillBonuses(this.player.skills);
        let totalCaught = 0;
        let rareBonusCount = 0;
        const collectItem = (itemId: string, count: number) => {
          const remPouch = addItemToPouches(this.pouches, itemId, count);
          if (remPouch > 0) {
            const invRes = addItemToPlayerDetailed(this.player, itemId, remPouch);
            if (invRes.remaining > 0) {
              this.droppedItems.push({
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
        return;
      }
    }

    // 2.7 Interact with Phase 5 Feeding Trough -> open Ranching Hub
    if (ovId === OverlayId.FeedingTrough) {
      this.setActiveModal('ranch');
      return;
    }

    // 3. Interact with placed Station (Workbench Tier 1..8, Furnace, Reinforce Bench)
    if (ovDef?.isStation && ovDef.stationKind && ovDef.stationKind !== 'cooking') {
      this.openStationCrafting(ovDef.stationKind, ovDef.workbenchTier ?? 0, { x: tx, y: ty });
      return;
    }

    // 4. Otherwise place or consume held hotbar item
    const slot = this.player.hotbar[this.player.selectedHotbarIndex];
    if (!slot) return;
    const item = getItemDef(slot.itemId);
    if (!item) return;

    // Bomb deployment via right-click / secondary button as well (blocked inside solid walls)
    if (item.category === 'bomb' && item.bombRadius) {
      if (getWallId(cell) !== WallId.None) {
        this.showToast('壁の中には爆弾を設置できません');
        return;
      }
      this.activeBombs.push({
        uid: this.nextBombUid++,
        itemId: item.id,
        x: tx + 0.5,
        y: ty + 0.5,
        fuseRemainingSec: item.bombFuseSec ?? 1.4,
        maxFuseSec: item.bombFuseSec ?? 1.4,
        radius: item.bombRadius,
        wallDamage: item.bombWallDamage ?? 240,
        entityDamage: item.bombEntityDamage ?? 85,
        colorHex: item.accentHex,
      });
      this.consumeSelectedHotbar(1);
      this.audio.playPlaceBlock(true, tx + 0.5 - this.player.x);
      this.showToast(`${item.name}を設置! 退避してください!`);
      this.emitHud(true);
      return;
    }

    const isPlayerOnTile =
      Math.floor(this.player.x - PLAYER_RADIUS) <= tx &&
      Math.floor(this.player.x + PLAYER_RADIUS) >= tx &&
      Math.floor(this.player.y - PLAYER_RADIUS) <= ty &&
      Math.floor(this.player.y + PLAYER_RADIUS) >= ty;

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
      this.audio.playPlaceBlock(item.category === 'light' || item.id === 'electric_lamp', dx);
      this.renderer.spawnParticles(tx + 0.5, 0.28, ty + 0.5, item.accentHex, 8, 1.8);
      this.minimapDirty = true;
      this.emitHud(true);
      return;
    }

    // Consume food / cooked meal / healing potion / permanent HP fruit if holding consumable
    if (
      slot.cookedData ||
      item.permanentMaxHpOnce ||
      (item.hpRestore && this.player.hp < this.player.maxHp) ||
      (item.hungerRestore && this.player.hunger < this.player.maxHunger)
    ) {
      this.consumeItemSlot({ container: 'hotbar', index: this.player.selectedHotbarIndex }, item);
    } else if (res.reason) {
      this.showToast(res.reason);
    }
  }

  private getLoadedTileFast(tx: number, ty: number): number {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    const chunk = this.chunks.get(chunkKey(cx, cy));
    if (!chunk) return 0;
    return chunk.cells[localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty))];
  }

  private collectVisibleLights(focusX: number, focusY: number): void {
    this.lightsCache.length = 0;

    const holdingTorch =
      this.player.hotbar[this.player.selectedHotbarIndex]?.itemId === 'torch';
    this.lightsCache.push({
      x: this.player.x,
      y: this.player.y,
      radius: holdingTorch ? 11.2 : 8.4,
      intensity: holdingTorch ? 1.28 : 1.05,
      color: holdingTorch ? [1.0, 0.78, 0.44] : [0.98, 0.86, 0.66],
      flicker: 0,
    });

    // Only rescan the 41x41 tile neighborhood when the focus tile or world cells change
    const ftx = Math.floor(focusX);
    const fty = Math.floor(focusY);
    if (
      this.staticLightsDirty ||
      ftx !== this.lastLightScanTileX ||
      fty !== this.lastLightScanTileY
    ) {
      this.staticLightsCache.length = 0;
      const scanR = 20;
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
                    intensity: ovId === OverlayId.CorePedestal ? 1.45 : ovDef.isOre ? 0.42 : 1.15,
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
      this.lightCandidatesBuffer.push({
        x: lx,
        y: ly,
        radius: s.radius * flickerScale,
        intensity: s.intensity,
        color: s.color,
        flicker: s.flickers ? 1 : 0,
        priority: s.priority,
        distSq: ddx * ddx + ddy * ddy,
      });
    }

    // Phase 4 dynamic electric lamp lights (priority 0, steady)
    for (const dev of this.automation.devices.values()) {
      if (dev.kind !== 'electric_lamp' || dev.power <= 0) continue;
      if (Math.abs(dev.tx - focusX) > 22 || Math.abs(dev.ty - focusY) > 22) continue;
      const factor = getLampLightFactor(dev.power);
      const lx = dev.tx + 0.5;
      const ly = dev.ty + 0.5;
      const ddx = lx - focusX;
      const ddy = ly - focusY;
      this.lightCandidatesBuffer.push({
        x: lx,
        y: ly,
        radius: 10.5 * (0.45 + 0.55 * factor),
        intensity: 1.38 * factor,
        color: [1.0, 0.94, 0.68],
        flicker: 0,
        priority: 0,
        distSq: ddx * ddx + ddy * ddy,
      });
    }

    const maxExtra = MAX_VISIBLE_LIGHTS - this.lightsCache.length;
    if (this.lightCandidatesBuffer.length > maxExtra) {
      this.lightCandidatesBuffer.sort((a, b) => a.priority - b.priority || a.distSq - b.distSq);
    }
    const take = Math.min(maxExtra, this.lightCandidatesBuffer.length);
    for (let i = 0; i < take; i++) {
      const c = this.lightCandidatesBuffer[i];
      this.lightsCache.push({
        x: c.x,
        y: c.y,
        radius: c.radius,
        intensity: c.intensity,
        color: c.color,
        flicker: c.flicker,
      });
    }
  }

  private renderMinimap(): void {
    const canvas = this.minimapCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    const half = Math.floor(size / 2);
    const scale = 2;
    const tilesHalf = Math.floor(half / scale);
    const tilesSpan = tilesHalf * 2;
    const ptx = Math.floor(this.player.x);
    const pty = Math.floor(this.player.y);

    if (
      !this.minimapOffscreen ||
      this.minimapOffscreen.width !== tilesSpan ||
      this.minimapOffscreen.height !== tilesSpan
    ) {
      this.minimapOffscreen = document.createElement('canvas');
      this.minimapOffscreen.width = tilesSpan;
      this.minimapOffscreen.height = tilesSpan;
      this.minimapOffCtx = this.minimapOffscreen.getContext('2d');
      if (this.minimapOffCtx) {
        this.minimapImageData = this.minimapOffCtx.createImageData(tilesSpan, tilesSpan);
        this.minimapPixels32 = new Uint32Array(this.minimapImageData.data.buffer);
      }
    }

    if (this.minimapOffCtx && this.minimapImageData && this.minimapPixels32 && this.minimapOffscreen) {
      const pixels = this.minimapPixels32;
      pixels.fill(MINIMAP_BG_ABGR);

      const minTx = ptx - tilesHalf;
      const minTy = pty - tilesHalf;
      const maxTx = minTx + tilesSpan - 1;
      const maxTy = minTy + tilesSpan - 1;

      const minCx = worldToChunkCoord(minTx);
      const maxCx = worldToChunkCoord(maxTx);
      const minCy = worldToChunkCoord(minTy);
      const maxCy = worldToChunkCoord(maxTy);

      for (let cy = minCy; cy <= maxCy; cy++) {
        const baseTy = cy * CHUNK_SIZE;
        const startLy = Math.max(0, minTy - baseTy);
        const endLy = Math.min(CHUNK_SIZE - 1, maxTy - baseTy);
        for (let cx = minCx; cx <= maxCx; cx++) {
          const entry = this.exploredMapChunks.get(chunkKey(cx, cy));
          if (!entry) continue;
          const colors = entry.colors;
          const baseTx = cx * CHUNK_SIZE;
          const startLx = Math.max(0, minTx - baseTx);
          const endLx = Math.min(CHUNK_SIZE - 1, maxTx - baseTx);

          for (let ly = startLy; ly <= endLy; ly++) {
            const dstRow = (baseTy + ly - minTy) * tilesSpan;
            const srcRow = ly * CHUNK_SIZE;
            for (let lx = startLx; lx <= endLx; lx++) {
              const col = colors[srcRow + lx];
              if (col !== 0) {
                pixels[dstRow + (baseTx + lx - minTx)] = col;
              }
            }
          }
        }
      }

      this.minimapOffCtx.putImageData(this.minimapImageData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.minimapOffscreen, 0, 0, size, size);
    } else {
      ctx.fillStyle = '#090b10';
      ctx.fillRect(0, 0, size, size);
    }

    // Active enemies on minimap
    for (const e of this.enemies) {
      if (e.state === 'dying') continue;
      const ex = (Math.floor(e.x) - ptx + tilesHalf) * scale;
      const ey = (Math.floor(e.y) - pty + tilesHalf) * scale;
      if (ex >= 0 && ex < size && ey >= 0 && ey < size) {
        ctx.fillStyle = e.isBoss ? '#f43f5e' : '#fb7185';
        const s = e.isBoss ? 5 : 3;
        ctx.fillRect(ex - 1, ey - 1, s, s);
      }
    }

    const coreDx = (0 - ptx + tilesHalf) * scale;
    const coreDy = (0 - pty + tilesHalf) * scale;
    if (coreDx >= 0 && coreDx < size && coreDy >= 0 && coreDy < size) {
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(coreDx - 1, coreDy - 1, 4, 4);
    }

    ctx.fillStyle = '#fef08a';
    ctx.fillRect(half - 2, half - 2, 4, 4);
  }

  private buildBossSummaries(): BossStatusSummary[] {
    return ALL_BOSSES.map((b) => {
      const anchor = getBossSpawnAnchorForConfig(b.id, this.worldConfig) ?? b.spawnAnchor;
      const ax = anchor?.x ?? 0;
      const ay = anchor?.y ?? 0;
      const coreItemId = BOSS_CORE_BY_ID[b.id] ?? '';
      return {
        id: b.id,
        name: b.name,
        arc: b.arc ?? 5,
        biomeName: getBiomeDef(b.biomeId).name,
        anchorX: ax,
        anchorY: ay,
        distance: Math.round(Math.hypot(ax - this.player.x, ay - this.player.y)),
        defeated: this.defeatedBossIds.has(b.id),
        coreItemId,
        coreSocketed: coreItemId ? this.socketedCoreIds.has(coreItemId) : false,
        maxHp: b.maxHp,
        primaryHex: b.primaryHex,
        soulId: b.soulId,
        soulName: b.soulName,
        soulDescription: b.soulDescription,
        soulUnlocked: b.soulId ? this.unlockedSoulIds.has(b.soulId) : false,
        soulActive: b.soulId ? this.activeSoulIds.has(b.soulId) : false,
      };
    });
  }

  private getActiveBossHud(): ActiveBossHud | null {
    let nearest: EnemyInstance | null = null;
    let bestDist = 28;
    for (const e of this.enemies) {
      if (!e.isBoss || e.state === 'dying') continue;
      const d = Math.hypot(e.x - this.player.x, e.y - this.player.y);
      if (d < bestDist) {
        bestDist = d;
        nearest = e;
      }
    }
    if (!nearest) return null;
    return {
      name: nearest.name,
      hp: Math.ceil(nearest.hp),
      maxHp: Math.ceil(nearest.maxHp),
    };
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
    const miningPowerTotal = computeMiningDamage({
      toolDamage: isValidMiningTool ? Math.round((heldDef?.miningDamage ?? 0) * reinforceMult) : 0,
      flatBonus: stats.miningFlatBonus,
      miningLevel: this.player.miningLevel,
      percentBonuses: [stats.miningPercentBonus],
      isBareHand: !isValidMiningTool,
    });

    let hoveredName: string | null = null;
    let hoveredHp: { current: number; max: number } | null = null;
    if (this.hoveredTile && this.phase === 'playing' && this.activeModal === 'none') {
      const cell = this.getTile(this.hoveredTile.x, this.hoveredTile.y);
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

    const rebuildHeavy = force || this.activeModal !== 'none';
    const nearbyChests = this.getNearbyChestsForCrafting();
    const availableCounts = countAvailableMaterials(
      this.player.hotbar,
      this.player.inventory,
      nearbyChests,
      this.pouches,
    );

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
      this.cachedBossSummaries = this.buildBossSummaries();
    }

    this.cb.onHudUpdate({
      phase: this.phase,
      activeModal: this.activeModal,
      openChestId: this.openChestId,
      craftStationKind: this.craftStationKind,
      craftStationTier: this.craftStationTier,
      craftStationCoords: this.craftStationCoords ? { ...this.craftStationCoords } : null,
      nearbyChestCount: nearbyChests.length,
      hp: Math.round(this.player.hp),
      maxHp: Math.round(stats.maxHp),
      armorTotal: stats.armor,
      attackTotal: stats.weaponDamage,
      miningPowerTotal,
      blockReductionPct: Math.round(stats.blockReduction * 100),
      blocking: this.player.blocking,
      hunger: Math.round(this.player.hunger),
      maxHunger: Math.round(this.player.maxHunger),
      wellFedThreshold: stats.wellFedThreshold,
      hungerDamagePct: stats.hungerDamagePct,
      permanentMaxHpBonus: this.player.permanentMaxHpBonus,
      ancientCoins: availableCounts.get('ancient_coin') ?? 0,
      skills: this.cachedSkillsSnapshot,
      activeFoodBuff: this.player.activeFoodBuff
        ? { ...this.player.activeFoodBuff, buffs: { ...this.player.activeFoodBuff.buffs } }
        : null,
      cookingPot: {
        ...this.cookingPot,
        outputDish: this.cookingPot.outputDish ? { ...this.cookingPot.outputDish } : null,
      },
      cookingCodex: this.player.cookingCodex.map((c) => ({ ...c })),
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
      loadouts: [
        { ...this.player.loadouts[0] },
        { ...this.player.loadouts[1] },
        { ...this.player.loadouts[2] },
      ],
      hotbar: this.player.hotbar.map((s) => (s ? { ...s } : null)),
      inventory: this.player.inventory.map((s) => (s ? { ...s } : null)),
      pouches: this.cachedPouchesSnapshot,
      chests: this.cachedChestsSnapshot,
      cattle: this.cattleData.cattle.map((c) => ({ ...c })),
      troughs: this.cattleData.troughs.map((t) => ({ ...t })),
      saps: this.cattleData.saps.map((s) => ({ ...s })),
      unlockedSoulIds: Array.from(this.unlockedSoulIds),
      activeSoulIds: Array.from(this.activeSoulIds),
      hoveredTileName: hoveredName,
      hoveredTileHp: hoveredHp,
      hoveredTileCoords: this.hoveredTile ? { ...this.hoveredTile } : null,
      activeBoss: this.getActiveBossHud(),
      bossSummaries: this.cachedBossSummaries,
      socketedCores: Array.from(this.socketedCoreIds),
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
      automationSummary: this.automation.getHudSummary(),
    });
  }

  private emitDebug(): void {
    const biome = getBiomeAt(Math.floor(this.player.x), Math.floor(this.player.y), this.worldConfig);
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
      activeEnemies: this.enemies.filter((e) => e.state !== 'dying').length,
    });
  }

  public dispose(): void {
    this.destroyed = true;
    cancelAnimationFrame(this.frameHandle);
    clearTimeout(this.frameHandle);
    this.input.dispose();
    this.audio.dispose();
    this.renderer.dispose();
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}
