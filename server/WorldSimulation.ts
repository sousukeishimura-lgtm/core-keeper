import { type PlayerAppearance, extractPlayerAppearance } from '../shared/appearance';
import {
  canOccupyShared,
  isBlockingPlaceableItem,
  isSpawnProtectedTile,
  stepPlayerPositionShared,
} from '../shared/collision';
import {
  AUTOSAVE_INTERVAL_MS,
  CHUNK_UNLOAD_GRACE_MS,
  DEFAULT_ONLINE_SEED,
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  MAX_MOVE_INPUTS_PER_TICK,
  ONLINE_ALLIES_SYNC_TICKS,
  ONLINE_AUTOSAVE_CHUNK_SLICE,
  ONLINE_BLOCK_SPEED_MULTIPLIER,
  ONLINE_CHAT_COOLDOWN_MS,
  ONLINE_CHAT_MAX_LENGTH,
  ONLINE_DASH_COOLDOWN_SEC,
  ONLINE_DASH_DURATION_SEC,
  ONLINE_DASH_INVULN_SEC,
  ONLINE_DASH_SPEED_MULTIPLIER,
  ONLINE_DEFAULT_MINE_COOLDOWN_MS,
  ONLINE_LAVA_DAMAGE,
  ONLINE_LAVA_INTERVAL_SEC,
  ONLINE_MAX_INTERACT_REACH,
  ONLINE_MIN_MINE_COOLDOWN_MS,
  ONLINE_MOVE_MAX_CREDIT_SEC,
  ONLINE_MOVE_MAX_STEP_PER_TICK_SEC,
  ONLINE_NICKNAME_CHANGE_COOLDOWN_MS,
  ONLINE_PLACE_COOLDOWN_MS,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PLAYER_SPEED,
  ONLINE_RESPAWN_INVULN_SEC,
  ONLINE_WARP_HOME_COOLDOWN_MS,
  REMOTE_AVATAR_PALETTE,
  SERVER_TICK_DT,
  SERVER_TICK_MS,
  serverChunkCoord,
  serverChunkKey,
  serverLocalCoord,
  serverLocalIndex,
} from '../shared/constants';
import {
  AllyMapMarker,
  ChestActionMessage,
  ChestSlotContainer,
  CombatEventMessage,
  OnlinePlayerCombatStats,
  OnlinePlayerInventoryState,
  OnlineSlotRef,
  RemotePlayerSnapshot,
  ServerToClientMessage,
  PROTOCOL_VERSION,
  computeOnlinePlayerCombatStats,
  finiteOr,
  isUnsupportedOnlinePlaceable,
  sanitizeActiveFoodBuff,
  sanitizeChatText,
  sanitizeChestLabel,
  sanitizeEquipmentLoadoutShared,
  sanitizeInventorySlotShared,
  sanitizeStringArray,
} from '../shared/protocol';
export { isUnsupportedOnlinePlaceable };
import {
  ALL_BOSSES,
  ALL_RECIPES,
  MINING_CONFIG,
  RECIPE_DEFS,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getItemDef,
  getOverlayDef,
} from '../src/data/registry';
import { computeIncomingDamage } from '../src/simulation/CombatSystem';
import {
  addItemToSlots,
  canMergeSlots,
  consumeItemAcrossSources,
  consumeSlotDurability,
  countAvailableMaterials,
  createChestEntity,
  createInventorySlot,
  getMaxCraftableCount,
  isIngotRecipe,
  isValidArc1BossCoreId,
  transferSlotToSlots,
} from '../src/simulation/InventorySystem';
import {
  applyMiningHit,
  computeMiningDamage,
  isBridgeBlockedByPlayers,
  isLavaHazardCell,
  tickWallRegeneration,
  tryPlaceItemAt,
} from '../src/simulation/MiningSystem';
import { createActiveFoodBuff } from '../src/simulation/SurvivalSystem';
import {
  DEFAULT_WORLD_CONFIG,
  getBiomeIdAt,
  getBossSpawnAnchorForConfig,
} from '../src/simulation/WorldGenerator';
import { ActiveFoodBuff } from '../src/types/entity';
import { ChestEntity, EquipSlotKey, EquipmentLoadout, InventorySlot } from '../src/types/item';
import {
  ActiveWallDamage,
  Direction,
  GroundId,
  OverlayId,
  WallId,
  WorldConfig,
  getGroundId,
  getOverlayId,
  getWallId,
  setCellDamageStage,
} from '../src/types/world';
import { ChunkProjector } from './ChunkProjector';
import {
  OnlineCombatPlayerView,
  OnlineCombatSystem,
  type OnlineDropSlotMeta,
} from './OnlineCombatSystem';
import { ServerWorldGenerator } from './WorldGenerator';
import { StoredContainerRecord, StoredPlayerRecord, WorldRepository } from './storage/WorldRepository';

const EQUIP_KEYS: EquipSlotKey[] = ['helmet', 'chest', 'legs', 'offhand', 'ring1', 'ring2'];
const ARC1_CORE_IDS = ['core_slime', 'core_worm', 'core_mage'] as const;
const INNER_BARRIER_BIOMES = new Set([
  'primordial_dirt',
  'inner_chasm',
  'red_clay',
  'ancient_stone',
]);

export type WorldMetaKey =
  | 'world_tick'
  | 'seed'
  | 'defeated_bosses'
  | 'socketed_cores'
  | 'great_barrier_unlocked';

export function buildChunkSpatialBuckets<T extends { x: number; y: number }>(
  entities: Iterable<T>,
): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const entity of entities) {
    const cKey = serverChunkKey(
      serverChunkCoord(Math.floor(entity.x)),
      serverChunkCoord(Math.floor(entity.y)),
    );
    let bucket = buckets.get(cKey);
    if (!bucket) {
      bucket = [];
      buckets.set(cKey, bucket);
    }
    bucket.push(entity);
  }
  return buckets;
}

export function collectSubscribedFromChunkBuckets<T>(
  buckets: ReadonlyMap<string, readonly T[]>,
  subscribedKeys: Iterable<string>,
  exclude?: (item: T) => boolean,
): T[] {
  const out: T[] = [];
  for (const cKey of subscribedKeys) {
    const bucket = buckets.get(cKey);
    if (!bucket) continue;
    for (let i = 0; i < bucket.length; i++) {
      const item = bucket[i];
      if (exclude && exclude(item)) continue;
      out.push(item);
    }
  }
  return out;
}

interface InventoryConservationBucket {
  totalCount: number;
  durabilities: number[];
}

function buildInventoryConservationMap(
  state: OnlinePlayerInventoryState,
): Map<string, InventoryConservationBucket> {
  const map = new Map<string, InventoryConservationBucket>();
  const visit = (slot: InventorySlot | null) => {
    if (!slot || slot.count <= 0) return;
    const cookedSig = slot.cookedData ? JSON.stringify(slot.cookedData) : '';
    const key = `${slot.itemId}|${slot.reinforced ? 1 : 0}|${cookedSig}`;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = { totalCount: 0, durabilities: [] };
      map.set(key, bucket);
    }
    bucket.totalCount += slot.count;
    if (typeof slot.durability === 'number') {
      bucket.durabilities.push(slot.durability);
    }
  };
  for (const s of state.hotbar) visit(s);
  for (const s of state.inventory) visit(s);
  for (const l of state.loadouts) {
    for (const k of EQUIP_KEYS) visit(l[k]);
  }
  for (const bucket of map.values()) {
    if (bucket.durabilities.length > 1) {
      bucket.durabilities.sort((a, b) => b - a);
    }
  }
  return map;
}

/**
 * C-1 conservation guard: verifies that a client-proposed inventory snapshot does not conjure
 * new items, increase counts, inflate durability, forge reinforcement, or fabricate cooked dishes.
 */
export function verifyInventoryConservation(
  current: OnlinePlayerInventoryState,
  proposed: OnlinePlayerInventoryState,
): boolean {
  const curMap = buildInventoryConservationMap(current);
  const propMap = buildInventoryConservationMap(proposed);
  for (const [key, propBucket] of propMap.entries()) {
    const curBucket = curMap.get(key);
    if (!curBucket) return false;
    if (propBucket.totalCount > curBucket.totalCount) return false;
    if (propBucket.durabilities.length > curBucket.durabilities.length) return false;
    for (let i = 0; i < propBucket.durabilities.length; i++) {
      if (propBucket.durabilities[i] > curBucket.durabilities[i]) {
        return false;
      }
    }
  }
  return true;
}

function createDefaultOnlineInventoryState(): OnlinePlayerInventoryState {
  const loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout] = [
    createEmptyLoadout(),
    createEmptyLoadout(),
    createEmptyLoadout(),
  ];
  loadouts[0].offhand = createInventorySlot('wooden_shield', 1);
  return {
    hotbar: createStarterHotbar(),
    inventory: createStarterInventory(),
    loadouts,
    activeLoadoutIndex: 0,
    selectedHotbarIndex: 0,
    tilesMined: 0,
    blocksPlaced: 0,
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
  };
}

const CHEST_ID_REGEX = /^chest_(-?\d+)_(-?\d+)$/;

function parseChestCoords(chestId: string): { tx: number; ty: number } | null {
  if (typeof chestId !== 'string' || chestId.length > 48) return null;
  const m = CHEST_ID_REGEX.exec(chestId);
  if (!m) return null;
  const tx = Number(m[1]);
  const ty = Number(m[2]);
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty)) return null;
  return { tx, ty };
}

function cloneChestEntity(chest: ChestEntity): ChestEntity {
  return {
    id: chest.id,
    tx: chest.tx,
    ty: chest.ty,
    label: chest.label,
    ...(chest.locked ? { locked: true } : {}),
    slots: chest.slots.map(cloneInventorySlot),
  };
}

function hydrateChestFromRecord(rec: StoredContainerRecord): ChestEntity | null {
  if (rec.type !== 'chest') return null;
  const coords = parseChestCoords(rec.id) ?? { tx: rec.x, ty: rec.y };
  if (!Number.isInteger(coords.tx) || !Number.isInteger(coords.ty)) return null;
  const chest = createChestEntity(coords.tx, coords.ty);
  try {
    const parsed = JSON.parse(rec.dataJson) as Partial<ChestEntity>;
    chest.label = sanitizeChestLabel(parsed?.label);
    if (parsed?.locked) chest.locked = true;
    if (Array.isArray(parsed?.slots)) {
      chest.slots = Array.from({ length: 18 }, (_, i) =>
        sanitizeInventorySlotShared(parsed.slots?.[i]),
      );
    }
  } catch {
    // Fallback to empty chest on corrupt JSON
  }
  return chest;
}

export function sanitizeOnlineInventoryState(raw: unknown): OnlinePlayerInventoryState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<OnlinePlayerInventoryState>;
  if (!Array.isArray(obj.hotbar) || !Array.isArray(obj.inventory)) return null;

  const hotbar: (InventorySlot | null)[] = Array.from({ length: 10 }, (_, i) =>
    sanitizeInventorySlotShared(obj.hotbar?.[i]),
  );
  const inventory: (InventorySlot | null)[] = Array.from({ length: 30 }, (_, i) =>
    sanitizeInventorySlotShared(obj.inventory?.[i]),
  );
  const rawLoadouts = Array.isArray(obj.loadouts) ? obj.loadouts : [];
  const loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout] = [
    sanitizeEquipmentLoadoutShared(rawLoadouts[0]),
    sanitizeEquipmentLoadoutShared(rawLoadouts[1]),
    sanitizeEquipmentLoadoutShared(rawLoadouts[2]),
  ];
  const activeLoadoutIndex =
    typeof obj.activeLoadoutIndex === 'number' && Number.isInteger(obj.activeLoadoutIndex)
      ? Math.max(0, Math.min(2, obj.activeLoadoutIndex))
      : 0;
  const selectedHotbarIndex =
    typeof obj.selectedHotbarIndex === 'number' && Number.isInteger(obj.selectedHotbarIndex)
      ? Math.max(0, Math.min(9, obj.selectedHotbarIndex))
      : 0;
  const tilesMined =
    typeof obj.tilesMined === 'number' && Number.isFinite(obj.tilesMined)
      ? Math.max(0, Math.floor(obj.tilesMined))
      : 0;
  const blocksPlaced =
    typeof obj.blocksPlaced === 'number' && Number.isFinite(obj.blocksPlaced)
      ? Math.max(0, Math.floor(obj.blocksPlaced))
      : 0;
  const permanentMaxHpBonus = Math.round(finiteOr(obj.permanentMaxHpBonus, 0, 0, 10000));
  const consumedPermanentHpIds = Array.from(
    new Set(sanitizeStringArray(obj.consumedPermanentHpIds)),
  ).slice(0, 64);

  const activeFoodBuff = sanitizeActiveFoodBuff(obj.activeFoodBuff);

  return {
    hotbar,
    inventory,
    loadouts,
    activeLoadoutIndex,
    selectedHotbarIndex,
    tilesMined,
    blocksPlaced,
    permanentMaxHpBonus,
    consumedPermanentHpIds,
    ...(activeFoodBuff ? { activeFoodBuff } : {}),
  };
}

function hydrateInventoryFromJson(json: string): OnlinePlayerInventoryState {
  if (json && json !== '{}') {
    try {
      const parsed = JSON.parse(json);
      const clean = sanitizeOnlineInventoryState(parsed);
      if (clean) return clean;
    } catch {
      // Fallback to default starter state below
    }
  }
  return createDefaultOnlineInventoryState();
}

function cloneInventorySlot(s: InventorySlot | null): InventorySlot | null {
  if (!s) return null;
  const out: InventorySlot = { ...s };
  if (s.cookedData) {
    out.cookedData = {
      ...s.cookedData,
      ingredientIds: [s.cookedData.ingredientIds[0], s.cookedData.ingredientIds[1]],
      permanentHpSourceIds: [...s.cookedData.permanentHpSourceIds],
      buffs: { ...s.cookedData.buffs },
    };
  }
  return out;
}

function cloneInventoryState(state: OnlinePlayerInventoryState): OnlinePlayerInventoryState {
  const cloneLoadout = (l: EquipmentLoadout): EquipmentLoadout => ({
    helmet: cloneInventorySlot(l.helmet),
    chest: cloneInventorySlot(l.chest),
    legs: cloneInventorySlot(l.legs),
    offhand: cloneInventorySlot(l.offhand),
    ring1: cloneInventorySlot(l.ring1),
    ring2: cloneInventorySlot(l.ring2),
  });
  return {
    hotbar: state.hotbar.map(cloneInventorySlot),
    inventory: state.inventory.map(cloneInventorySlot),
    loadouts: [
      cloneLoadout(state.loadouts[0]),
      cloneLoadout(state.loadouts[1]),
      cloneLoadout(state.loadouts[2]),
    ],
    activeLoadoutIndex: state.activeLoadoutIndex,
    selectedHotbarIndex: state.selectedHotbarIndex,
    tilesMined: state.tilesMined,
    blocksPlaced: state.blocksPlaced,
    permanentMaxHpBonus: state.permanentMaxHpBonus ?? 0,
    consumedPermanentHpIds: state.consumedPermanentHpIds
      ? [...state.consumedPermanentHpIds]
      : [],
    activeFoodBuff: state.activeFoodBuff
      ? { ...state.activeFoodBuff, buffs: { ...state.activeFoodBuff.buffs } }
      : null,
  };
}

export interface QueuedMoveInput {
  seq: number;
  moveX: number;
  moveY: number;
  dt: number;
  facingX: number;
  facingY: number;
  dash: boolean;
  teleportEpoch?: number;
}

export interface OnlinePlayerRuntime {
  record: StoredPlayerRecord;
  inventoryState: OnlinePlayerInventoryState;
  cachedCombatStats: OnlinePlayerCombatStats;
  cachedAppearance: PlayerAppearance;
  color: string;
  facingX: number;
  facingY: number;
  lastProcessedSeq: number;
  teleportEpoch: number;
  moveTimeCreditSec: number;
  inputQueue: QueuedMoveInput[];
  dashActiveSec: number;
  dashCooldownSec: number;
  dashDirX: number;
  dashDirY: number;
  swingUntilMs: number;
  mineCooldownUntilMs: number;
  mineCooldownDurationMs: number;
  placeCooldownUntilMs: number;
  placeCooldownDurationMs: number;
  lavaDamageCooldownSec: number;
  needsAlliesSync: boolean;
  vx: number;
  vy: number;
  invulnSec: number;
  blocking: boolean;
  attackCooldownUntilMs: number;
  attackCooldownDurationMs: number;
  lastChatAtMs: number;
  lastWarpAtMs: number;
  lastRenameAtMs: number;
  activeFoodBuff: ActiveFoodBuff | null;
  regenCarry: number;
  combatView: OnlineCombatPlayerView;
  send: (msg: ServerToClientMessage) => void;
}

