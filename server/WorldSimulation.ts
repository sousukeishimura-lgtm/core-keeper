import { stepPlayerPositionShared } from '../shared/collision';
import {
  AUTOSAVE_INTERVAL_MS,
  CHUNK_UNLOAD_GRACE_MS,
  DEFAULT_ONLINE_SEED,
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  MAX_MOVE_INPUTS_PER_TICK,
  ONLINE_BLOCK_SPEED_MULTIPLIER,
  ONLINE_CHAT_COOLDOWN_MS,
  ONLINE_CHAT_MAX_LENGTH,
  ONLINE_DASH_COOLDOWN_SEC,
  ONLINE_DASH_DURATION_SEC,
  ONLINE_DASH_SPEED_MULTIPLIER,
  ONLINE_MAX_INTERACT_REACH,
  ONLINE_PLAYER_MAX_HP,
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
  OnlinePlayerInventoryState,
  RemotePlayerSnapshot,
  ServerToClientMessage,
  sanitizeChatText,
  sanitizeChestLabel,
} from '../shared/protocol';
import {
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getItemDef,
} from '../src/data/registry';
import {
  addItemToSlots,
  canMergeSlots,
  consumeSlotDurability,
  createChestEntity,
  createInventorySlot,
  transferSlotToSlots,
} from '../src/simulation/InventorySystem';
import { applyMiningHit, tickWallRegeneration, tryPlaceItemAt } from '../src/simulation/MiningSystem';
import { DEFAULT_WORLD_CONFIG } from '../src/simulation/WorldGenerator';
import { ChestEntity, EquipSlotKey, EquipmentLoadout, InventorySlot } from '../src/types/item';
import {
  ActiveWallDamage,
  Direction,
  OverlayId,
  WallId,
  WorldConfig,
  getOverlayId,
  getWallId,
  setCellDamageStage,
} from '../src/types/world';
import { ChunkProjector } from './ChunkProjector';
import { OnlineCombatPlayerView, OnlineCombatSystem } from './OnlineCombatSystem';
import { ServerWorldGenerator } from './WorldGenerator';
import { StoredContainerRecord, StoredPlayerRecord, WorldRepository } from './storage/WorldRepository';

const EQUIP_KEYS: EquipSlotKey[] = ['helmet', 'chest', 'legs', 'offhand', 'ring1', 'ring2'];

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
  };
}

function sanitizeInventorySlot(raw: unknown): InventorySlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<InventorySlot>;
  if (typeof candidate.itemId !== 'string') return null;
  const def = getItemDef(candidate.itemId);
  if (!def) return null;
  const count =
    typeof candidate.count === 'number' && Number.isFinite(candidate.count)
      ? Math.max(1, Math.min(def.maxStack, Math.floor(candidate.count)))
      : 1;
  const slot: InventorySlot = { itemId: def.id, count };
  if (typeof def.maxDurability === 'number' && def.maxDurability > 0) {
    const reinforced = Boolean(candidate.reinforced);
    const cap = def.maxDurability * (reinforced ? 2 : 1);
    slot.maxDurability = def.maxDurability;
    slot.durability =
      typeof candidate.durability === 'number' && Number.isFinite(candidate.durability)
        ? Math.max(0, Math.min(cap, Math.floor(candidate.durability)))
        : def.maxDurability;
    if (reinforced && slot.durability > slot.maxDurability) {
      slot.reinforced = true;
    }
  }
  return slot;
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
    slots: chest.slots.map((s) => (s ? { ...s } : null)),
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
      chest.slots = Array.from({ length: 18 }, (_, i) => sanitizeInventorySlot(parsed.slots?.[i]));
    }
  } catch {
    // Fallback to empty chest on corrupt JSON
  }
  return chest;
}

function sanitizeLoadout(raw: unknown): EquipmentLoadout {
  const out = createEmptyLoadout();
  if (!raw || typeof raw !== 'object') return out;
  const rec = raw as Partial<Record<EquipSlotKey, unknown>>;
  for (const k of EQUIP_KEYS) {
    out[k] = sanitizeInventorySlot(rec[k]);
  }
  return out;
}

export function sanitizeOnlineInventoryState(raw: unknown): OnlinePlayerInventoryState | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<OnlinePlayerInventoryState>;
  if (!Array.isArray(obj.hotbar) || !Array.isArray(obj.inventory)) return null;

  const hotbar: (InventorySlot | null)[] = Array.from({ length: 10 }, (_, i) =>
    sanitizeInventorySlot(obj.hotbar?.[i]),
  );
  const inventory: (InventorySlot | null)[] = Array.from({ length: 30 }, (_, i) =>
    sanitizeInventorySlot(obj.inventory?.[i]),
  );
  const rawLoadouts = Array.isArray(obj.loadouts) ? obj.loadouts : [];
  const loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout] = [
    sanitizeLoadout(rawLoadouts[0]),
    sanitizeLoadout(rawLoadouts[1]),
    sanitizeLoadout(rawLoadouts[2]),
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

  return {
    hotbar,
    inventory,
    loadouts,
    activeLoadoutIndex,
    selectedHotbarIndex,
    tilesMined,
    blocksPlaced,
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

function cloneInventoryState(state: OnlinePlayerInventoryState): OnlinePlayerInventoryState {
  const cloneSlot = (s: InventorySlot | null): InventorySlot | null => (s ? { ...s } : null);
  const cloneLoadout = (l: EquipmentLoadout): EquipmentLoadout => ({
    helmet: cloneSlot(l.helmet),
    chest: cloneSlot(l.chest),
    legs: cloneSlot(l.legs),
    offhand: cloneSlot(l.offhand),
    ring1: cloneSlot(l.ring1),
    ring2: cloneSlot(l.ring2),
  });
  return {
    hotbar: state.hotbar.map(cloneSlot),
    inventory: state.inventory.map(cloneSlot),
    loadouts: [
      cloneLoadout(state.loadouts[0]),
      cloneLoadout(state.loadouts[1]),
      cloneLoadout(state.loadouts[2]),
    ],
    activeLoadoutIndex: state.activeLoadoutIndex,
    selectedHotbarIndex: state.selectedHotbarIndex,
    tilesMined: state.tilesMined,
    blocksPlaced: state.blocksPlaced,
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
}

export interface OnlinePlayerRuntime {
  record: StoredPlayerRecord;
  inventoryState: OnlinePlayerInventoryState;
  color: string;
  facingX: number;
  facingY: number;
  lastProcessedSeq: number;
  inputQueue: QueuedMoveInput[];
  dashActiveSec: number;
  dashCooldownSec: number;
  dashDirX: number;
  dashDirY: number;
  swingUntilMs: number;
  vx: number;
  vy: number;
  invulnSec: number;
  blocking: boolean;
  attackCooldownUntilMs: number;
  lastChatAtMs: number;
  lastWarpAtMs: number;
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
  private readonly dirtyChunks = new Set<string>();
  private readonly chests = new Map<string, ChestEntity>();
  private readonly dirtyContainers = new Set<string>();
  private readonly deletedContainerIds = new Set<string>();
  private readonly players = new Map<string, OnlinePlayerRuntime>();
  private readonly dirtyPlayers = new Set<string>();
  private readonly wallDamage = new Map<string, ActiveWallDamage>();

  private worldTick: number;
  private greatBarrierUnlocked: boolean;
  private simTimeSec = 0;
  private dirtyMeta = false;
  private lastAutoSaveMs = Date.now();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(repo: WorldRepository, defaultSeed = DEFAULT_ONLINE_SEED) {
    this.repo = repo;
    const seed = this.repo.getOrInitSeed(defaultSeed);
    this.worldConfig = { ...DEFAULT_WORLD_CONFIG, seed, hardMode: false };
    this.worldTick = this.repo.getWorldTick();
    this.greatBarrierUnlocked = this.repo.getMeta('great_barrier_unlocked') === '1';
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
        getPlayers: () =>
          Array.from(this.players.values()).map((rt) => ({
            playerId: rt.record.playerId,
            x: rt.record.x,
            y: rt.record.y,
            vx: rt.vx,
            vy: rt.vy,
            facingX: rt.facingX,
            facingY: rt.facingY,
            hp: rt.record.hp,
            invulnSec: rt.invulnSec,
            blocking: rt.blocking,
            dead: rt.record.hp <= 0,
            attackCooldownUntilMs: rt.attackCooldownUntilMs,
            swingUntilMs: rt.swingUntilMs,
          })),
        getTile: (tx, ty) => this.getTile(tx, ty),
        getLoadedTileFast: (tx, ty) => this.getLoadedTileFast(tx, ty),
        onPlayerDamaged: (playerId, finalDamage) => {
          const rt = this.players.get(playerId);
          if (!rt) return;
          rt.record.hp = Math.max(0, rt.record.hp - finalDamage);
          rt.invulnSec = Math.max(rt.invulnSec, 0.55);
          this.dirtyPlayers.add(playerId);
        },
        onPlayerPickupItem: (playerId, itemId, count) => {
          const rt = this.players.get(playerId);
          if (!rt || !itemId || !(count > 0)) return;
          const rem = addItemToSlots(rt.inventoryState.hotbar, itemId, count);
          if (rem > 0) {
            addItemToSlots(rt.inventoryState.inventory, itemId, rem);
          }
          rt.record.inventoryJson = JSON.stringify(rt.inventoryState);
          this.dirtyPlayers.add(playerId);
        },
        onDefeatedBossChanged: () => {
          this.dirtyMeta = true;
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
    if (this.tickTimer) return;
    this.lastAutoSaveMs = Date.now();
    this.tickTimer = setInterval(() => {
      this.stepTick(Date.now());
    }, SERVER_TICK_MS);
  }

  public stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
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

    const savedContainers = this.repo.loadContainersInChunk(cx, cy);
    for (const rec of savedContainers) {
      if (rec.type === 'chest' && !this.chests.has(rec.id) && !this.deletedContainerIds.has(rec.id)) {
        const hydrated = hydrateChestFromRecord(rec);
        if (hydrated) {
          this.chests.set(hydrated.id, hydrated);
        }
      }
    }
    return entry;
  }

  public getTile(tx: number, ty: number): number {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    const chunk = this.ensureChunkLoaded(cx, cy);
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public getLoadedTileFast(tx: number, ty: number): number {
    const key = serverChunkKey(serverChunkCoord(tx), serverChunkCoord(ty));
    const chunk = this.chunks.get(key);
    if (!chunk) return 0;
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public setTile(tx: number, ty: number, cell: number): void {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    const chunk = this.ensureChunkLoaded(cx, cy);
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
    runtime.record.lastSeenAt = Date.now();
    // Reset seq tracking because the reconnecting client resets PredictionBuffer to seq=1
    runtime.lastProcessedSeq = 0;
    runtime.inputQueue.length = 0;
    runtime.send = send;

    send({
      type: 'welcome',
      playerId: runtime.record.playerId,
      nickname: runtime.record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: ONLINE_PLAYER_MAX_HP,
      color: runtime.color,
      onlineCount: this.players.size,
      dead: runtime.record.hp <= 0,
      inventoryState: cloneInventoryState(runtime.inventoryState),
    });

    // Force resend all 5x5 AOI chunks so reconnecting client starts with exact server terrain
    this.syncPlayerAoi(runtime, Date.now(), true);
    return runtime;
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
    const runtime: OnlinePlayerRuntime = {
      record: {
        ...record,
        inventoryJson: JSON.stringify(inventoryState),
        lastSeenAt: Date.now(),
      },
      inventoryState,
      color: pickAvatarColor(record.playerId),
      facingX: 0,
      facingY: 1,
      lastProcessedSeq: 0,
      inputQueue: [],
      dashActiveSec: 0,
      dashCooldownSec: 0,
      dashDirX: 0,
      dashDirY: 1,
      swingUntilMs: 0,
      vx: 0,
      vy: 0,
      invulnSec: 0,
      blocking: false,
      attackCooldownUntilMs: 0,
      lastChatAtMs: 0,
      lastWarpAtMs: 0,
      send,
    };

    this.players.set(record.playerId, runtime);
    this.dirtyPlayers.add(record.playerId);

    // Send welcome packet first
    send({
      type: 'welcome',
      playerId: record.playerId,
      nickname: record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: ONLINE_PLAYER_MAX_HP,
      color: runtime.color,
      onlineCount: this.players.size,
      dead: runtime.record.hp <= 0,
      inventoryState: cloneInventoryState(runtime.inventoryState),
    });

    // Stream initial 5x5 AOI chunks around player
    this.syncPlayerAoi(runtime, Date.now(), false);
    this.combat.ensureInitialCavernSlimes();
    return runtime;
  }

  public detachPlayer(playerId: string, nowMs = Date.now()): void {
    const runtime = this.players.get(playerId);
    if (!runtime) return;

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
    if (!Number.isInteger(input.seq) || input.seq <= runtime.lastProcessedSeq) return;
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
    // Preserve server-tracked counters so clients cannot spoof stats
    clean.tilesMined = runtime.inventoryState.tilesMined;
    clean.blocksPlaced = runtime.inventoryState.blocksPlaced;
    runtime.inventoryState = clean;
    runtime.record.inventoryJson = JSON.stringify(clean);
    this.dirtyPlayers.add(playerId);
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
    nowMs = Date.now(),
  ): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime) return false;
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return false;

    const dist = Math.hypot(tx + 0.5 - runtime.record.x, ty + 0.5 - runtime.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH) return false;

    runtime.swingUntilMs = nowMs + 220;
    const clampedPower = Math.max(4, Math.min(250, Number.isFinite(requestedPower) ? requestedPower : 42));
    const cell = this.getTile(tx, ty);
    const result = applyMiningHit(
      tx,
      ty,
      cell,
      this.wallDamage,
      clampedPower,
      Boolean(bareHand),
      this.simTimeSec,
      this.greatBarrierUnlocked,
    );

    if (!result.hit) return false;

    if (result.newCell !== cell) {
      this.setTile(tx, ty, result.newCell);
    }

    if (!result.resisted) {
      // Server-side tool durability consumption & loot persistence
      if (!bareHand) {
        const selSlot = runtime.inventoryState.hotbar[runtime.inventoryState.selectedHotbarIndex];
        const selDef = selSlot ? getItemDef(selSlot.itemId) : undefined;
        if (selSlot && selDef?.category === 'tool' && typeof selDef.miningDamage === 'number') {
          consumeSlotDurability(selSlot, 1);
        }
      }
      if (result.destroyed) {
        runtime.inventoryState.tilesMined += 1;
        if (getOverlayId(cell) === OverlayId.WoodenChest) {
          const chestId = `chest_${tx}_${ty}`;
          const chest = this.chests.get(chestId);
          if (chest) {
            for (const cSlot of chest.slots) {
              if (cSlot && cSlot.count > 0) {
                this.combat.spawnWorldDrop(tx + 0.5, ty + 0.5, cSlot.itemId, cSlot.count);
              }
            }
            this.chests.delete(chestId);
            this.dirtyContainers.delete(chestId);
          }
          this.deletedContainerIds.add(chestId);
          this.broadcastTileDelta(tx, ty, { type: 'chest_remove', chestId });
        }
        for (const drop of result.drops) {
          const rem = addItemToSlots(runtime.inventoryState.hotbar, drop.itemId, drop.count);
          if (rem > 0) {
            addItemToSlots(runtime.inventoryState.inventory, drop.itemId, rem);
          }
        }
      }
      runtime.record.inventoryJson = JSON.stringify(runtime.inventoryState);
      this.dirtyPlayers.add(playerId);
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
    nowMs = Date.now(),
  ): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime) return false;
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return false;
    if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 64) return false;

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

    void dir;
    runtime.inventoryState.blocksPlaced += 1;
    runtime.record.inventoryJson = JSON.stringify(runtime.inventoryState);
    this.dirtyPlayers.add(playerId);
    runtime.swingUntilMs = nowMs + 160;
    this.setTile(tx, ty, res.newCell);
    this.broadcastTileDelta(tx, ty, {
      type: 'tile_delta',
      tx,
      ty,
      cell: res.newCell,
      placed: true,
      itemId,
      actorId: playerId,
    });
    if (getOverlayId(res.newCell) === OverlayId.WoodenChest) {
      const chest = createChestEntity(tx, ty);
      this.chests.set(chest.id, chest);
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
    if (getOverlayId(this.getTile(coords.tx, coords.ty)) !== OverlayId.WoodenChest) {
      return null;
    }
    const created = createChestEntity(coords.tx, coords.ty);
    this.chests.set(created.id, created);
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
    if (!rt) return false;
    const chest = this.getOrEnsureChest(chestId);
    if (!chest) return false;
    const dist = Math.hypot(chest.tx + 0.5 - rt.record.x, chest.ty + 0.5 - rt.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH + 2) return false;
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
    if (!rt) return false;
    const chest = this.getOrEnsureChest(msg.chestId);
    if (!chest) return false;
    const dist = Math.hypot(chest.tx + 0.5 - rt.record.x, chest.ty + 0.5 - rt.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH + 2) {
      rt.send({
        type: 'error',
        code: 'TOO_FAR',
        message: 'チェストから離れすぎています',
      });
      return false;
    }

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

  public handleAttack(
    playerId: string,
    aimX: number,
    aimY: number,
    requestedItemId: string | undefined,
    nowMs = Date.now(),
  ): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    const heldSlot = rt.inventoryState.hotbar[rt.inventoryState.selectedHotbarIndex];
    const validItemId =
      requestedItemId && heldSlot?.itemId === requestedItemId ? requestedItemId : heldSlot?.itemId;
    const view: OnlineCombatPlayerView = {
      playerId: rt.record.playerId,
      x: rt.record.x,
      y: rt.record.y,
      vx: rt.vx,
      vy: rt.vy,
      facingX: rt.facingX,
      facingY: rt.facingY,
      hp: rt.record.hp,
      invulnSec: rt.invulnSec,
      blocking: rt.blocking,
      dead: rt.record.hp <= 0,
      attackCooldownUntilMs: rt.attackCooldownUntilMs,
      swingUntilMs: rt.swingUntilMs,
    };
    const attacked = this.combat.tryPlayerAttack(view, aimX, aimY, validItemId, nowMs);
    if (attacked) {
      rt.facingX = view.facingX;
      rt.facingY = view.facingY;
      rt.attackCooldownUntilMs = view.attackCooldownUntilMs;
      rt.swingUntilMs = view.swingUntilMs;
    }
    return attacked;
  }

  public handleBlock(playerId: string, active: boolean): void {
    const rt = this.players.get(playerId);
    if (!rt) return;
    rt.blocking = Boolean(active) && rt.record.hp > 0;
  }

  public handleRespawn(playerId: string, nowMs = Date.now()): boolean {
    const rt = this.players.get(playerId);
    if (!rt) return false;
    rt.record.hp = ONLINE_PLAYER_MAX_HP;
    rt.record.x = DEFAULT_SPAWN_X;
    rt.record.y = DEFAULT_SPAWN_Y;
    rt.record.lastSeenAt = nowMs;
    rt.vx = 0;
    rt.vy = 0;
    rt.blocking = false;
    rt.dashActiveSec = 0;
    rt.invulnSec = ONLINE_RESPAWN_INVULN_SEC;
    rt.inputQueue.length = 0;
    this.dirtyPlayers.add(playerId);
    this.syncPlayerAoi(rt, nowMs, true);
    return true;
  }

  public handleChat(playerId: string, rawText: unknown, nowMs = Date.now()): boolean {
    const rt = this.players.get(playerId);
    if (!rt) return false;
    if (nowMs - rt.lastChatAtMs < ONLINE_CHAT_COOLDOWN_MS) return false;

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

  public handleWarpHome(playerId: string, nowMs = Date.now()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (nowMs - rt.lastWarpAtMs < ONLINE_WARP_HOME_COOLDOWN_MS) {
      const remainSec = Math.ceil((ONLINE_WARP_HOME_COOLDOWN_MS - (nowMs - rt.lastWarpAtMs)) / 1000);
      rt.send({
        type: 'error',
        code: 'WARP_COOLDOWN',
        message: `ワープはあと ${remainSec} 秒後に使用できます`,
      });
      return false;
    }

    rt.lastWarpAtMs = nowMs;
    rt.record.x = DEFAULT_SPAWN_X;
    rt.record.y = DEFAULT_SPAWN_Y;
    rt.record.lastSeenAt = nowMs;
    rt.vx = 0;
    rt.vy = 0;
    rt.dashActiveSec = 0;
    rt.invulnSec = Math.max(rt.invulnSec, 1.0);
    rt.inputQueue.length = 0;
    this.dirtyPlayers.add(playerId);
    this.syncPlayerAoi(rt, nowMs, true);

    this.broadcastToAll({
      type: 'chat_message',
      entry: {
        id: `sys_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: 'system',
        nickname: 'SYSTEM',
        color: '#38bdf8',
        text: `${rt.record.nickname} がコア聖域へ帰還しました`,
        timestampMs: nowMs,
        isSystem: true,
      },
    });
    return true;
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

  public stepTick(nowMs = Date.now()): void {
    const hasActiveWorld = this.players.size > 0 || this.wallDamage.size > 0;
    if (hasActiveWorld) {
      this.worldTick++;
      this.simTimeSec += SERVER_TICK_DT;
      this.dirtyMeta = true;
    }

    // 1. Process player inputs (capped at MAX_MOVE_INPUTS_PER_TICK per player)
    const tileLookup = (tx: number, ty: number) => this.getTile(tx, ty);

    for (const runtime of this.players.values()) {
      if (runtime.dashCooldownSec > 0) {
        runtime.dashCooldownSec = Math.max(0, runtime.dashCooldownSec - SERVER_TICK_DT);
      }
      if (runtime.invulnSec > 0) {
        runtime.invulnSec = Math.max(0, runtime.invulnSec - SERVER_TICK_DT);
      }
      if (runtime.record.hp <= 0) {
        runtime.vx = 0;
        runtime.vy = 0;
        runtime.blocking = false;
        runtime.dashActiveSec = 0;
        runtime.inputQueue.length = 0;
        continue;
      }

      const toProcess = runtime.inputQueue.splice(0, MAX_MOVE_INPUTS_PER_TICK);
      let moved = false;
      runtime.vx = 0;
      runtime.vy = 0;

      if (toProcess.length > 0) {
        for (const inp of toProcess) {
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
          }

          const stepDt = Math.max(0.005, Math.min(0.075, inp.dt));
          let moveX = inp.moveX;
          let moveY = inp.moveY;
          let speed = runtime.blocking
            ? ONLINE_PLAYER_SPEED * ONLINE_BLOCK_SPEED_MULTIPLIER
            : ONLINE_PLAYER_SPEED;

          if (runtime.dashActiveSec > 0) {
            moveX = runtime.dashDirX;
            moveY = runtime.dashDirY;
            speed = ONLINE_PLAYER_SPEED * ONLINE_DASH_SPEED_MULTIPLIER;
            runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - stepDt);
          }

          const prevX = runtime.record.x;
          const prevY = runtime.record.y;
          const res = stepPlayerPositionShared(
            prevX,
            prevY,
            { moveX, moveY, dt: stepDt, speed },
            tileLookup,
            ONLINE_PLAYER_RADIUS,
          );
          runtime.record.x = res.x;
          runtime.record.y = res.y;
          runtime.vx = (res.x - prevX) / stepDt;
          runtime.vy = (res.y - prevY) / stepDt;
          if (Math.hypot(inp.facingX, inp.facingY) > 0.05) {
            runtime.facingX = inp.facingX;
            runtime.facingY = inp.facingY;
          }
          runtime.lastProcessedSeq = Math.max(runtime.lastProcessedSeq, inp.seq);
          if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
            moved = true;
          }
        }
      } else if (runtime.dashActiveSec > 0) {
        // Continue active dash even if a packet briefly lagged
        const prevX = runtime.record.x;
        const prevY = runtime.record.y;
        const res = stepPlayerPositionShared(
          prevX,
          prevY,
          {
            moveX: runtime.dashDirX,
            moveY: runtime.dashDirY,
            dt: SERVER_TICK_DT,
            speed: ONLINE_PLAYER_SPEED * ONLINE_DASH_SPEED_MULTIPLIER,
          },
          tileLookup,
          ONLINE_PLAYER_RADIUS,
        );
        runtime.record.x = res.x;
        runtime.record.y = res.y;
        runtime.vx = (res.x - prevX) / SERVER_TICK_DT;
        runtime.vy = (res.y - prevY) / SERVER_TICK_DT;
        runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - SERVER_TICK_DT);
        if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
          moved = true;
        }
      }

      if (moved) {
        runtime.record.lastSeenAt = nowMs;
        this.dirtyPlayers.add(runtime.record.playerId);
        this.syncPlayerAoi(runtime, nowMs);
      }
    }

    // 1.5 Server-authoritative enemies, bosses, projectiles & drops
    if (this.players.size > 0) {
      this.combat.step(SERVER_TICK_DT);
    }

    // 2. Wall 5.0-second self-regeneration
    const healed = tickWallRegeneration(this.wallDamage, this.simTimeSec);
    for (const pos of healed) {
      const cell = this.getLoadedTileFast(pos.tx, pos.ty);
      if (cell !== 0 && getWallId(cell) !== WallId.None) {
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

    // 3. Broadcast per-player state snapshots (AOI-filtered entities + full-world ally map markers)
    const onlineCount = this.players.size;
    if (onlineCount > 0) {
      const allAllies: AllyMapMarker[] = [];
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

      for (const viewer of this.players.values()) {
        const isVisible = (wx: number, wy: number): boolean => {
          const key = serverChunkKey(
            serverChunkCoord(Math.floor(wx)),
            serverChunkCoord(Math.floor(wy)),
          );
          return this.projector.isSubscribed(viewer.record.playerId, key);
        };

        const visibleRemotes: RemotePlayerSnapshot[] = [];
        for (const other of this.players.values()) {
          if (other.record.playerId === viewer.record.playerId) continue;
          if (!isVisible(other.record.x, other.record.y)) {
            continue;
          }
          visibleRemotes.push({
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
          });
        }

        const viewerAllies = allAllies.filter((a) => a.playerId !== viewer.record.playerId);
        viewer.send({
          type: 'state_snapshot',
          tick: this.worldTick,
          self: {
            x: viewer.record.x,
            y: viewer.record.y,
            hp: viewer.record.hp,
            maxHp: ONLINE_PLAYER_MAX_HP,
            lastProcessedSeq: viewer.lastProcessedSeq,
            blocking: viewer.blocking,
            dead: viewer.record.hp <= 0,
            invuln: viewer.invulnSec > 0,
          },
          players: visibleRemotes,
          allies: viewerAllies,
          onlineCount,
          enemies: this.combat.projectEnemiesForViewer(isVisible),
          projectiles: this.combat.projectProjectilesForViewer(isVisible),
          drops: this.combat.projectDropsForViewer(isVisible),
          activeBoss: this.combat.getActiveBossForPlayer(viewer.record.x, viewer.record.y),
        });
      }
    }

    // 4. Periodic 30-second dirty batch autosave + idle chunk unload
    if (nowMs - this.lastAutoSaveMs >= AUTOSAVE_INTERVAL_MS) {
      this.lastAutoSaveMs = nowMs;
      this.flushDirty(nowMs);
      this.unloadIdleChunks(nowMs, false);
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
        runtime.send({
          type: 'chunk_data',
          cx: entry.cx,
          cy: entry.cy,
          cellsBase64: encodeCellsToBase64(entry.cells),
        });
        this.sendChestsInChunk(runtime, entry.cx, entry.cy);
      }
    }

    for (const c of diff.entered) {
      const entry = this.ensureChunkLoaded(c.cx, c.cy);
      entry.lastUnreferencedAt = null;
      runtime.send({
        type: 'chunk_data',
        cx: entry.cx,
        cy: entry.cy,
        cellsBase64: encodeCellsToBase64(entry.cells),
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
    for (const chest of this.chests.values()) {
      if (serverChunkCoord(chest.tx) === cx && serverChunkCoord(chest.ty) === cy) {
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

  /**
   * Flushes all currently dirty chunks, players, containers, and world_tick in a single SQLite transaction.
   */
  public flushDirty(nowMs = Date.now()): number {
    if (
      this.dirtyChunks.size === 0 &&
      this.dirtyPlayers.size === 0 &&
      this.dirtyContainers.size === 0 &&
      this.deletedContainerIds.size === 0 &&
      !this.dirtyMeta
    ) {
      return 0;
    }

    const chunksToSave: Array<{ cx: number; cy: number; cells: Uint32Array }> = [];
    for (const key of this.dirtyChunks) {
      const chunk = this.chunks.get(key);
      if (chunk) {
        chunksToSave.push({ cx: chunk.cx, cy: chunk.cy, cells: chunk.cells });
      }
    }

    const playersToSave: StoredPlayerRecord[] = [];
    for (const pid of this.dirtyPlayers) {
      const runtime = this.players.get(pid);
      if (runtime) {
        runtime.record.lastSeenAt = nowMs;
        playersToSave.push(runtime.record);
      }
    }

    const containersToSave: StoredContainerRecord[] = [];
    for (const cid of this.dirtyContainers) {
      const chest = this.chests.get(cid);
      if (chest) {
        containersToSave.push(this.toStoredContainerRecord(chest));
      }
    }
    const deletedIds = Array.from(this.deletedContainerIds);

    const meta = this.dirtyMeta
      ? {
          world_tick: String(this.worldTick),
          seed: String(this.getSeed()),
          defeated_bosses: JSON.stringify(this.combat.getDefeatedBossIds()),
        }
      : undefined;

    const ops = this.repo.flushDirtyBatch({
      meta,
      chunks: chunksToSave,
      players: playersToSave,
      containers: containersToSave,
      deletedContainerIds: deletedIds,
    });

    this.dirtyChunks.clear();
    this.dirtyPlayers.clear();
    this.dirtyContainers.clear();
    this.deletedContainerIds.clear();
    this.dirtyMeta = false;
    return ops;
  }

  /**
   * Flushes any dirty idle chunks and frees memory for chunks unreferenced beyond the grace period.
   */
  public unloadIdleChunks(nowMs = Date.now(), forceAll = false): number {
    const candidates: LoadedChunkEntry[] = [];
    for (const chunk of this.chunks.values()) {
      if (this.projector.hasSubscribers(chunk.key)) continue;
      if (
        forceAll ||
        (chunk.lastUnreferencedAt !== null &&
          nowMs - chunk.lastUnreferencedAt >= CHUNK_UNLOAD_GRACE_MS)
      ) {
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
        if (cell !== 0 && getWallId(cell) !== WallId.None) {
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
    for (const [cid, chest] of this.chests.entries()) {
      const cKey = serverChunkKey(serverChunkCoord(chest.tx), serverChunkCoord(chest.ty));
      if (!candidateKeys.has(cKey)) continue;
      if (this.dirtyContainers.has(cid)) {
        containersToFlush.push(this.toStoredContainerRecord(chest));
      }
      unloadedChestIds.push(cid);
    }
    const deletedToFlush: string[] = [];
    for (const cid of this.deletedContainerIds) {
      const coords = parseChestCoords(cid);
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
      this.chests.delete(cid);
    }
    for (const c of candidates) {
      this.chunks.delete(c.key);
    }
    return candidates.length;
  }

  /**
   * Forces a complete synchronous flush of all connected players, dirty chunks,
   * and metadata — invoked on SIGINT/SIGTERM graceful shutdown.
   */
  public flushAllSync(nowMs = Date.now()): number {
    for (const pid of this.players.keys()) {
      this.dirtyPlayers.add(pid);
    }
    this.dirtyMeta = true;
    return this.flushDirty(nowMs);
  }
}