interface LoadedChunkEntry {
  cx: number;
  cy: number;
  key: string;
  cells: Uint32Array;
  lastUnreferencedAt: number | null;
}

export function encodeCellsToBase64(cells: Uint32Array): string {
  return Buffer.from(cells.buffer, cells.byteOffset, cells.byteLength).toString('base64');
}

export function pickAvatarColor(playerId: string): string {
  let hash = 0;
  for (let i = 0; i < playerId.length; i++) {
    hash = (Math.imul(hash, 31) + playerId.charCodeAt(i)) | 0;
  }
  return REMOTE_AVATAR_PALETTE[Math.abs(hash) % REMOTE_AVATAR_PALETTE.length];
}

const DIR_CONTAINER_PREFIX = 'dir_';

function makeDirContainerId(tx: number, ty: number): string {
  return `${DIR_CONTAINER_PREFIX}${tx}_${ty}`;
}

function parseDirContainerCoords(id: string): { tx: number; ty: number } | null {
  if (!id.startsWith(DIR_CONTAINER_PREFIX)) return null;
  const rest = id.slice(DIR_CONTAINER_PREFIX.length);
  const sep = rest.indexOf('_');
  if (sep <= 0) return null;
  const tx = Number(rest.slice(0, sep));
  const ty = Number(rest.slice(sep + 1));
  if (!Number.isSafeInteger(tx) || !Number.isSafeInteger(ty)) return null;
  return { tx, ty };
}

function isElapsedCooldownActive(nowMs: number, lastAtMs: number, cooldownMs: number): boolean {
  return lastAtMs > 0 && nowMs >= lastAtMs && nowMs - lastAtMs < cooldownMs;
}

function isUntilCooldownActive(nowMs: number, untilMs: number, durationMs: number): boolean {
  if (untilMs <= 0) return false;
  const remaining = untilMs - nowMs;
  return remaining > 0 && remaining <= Math.max(durationMs, 1);
}

const ALWAYS_OPEN_DOOR = (): boolean => true;
const EMPTY_REMOTE_PLAYERS: RemotePlayerSnapshot[] = [];

/**
 * Authoritative 20Hz world simulation managing chunk streaming, collision-verified
 * player movement, mining/placement mutations, wall regeneration, dirty-set autosave,
 * and idle chunk unloading.
 */
export class WorldSimulation {
  private readonly repo: WorldRepository;
  private readonly generator: ServerWorldGenerator;
  private readonly worldConfig: WorldConfig;
  private readonly projector = new ChunkProjector();
  public readonly combat: OnlineCombatSystem;

  private readonly chunks = new Map<string, LoadedChunkEntry>();
  private lastChunkCx = Number.NaN;
  private lastChunkCy = Number.NaN;
  private lastChunkRef: LoadedChunkEntry | null = null;
  private readonly tileLookupBound = (tx: number, ty: number): number => this.getTile(tx, ty);
  private readonly dirtyChunks = new Set<string>();
  private readonly chests = new Map<string, ChestEntity>();
  private readonly chestsByChunk = new Map<string, Set<string>>();
  private readonly tileDirs = new Map<string, Direction>();
  private readonly tileDirsByChunk = new Map<string, Set<string>>();
  private readonly dirtyContainers = new Set<string>();
  private readonly deletedContainerIds = new Set<string>();
  private readonly players = new Map<string, OnlinePlayerRuntime>();
  private readonly dirtyPlayers = new Set<string>();
  private readonly wallDamage = new Map<string, ActiveWallDamage>();
  private readonly socketedCoreIds = new Set<string>();
  private readonly combatViewsBuf: OnlineCombatPlayerView[] = [];

  private readonly clockOriginWallMs = Date.now();
  private readonly clockOriginPerfMs = performance.now();
  private lastMonotonicNowMs = this.clockOriginWallMs;

  private worldTick: number;
  private greatBarrierUnlocked: boolean;
  private simTimeSec = 0;
  private readonly dirtyMetaKeys = new Set<WorldMetaKey>();
  private lastAlliesOnlineCount = -1;
  private lastAutoSaveMs = this.clockOriginWallMs;
  private tickTimer: ReturnType<typeof setTimeout> | null = null;
  private tickRunning = false;
  private nextTickAtPerfMs = 0;
  private lastStepTickNowMs: number | null = null;
  private consecutiveTickErrors = 0;

  private invalidateChunkLookupCache(): void {
    this.lastChunkCx = Number.NaN;
    this.lastChunkCy = Number.NaN;
    this.lastChunkRef = null;
  }

  private markMetaDirty(...keys: WorldMetaKey[]): void {
    for (const key of keys) {
      this.dirtyMetaKeys.add(key);
    }
  }

  public getDirtyMetaKeys(): ReadonlySet<WorldMetaKey> {
    return this.dirtyMetaKeys;
  }

  /**
   * Returns a per-instance monotonic epoch-like timestamp in milliseconds.
   * Immune to OS wall-clock rollbacks and isolated per WorldSimulation instance.
   */
  public getMonotonicNowMs(rawNowMs?: number): number {
    let candidate: number;
    if (rawNowMs !== undefined && Number.isFinite(rawNowMs)) {
      candidate = Math.round(rawNowMs);
    } else {
      const elapsed = Math.max(0, performance.now() - this.clockOriginPerfMs);
      candidate = Math.round(this.clockOriginWallMs + elapsed);
    }
    if (candidate > this.lastMonotonicNowMs) {
      this.lastMonotonicNowMs = candidate;
    }
    return this.lastMonotonicNowMs;
  }

  constructor(repo: WorldRepository, defaultSeed = DEFAULT_ONLINE_SEED) {
    this.repo = repo;
    const seed = this.repo.getOrInitSeed(defaultSeed);
    this.worldConfig = { ...DEFAULT_WORLD_CONFIG, seed, hardMode: false };
    this.worldTick = this.repo.getWorldTick();
    this.greatBarrierUnlocked = this.repo.getMeta('great_barrier_unlocked') === '1';
    const savedCores = this.repo.getMeta('socketed_cores');
    if (savedCores) {
      try {
        const parsed = JSON.parse(savedCores);
        if (Array.isArray(parsed)) {
          for (const id of parsed) {
            if (typeof id === 'string' && isValidArc1BossCoreId(id)) {
              this.socketedCoreIds.add(id);
            }
          }
        }
      } catch {
        // Ignore corrupt saved cores list
      }
    }
    if (!this.greatBarrierUnlocked && ARC1_CORE_IDS.every((id) => this.socketedCoreIds.has(id))) {
      this.greatBarrierUnlocked = true;
      this.markMetaDirty('great_barrier_unlocked');
    }
    this.generator = new ServerWorldGenerator(seed);

    let initialDefeatedBossIds: string[] = [];
    const savedBosses = this.repo.getMeta('defeated_bosses');
    if (savedBosses) {
      try {
        const parsed = JSON.parse(savedBosses);
        if (Array.isArray(parsed)) {
          initialDefeatedBossIds = parsed.filter((id): id is string => typeof id === 'string');
        }
      } catch {
        initialDefeatedBossIds = [];
      }
    }

    this.combat = new OnlineCombatSystem(
      {
        getWorldConfig: () => this.worldConfig,
        getSimTimeSec: () => this.simTimeSec,
        getPlayers: () => {
          this.combatViewsBuf.length = 0;
          for (const rt of this.players.values()) {
            this.combatViewsBuf.push(this.refreshCombatView(rt));
          }
          return this.combatViewsBuf;
        },
        getTile: (tx, ty) => this.getTile(tx, ty),
        getLoadedTileFast: (tx, ty) => this.getLoadedTileFast(tx, ty),
        getDefeatedBossCount: () => this.combat.getDefeatedBossIds().length,
        getOnlinePlayerCount: () => this.players.size,
        isCoreSocketed: (coreItemId) => this.socketedCoreIds.has(coreItemId),
        onPlayerDamaged: (playerId) => {
          const rt = this.players.get(playerId);
          if (rt && rt.record.hp <= 0) {
            rt.blocking = false;
            rt.dashActiveSec = 0;
            rt.inputQueue.length = 0;
            rt.activeFoodBuff = null;
            rt.regenCarry = 0;
            this.syncFoodBuffToInventoryState(rt);
          }
          this.dirtyPlayers.add(playerId);
        },
        onPlayerArmorDamaged: (playerId) => {
          const rt = this.players.get(playerId);
          if (!rt) return;
          const idx = Math.max(0, Math.min(2, rt.inventoryState.activeLoadoutIndex));
          const loadout = rt.inventoryState.loadouts[idx];
          let changed = false;
          for (const key of ['helmet', 'chest', 'legs'] as const) {
            const slot = loadout[key];
            if (slot && typeof slot.durability === 'number' && slot.durability > 0) {
              consumeSlotDurability(slot, 1);
              changed = true;
            }
          }
          if (changed) {
            this.commitPlayerInventory(rt, true);
          }
        },
        onPlayerShieldBlocked: (playerId) => {
          const rt = this.players.get(playerId);
          if (!rt) return;
          const idx = Math.max(0, Math.min(2, rt.inventoryState.activeLoadoutIndex));
          const offhand = rt.inventoryState.loadouts[idx].offhand;
          if (!offhand) return;
          const def = getItemDef(offhand.itemId);
          if (!def || (def.category !== 'shield' && !(def.blockReduction && def.blockReduction > 0))) return;
          if (typeof offhand.durability === 'number' && offhand.durability > 0) {
            consumeSlotDurability(offhand, 1);
            if (offhand.durability <= 0) {
              rt.blocking = false;
            }
            this.commitPlayerInventory(rt, true);
          }
        },
        onPlayerWeaponUsed: (playerId) => {
          const rt = this.players.get(playerId);
          if (!rt) return;
          const sel = rt.inventoryState.hotbar[rt.inventoryState.selectedHotbarIndex];
          if (!sel) return;
          const def = getItemDef(sel.itemId);
          if (def?.category === 'weapon' && typeof sel.durability === 'number' && sel.durability > 0) {
            consumeSlotDurability(sel, 1);
            this.commitPlayerInventory(rt, true);
          }
        },
        onPlayerPickupItem: (playerId, itemId, count, meta?: OnlineDropSlotMeta) => {
          const rt = this.players.get(playerId);
          if (!rt || !itemId || !(count > 0)) return count;
          const hasMeta = Boolean(
            meta &&
              (meta.durability !== undefined ||
                meta.maxDurability !== undefined ||
                meta.reinforced ||
                meta.cookedData),
          );
          let rem: number;
          if (hasMeta && meta) {
            const incomingSlot: InventorySlot = {
              itemId,
              count,
              ...(meta.durability !== undefined ? { durability: meta.durability } : {}),
              ...(meta.maxDurability !== undefined ? { maxDurability: meta.maxDurability } : {}),
              ...(meta.reinforced ? { reinforced: true } : {}),
              ...(meta.cookedData ? { cookedData: { ...meta.cookedData } } : {}),
            };
            rem = transferSlotToSlots(rt.inventoryState.hotbar, incomingSlot);
            if (rem > 0) {
              rem = transferSlotToSlots(rt.inventoryState.inventory, {
                ...incomingSlot,
                count: rem,
              });
            }
          } else {
            rem = addItemToSlots(rt.inventoryState.hotbar, itemId, count);
            if (rem > 0) {
              rem = addItemToSlots(rt.inventoryState.inventory, itemId, rem);
            }
          }
          if (rem < count) {
            this.commitPlayerInventory(rt, true);
          }
          return rem;
        },
        onDefeatedBossChanged: () => {
          this.markMetaDirty('defeated_bosses');
          this.broadcastToAll({
            type: 'world_meta_sync',
            socketedCoreIds: this.getSocketedCoreIds(),
            greatBarrierUnlocked: this.greatBarrierUnlocked,
            defeatedBossIds: this.combat.getDefeatedBossIds(),
          });
        },
        onSaveImportantDrop: (drop) => {
          const meta: OnlineDropSlotMeta = {};
          if (drop.durability !== undefined) meta.durability = drop.durability;
          if (drop.maxDurability !== undefined) meta.maxDurability = drop.maxDurability;
          if (drop.reinforced !== undefined) meta.reinforced = drop.reinforced;
          if (drop.cookedData !== undefined) meta.cookedData = drop.cookedData;
          if (drop.priority !== undefined) meta.priority = drop.priority;
          this.repo.upsertWorldDrop({
            id: drop.id,
            itemId: drop.itemId,
            count: drop.count,
            x: drop.x,
            y: drop.y,
            metaJson: JSON.stringify(meta),
            createdAt: this.getMonotonicNowMs(),
          });
        },
        onDeleteImportantDrop: (dropId) => {
          this.repo.deleteWorldDrop(dropId);
        },
        broadcastEventAt: (x, y, event) => {
          this.broadcastCombatEventAt(x, y, event);
        },
        sendEventToPlayer: (playerId, event) => {
          const rt = this.players.get(playerId);
          if (rt) rt.send(event);
        },
      },
      initialDefeatedBossIds,
    );
    this.combat.restoreImportantDrops(this.repo.loadWorldDrops());
  }

  private refreshPlayerDerivedCache(rt: OnlinePlayerRuntime): void {
    const baseStats = computeOnlinePlayerCombatStats(rt.inventoryState);
    const foodArmor = Math.max(0, Math.round(rt.activeFoodBuff?.buffs.armorFlat ?? 0));
    const stats: OnlinePlayerCombatStats =
      foodArmor > 0
        ? { ...baseStats, armor: baseStats.armor + foodArmor }
        : baseStats;
    rt.cachedCombatStats = stats;
    rt.cachedAppearance = extractPlayerAppearance(
      rt.inventoryState.hotbar,
      rt.inventoryState.selectedHotbarIndex,
      rt.inventoryState.loadouts,
      rt.inventoryState.activeLoadoutIndex,
    );
    if (rt.record.hp > stats.maxHp) {
      rt.record.hp = stats.maxHp;
    }
    if (!stats.hasShield) {
      rt.blocking = false;
    }
  }

  private syncFoodBuffToInventoryState(rt: OnlinePlayerRuntime): void {
    rt.inventoryState.activeFoodBuff = rt.activeFoodBuff
      ? { ...rt.activeFoodBuff, buffs: { ...rt.activeFoodBuff.buffs } }
      : null;
  }

  private commitPlayerInventory(rt: OnlinePlayerRuntime, emitSync = true): void {
    this.syncFoodBuffToInventoryState(rt);
    this.refreshPlayerDerivedCache(rt);
    rt.record.inventoryJson = JSON.stringify(rt.inventoryState);
    this.dirtyPlayers.add(rt.record.playerId);
    if (emitSync) {
      rt.send({
        type: 'inventory_sync',
        inventoryState: cloneInventoryState(rt.inventoryState),
      });
    }
  }

  private indexChest(chest: ChestEntity): void {
    this.chests.set(chest.id, chest);
    const cKey = serverChunkKey(serverChunkCoord(chest.tx), serverChunkCoord(chest.ty));
    let bucket = this.chestsByChunk.get(cKey);
    if (!bucket) {
      bucket = new Set<string>();
      this.chestsByChunk.set(cKey, bucket);
    }
    bucket.add(chest.id);
  }

  private unindexChest(chestId: string): void {
    const chest = this.chests.get(chestId);
    if (!chest) return;
    this.chests.delete(chestId);
    const cKey = serverChunkKey(serverChunkCoord(chest.tx), serverChunkCoord(chest.ty));
    const bucket = this.chestsByChunk.get(cKey);
    if (bucket) {
      bucket.delete(chestId);
      if (bucket.size === 0) this.chestsByChunk.delete(cKey);
    }
  }

  public getSocketedCoreIds(): string[] {
    return Array.from(this.socketedCoreIds);
  }

  public isGreatBarrierUnlocked(): boolean {
    return this.greatBarrierUnlocked;
  }

  public getTileDir(tx: number, ty: number): Direction | undefined {
    this.ensureChunkLoaded(serverChunkCoord(tx), serverChunkCoord(ty));
    return this.tileDirs.get(makeDirContainerId(tx, ty));
  }

  private createCombatView(rt: OnlinePlayerRuntime): OnlineCombatPlayerView {
    return {
      playerId: rt.record.playerId,
      x: rt.record.x,
      y: rt.record.y,
      vx: rt.vx,
      vy: rt.vy,
      facingX: rt.facingX,
      facingY: rt.facingY,
      get hp() {
        return rt.record.hp;
      },
      set hp(v: number) {
        rt.record.hp = v;
      },
      get invulnSec() {
        return rt.invulnSec;
      },
      set invulnSec(v: number) {
        rt.invulnSec = v;
      },
      blocking: rt.blocking,
      dead: rt.record.hp <= 0,
      armor: 0,
      hasShield: false,
      blockReduction: 0,
      attackCooldownUntilMs: rt.attackCooldownUntilMs,
      attackCooldownDurationMs: rt.attackCooldownDurationMs,
      swingUntilMs: rt.swingUntilMs,
    };
  }

  private refreshCombatView(rt: OnlinePlayerRuntime): OnlineCombatPlayerView {
    const stats = rt.cachedCombatStats;
    const v = rt.combatView;
    v.x = rt.record.x;
    v.y = rt.record.y;
    v.vx = rt.vx;
    v.vy = rt.vy;
    v.facingX = rt.facingX;
    v.facingY = rt.facingY;
    v.blocking = rt.blocking && stats.hasShield && rt.record.hp > 0;
    v.dead = rt.record.hp <= 0;
    v.armor = stats.armor;
    v.hasShield = stats.hasShield;
    v.blockReduction = stats.blockReduction;
    v.attackCooldownUntilMs = rt.attackCooldownUntilMs;
    v.attackCooldownDurationMs = rt.attackCooldownDurationMs;
    v.swingUntilMs = rt.swingUntilMs;
    v.foodDamagePct = Math.max(0, Math.min(2.0, rt.activeFoodBuff?.buffs.damagePct ?? 0));
    v.foodCritPct = Math.max(0, Math.min(0.85, rt.activeFoodBuff?.buffs.critPct ?? 0));
    return v;
  }

  public getSeed(): number {
    return this.generator.getSeed();
  }

  public getWorldTick(): number {
    return this.worldTick;
  }

  public getOnlinePlayerCount(): number {
    return this.players.size;
  }

  public getLoadedChunkCount(): number {
    return this.chunks.size;
  }

  public getDirtyChunkCount(): number {
    return this.dirtyChunks.size;
  }

  public start(): void {
    if (this.tickRunning) return;
    this.tickRunning = true;
    this.lastAutoSaveMs = this.getMonotonicNowMs();
    this.nextTickAtPerfMs = performance.now() + SERVER_TICK_MS;
    const scheduleNext = (): void => {
      if (!this.tickRunning) return;
      const nowPerf = performance.now();
      const delayMs = Math.max(1, Math.round(this.nextTickAtPerfMs - nowPerf));
      this.tickTimer = setTimeout(() => {
        this.tickTimer = null;
        if (!this.tickRunning) return;
        this.stepTickSafe(this.getMonotonicNowMs());
        const afterPerf = performance.now();
        this.nextTickAtPerfMs += SERVER_TICK_MS;
        // Resync target clock if the event loop stalled for >250ms to prevent burst catch-up storms
        if (afterPerf - this.nextTickAtPerfMs > 250) {
          this.nextTickAtPerfMs = afterPerf + SERVER_TICK_MS;
        }
        scheduleNext();
      }, delayMs);
    };
    scheduleNext();
  }

  public stepTickSafe(nowMs = this.getMonotonicNowMs()): boolean {
    try {
      this.stepTick(nowMs);
      this.consecutiveTickErrors = 0;
      return true;
    } catch (err) {
      this.consecutiveTickErrors += 1;
      console.error(
        `[WorldSimulation] Tick error (consecutive=${this.consecutiveTickErrors}):`,
        err,
      );
      return false;
    }
  }

  public stop(): void {
    this.tickRunning = false;
    if (this.tickTimer) {
      clearTimeout(this.tickTimer);
      this.tickTimer = null;
    }
  }

  public ensureChunkLoaded(cx: number, cy: number): LoadedChunkEntry {
    const key = serverChunkKey(cx, cy);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastUnreferencedAt = null;
      return existing;
    }
    const persisted = this.repo.loadChunk(cx, cy);
    const cells = persisted ?? this.generator.generateChunk16(cx, cy);
    const entry: LoadedChunkEntry = {
      cx,
      cy,
      key,
      cells,
      lastUnreferencedAt: null,
    };
    this.chunks.set(key, entry);
    this.lastChunkCx = cx;
    this.lastChunkCy = cy;
    this.lastChunkRef = entry;

    const savedContainers = this.repo.loadContainersInChunk(cx, cy);
    for (const rec of savedContainers) {
      if (rec.type === 'chest' && !this.chests.has(rec.id) && !this.deletedContainerIds.has(rec.id)) {
        const hydrated = hydrateChestFromRecord(rec);
        if (hydrated) {
          this.indexChest(hydrated);
        }
      } else if (rec.type === 'dir' && !this.tileDirs.has(rec.id) && !this.deletedContainerIds.has(rec.id)) {
        try {
          const parsed = JSON.parse(rec.dataJson) as { dir?: unknown };
          if (parsed.dir === 0 || parsed.dir === 1 || parsed.dir === 2 || parsed.dir === 3) {
            this.indexTileDir(rec.id, rec.x, rec.y, parsed.dir);
          }
        } catch {
          // Ignore corrupt dir JSON
        }
      }
    }
    return entry;
  }

  private indexTileDir(dirId: string, tx: number, ty: number, dir: Direction): void {
    this.tileDirs.set(dirId, dir);
    const cKey = serverChunkKey(serverChunkCoord(tx), serverChunkCoord(ty));
    let set = this.tileDirsByChunk.get(cKey);
    if (!set) {
      set = new Set<string>();
      this.tileDirsByChunk.set(cKey, set);
    }
    set.add(dirId);
  }

  private unindexTileDir(dirId: string): void {
    this.tileDirs.delete(dirId);
    const coords = parseDirContainerCoords(dirId);
    if (!coords) return;
    const cKey = serverChunkKey(serverChunkCoord(coords.tx), serverChunkCoord(coords.ty));
    const set = this.tileDirsByChunk.get(cKey);
    if (!set) return;
    set.delete(dirId);
    if (set.size === 0) {
      this.tileDirsByChunk.delete(cKey);
    }
  }

  private getDirsInChunk(cx: number, cy: number): Array<{ tx: number; ty: number; dir: Direction }> {
    const dirIds = this.tileDirsByChunk.get(serverChunkKey(cx, cy));
    if (!dirIds || dirIds.size === 0) return [];
    const out: Array<{ tx: number; ty: number; dir: Direction }> = [];
    for (const dirId of dirIds) {
      const dir = this.tileDirs.get(dirId);
      if (dir === undefined) continue;
      const coords = parseDirContainerCoords(dirId);
      if (!coords) continue;
      out.push({ tx: coords.tx, ty: coords.ty, dir });
    }
    return out;
  }

  public getTile(tx: number, ty: number): number {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    let chunk =
      cx === this.lastChunkCx && cy === this.lastChunkCy && this.lastChunkRef
        ? this.lastChunkRef
        : undefined;
    if (!chunk) {
      chunk = this.ensureChunkLoaded(cx, cy);
      this.lastChunkCx = cx;
      this.lastChunkCy = cy;
      this.lastChunkRef = chunk;
    }
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public getLoadedTileFast(tx: number, ty: number): number {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    let chunk =
      cx === this.lastChunkCx && cy === this.lastChunkCy && this.lastChunkRef
        ? this.lastChunkRef
        : undefined;
    if (!chunk) {
      chunk = this.chunks.get(serverChunkKey(cx, cy));
      if (!chunk) return 0;
      this.lastChunkCx = cx;
      this.lastChunkCy = cy;
      this.lastChunkRef = chunk;
    }
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public setTile(tx: number, ty: number, cell: number): void {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    let chunk =
      cx === this.lastChunkCx && cy === this.lastChunkCy && this.lastChunkRef
        ? this.lastChunkRef
        : undefined;
    if (!chunk) {
      chunk = this.ensureChunkLoaded(cx, cy);
      this.lastChunkCx = cx;
      this.lastChunkCy = cy;
      this.lastChunkRef = chunk;
    }
    chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))] = cell >>> 0;
    this.dirtyChunks.add(chunk.key);
  }

  public rebindPlayer(
    playerId: string,
    nickname: string,
    rawToken: string,
    send: (msg: ServerToClientMessage) => void,
  ): OnlinePlayerRuntime | null {
    const runtime = this.players.get(playerId);
    if (!runtime) return null;

    if (nickname && nickname !== runtime.record.nickname) {
      runtime.record.nickname = nickname;
      this.dirtyPlayers.add(playerId);
    }
    const nowMs = this.getMonotonicNowMs();
    runtime.record.lastSeenAt = nowMs;
    // Reset seq tracking because the reconnecting client resets PredictionBuffer to seq=1
    runtime.lastProcessedSeq = 0;
    runtime.teleportEpoch += 1;
    runtime.moveTimeCreditSec = SERVER_TICK_DT;
    runtime.needsAlliesSync = true;
    runtime.inputQueue.length = 0;
    runtime.send = send;

    this.refreshPlayerDerivedCache(runtime);
    const rebindStats = runtime.cachedCombatStats;

    send({
      type: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      playerId: runtime.record.playerId,
      nickname: runtime.record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: rebindStats.maxHp,
      color: runtime.color,
      onlineCount: this.players.size,
      dead: runtime.record.hp <= 0,
      teleportEpoch: runtime.teleportEpoch,
      socketedCoreIds: this.getSocketedCoreIds(),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      defeatedBossIds: this.combat.getDefeatedBossIds(),
      inventoryState: cloneInventoryState(runtime.inventoryState),
    });

    // Force resend all 5x5 AOI chunks so reconnecting client starts with exact server terrain
    this.syncPlayerAoi(runtime, nowMs, true);
    return runtime;
  }

  public renamePlayer(
    playerId: string,
    nickname: string,
    rawToken: string,
    nowMs = this.getMonotonicNowMs(),
  ): { ok: boolean; remainSec?: number } {
    const runtime = this.players.get(playerId);
    if (!runtime) return { ok: false };
    if (!nickname || nickname === runtime.record.nickname) {
      return { ok: false };
    }
    if (
      isElapsedCooldownActive(nowMs, runtime.lastRenameAtMs, ONLINE_NICKNAME_CHANGE_COOLDOWN_MS)
    ) {
      const remainSec = Math.ceil(
        (ONLINE_NICKNAME_CHANGE_COOLDOWN_MS - (nowMs - runtime.lastRenameAtMs)) / 1000,
      );
      runtime.send({
        type: 'error',
        code: 'RENAME_COOLDOWN',
        message: `ニックネーム変更はあと${remainSec}秒お待ちください`,
      });
      return { ok: false, remainSec };
    }

    runtime.lastRenameAtMs = nowMs;
    runtime.record.nickname = nickname;
    runtime.record.lastSeenAt = nowMs;
    runtime.needsAlliesSync = true;
    this.dirtyPlayers.add(playerId);

    const stats = runtime.cachedCombatStats;
    runtime.send({
      type: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      playerId: runtime.record.playerId,
      nickname: runtime.record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: stats.maxHp,
      color: runtime.color,
      onlineCount: this.players.size,
      dead: runtime.record.hp <= 0,
      teleportEpoch: runtime.teleportEpoch,
      socketedCoreIds: this.getSocketedCoreIds(),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      defeatedBossIds: this.combat.getDefeatedBossIds(),
      inventoryState: cloneInventoryState(runtime.inventoryState),
    });

    return { ok: true };
  }

  public attachPlayer(
    record: StoredPlayerRecord,
    rawToken: string,
    send: (msg: ServerToClientMessage) => void,
  ): OnlinePlayerRuntime {
    const existing = this.rebindPlayer(record.playerId, record.nickname, rawToken, send);
    if (existing) {
      return existing;
    }

    const inventoryState = hydrateInventoryFromJson(record.inventoryJson);
    const stats = computeOnlinePlayerCombatStats(inventoryState);
    const appearance = extractPlayerAppearance(
      inventoryState.hotbar,
      inventoryState.selectedHotbarIndex,
      inventoryState.loadouts,
      inventoryState.activeLoadoutIndex,
    );
    const safeX = Number.isFinite(record.x) ? record.x : DEFAULT_SPAWN_X;
    const safeY = Number.isFinite(record.y) ? record.y : DEFAULT_SPAWN_Y;
    const rawHp = Number.isFinite(record.hp) ? record.hp : stats.maxHp;
    const clampedHp = Math.min(Math.max(0, rawHp), stats.maxHp);
    const runtime: OnlinePlayerRuntime = {
      record: {
        ...record,
        x: safeX,
        y: safeY,
        hp: clampedHp,
        inventoryJson: JSON.stringify(inventoryState),
        lastSeenAt: this.getMonotonicNowMs(),
      },
      inventoryState,
      cachedCombatStats: stats,
      cachedAppearance: appearance,
      color: pickAvatarColor(record.playerId),
      facingX: 0,
      facingY: 1,
      lastProcessedSeq: 0,
      teleportEpoch: 0,
      moveTimeCreditSec: SERVER_TICK_DT,
      inputQueue: [],
      dashActiveSec: 0,
      dashCooldownSec: 0,
      dashDirX: 0,
      dashDirY: 1,
      swingUntilMs: 0,
      mineCooldownUntilMs: 0,
      mineCooldownDurationMs: 0,
      placeCooldownUntilMs: 0,
      placeCooldownDurationMs: 0,
      lavaDamageCooldownSec: 0,
      needsAlliesSync: true,
      vx: 0,
      vy: 0,
      invulnSec: 0,
      blocking: false,
      attackCooldownUntilMs: 0,
      attackCooldownDurationMs: 0,
      lastChatAtMs: 0,
      lastWarpAtMs: 0,
      lastRenameAtMs: 0,
      activeFoodBuff: inventoryState.activeFoodBuff
        ? { ...inventoryState.activeFoodBuff, buffs: { ...inventoryState.activeFoodBuff.buffs } }
        : null,
      regenCarry: 0,
      combatView: null as unknown as OnlineCombatPlayerView,
      send,
    };
    runtime.combatView = this.createCombatView(runtime);
    this.refreshPlayerDerivedCache(runtime);

    this.players.set(record.playerId, runtime);
    this.dirtyPlayers.add(record.playerId);

    // Send welcome packet first
    send({
      type: 'welcome',
      protocolVersion: PROTOCOL_VERSION,
      playerId: record.playerId,
      nickname: record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: runtime.cachedCombatStats.maxHp,
      color: runtime.color,
      onlineCount: this.players.size,
      dead: runtime.record.hp <= 0,
      teleportEpoch: runtime.teleportEpoch,
      socketedCoreIds: this.getSocketedCoreIds(),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      defeatedBossIds: this.combat.getDefeatedBossIds(),
      inventoryState: cloneInventoryState(runtime.inventoryState),
    });

    // Stream initial 5x5 AOI chunks around player
    this.syncPlayerAoi(runtime, this.getMonotonicNowMs(), false);
    this.combat.ensureInitialCavernSlimes();
    return runtime;
  }

  public detachPlayer(playerId: string, nowMs = this.getMonotonicNowMs()): void {
    const runtime = this.players.get(playerId);
    if (!runtime) return;

    this.syncFoodBuffToInventoryState(runtime);
    runtime.record.inventoryJson = JSON.stringify(runtime.inventoryState);
    runtime.record.lastSeenAt = nowMs;
    this.repo.savePlayerImmediate(runtime.record);
    this.dirtyPlayers.delete(playerId);
    this.players.delete(playerId);

    const releasedKeys = this.projector.removePlayer(playerId);
    for (const key of releasedKeys) {
      if (!this.projector.hasSubscribers(key)) {
        const chunk = this.chunks.get(key);
        if (chunk) {
          chunk.lastUnreferencedAt = nowMs;
        }
      }
    }

    // Notify remaining players
    const onlineCount = this.players.size;
    for (const other of this.players.values()) {
      other.send({
        type: 'player_left',
        playerId,
        onlineCount,
      });
    }
  }

  public enqueueInput(playerId: string, input: QueuedMoveInput): void {
    const runtime = this.players.get(playerId);
    if (!runtime) return;
    // H-5: Discard stale in-flight inputs belonging to a pre-warp / pre-respawn epoch
    if (input.teleportEpoch !== undefined && input.teleportEpoch !== runtime.teleportEpoch) {
      return;
    }
    if (
      !Number.isSafeInteger(input.seq) ||
      input.seq <= runtime.lastProcessedSeq ||
      input.seq > runtime.lastProcessedSeq + 1000
    ) {
      return;
    }
    if (runtime.inputQueue.length >= MAX_MOVE_INPUTS_PER_TICK * 3) {
      // Keep the most recent inputs under congestion
      runtime.inputQueue.shift();
    }
    runtime.inputQueue.push(input);
  }

  public syncPlayerInventory(playerId: string, rawState: unknown): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime) return false;
    const clean = sanitizeOnlineInventoryState(rawState);
    if (!clean) return false;

    // C-1: Enforce strict item, durability, reinforcement, and cooked-dish conservation.
    // Rejects conjured items, count inflation, durability repair, or forged food buffs.
    if (!verifyInventoryConservation(runtime.inventoryState, clean)) {
      runtime.send({
        type: 'inventory_sync',
        inventoryState: cloneInventoryState(runtime.inventoryState),
      });
      return false;
    }

    // Preserve server-tracked counters & permanent bonuses so clients cannot spoof stats
    clean.tilesMined = runtime.inventoryState.tilesMined;
    clean.blocksPlaced = runtime.inventoryState.blocksPlaced;
    clean.permanentMaxHpBonus = runtime.inventoryState.permanentMaxHpBonus ?? 0;
    clean.consumedPermanentHpIds = runtime.inventoryState.consumedPermanentHpIds
      ? [...runtime.inventoryState.consumedPermanentHpIds]
      : [];
    runtime.inventoryState = clean;
    this.commitPlayerInventory(runtime, false);
    return true;
  }

  private readOnlineSlot(rt: OnlinePlayerRuntime, ref: OnlineSlotRef): InventorySlot | null {
    if (ref.container === 'hotbar' && ref.index !== undefined) {
      return rt.inventoryState.hotbar[ref.index] ?? null;
    }
    if (ref.container === 'inventory' && ref.index !== undefined) {
      return rt.inventoryState.inventory[ref.index] ?? null;
    }
    if (ref.container === 'equip' && ref.slotKey) {
      const loadout = rt.inventoryState.loadouts[rt.inventoryState.activeLoadoutIndex];
      return loadout?.[ref.slotKey] ?? null;
    }
    return null;
  }

  private writeOnlineSlot(
    rt: OnlinePlayerRuntime,
    ref: OnlineSlotRef,
    slot: InventorySlot | null,
  ): void {
    if (ref.container === 'hotbar' && ref.index !== undefined) {
      rt.inventoryState.hotbar[ref.index] = slot;
    } else if (ref.container === 'inventory' && ref.index !== undefined) {
      rt.inventoryState.inventory[ref.index] = slot;
    } else if (ref.container === 'equip' && ref.slotKey) {
      const loadout = rt.inventoryState.loadouts[rt.inventoryState.activeLoadoutIndex];
      if (loadout) loadout[ref.slotKey] = slot;
    }
  }

  private canPlaceInEquipSlot(slot: InventorySlot | null, key: EquipSlotKey): boolean {
    if (!slot) return true;
    const def = getItemDef(slot.itemId);
    if (!def?.equipSlot) return false;
    if (def.equipSlot === key) return true;
    if ((def.equipSlot === 'ring1' || def.equipSlot === 'ring2') && (key === 'ring1' || key === 'ring2')) {
      return true;
    }
    return false;
  }

  public handleSelectHotbar(playerId: string, index: number): boolean {
    const rt = this.players.get(playerId);
    if (!rt || !Number.isInteger(index)) return false;
    const clamped = Math.max(0, Math.min(9, index));
    if (rt.inventoryState.selectedHotbarIndex === clamped) return true;
    rt.inventoryState.selectedHotbarIndex = clamped;
    this.commitPlayerInventory(rt, false);
    return true;
  }

  public handleSwitchLoadout(playerId: string, index: number): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0 || !Number.isInteger(index)) return false;
    const clamped = Math.max(0, Math.min(2, index));
    rt.inventoryState.activeLoadoutIndex = clamped;
    this.commitPlayerInventory(rt, true);
    return true;
  }

  public handleSwapInvSlot(playerId: string, a: OnlineSlotRef, b: OnlineSlotRef): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (a.container === b.container && a.index === b.index && a.slotKey === b.slotKey) {
      return false;
    }
    const slotA = this.readOnlineSlot(rt, a);
    const slotB = this.readOnlineSlot(rt, b);
    if (!slotA && !slotB) return false;

    if (b.container === 'equip' && b.slotKey && !this.canPlaceInEquipSlot(slotA, b.slotKey)) {
      return false;
    }
    if (a.container === 'equip' && a.slotKey && !this.canPlaceInEquipSlot(slotB, a.slotKey)) {
      return false;
    }

    if (slotA && slotB && a.container !== 'equip' && b.container !== 'equip' && canMergeSlots(slotA, slotB)) {
      const def = getItemDef(slotA.itemId);
      if (def && slotB.count < def.maxStack) {
        const move = Math.min(slotA.count, def.maxStack - slotB.count);
        slotB.count += move;
        slotA.count -= move;
        if (slotA.count <= 0) {
          this.writeOnlineSlot(rt, a, null);
        }
        this.commitPlayerInventory(rt, true);
        return true;
      }
    }

    this.writeOnlineSlot(rt, a, slotB);
    this.writeOnlineSlot(rt, b, slotA);
    this.commitPlayerInventory(rt, true);
    return true;
  }

  public handleQuickEquip(playerId: string, ref: OnlineSlotRef): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const slot = this.readOnlineSlot(rt, ref);
    if (!slot) return false;
    const def = getItemDef(slot.itemId);
    if (!def) return false;

    const loadout = rt.inventoryState.loadouts[rt.inventoryState.activeLoadoutIndex];
    if (ref.container === 'equip' && ref.slotKey) {
      let rem = transferSlotToSlots(rt.inventoryState.inventory, slot);
      if (rem > 0) {
        rem = transferSlotToSlots(rt.inventoryState.hotbar, { ...slot, count: rem });
      }
      if (rem === 0) {
        loadout[ref.slotKey] = null;
        this.commitPlayerInventory(rt, true);
        return true;
      }
      return false;
    }

    if (def.equipSlot) {
      let targetKey: EquipSlotKey = def.equipSlot;
      if (def.equipSlot === 'ring1' || def.equipSlot === 'ring2') {
        targetKey = !loadout.ring1 ? 'ring1' : !loadout.ring2 ? 'ring2' : 'ring1';
      }
      const prev = loadout[targetKey];
      loadout[targetKey] = slot;
      this.writeOnlineSlot(rt, ref, prev);
      this.commitPlayerInventory(rt, true);
      return true;
    }

    const targetArr =
      ref.container === 'hotbar' ? rt.inventoryState.inventory : rt.inventoryState.hotbar;
    const rem = transferSlotToSlots(targetArr, slot);
    if (rem < slot.count) {
      if (rem === 0) this.writeOnlineSlot(rt, ref, null);
      else slot.count = rem;
      this.commitPlayerInventory(rt, true);
      return true;
    }
    return false;
  }

  private getNearbyStationCapabilities(rt: OnlinePlayerRuntime): {
    hasFurnace: boolean;
    hasReinforce: boolean;
    maxWorkbenchTier: number;
  } {
    let hasFurnace = false;
    let hasReinforce = false;
    let maxWorkbenchTier = 0;
    const radius = Math.ceil(ONLINE_MAX_INTERACT_REACH + 1.5);
    const px = Math.floor(rt.record.x);
    const py = Math.floor(rt.record.y);
    for (let ty = py - radius; ty <= py + radius; ty++) {
      for (let tx = px - radius; tx <= px + radius; tx++) {
        if (Math.hypot(tx + 0.5 - rt.record.x, ty + 0.5 - rt.record.y) > ONLINE_MAX_INTERACT_REACH + 1.5) {
          continue;
        }
        const cell = this.getLoadedTileFast(tx, ty);
        if (cell === 0) continue;
        const ovDef = getOverlayDef(getOverlayId(cell));
        if (!ovDef?.isStation) continue;
        if (ovDef.stationKind === 'furnace') hasFurnace = true;
        else if (ovDef.stationKind === 'reinforce') hasReinforce = true;
        else if (ovDef.stationKind === 'workbench') {
          maxWorkbenchTier = Math.max(maxWorkbenchTier, ovDef.workbenchTier ?? 1);
        }
      }
    }
    return { hasFurnace, hasReinforce, maxWorkbenchTier };
  }

  public handleCraftRecipe(playerId: string, recipeId: string, requestedCount = 1): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const recipe = RECIPE_DEFS.get(recipeId);
    if (!recipe) return false;

    const caps = this.getNearbyStationCapabilities(rt);
    const stationAllowed =
      recipe.station === 'hand' ||
      (recipe.station === 'furnace' && caps.hasFurnace) ||
      (recipe.station === 'workbench' && caps.maxWorkbenchTier >= recipe.minTier);
    if (!stationAllowed) {
      rt.send({
        type: 'error',
        code: 'STATION_REQUIRED',
        message: '必要な作業台または精錬炉が近くにありません',
      });
      return false;
    }

    const counts = countAvailableMaterials(rt.inventoryState.hotbar, rt.inventoryState.inventory, []);
    const maxPossible = getMaxCraftableCount(recipe, counts);
    if (maxPossible <= 0) {
      rt.send({
        type: 'error',
        code: 'NO_MATERIALS',
        message: '製作に必要な素材が不足しています',
      });
      return false;
    }

    const clampedReq = Number.isFinite(requestedCount)
      ? Math.max(1, Math.min(999, Math.floor(requestedCount)))
      : 1;
    const targetCount = Math.min(maxPossible, clampedReq);

    const tryAtomicBatch = (
      times: number,
    ): { hotbar: (InventorySlot | null)[]; inventory: (InventorySlot | null)[] } | null => {
      const nextHotbar = rt.inventoryState.hotbar.map(cloneInventorySlot);
      const nextInventory = rt.inventoryState.inventory.map(cloneInventorySlot);
      for (const ing of recipe.ingredients) {
        consumeItemAcrossSources(ing.itemId, ing.count * times, nextHotbar, nextInventory, []);
      }
      const totalOut = recipe.outputCount * times;
      let rem = addItemToSlots(nextHotbar, recipe.outputItemId, totalOut);
      if (rem > 0) {
        rem = addItemToSlots(nextInventory, recipe.outputItemId, rem);
      }
      return rem === 0 ? { hotbar: nextHotbar, inventory: nextInventory } : null;
    };

    let craftedTimes = targetCount;
    let crafted = tryAtomicBatch(targetCount);
    if (!crafted && targetCount > 1) {
      craftedTimes = 0;
      let lo = 1;
      let hi = targetCount - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const attempt = tryAtomicBatch(mid);
        if (attempt) {
          crafted = attempt;
          craftedTimes = mid;
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
    }

    if (!crafted || craftedTimes <= 0) {
      rt.send({
        type: 'error',
        code: 'INVENTORY_FULL',
        message: 'インベントリに空きがありません',
      });
      return false;
    }

    rt.inventoryState.hotbar = crafted.hotbar;
    rt.inventoryState.inventory = crafted.inventory;
    this.commitPlayerInventory(rt, true);
    rt.send({
      type: 'action_feedback',
      action: 'craft',
      itemId: recipe.outputItemId,
      label: getItemDef(recipe.outputItemId)?.name ?? recipe.outputItemId,
      count: recipe.outputCount * craftedTimes,
      craftedTimes,
    });
    return true;
  }

  public handleCraftAllIngots(playerId: string): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;

    const caps = this.getNearbyStationCapabilities(rt);
    if (!caps.hasFurnace) {
      rt.send({
        type: 'error',
        code: 'STATION_REQUIRED',
        message: '精錬炉の近くでのみインゴットを一括製作できます',
      });
      return false;
    }

    const ingotRecipes = ALL_RECIPES.filter(isIngotRecipe);
    let workingHotbar = rt.inventoryState.hotbar.map(cloneInventorySlot);
    let workingInventory = rt.inventoryState.inventory.map(cloneInventorySlot);
    let totalIngots = 0;
    const craftedByItem: { itemId: string; count: number }[] = [];
    let hadCraftableOre = false;

    for (const recipe of ingotRecipes) {
      const counts = countAvailableMaterials(workingHotbar, workingInventory, []);
      const maxPossible = getMaxCraftableCount(recipe, counts);
      if (maxPossible <= 0) continue;
      hadCraftableOre = true;

      const tryBatch = (
        times: number,
      ): { hotbar: (InventorySlot | null)[]; inventory: (InventorySlot | null)[] } | null => {
        const nextHotbar = workingHotbar.map(cloneInventorySlot);
        const nextInventory = workingInventory.map(cloneInventorySlot);
        for (const ing of recipe.ingredients) {
          consumeItemAcrossSources(ing.itemId, ing.count * times, nextHotbar, nextInventory, []);
        }
        const totalOut = recipe.outputCount * times;
        let rem = addItemToSlots(nextHotbar, recipe.outputItemId, totalOut);
        if (rem > 0) {
          rem = addItemToSlots(nextInventory, recipe.outputItemId, rem);
        }
        return rem === 0 ? { hotbar: nextHotbar, inventory: nextInventory } : null;
      };

      let bestTimes = maxPossible;
      let crafted = tryBatch(maxPossible);
      if (!crafted && maxPossible > 1) {
        bestTimes = 0;
        let lo = 1;
        let hi = maxPossible - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const attempt = tryBatch(mid);
          if (attempt) {
            crafted = attempt;
            bestTimes = mid;
            lo = mid + 1;
          } else {
            hi = mid - 1;
          }
        }
      }
      if (crafted && bestTimes > 0) {
        workingHotbar = crafted.hotbar;
        workingInventory = crafted.inventory;
        const added = recipe.outputCount * bestTimes;
        totalIngots += added;
        craftedByItem.push({ itemId: recipe.outputItemId, count: added });
      }
    }

    if (totalIngots <= 0) {
      rt.send({
        type: 'error',
        code: hadCraftableOre ? 'INVENTORY_FULL' : 'NO_MATERIALS',
        message: hadCraftableOre
          ? 'インベントリに空きがありません'
          : '精錬できる鉱石がインベントリにありません',
      });
      return false;
    }

    rt.inventoryState.hotbar = workingHotbar;
    rt.inventoryState.inventory = workingInventory;
    this.commitPlayerInventory(rt, true);
    const summaryParts = craftedByItem
      .slice(0, 3)
      .map((e) => `${getItemDef(e.itemId)?.name ?? e.itemId}×${e.count}`)
      .join('・');
    const summaryExtra = craftedByItem.length > 3 ? ' 他' : '';
    rt.send({
      type: 'action_feedback',
      action: 'craft_all_ingots',
      count: totalIngots,
      summary: `${summaryParts}${summaryExtra}`,
    });
    return true;
  }

  public handleReinforceSlot(playerId: string, ref: OnlineSlotRef): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const caps = this.getNearbyStationCapabilities(rt);
    if (!caps.hasReinforce) {
      rt.send({
        type: 'error',
        code: 'STATION_REQUIRED',
        message: '修理・補強台の近くでのみ補強できます',
      });
      return false;
    }
    const slot = this.readOnlineSlot(rt, ref);
    if (!slot) return false;
    const def = getItemDef(slot.itemId);
    if (!def || !def.maxDurability || !def.reinforceMaterialId || !def.reinforceCost) {
      return false;
    }
    const counts = countAvailableMaterials(rt.inventoryState.hotbar, rt.inventoryState.inventory, []);
    if ((counts.get(def.reinforceMaterialId) ?? 0) < def.reinforceCost) {
      rt.send({
        type: 'error',
        code: 'NO_MATERIALS',
        message: '補強に必要な素材が不足しています',
      });
      return false;
    }
    consumeItemAcrossSources(
      def.reinforceMaterialId,
      def.reinforceCost,
      rt.inventoryState.hotbar,
      rt.inventoryState.inventory,
      [],
    );
    slot.maxDurability = def.maxDurability;
    slot.durability = Math.round(def.maxDurability * MINING_CONFIG.reinforceDurabilityMultiplier);
    slot.reinforced = true;
    this.commitPlayerInventory(rt, true);
    rt.send({
      type: 'action_feedback',
      action: 'reinforce',
      itemId: slot.itemId,
      label: def.name,
    });
    return true;
  }

  public handleSocketCore(playerId: string, coreItemId: string, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (!isValidArc1BossCoreId(coreItemId)) {
      rt.send({
        type: 'error',
        code: 'INVALID_CORE',
        message: '奉納できるのはArc 1ボスの核のみです',
      });
      return false;
    }
    if (Math.hypot(rt.record.x - 0.5, rt.record.y - 0.5) > 12) {
      rt.send({
        type: 'error',
        code: 'TOO_FAR',
        message: 'アビサル・コア台座の近くで奉納してください',
      });
      return false;
    }
    if (this.socketedCoreIds.has(coreItemId)) {
      return false;
    }
    if (!this.consumeOneInventoryItem(rt.inventoryState, coreItemId)) {
      rt.send({
        type: 'error',
        code: 'NO_ITEM',
        message: '指定されたボスの核を所持していません',
      });
      return false;
    }

    this.socketedCoreIds.add(coreItemId);
    const unlockedNow =
      !this.greatBarrierUnlocked &&
      ARC1_CORE_IDS.every((id) => this.socketedCoreIds.has(id));
    if (unlockedNow) {
      this.greatBarrierUnlocked = true;
      this.markMetaDirty('great_barrier_unlocked');
    }
    this.markMetaDirty('socketed_cores');
    this.commitPlayerInventory(rt, true);

    const coreName = getItemDef(coreItemId)?.name ?? coreItemId;
    this.broadcastToAll({
      type: 'world_meta_sync',
      socketedCoreIds: this.getSocketedCoreIds(),
      greatBarrierUnlocked: this.greatBarrierUnlocked,
      defeatedBossIds: this.combat.getDefeatedBossIds(),
    });
    this.broadcastToAll({
      type: 'chat_message',
      entry: {
        id: `sys_core_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: 'system',
        nickname: 'SYSTEM',
        color: '#38bdf8',
        text: unlockedNow
          ? `${rt.record.nickname} が ${coreName} を奉納！封印の大障壁が解かれました！`
          : `${rt.record.nickname} が ${coreName} をコアへ奉納しました (${this.socketedCoreIds.size}/3)`,
        timestampMs: nowMs,
        isSystem: true,
      },
    });
    return true;
  }

  private consumeOneInventoryItem(state: OnlinePlayerInventoryState, itemId: string): boolean {
    const sel = state.hotbar[state.selectedHotbarIndex];
    if (sel && sel.itemId === itemId && sel.count > 0) {
      sel.count -= 1;
      if (sel.count <= 0) state.hotbar[state.selectedHotbarIndex] = null;
      return true;
    }
    for (let i = 0; i < state.hotbar.length; i++) {
      const s = state.hotbar[i];
      if (s && s.itemId === itemId && s.count > 0) {
        s.count -= 1;
        if (s.count <= 0) state.hotbar[i] = null;
        return true;
      }
    }
    for (let i = 0; i < state.inventory.length; i++) {
      const s = state.inventory[i];
      if (s && s.itemId === itemId && s.count > 0) {
        s.count -= 1;
        if (s.count <= 0) state.inventory[i] = null;
        return true;
      }
    }
    return false;
  }

  public handleMine(
    playerId: string,
    tx: number,
    ty: number,
    requestedPower = 42,
    bareHand = false,
    nowMs = this.getMonotonicNowMs(),
    actionSeq?: number,
  ): boolean {
    const runtime = this.players.get(playerId);
    const rejectMine = (): false => {
      if (actionSeq !== undefined && runtime) {
        runtime.send({ type: 'error', code: 'MINE_REJECTED', message: '', actionSeq });
      }
      return false;
    };
    if (!runtime || runtime.record.hp <= 0) return rejectMine();
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return rejectMine();

    // C-3: Server-authoritative mining cooldown enforcement (rollback-safe)
    if (
      isUntilCooldownActive(
        nowMs,
        runtime.mineCooldownUntilMs,
        runtime.mineCooldownDurationMs || ONLINE_DEFAULT_MINE_COOLDOWN_MS,
      )
    ) {
      return rejectMine();
    }

    const dist = Math.hypot(tx + 0.5 - runtime.record.x, ty + 0.5 - runtime.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH) return rejectMine();

    void requestedPower;
    void bareHand;
    runtime.swingUntilMs = nowMs + 220;
    const selSlot = runtime.inventoryState.hotbar[runtime.inventoryState.selectedHotbarIndex];
    const selDef = selSlot ? getItemDef(selSlot.itemId) : undefined;
    const selBroken = selSlot?.durability !== undefined && selSlot.durability <= 0;
    const effectiveBareHand =
      selBroken || !selDef || selDef.category !== 'tool' || typeof selDef.miningDamage !== 'number';
    const reinforceMult = selSlot?.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1;
    const toolDamage = effectiveBareHand
      ? 0
      : Math.round(selDef.miningDamage! * reinforceMult);
    let flatBonus = 0;
    const loadout =
      runtime.inventoryState.loadouts[
        Math.max(0, Math.min(2, runtime.inventoryState.activeLoadoutIndex))
      ];
    if (loadout) {
      for (const key of EQUIP_KEYS) {
        const eqSlot = loadout[key];
        if (!eqSlot || eqSlot.count <= 0) continue;
        if (eqSlot.durability !== undefined && eqSlot.durability <= 0) continue;
        const eqDef = getItemDef(eqSlot.itemId);
        if (!eqDef || typeof eqDef.miningFlatBonus !== 'number' || eqDef.miningFlatBonus <= 0) {
          continue;
        }
        const eqReinforceMult = eqSlot.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1;
        flatBonus += Math.round(eqDef.miningFlatBonus * eqReinforceMult);
      }
    }
    const foodMiningPct = Math.max(0, Math.min(2.0, runtime.activeFoodBuff?.buffs.miningPct ?? 0));
    const serverMiningPower = computeMiningDamage({
      toolDamage,
      flatBonus,
      miningLevel: 0,
      percentBonuses: [foodMiningPct],
      isBareHand: effectiveBareHand,
    });
    const cell = this.getTile(tx, ty);
    if (
      isBridgeBlockedByPlayers(
        cell,
        tx,
        ty,
        Array.from(this.players.values()).map((p) => ({
          x: p.record.x,
          y: p.record.y,
          hp: p.record.hp,
        })),
        ONLINE_PLAYER_RADIUS,
      )
    ) {
      return rejectMine();
    }
    const result = applyMiningHit(
      tx,
      ty,
      cell,
      this.wallDamage,
      serverMiningPower,
      effectiveBareHand,
      this.simTimeSec,
      this.greatBarrierUnlocked,
    );

    if (!result.hit) return rejectMine();

    const mineDx = tx + 0.5 - runtime.record.x;
    const mineDy = ty + 0.5 - runtime.record.y;
    const mineLen = Math.hypot(mineDx, mineDy);
    if (mineLen > 0.05) {
      runtime.facingX = mineDx / mineLen;
      runtime.facingY = mineDy / mineLen;
    }

    const rawMineCooldownMs =
      !effectiveBareHand && selDef?.attackCooldownMs
        ? Math.max(ONLINE_MIN_MINE_COOLDOWN_MS, selDef.attackCooldownMs)
        : ONLINE_DEFAULT_MINE_COOLDOWN_MS;
    const mineCooldownMs = Math.max(ONLINE_MIN_MINE_COOLDOWN_MS, rawMineCooldownMs - 25);
    runtime.mineCooldownUntilMs = nowMs + mineCooldownMs;
    runtime.mineCooldownDurationMs = mineCooldownMs;

    if (result.newCell !== cell) {
      this.setTile(tx, ty, result.newCell);
    }

    let shouldEmitInvSync = false;
    if (!result.resisted) {
      // Server-side tool durability consumption & loot persistence (inventory_sync is single source of truth)
      if (!effectiveBareHand && selSlot && selDef?.category === 'tool' && typeof selDef.miningDamage === 'number') {
        consumeSlotDurability(selSlot, 1);
        shouldEmitInvSync = true;
      }
      if (result.destroyed) {
        runtime.inventoryState.tilesMined += 1;
        shouldEmitInvSync = true;
        const dirId = makeDirContainerId(tx, ty);
        if (this.tileDirs.has(dirId)) {
          this.unindexTileDir(dirId);
          this.dirtyContainers.delete(dirId);
          this.deletedContainerIds.add(dirId);
        }
        if (getOverlayId(cell) === OverlayId.WoodenChest) {
          const chestId = `chest_${tx}_${ty}`;
          const chest = this.chests.get(chestId);
          if (chest) {
            // H-3: Spill chest contents as priority drops preserving full metadata;
            // fall back to transferring into breaker's inventory only if priority drops saturate cap.
            for (const cSlot of chest.slots) {
              if (!cSlot || cSlot.count <= 0) continue;
              const spawned = this.combat.spawnWorldDrop(tx + 0.5, ty + 0.5, cSlot.itemId, cSlot.count, {
                durability: cSlot.durability,
                maxDurability: cSlot.maxDurability,
                reinforced: cSlot.reinforced,
                cookedData: cSlot.cookedData,
                priority: true,
              });
              if (!spawned) {
                let rem = transferSlotToSlots(runtime.inventoryState.hotbar, cSlot);
                if (rem > 0) {
                  rem = transferSlotToSlots(runtime.inventoryState.inventory, {
                    ...cSlot,
                    count: rem,
                  });
                }
                if (rem < cSlot.count) {
                  shouldEmitInvSync = true;
                }
              }
            }
            this.unindexChest(chestId);
            this.dirtyContainers.delete(chestId);
          }
          this.deletedContainerIds.add(chestId);
          this.broadcastTileDelta(tx, ty, { type: 'chest_remove', chestId });
        }
        for (const drop of result.drops) {
          let rem = addItemToSlots(runtime.inventoryState.hotbar, drop.itemId, drop.count);
          if (rem > 0) {
            rem = addItemToSlots(runtime.inventoryState.inventory, drop.itemId, rem);
          }
          if (rem > 0) {
            this.combat.spawnWorldDrop(tx + 0.5, ty + 0.5, drop.itemId, rem);
          }
        }
      }
      this.commitPlayerInventory(runtime, shouldEmitInvSync);
    }

    // Send full delta with drops/xp only to actor; other viewers receive terrain + HP sync
    const subscribers = this.projector.getSubscribersForTile(tx, ty);
    for (const subId of subscribers) {
      const subRuntime = this.players.get(subId);
      if (!subRuntime) continue;
      const isActor = subId === playerId;
      subRuntime.send({
        type: 'tile_delta',
        tx,
        ty,
        cell: result.newCell,
        damaged: !result.resisted && !result.destroyed,
        destroyed: result.destroyed,
        resisted: result.resisted,
        actorId: playerId,
        remainingHp: result.remainingHp,
        maxHp: result.maxHp,
        drops: isActor && result.drops.length > 0 ? result.drops : undefined,
        xpGained: isActor && result.xpGained > 0 ? result.xpGained : undefined,
        ...(isActor && actionSeq !== undefined ? { actionSeq } : {}),
      });
    }
    return true;
  }

  public handlePlace(
    playerId: string,
    tx: number,
    ty: number,
    itemId: string,
    dir: Direction = 1,
    nowMs = this.getMonotonicNowMs(),
  ): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime || runtime.record.hp <= 0) return false;
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return false;
    if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 64) return false;

    const unsupportedCheck = isUnsupportedOnlinePlaceable(itemId);
    if (unsupportedCheck.unsupported) {
      runtime.send({
        type: 'error',
        code: 'UNSUPPORTED_ONLINE_DEVICE',
        message: unsupportedCheck.reason ?? 'この設備はオンラインモードでは設置できません',
      });
      return false;
    }

    // C-3: Server-authoritative placement cooldown enforcement (rollback-safe)
    if (
      isUntilCooldownActive(
        nowMs,
        runtime.placeCooldownUntilMs,
        runtime.placeCooldownDurationMs || ONLINE_PLACE_COOLDOWN_MS,
      )
    ) {
      return false;
    }

    const dist = Math.hypot(tx + 0.5 - runtime.record.x, ty + 0.5 - runtime.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH) return false;

    // Prevent placing a solid obstacle over any online player's bounding box
    const isOverlappingAnyPlayer = Array.from(this.players.values()).some(
      (p) =>
        Math.floor(p.record.x - ONLINE_PLAYER_RADIUS) <= tx &&
        Math.floor(p.record.x + ONLINE_PLAYER_RADIUS) >= tx &&
        Math.floor(p.record.y - ONLINE_PLAYER_RADIUS) <= ty &&
        Math.floor(p.record.y + ONLINE_PLAYER_RADIUS) >= ty,
    );

    const cell = this.getTile(tx, ty);
    if (isBlockingPlaceableItem(itemId, cell) && isSpawnProtectedTile(tx, ty)) {
      runtime.send({
        type: 'error',
        code: 'SPAWN_PROTECTED',
        message: 'リスポーン地点の周辺(1マス以内)は保護されています。少し離れてから設置してください',
      });
      return false;
    }

    const res = tryPlaceItemAt(cell, itemId, isOverlappingAnyPlayer);
    if (!res.placed || res.newCell === cell) {
      return false;
    }

    // Server-authoritative inventory check & consumption (prevents infinite/unowned placement)
    if (!this.consumeOneInventoryItem(runtime.inventoryState, itemId)) {
      runtime.send({
        type: 'error',
        code: 'NO_ITEM',
        message: '設置するアイテムが不足しています',
      });
      return false;
    }

    const normalizedDir: Direction =
      dir === 0 || dir === 1 || dir === 2 || dir === 3 ? dir : 1;
    const ovDef = getOverlayDef(getOverlayId(res.newCell));
    const dirId = makeDirContainerId(tx, ty);
    if (ovDef?.directional) {
      this.indexTileDir(dirId, tx, ty, normalizedDir);
      this.deletedContainerIds.delete(dirId);
      this.dirtyContainers.add(dirId);
    } else if (this.tileDirs.has(dirId)) {
      this.unindexTileDir(dirId);
      this.dirtyContainers.delete(dirId);
      this.deletedContainerIds.add(dirId);
    }

    runtime.placeCooldownUntilMs = nowMs + ONLINE_PLACE_COOLDOWN_MS;
    runtime.placeCooldownDurationMs = ONLINE_PLACE_COOLDOWN_MS;
    runtime.inventoryState.blocksPlaced += 1;
    this.commitPlayerInventory(runtime, false);
    runtime.swingUntilMs = nowMs + 160;
    this.setTile(tx, ty, res.newCell);
    this.broadcastTileDelta(tx, ty, {
      type: 'tile_delta',
      tx,
      ty,
      cell: res.newCell,
      dir: normalizedDir,
      placed: true,
      itemId,
      actorId: playerId,
    });
    if (getOverlayId(res.newCell) === OverlayId.WoodenChest) {
      const chest = createChestEntity(tx, ty);
      this.indexChest(chest);
      this.deletedContainerIds.delete(chest.id);
      this.dirtyContainers.add(chest.id);
      this.broadcastTileDelta(tx, ty, { type: 'chest_sync', chest: cloneChestEntity(chest) });
    }
    return true;
  }

  private getOrEnsureChest(chestId: string): ChestEntity | null {
    const existing = this.chests.get(chestId);
    if (existing) return existing;
    const coords = parseChestCoords(chestId);
    if (!coords) return null;
    const loadedCell = this.getLoadedTileFast(coords.tx, coords.ty);
    if (loadedCell === 0 || getOverlayId(loadedCell) !== OverlayId.WoodenChest) {
      return null;
    }
    const created = createChestEntity(coords.tx, coords.ty);
    this.indexChest(created);
    this.deletedContainerIds.delete(created.id);
    this.dirtyContainers.add(created.id);
    return created;
  }

  public getChest(chestId: string): ChestEntity | null {
    const c = this.chests.get(chestId);
    return c ? cloneChestEntity(c) : null;
  }

  public handleChestOpen(playerId: string, chestId: string): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const coords = parseChestCoords(chestId);
    if (!coords) return false;
    const dist = Math.hypot(coords.tx + 0.5 - rt.record.x, coords.ty + 0.5 - rt.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH + 2) return false;
    const chest = this.getOrEnsureChest(chestId);
    if (!chest) return false;
    rt.send({ type: 'chest_sync', chest: cloneChestEntity(chest) });
    return true;
  }

  private getContainerSlots(
    rt: OnlinePlayerRuntime,
    chest: ChestEntity,
    container: ChestSlotContainer,
  ): (InventorySlot | null)[] | null {
    if (container === 'chest') return chest.slots;
    if (container === 'inventory') return rt.inventoryState.inventory;
    if (container === 'hotbar') return rt.inventoryState.hotbar;
    return null;
  }

  public handleChestAction(playerId: string, msg: ChestActionMessage): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const coords = parseChestCoords(msg.chestId);
    if (!coords) return false;
    const dist = Math.hypot(coords.tx + 0.5 - rt.record.x, coords.ty + 0.5 - rt.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH + 2) {
      rt.send({
        type: 'error',
        code: 'TOO_FAR',
        message: 'チェストから離れすぎています',
      });
      return false;
    }
    const chest = this.getOrEnsureChest(msg.chestId);
    if (!chest) return false;

    let chestChanged = false;
    let invChanged = false;

    if (msg.action === 'rename') {
      chest.label = sanitizeChestLabel(msg.label);
      chestChanged = true;
    } else if (msg.action === 'deposit_all') {
      for (let i = 0; i < rt.inventoryState.inventory.length; i++) {
        const slot = rt.inventoryState.inventory[i];
        if (!slot) continue;
        const def = getItemDef(slot.itemId);
        if (def?.category === 'boss_core') continue;
        const rem = transferSlotToSlots(chest.slots, slot);
        if (rem < slot.count) {
          chestChanged = true;
          invChanged = true;
          if (rem === 0) rt.inventoryState.inventory[i] = null;
          else slot.count = rem;
        }
      }
    } else if (msg.action === 'quick_transfer') {
      const fromSlots = this.getContainerSlots(rt, chest, msg.from);
      if (!fromSlots || !Number.isInteger(msg.index) || msg.index < 0 || msg.index >= fromSlots.length) {
        return false;
      }
      const slot = fromSlots[msg.index];
      if (!slot) return false;
      const def = getItemDef(slot.itemId);
      if (!def) return false;
      if (msg.from === 'chest') {
        const rem = transferSlotToSlots(rt.inventoryState.inventory, slot);
        if (rem < slot.count) {
          chestChanged = true;
          invChanged = true;
          if (rem === 0) fromSlots[msg.index] = null;
          else slot.count = rem;
        }
      } else if (!def.equipSlot) {
        const rem = transferSlotToSlots(chest.slots, slot);
        if (rem < slot.count) {
          chestChanged = true;
          invChanged = true;
          if (rem === 0) fromSlots[msg.index] = null;
          else slot.count = rem;
        }
      }
    } else if (msg.action === 'swap') {
      const slotsA = this.getContainerSlots(rt, chest, msg.a.container);
      const slotsB = this.getContainerSlots(rt, chest, msg.b.container);
      if (!slotsA || !slotsB) return false;
      if (
        !Number.isInteger(msg.a.index) ||
        msg.a.index < 0 ||
        msg.a.index >= slotsA.length ||
        !Number.isInteger(msg.b.index) ||
        msg.b.index < 0 ||
        msg.b.index >= slotsB.length
      ) {
        return false;
      }
      if (msg.a.container === msg.b.container && msg.a.index === msg.b.index) {
        return false;
      }
      const slotA = slotsA[msg.a.index];
      const slotB = slotsB[msg.b.index];
      if (!slotA && !slotB) return false;

      if (slotA && slotB && canMergeSlots(slotA, slotB)) {
        const def = getItemDef(slotA.itemId);
        if (def && slotB.count < def.maxStack) {
          const move = Math.min(slotA.count, def.maxStack - slotB.count);
          slotB.count += move;
          slotA.count -= move;
          if (slotA.count <= 0) slotsA[msg.a.index] = null;
        } else {
          slotsA[msg.a.index] = slotB;
          slotsB[msg.b.index] = slotA;
        }
      } else {
        slotsA[msg.a.index] = slotB;
        slotsB[msg.b.index] = slotA;
      }
      chestChanged = msg.a.container === 'chest' || msg.b.container === 'chest';
      invChanged =
        msg.a.container === 'inventory' ||
        msg.a.container === 'hotbar' ||
        msg.b.container === 'inventory' ||
        msg.b.container === 'hotbar';
    } else {
      return false;
    }

    if (chestChanged) {
      this.dirtyContainers.add(chest.id);
      this.deletedContainerIds.delete(chest.id);
      this.broadcastTileDelta(chest.tx, chest.ty, {
        type: 'chest_sync',
        chest: cloneChestEntity(chest),
      });
    }
    if (invChanged) {
      this.refreshPlayerDerivedCache(rt);
      rt.record.inventoryJson = JSON.stringify(rt.inventoryState);
      this.dirtyPlayers.add(playerId);
    }
    // Always echo authoritative inventory back to actor on transfer/swap to prevent desync or dupes
    if (msg.action !== 'rename') {
      rt.send({
        type: 'inventory_sync',
        inventoryState: cloneInventoryState(rt.inventoryState),
      });
    }
    return chestChanged || invChanged;
  }

  public handleUseItem(
    playerId: string,
    container: 'hotbar' | 'inventory',
    index: number,
  ): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (container !== 'hotbar' && container !== 'inventory') return false;
    const slots = container === 'hotbar' ? rt.inventoryState.hotbar : rt.inventoryState.inventory;
    if (!Number.isInteger(index) || index < 0 || index >= slots.length) return false;

    const slot = slots[index];
    if (!slot || slot.count <= 0) return false;
    const def = getItemDef(slot.itemId);
    const cooked = slot.cookedData;

    const hpRestore = cooked ? cooked.hpRestore : def?.hpRestore ?? 0;
    const hungerRestore = cooked ? cooked.hungerRestore : def?.hungerRestore ?? 0;
    const hasPermOnce = Boolean(
      (cooked && cooked.permanentMaxHpBonus > 0 && cooked.permanentHpSourceIds.length > 0) ||
        (def?.permanentMaxHpOnce && def.permanentMaxHpOnce > 0),
    );
    if (!cooked && hpRestore <= 0 && hungerRestore <= 0 && !hasPermOnce) {
      return false;
    }

    const consumed = new Set<string>(rt.inventoryState.consumedPermanentHpIds ?? []);
    let permDelta = 0;
    if (cooked && cooked.permanentMaxHpBonus > 0 && cooked.permanentHpSourceIds.length > 0) {
      const unconsumedIds = cooked.permanentHpSourceIds.filter((id) => !consumed.has(id));
      if (unconsumedIds.length > 0) {
        let summed = 0;
        for (const id of unconsumedIds) {
          summed += getItemDef(id)?.permanentMaxHpOnce ?? 0;
          consumed.add(id);
        }
        if (summed > 0) permDelta += summed;
      }
    } else if (def && def.permanentMaxHpOnce && def.permanentMaxHpOnce > 0 && !consumed.has(def.id)) {
      permDelta += def.permanentMaxHpOnce;
      consumed.add(def.id);
    }

    if (permDelta > 0) {
      rt.inventoryState.permanentMaxHpBonus =
        Math.round(finiteOr(rt.inventoryState.permanentMaxHpBonus, 0, 0, 10000)) +
        Math.round(permDelta);
      rt.inventoryState.consumedPermanentHpIds = Array.from(consumed).slice(0, 64);
    }

    const stats = computeOnlinePlayerCombatStats(rt.inventoryState);
    if (hpRestore > 0 || permDelta > 0) {
      rt.record.hp = Math.min(
        stats.maxHp,
        rt.record.hp + Math.round(hpRestore) + Math.round(permDelta),
      );
    }

    const usedItemId = slot.itemId;
    const usedLabel = cooked ? cooked.dishName : (def?.name ?? slot.itemId);
    const usedCooked = cooked
      ? {
          ...cooked,
          ingredientIds: [cooked.ingredientIds[0], cooked.ingredientIds[1]] as [string, string],
          buffs: { ...cooked.buffs },
          permanentHpSourceIds: [...cooked.permanentHpSourceIds],
        }
      : undefined;

    if (usedCooked) {
      const serverBuff = createActiveFoodBuff(usedCooked);
      if (serverBuff) {
        rt.activeFoodBuff = serverBuff;
      }
    }

    slot.count -= 1;
    if (slot.count <= 0) {
      slots[index] = null;
    }

    this.commitPlayerInventory(rt, true);
    rt.send({
      type: 'action_feedback',
      action: 'use_item',
      itemId: usedItemId,
      label: usedLabel,
      hpHeal: Math.round(hpRestore),
      hungerGain: Math.round(hungerRestore),
      permGained: Math.round(permDelta),
      ...(usedCooked ? { cookedData: usedCooked } : {}),
    });
    return true;
  }

  public handleAttack(
    playerId: string,
    aimX: number,
    aimY: number,
    requestedItemId: string | undefined,
    nowMs = this.getMonotonicNowMs(),
  ): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const heldSlot = rt.inventoryState.hotbar[rt.inventoryState.selectedHotbarIndex];
    const validItemId =
      requestedItemId && heldSlot?.itemId === requestedItemId ? requestedItemId : heldSlot?.itemId;
    const broken = Boolean(heldSlot && heldSlot.durability !== undefined && heldSlot.durability <= 0);
    const reinforced = Boolean(heldSlot?.reinforced);
    const view = this.refreshCombatView(rt);
    const attacked = this.combat.tryPlayerAttack(view, aimX, aimY, validItemId, nowMs, {
      broken,
      reinforced,
    });
    if (attacked) {
      rt.facingX = view.facingX;
      rt.facingY = view.facingY;
      rt.attackCooldownUntilMs = view.attackCooldownUntilMs;
      rt.attackCooldownDurationMs = view.attackCooldownDurationMs ?? rt.attackCooldownDurationMs;
      rt.swingUntilMs = view.swingUntilMs;
    }
    return attacked;
  }

  public handleBlock(playerId: string, active: boolean): void {
    const rt = this.players.get(playerId);
    if (!rt) return;
    if (!active || rt.record.hp <= 0) {
      rt.blocking = false;
      return;
    }
    const loadoutIdx = Math.max(0, Math.min(2, rt.inventoryState.activeLoadoutIndex));
    const offhand = rt.inventoryState.loadouts[loadoutIdx]?.offhand;
    const offDef = offhand ? getItemDef(offhand.itemId) : undefined;
    const offAlive = offhand ? offhand.durability === undefined || offhand.durability > 0 : false;
    const hasLiveShield = Boolean(
      offAlive && offDef && (offDef.category === 'shield' || (offDef.blockReduction ?? 0) > 0),
    );
    rt.blocking = hasLiveShield;
  }

  public handleRespawn(playerId: string, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp > 0) return false;
    const stats = rt.cachedCombatStats;
    rt.record.hp = stats.maxHp;
    rt.record.x = DEFAULT_SPAWN_X;
    rt.record.y = DEFAULT_SPAWN_Y;
    rt.record.lastSeenAt = nowMs;
    rt.vx = 0;
    rt.vy = 0;
    rt.blocking = false;
    rt.dashActiveSec = 0;
    rt.activeFoodBuff = null;
    rt.regenCarry = 0;
    this.syncFoodBuffToInventoryState(rt);
    this.refreshPlayerDerivedCache(rt);
    rt.record.inventoryJson = JSON.stringify(rt.inventoryState);
    rt.invulnSec = ONLINE_RESPAWN_INVULN_SEC;
    rt.teleportEpoch += 1;
    rt.moveTimeCreditSec = SERVER_TICK_DT;
    rt.inputQueue.length = 0;
    this.dirtyPlayers.add(playerId);
    this.syncPlayerAoi(rt, nowMs, true);
    return true;
  }

  public handleChat(playerId: string, rawText: unknown, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt) return false;
    if (isElapsedCooldownActive(nowMs, rt.lastChatAtMs, ONLINE_CHAT_COOLDOWN_MS)) return false;

    const text = sanitizeChatText(rawText, ONLINE_CHAT_MAX_LENGTH);
    if (!text) return false;

    rt.lastChatAtMs = nowMs;
    const entry = {
      id: `${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      playerId: rt.record.playerId,
      nickname: rt.record.nickname,
      color: rt.color,
      text,
      timestampMs: nowMs,
    };
    this.broadcastToAll({ type: 'chat_message', entry });
    return true;
  }

  private findSafeLandingPosition(baseX: number, baseY: number): { x: number; y: number } {
    const tileLookup = (tx: number, ty: number) => this.getTile(tx, ty);
    if (canOccupyShared(baseX, baseY, tileLookup, ONLINE_PLAYER_RADIUS, () => true)) {
      return { x: baseX, y: baseY };
    }
    const offsets: readonly [number, number][] = [
      [0.85, 0],
      [-0.85, 0],
      [0, 0.85],
      [0, -0.85],
      [0.85, 0.85],
      [-0.85, 0.85],
      [0.85, -0.85],
      [-0.85, -0.85],
    ];
    for (let ring = 1; ring <= 3; ring++) {
      for (const [ox, oy] of offsets) {
        const cx = baseX + ox * ring;
        const cy = baseY + oy * ring;
        if (canOccupyShared(cx, cy, tileLookup, ONLINE_PLAYER_RADIUS, () => true)) {
          return { x: cx, y: cy };
        }
      }
    }
    return { x: baseX, y: baseY };
  }

  private performPlayerWarp(
    rt: OnlinePlayerRuntime,
    targetX: number,
    targetY: number,
    nowMs: number,
    systemMessage: string,
    invulnSec = 1.0,
  ): boolean {
    if (isElapsedCooldownActive(nowMs, rt.lastWarpAtMs, ONLINE_WARP_HOME_COOLDOWN_MS)) {
      const remainSec = Math.ceil((ONLINE_WARP_HOME_COOLDOWN_MS - (nowMs - rt.lastWarpAtMs)) / 1000);
      rt.send({
        type: 'error',
        code: 'WARP_COOLDOWN',
        message: `ワープはあと ${remainSec} 秒後に使用できます`,
      });
      return false;
    }

    rt.lastWarpAtMs = nowMs;
    rt.record.x = targetX;
    rt.record.y = targetY;
    rt.record.lastSeenAt = nowMs;
    rt.vx = 0;
    rt.vy = 0;
    rt.dashActiveSec = 0;
    rt.invulnSec = Math.max(rt.invulnSec, invulnSec);
    rt.teleportEpoch += 1;
    rt.moveTimeCreditSec = SERVER_TICK_DT;
    rt.inputQueue.length = 0;
    this.dirtyPlayers.add(rt.record.playerId);
    this.syncPlayerAoi(rt, nowMs, true);

    this.broadcastToAll({
      type: 'chat_message',
      entry: {
        id: `sys_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: 'system',
        nickname: 'SYSTEM',
        color: '#38bdf8',
        text: systemMessage,
        timestampMs: nowMs,
        isSystem: true,
      },
    });
    return true;
  }

  public handleWarpHome(playerId: string, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    return this.performPlayerWarp(
      rt,
      DEFAULT_SPAWN_X,
      DEFAULT_SPAWN_Y,
      nowMs,
      `${rt.record.nickname} がコア聖域へ帰還しました`,
      1.0,
    );
  }

  private isOutsideGreatBarrier(wx: number, wy: number): boolean {
    if (Math.hypot(wx, wy) >= 470) return true;
    const biomeId = getBiomeIdAt(Math.floor(wx), Math.floor(wy), this.worldConfig);
    return !INNER_BARRIER_BIOMES.has(biomeId);
  }

  public handleWarpArena(playerId: string, bossId: string, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (typeof bossId !== 'string' || bossId.length === 0) return false;
    const bossDef = ALL_BOSSES.find((b) => b.id === bossId);
    if (!bossDef) {
      rt.send({
        type: 'error',
        code: 'ARENA_NOT_FOUND',
        message: '指定されたアリーナが見つかりません',
      });
      return false;
    }
    const anchor = getBossSpawnAnchorForConfig(bossDef.id, this.worldConfig) ?? bossDef.spawnAnchor;
    if (!anchor) {
      rt.send({
        type: 'error',
        code: 'ARENA_NOT_FOUND',
        message: '指定されたアリーナの座標が見つかりません',
      });
      return false;
    }
    if (!this.greatBarrierUnlocked && ((bossDef.arc ?? 1) >= 2 || this.isOutsideGreatBarrier(anchor.x, anchor.y))) {
      rt.send({
        type: 'error',
        code: 'BARRIER_LOCKED',
        message: '大障壁が封印されているため、外周アリーナへは移動できません',
      });
      return false;
    }
    if (isElapsedCooldownActive(nowMs, rt.lastWarpAtMs, ONLINE_WARP_HOME_COOLDOWN_MS)) {
      const remainSec = Math.ceil((ONLINE_WARP_HOME_COOLDOWN_MS - (nowMs - rt.lastWarpAtMs)) / 1000);
      rt.send({
        type: 'error',
        code: 'WARP_COOLDOWN',
        message: `ワープはあと ${remainSec} 秒後に使用できます`,
      });
      return false;
    }

    const landing = this.findSafeLandingPosition(anchor.x + 0.5, anchor.y + 8.5);
    return this.performPlayerWarp(
      rt,
      landing.x,
      landing.y,
      nowMs,
      `${rt.record.nickname} が ${bossDef.name} のアリーナへ移動しました`,
      1.5,
    );
  }

  public handleWarpAlly(playerId: string, targetPlayerId: string, nowMs = this.getMonotonicNowMs()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (typeof targetPlayerId !== 'string' || targetPlayerId.length === 0 || targetPlayerId === playerId) {
      return false;
    }
    const target = this.players.get(targetPlayerId);
    if (!target) {
      rt.send({
        type: 'error',
        code: 'ALLY_NOT_FOUND',
        message: '指定された味方は現在オンラインではありません',
      });
      return false;
    }
    if (!this.greatBarrierUnlocked && this.isOutsideGreatBarrier(target.record.x, target.record.y)) {
      rt.send({
        type: 'error',
        code: 'BARRIER_LOCKED',
        message: '大障壁が封印されているため、その味方の位置へはワープできません',
      });
      return false;
    }
    if (isElapsedCooldownActive(nowMs, rt.lastWarpAtMs, ONLINE_WARP_HOME_COOLDOWN_MS)) {
      const remainSec = Math.ceil((ONLINE_WARP_HOME_COOLDOWN_MS - (nowMs - rt.lastWarpAtMs)) / 1000);
      rt.send({
        type: 'error',
        code: 'WARP_COOLDOWN',
        message: `ワープはあと ${remainSec} 秒後に使用できます`,
      });
      return false;
    }

    const landing = this.findSafeLandingPosition(target.record.x, target.record.y);
    return this.performPlayerWarp(
      rt,
      landing.x,
      landing.y,
      nowMs,
      `${rt.record.nickname} が ${target.record.nickname} の位置へワープしました`,
      1.5,
    );
  }

  private broadcastToAll(msg: ServerToClientMessage): void {
    for (const p of this.players.values()) {
      p.send(msg);
    }
  }

  private broadcastCombatEventAt(x: number, y: number, event: CombatEventMessage): void {
    const subscribers = this.projector.getSubscribersForTile(Math.floor(x), Math.floor(y));
    for (const playerId of subscribers) {
      const rt = this.players.get(playerId);
      if (rt) rt.send(event);
    }
  }

  public stepTick(nowMs = this.getMonotonicNowMs()): void {
    const hasActiveWorld = this.players.size > 0 || this.wallDamage.size > 0;
    if (hasActiveWorld) {
      this.worldTick++;
      this.simTimeSec += SERVER_TICK_DT;
      this.markMetaDirty('world_tick');
    }

    const elapsedTickSec =
      this.lastStepTickNowMs !== null && nowMs > this.lastStepTickNowMs
        ? (nowMs - this.lastStepTickNowMs) / 1000
        : SERVER_TICK_DT;
    this.lastStepTickNowMs = nowMs;
    // Refill credit at exact 1.0x real elapsed time (min 1 tick for synthetic tests, capped at max credit)
    const creditRefillSec = Math.max(
      SERVER_TICK_DT,
      Math.min(ONLINE_MOVE_MAX_CREDIT_SEC, elapsedTickSec),
    );

    // 1. Process player inputs with strict movement dt credit budget (C-3) & lava hazards (H-1)
    for (const runtime of this.players.values()) {
      if (runtime.dashCooldownSec > 0) {
        runtime.dashCooldownSec = Math.max(0, runtime.dashCooldownSec - SERVER_TICK_DT);
      }
      if (runtime.invulnSec > 0) {
        runtime.invulnSec = Math.max(0, runtime.invulnSec - SERVER_TICK_DT);
      }
      if (runtime.lavaDamageCooldownSec > 0) {
        runtime.lavaDamageCooldownSec = Math.max(0, runtime.lavaDamageCooldownSec - SERVER_TICK_DT);
      }
      if (runtime.record.hp <= 0) {
        runtime.vx = 0;
        runtime.vy = 0;
        runtime.blocking = false;
        runtime.dashActiveSec = 0;
        runtime.activeFoodBuff = null;
        runtime.regenCarry = 0;
        runtime.inputQueue.length = 0;
        continue;
      }
      if (runtime.activeFoodBuff) {
        runtime.activeFoodBuff.remainingSec -= SERVER_TICK_DT;
        if (runtime.activeFoodBuff.remainingSec <= 0) {
          runtime.activeFoodBuff = null;
          this.syncFoodBuffToInventoryState(runtime);
          this.refreshPlayerDerivedCache(runtime);
          this.dirtyPlayers.add(runtime.record.playerId);
        } else {
          const regen = Math.max(0, Math.min(100, runtime.activeFoodBuff.buffs.hpRegenPerSec ?? 0));
          if (regen > 0 && runtime.record.hp < runtime.cachedCombatStats.maxHp) {
            runtime.regenCarry += regen * SERVER_TICK_DT;
            if (runtime.regenCarry >= 1) {
              const whole = Math.floor(runtime.regenCarry);
              runtime.regenCarry -= whole;
              runtime.record.hp = Math.min(runtime.cachedCombatStats.maxHp, runtime.record.hp + whole);
              this.dirtyPlayers.add(runtime.record.playerId);
            }
          }
        }
      }
      const foodSpeedMult =
        1 + Math.max(0, Math.min(1.0, runtime.activeFoodBuff?.buffs.moveSpeedPct ?? 0));
      const basePlayerSpeed = ONLINE_PLAYER_SPEED * foodSpeedMult;

      // Refill movement time credit at 1.0x real-time, capped at ONLINE_MOVE_MAX_CREDIT_SEC.
      runtime.moveTimeCreditSec = Math.min(
        ONLINE_MOVE_MAX_CREDIT_SEC,
        runtime.moveTimeCreditSec + creditRefillSec,
      );
      let tickBudgetSec = Math.min(ONLINE_MOVE_MAX_STEP_PER_TICK_SEC, runtime.moveTimeCreditSec);

      let moved = false;
      let processedCount = 0;
      runtime.vx = 0;
      runtime.vy = 0;

      if (runtime.inputQueue.length > 0) {
        while (runtime.inputQueue.length > 0 && processedCount < MAX_MOVE_INPUTS_PER_TICK) {
          const inp = runtime.inputQueue[0];
          const rawDt = Math.max(0.001, Math.min(0.075, inp.dt));
          // Never silently truncate & ack legitimate burst inputs: defer to next tick unless queue is saturated by a flood
          if (rawDt > tickBudgetSec + 1e-6) {
            if (processedCount > 0 || runtime.inputQueue.length < MAX_MOVE_INPUTS_PER_TICK * 3) {
              break;
            }
            if (tickBudgetSec <= 1e-6) {
              runtime.inputQueue.shift();
              runtime.lastProcessedSeq = Math.max(runtime.lastProcessedSeq, inp.seq);
              processedCount++;
              continue;
            }
          }

          runtime.inputQueue.shift();
          processedCount++;

          if (inp.dash && runtime.dashCooldownSec <= 0 && runtime.dashActiveSec <= 0) {
            let dx = inp.moveX;
            let dy = inp.moveY;
            let mag = Math.hypot(dx, dy);
            if (mag <= 0.05) {
              dx = inp.facingX;
              dy = inp.facingY;
              mag = Math.hypot(dx, dy);
            }
            if (mag <= 0.001) {
              dx = 0;
              dy = 1;
              mag = 1;
            }
            runtime.dashDirX = dx / mag;
            runtime.dashDirY = dy / mag;
            runtime.dashActiveSec = ONLINE_DASH_DURATION_SEC;
            runtime.dashCooldownSec = ONLINE_DASH_COOLDOWN_SEC;
            runtime.invulnSec = Math.max(runtime.invulnSec, ONLINE_DASH_INVULN_SEC);
          }

          if (Math.hypot(inp.facingX, inp.facingY) > 0.05) {
            runtime.facingX = inp.facingX;
            runtime.facingY = inp.facingY;
          }
          runtime.lastProcessedSeq = Math.max(runtime.lastProcessedSeq, inp.seq);

          const stepDt = Math.min(rawDt, tickBudgetSec);
          if (stepDt <= 1e-6) {
            continue;
          }
          tickBudgetSec = Math.max(0, tickBudgetSec - stepDt);
          runtime.moveTimeCreditSec = Math.max(0, runtime.moveTimeCreditSec - stepDt);

          let moveX = inp.moveX;
          let moveY = inp.moveY;
          let speed = runtime.blocking
            ? basePlayerSpeed * ONLINE_BLOCK_SPEED_MULTIPLIER
            : basePlayerSpeed;

          if (runtime.dashActiveSec > 0) {
            moveX = runtime.dashDirX;
            moveY = runtime.dashDirY;
            speed = basePlayerSpeed * ONLINE_DASH_SPEED_MULTIPLIER;
            runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - stepDt);
          }

          const prevX = runtime.record.x;
          const prevY = runtime.record.y;
          const res = stepPlayerPositionShared(
            prevX,
            prevY,
            { moveX, moveY, dt: stepDt, speed },
            this.tileLookupBound,
            ONLINE_PLAYER_RADIUS,
            ALWAYS_OPEN_DOOR,
          );
          runtime.record.x = res.x;
          runtime.record.y = res.y;
          runtime.vx = (res.x - prevX) / stepDt;
          runtime.vy = (res.y - prevY) / stepDt;
          if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
            moved = true;
          }
        }
      } else if (runtime.dashActiveSec > 0) {
        // Continue active dash even if a packet briefly lagged
        const dashDt = Math.min(SERVER_TICK_DT, tickBudgetSec);
        if (dashDt > 1e-6) {
          tickBudgetSec = Math.max(0, tickBudgetSec - dashDt);
          runtime.moveTimeCreditSec = Math.max(0, runtime.moveTimeCreditSec - dashDt);
          const prevX = runtime.record.x;
          const prevY = runtime.record.y;
          const res = stepPlayerPositionShared(
            prevX,
            prevY,
            {
              moveX: runtime.dashDirX,
              moveY: runtime.dashDirY,
              dt: dashDt,
              speed: basePlayerSpeed * ONLINE_DASH_SPEED_MULTIPLIER,
            },
            this.tileLookupBound,
            ONLINE_PLAYER_RADIUS,
            ALWAYS_OPEN_DOOR,
          );
          runtime.record.x = res.x;
          runtime.record.y = res.y;
          runtime.vx = (res.x - prevX) / dashDt;
          runtime.vy = (res.y - prevY) / dashDt;
          runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - dashDt);
          if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
            moved = true;
          }
        }
      }

      if (moved) {
        runtime.record.lastSeenAt = nowMs;
        this.dirtyPlayers.add(runtime.record.playerId);
        this.syncPlayerAoi(runtime, nowMs);
      }
      if (!this.players.has(runtime.record.playerId)) continue;

      // H-1: Online environmental lava hazard damage (armor-ignoring; bridged lava is safe)
      if (runtime.record.hp > 0 && runtime.lavaDamageCooldownSec <= 0 && runtime.invulnSec <= 0) {
        const footCell = this.getLoadedTileFast(
          Math.floor(runtime.record.x),
          Math.floor(runtime.record.y),
        );
        if (isLavaHazardCell(footCell)) {
          const dmgRes = computeIncomingDamage({
            rawDamage: ONLINE_LAVA_DAMAGE,
            armor: runtime.cachedCombatStats.armor,
            armorIgnoring: true,
          });
          runtime.record.hp = Math.max(0, runtime.record.hp - dmgRes.finalDamage);
          if (runtime.record.hp <= 0) {
            runtime.blocking = false;
            runtime.dashActiveSec = 0;
            runtime.activeFoodBuff = null;
            runtime.regenCarry = 0;
            runtime.inputQueue.length = 0;
            this.syncFoodBuffToInventoryState(runtime);
          }
          runtime.lavaDamageCooldownSec = ONLINE_LAVA_INTERVAL_SEC;
          runtime.invulnSec = Math.max(runtime.invulnSec, 0.35);
          this.dirtyPlayers.add(runtime.record.playerId);
          this.broadcastCombatEventAt(runtime.record.x, runtime.record.y, {
            type: 'combat_event',
            kind: 'player_hurt',
            x: runtime.record.x,
            y: runtime.record.y,
            value: dmgRes.finalDamage,
            actorId: runtime.record.playerId,
          });
        }
      }
    }

    // 1.5 Server-authoritative enemies, bosses, projectiles & drops
    if (this.players.size > 0) {
      this.combat.step(SERVER_TICK_DT);
    }

    // 2. Wall & facility overlay 5.0-second self-regeneration
    const healed = tickWallRegeneration(this.wallDamage, this.simTimeSec);
    for (const pos of healed) {
      const cell = this.getLoadedTileFast(pos.tx, pos.ty);
      if (cell !== 0 && (getWallId(cell) !== WallId.None || getOverlayId(cell) !== OverlayId.None)) {
        const nextCell = setCellDamageStage(cell, 0);
        this.setTile(pos.tx, pos.ty, nextCell);
        this.broadcastTileDelta(pos.tx, pos.ty, {
          type: 'tile_delta',
          tx: pos.tx,
          ty: pos.ty,
          cell: nextCell,
        });
      }
    }

    // 3. Broadcast per-player state snapshots (AOI-filtered entities + throttled 4Hz ally markers)
    const onlineCount = this.players.size;
    if (onlineCount > 0) {
      const globalAlliesDue =
        this.worldTick % ONLINE_ALLIES_SYNC_TICKS === 0 ||
        onlineCount !== this.lastAlliesOnlineCount;
      let anyNeedsAllies = globalAlliesDue;
      if (!anyNeedsAllies) {
        for (const p of this.players.values()) {
          if (p.needsAlliesSync) {
            anyNeedsAllies = true;
            break;
          }
        }
      }
      let allAllies: AllyMapMarker[] | null = null;
      if (anyNeedsAllies) {
        allAllies = [];
        for (const other of this.players.values()) {
          allAllies.push({
            playerId: other.record.playerId,
            nickname: other.record.nickname,
            color: other.color,
            x: other.record.x,
            y: other.record.y,
            dead: other.record.hp <= 0,
          });
        }
        if (globalAlliesDue) {
          this.lastAlliesOnlineCount = onlineCount;
        }
      }

      const aoiBuckets = this.combat.buildAoiSnapshotBuckets();
      let playersByChunk: Map<string, RemotePlayerSnapshot[]> | null = null;
      if (onlineCount > 1) {
        const allRemoteSnapshots: RemotePlayerSnapshot[] = [];
        for (const other of this.players.values()) {
          allRemoteSnapshots.push({
            playerId: other.record.playerId,
            nickname: other.record.nickname,
            color: other.color,
            x: other.record.x,
            y: other.record.y,
            facingX: other.facingX,
            facingY: other.facingY,
            swinging: other.swingUntilMs > nowMs,
            dashing: other.dashActiveSec > 0,
            blocking: other.blocking,
            dead: other.record.hp <= 0,
            appearance: other.cachedAppearance,
          });
        }
        playersByChunk = buildChunkSpatialBuckets(allRemoteSnapshots);
      }

      for (const viewer of this.players.values()) {
        const subscribedKeys = this.projector.getPlayerSubscribedKeys(viewer.record.playerId);
        const visibleRemotes = playersByChunk
          ? collectSubscribedFromChunkBuckets(
              playersByChunk,
              subscribedKeys,
              (other) => other.playerId === viewer.record.playerId,
            )
          : EMPTY_REMOTE_PLAYERS;

        const viewerEnemies = [];
        const viewerProjectiles = [];
        const viewerDrops = [];
        for (const cKey of subscribedKeys) {
          const eb = aoiBuckets.enemiesByChunk.get(cKey);
          if (eb) {
            for (let i = 0; i < eb.length; i++) viewerEnemies.push(eb[i]);
          }
          const pb = aoiBuckets.projectilesByChunk.get(cKey);
          if (pb) {
            for (let i = 0; i < pb.length; i++) viewerProjectiles.push(pb[i]);
          }
          const db = aoiBuckets.dropsByChunk.get(cKey);
          if (db) {
            for (let i = 0; i < db.length; i++) viewerDrops.push(db[i]);
          }
        }

        let viewerAllies: AllyMapMarker[] | undefined;
        if (allAllies && (globalAlliesDue || viewer.needsAlliesSync)) {
          viewerAllies = allAllies.filter((a) => a.playerId !== viewer.record.playerId);
          viewer.needsAlliesSync = false;
        }
        const selfStats = viewer.cachedCombatStats;
        viewer.send({
          type: 'state_snapshot',
          tick: this.worldTick,
          self: {
            x: viewer.record.x,
            y: viewer.record.y,
            hp: viewer.record.hp,
            maxHp: selfStats.maxHp,
            lastProcessedSeq: viewer.lastProcessedSeq,
            blocking: viewer.blocking,
            dead: viewer.record.hp <= 0,
            invuln: viewer.invulnSec > 0,
            armor: selfStats.armor,
            hasShield: selfStats.hasShield,
            blockReduction: selfStats.blockReduction,
            permanentMaxHpBonus: selfStats.permanentMaxHpBonus,
            teleportEpoch: viewer.teleportEpoch,
            moveSpeedMult:
              1 + Math.max(0, Math.min(1.0, viewer.activeFoodBuff?.buffs.moveSpeedPct ?? 0)),
          },
          players: visibleRemotes,
          ...(viewerAllies !== undefined ? { allies: viewerAllies } : {}),
          onlineCount,
          enemies: viewerEnemies,
          projectiles: viewerProjectiles,
          drops: viewerDrops,
          activeBoss: this.combat.getActiveBossForPlayer(viewer.record.x, viewer.record.y),
        });
      }
    }

    // 4. Periodic 30-second dirty batch autosave (sliced chunks to avoid tick spikes) + idle chunk unload
    if (nowMs < this.lastAutoSaveMs) {
      this.lastAutoSaveMs = nowMs;
    }
    if (nowMs - this.lastAutoSaveMs >= AUTOSAVE_INTERVAL_MS) {
      this.flushDirty(nowMs, ONLINE_AUTOSAVE_CHUNK_SLICE);
      this.unloadIdleChunks(nowMs, false);
      // If sliced flush still has remaining dirty chunks/containers, follow up soon instead of waiting 30s
      this.lastAutoSaveMs =
        this.dirtyChunks.size > 0 ||
        this.dirtyContainers.size > 0 ||
        this.deletedContainerIds.size > 0
          ? nowMs - (AUTOSAVE_INTERVAL_MS - 2000)
          : nowMs;
    }
  }

  private syncPlayerAoi(runtime: OnlinePlayerRuntime, nowMs: number, forceSendAll = false): void {
    const diff = this.projector.updatePlayerAoi(
      runtime.record.playerId,
      runtime.record.x,
      runtime.record.y,
    );

    if (forceSendAll) {
      const enteredKeys = new Set(diff.entered.map((e) => e.key));
      for (const key of this.projector.getPlayerSubscribedKeys(runtime.record.playerId)) {
        if (enteredKeys.has(key)) continue;
        const comma = key.indexOf(',');
        const cx = Number(key.slice(0, comma));
        const cy = Number(key.slice(comma + 1));
        const entry = this.ensureChunkLoaded(cx, cy);
        entry.lastUnreferencedAt = null;
        const dirs = this.getDirsInChunk(entry.cx, entry.cy);
        runtime.send({
          type: 'chunk_data',
          cx: entry.cx,
          cy: entry.cy,
          cellsBase64: encodeCellsToBase64(entry.cells),
          ...(dirs.length > 0 ? { dirs } : {}),
        });
        this.sendChestsInChunk(runtime, entry.cx, entry.cy);
      }
    }

    for (const c of diff.entered) {
      const entry = this.ensureChunkLoaded(c.cx, c.cy);
      entry.lastUnreferencedAt = null;
      const dirs = this.getDirsInChunk(entry.cx, entry.cy);
      runtime.send({
        type: 'chunk_data',
        cx: entry.cx,
        cy: entry.cy,
        cellsBase64: encodeCellsToBase64(entry.cells),
        ...(dirs.length > 0 ? { dirs } : {}),
      });
      this.sendChestsInChunk(runtime, entry.cx, entry.cy);
    }

    for (const c of diff.exited) {
      runtime.send({
        type: 'chunk_unload',
        cx: c.cx,
        cy: c.cy,
      });
      if (!this.projector.hasSubscribers(c.key)) {
        const entry = this.chunks.get(c.key);
        if (entry) {
          entry.lastUnreferencedAt = nowMs;
        }
      }
    }
  }

  private broadcastTileDelta(tx: number, ty: number, msg: ServerToClientMessage): void {
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return;
    const subscribers = this.projector.getSubscribersForTile(tx, ty);
    for (const playerId of subscribers) {
      const runtime = this.players.get(playerId);
      if (runtime) {
        runtime.send(msg);
      }
    }
  }

  private sendChestsInChunk(runtime: OnlinePlayerRuntime, cx: number, cy: number): void {
    const chestIds = this.chestsByChunk.get(serverChunkKey(cx, cy));
    if (!chestIds) return;
    for (const cid of chestIds) {
      const chest = this.chests.get(cid);
      if (chest) {
        runtime.send({ type: 'chest_sync', chest: cloneChestEntity(chest) });
      }
    }
  }

  private toStoredContainerRecord(chest: ChestEntity): StoredContainerRecord {
    return {
      id: chest.id,
      cx: serverChunkCoord(chest.tx),
      cy: serverChunkCoord(chest.ty),
      x: chest.tx,
      y: chest.ty,
      type: 'chest',
      dataJson: JSON.stringify({
        label: chest.label,
        ...(chest.locked ? { locked: true } : {}),
        slots: chest.slots,
      }),
    };
  }

  private toStoredDirRecord(dirId: string, dir: Direction): StoredContainerRecord | null {
    const coords = parseDirContainerCoords(dirId);
    if (!coords) return null;
    return {
      id: dirId,
      cx: serverChunkCoord(coords.tx),
      cy: serverChunkCoord(coords.ty),
      x: coords.tx,
      y: coords.ty,
      type: 'dir',
      dataJson: JSON.stringify({ dir }),
    };
  }

  /**
   * Flushes dirty chunks (optionally bounded by maxChunks slice), players, containers,
   * and world_meta in a single SQLite transaction.
   */
  public flushDirty(nowMs = this.getMonotonicNowMs(), maxChunks?: number): number {
    if (
      this.dirtyChunks.size === 0 &&
      this.dirtyPlayers.size === 0 &&
      this.dirtyContainers.size === 0 &&
      this.deletedContainerIds.size === 0 &&
      this.dirtyMetaKeys.size === 0
    ) {
      return 0;
    }

    const chunksToSave: Array<{ cx: number; cy: number; cells: Uint32Array }> = [];
    const savedChunkKeys: string[] = [];
    const savedChunkKeySet = new Set<string>();
    for (const key of this.dirtyChunks) {
      if (maxChunks !== undefined && chunksToSave.length >= maxChunks) break;
      const chunk = this.chunks.get(key);
      if (chunk) {
        chunksToSave.push({ cx: chunk.cx, cy: chunk.cy, cells: chunk.cells });
        savedChunkKeys.push(key);
        savedChunkKeySet.add(key);
      } else {
        savedChunkKeys.push(key);
        savedChunkKeySet.add(key);
      }
    }
    const deferredChunkKeys = new Set<string>();
    if (maxChunks !== undefined && savedChunkKeySet.size < this.dirtyChunks.size) {
      for (const key of this.dirtyChunks) {
        if (!savedChunkKeySet.has(key)) {
          deferredChunkKeys.add(key);
        }
      }
    }

    const playersToSave: StoredPlayerRecord[] = [];
    for (const pid of this.dirtyPlayers) {
      const runtime = this.players.get(pid);
      if (runtime) {
        this.syncFoodBuffToInventoryState(runtime);
        runtime.record.inventoryJson = JSON.stringify(runtime.inventoryState);
        runtime.record.lastSeenAt = nowMs;
        playersToSave.push(runtime.record);
      }
    }

    const containersToSave: StoredContainerRecord[] = [];
    const savedContainerIds: string[] = [];
    for (const cid of this.dirtyContainers) {
      const chest = this.chests.get(cid);
      if (chest) {
        const cKey = serverChunkKey(serverChunkCoord(chest.tx), serverChunkCoord(chest.ty));
        if (deferredChunkKeys.has(cKey)) continue;
        containersToSave.push(this.toStoredContainerRecord(chest));
        savedContainerIds.push(cid);
        continue;
      }
      const dir = this.tileDirs.get(cid);
      if (dir !== undefined) {
        const rec = this.toStoredDirRecord(cid, dir);
        if (rec) {
          const cKey = serverChunkKey(rec.cx, rec.cy);
          if (deferredChunkKeys.has(cKey)) continue;
          containersToSave.push(rec);
        }
        savedContainerIds.push(cid);
        continue;
      }
      savedContainerIds.push(cid);
    }

    const deletedIds: string[] = [];
    for (const cid of this.deletedContainerIds) {
      const coords = parseChestCoords(cid) ?? parseDirContainerCoords(cid);
      if (coords) {
        const cKey = serverChunkKey(serverChunkCoord(coords.tx), serverChunkCoord(coords.ty));
        if (deferredChunkKeys.has(cKey)) continue;
      }
      deletedIds.push(cid);
    }

    let meta: Record<string, string> | undefined;
    if (this.dirtyMetaKeys.size > 0) {
      meta = {};
      for (const key of this.dirtyMetaKeys) {
        switch (key) {
          case 'world_tick':
            meta.world_tick = String(this.worldTick);
            break;
          case 'seed':
            meta.seed = String(this.getSeed());
            break;
          case 'defeated_bosses':
            meta.defeated_bosses = JSON.stringify(this.combat.getDefeatedBossIds());
            break;
          case 'socketed_cores':
            meta.socketed_cores = JSON.stringify(this.getSocketedCoreIds());
            break;
          case 'great_barrier_unlocked':
            meta.great_barrier_unlocked = this.greatBarrierUnlocked ? '1' : '0';
            break;
        }
      }
    }

    const ops = this.repo.flushDirtyBatch({
      meta,
      chunks: chunksToSave,
      players: playersToSave,
      containers: containersToSave,
      deletedContainerIds: deletedIds,
    });

    for (const key of savedChunkKeys) {
      this.dirtyChunks.delete(key);
    }
    this.dirtyPlayers.clear();
    for (const cid of savedContainerIds) {
      this.dirtyContainers.delete(cid);
    }
    for (const cid of deletedIds) {
      this.deletedContainerIds.delete(cid);
    }
    this.dirtyMetaKeys.clear();
    return ops;
  }

  /**
   * Flushes any dirty idle chunks and frees memory for chunks unreferenced beyond the grace period.
   */
  public unloadIdleChunks(nowMs = this.getMonotonicNowMs(), forceAll = false): number {
    // M-2: Release transient enemies, projectiles & drops when the empty world unloads
    if (forceAll && this.players.size === 0) {
      this.combat.clearTransientEntities();
    }

    const candidates: LoadedChunkEntry[] = [];
    for (const chunk of this.chunks.values()) {
      if (this.projector.hasSubscribers(chunk.key)) continue;
      if (chunk.lastUnreferencedAt === null) {
        chunk.lastUnreferencedAt = nowMs;
      } else if (nowMs < chunk.lastUnreferencedAt) {
        chunk.lastUnreferencedAt = nowMs;
      }
      if (forceAll || nowMs - chunk.lastUnreferencedAt >= CHUNK_UNLOAD_GRACE_MS) {
        candidates.push(chunk);
      }
    }

    if (candidates.length === 0) return 0;

    // Reset any in-progress wall damage cracks inside chunks being unloaded
    // so walls do not remain visually cracked forever when players return.
    const candidateKeys = new Set(candidates.map((c) => c.key));
    for (const [dmgKey, dmg] of this.wallDamage.entries()) {
      const cKey = serverChunkKey(serverChunkCoord(dmg.tx), serverChunkCoord(dmg.ty));
      if (!candidateKeys.has(cKey)) continue;
      const chunk = this.chunks.get(cKey);
      if (chunk) {
        const idx = serverLocalIndex(serverLocalCoord(dmg.tx), serverLocalCoord(dmg.ty));
        const cell = chunk.cells[idx];
        if (cell !== 0 && (getWallId(cell) !== WallId.None || getOverlayId(cell) !== OverlayId.None)) {
          chunk.cells[idx] = setCellDamageStage(cell, 0);
          this.dirtyChunks.add(cKey);
        }
      }
      this.wallDamage.delete(dmgKey);
    }

    const dirtyToFlush: Array<{ cx: number; cy: number; cells: Uint32Array }> = [];
    for (const c of candidates) {
      if (this.dirtyChunks.has(c.key)) {
        dirtyToFlush.push({ cx: c.cx, cy: c.cy, cells: c.cells });
      }
    }
    const containersToFlush: StoredContainerRecord[] = [];
    const unloadedChestIds: string[] = [];
    const unloadedDirIds: string[] = [];
    for (const c of candidates) {
      const chestSet = this.chestsByChunk.get(c.key);
      if (chestSet) {
        for (const cid of chestSet) {
          const chest = this.chests.get(cid);
          if (!chest) continue;
          if (this.dirtyContainers.has(cid)) {
            containersToFlush.push(this.toStoredContainerRecord(chest));
          }
          unloadedChestIds.push(cid);
        }
      }
    }
    for (const [dirId, dir] of this.tileDirs.entries()) {
      const coords = parseDirContainerCoords(dirId);
      if (!coords) continue;
      const cKey = serverChunkKey(serverChunkCoord(coords.tx), serverChunkCoord(coords.ty));
      if (!candidateKeys.has(cKey)) continue;
      if (this.dirtyContainers.has(dirId)) {
        const rec = this.toStoredDirRecord(dirId, dir);
        if (rec) containersToFlush.push(rec);
      }
      unloadedDirIds.push(dirId);
    }
    const deletedToFlush: string[] = [];
    for (const cid of this.deletedContainerIds) {
      const coords = parseChestCoords(cid) ?? parseDirContainerCoords(cid);
      if (!coords) continue;
      const cKey = serverChunkKey(serverChunkCoord(coords.tx), serverChunkCoord(coords.ty));
      if (candidateKeys.has(cKey)) {
        deletedToFlush.push(cid);
      }
    }
    if (dirtyToFlush.length > 0 || containersToFlush.length > 0 || deletedToFlush.length > 0) {
      this.repo.flushDirtyBatch({
        chunks: dirtyToFlush,
        players: [],
        containers: containersToFlush,
        deletedContainerIds: deletedToFlush,
      });
      for (const c of dirtyToFlush) {
        this.dirtyChunks.delete(serverChunkKey(c.cx, c.cy));
      }
      for (const c of containersToFlush) {
        this.dirtyContainers.delete(c.id);
      }
      for (const cid of deletedToFlush) {
        this.deletedContainerIds.delete(cid);
      }
    }

    for (const cid of unloadedChestIds) {
      this.unindexChest(cid);
    }
    for (const dirId of unloadedDirIds) {
      this.unindexTileDir(dirId);
    }
    if (candidates.length > 0) {
      for (const c of candidates) {
        this.chunks.delete(c.key);
      }
      this.invalidateChunkLookupCache();
    }
    return candidates.length;
  }

  /**
   * Forces a complete synchronous flush of all connected players, dirty chunks,
   * and metadata — invoked on SIGINT/SIGTERM graceful shutdown.
   */
  public flushAllSync(nowMs = this.getMonotonicNowMs()): number {
    // M-1: Clear any in-progress wall damage stages before shutdown flush so cracks never persist
    for (const [dmgKey, dmg] of this.wallDamage.entries()) {
      const cKey = serverChunkKey(serverChunkCoord(dmg.tx), serverChunkCoord(dmg.ty));
      const chunk = this.chunks.get(cKey);
      if (chunk) {
        const idx = serverLocalIndex(serverLocalCoord(dmg.tx), serverLocalCoord(dmg.ty));
        const cell = chunk.cells[idx];
        if (cell !== 0 && (getWallId(cell) !== WallId.None || getOverlayId(cell) !== OverlayId.None)) {
          chunk.cells[idx] = setCellDamageStage(cell, 0);
          this.dirtyChunks.add(cKey);
        }
      }
      this.wallDamage.delete(dmgKey);
    }
    for (const pid of this.players.keys()) {
      this.dirtyPlayers.add(pid);
    }
    this.markMetaDirty('world_tick');
    return this.flushDirty(nowMs);
  }
}
