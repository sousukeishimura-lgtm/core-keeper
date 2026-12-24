import { DASH_CONFIG } from '../src/data/registry';

export const SERVER_CHUNK_SIZE = 16;
export const SERVER_CHUNK_TILE_COUNT = SERVER_CHUNK_SIZE * SERVER_CHUNK_SIZE;
export const SERVER_CHUNK_BYTE_LENGTH = SERVER_CHUNK_TILE_COUNT * 4;

export const SERVER_TICK_HZ = 20;
export const SERVER_TICK_MS = Math.round(1000 / SERVER_TICK_HZ); // 50ms
export const SERVER_TICK_DT = 1 / SERVER_TICK_HZ; // 0.05s

export const AOI_RADIUS_CHUNKS = 2; // 5x5 chunks = 80x80 tiles

export const MAX_WS_PAYLOAD_BYTES = 256 * 1024; // 256KB for initial chunk streaming
export const RATE_LIMIT_MAX_PER_SEC = 60;
export const MAX_MOVE_INPUTS_PER_TICK = 3;
export const WS_AUTH_TIMEOUT_MS = 5_000;
export const WS_MAX_CONNECTIONS = 128;
export const WS_MAX_CONNECTIONS_PER_IP = 12;
export const WS_MAX_UNAUTH_CONNECTIONS = 32;
export const AUTH_CREATE_MAX_PER_IP_PER_MIN = 5;
export const NET_INPUT_BACKPRESSURE_BYTES = 64 * 1024;

export const AUTOSAVE_INTERVAL_MS = 30_000;
export const ONLINE_AUTOSAVE_CHUNK_SLICE = 32;
export const CHUNK_UNLOAD_GRACE_MS = 60_000;
export const EMPTY_WORLD_UNLOAD_GRACE_MS = 60_000;
export const WS_HEARTBEAT_INTERVAL_MS = 15_000;

export const ONLINE_PLAYER_SPEED = 5.4;
export const ONLINE_PLAYER_RADIUS = 0.28;
export const ONLINE_DASH_SPEED_MULTIPLIER = DASH_CONFIG.speedMultiplier;
export const ONLINE_DASH_DURATION_SEC = DASH_CONFIG.durationSec;
export const ONLINE_DASH_COOLDOWN_SEC = DASH_CONFIG.cooldownSec;
export const ONLINE_DASH_INVULN_SEC = DASH_CONFIG.invulnSec;
export const ONLINE_MAX_INTERACT_REACH = 3.6;
export const ONLINE_BLOCK_SPEED_MULTIPLIER = 0.58;
export const ONLINE_PLAYER_MAX_HP = 100;
export const ONLINE_PLAYER_INVULN_SEC = 0.55;
export const ONLINE_RESPAWN_INVULN_SEC = 2.0;
export const ONLINE_DEFAULT_SHIELD_BLOCK_REDUCTION = 0.55;
export const ONLINE_MOVE_MAX_CREDIT_SEC = 0.15;
export const ONLINE_MOVE_MAX_STEP_PER_TICK_SEC = SERVER_TICK_DT * 1.25; // 0.0625s
export const ONLINE_MIN_MINE_COOLDOWN_MS = 160;
export const ONLINE_DEFAULT_MINE_COOLDOWN_MS = 240;
export const ONLINE_PLACE_COOLDOWN_MS = 80;
export const LAVA_DAMAGE_PER_TICK = 12;
export const LAVA_DAMAGE_INTERVAL_SEC = 0.8;
export const ONLINE_LAVA_DAMAGE = LAVA_DAMAGE_PER_TICK;
export const ONLINE_LAVA_INTERVAL_SEC = LAVA_DAMAGE_INTERVAL_SEC;
export const ONLINE_ALLIES_SYNC_TICKS = 5; // 4Hz at 20Hz tick rate

export const ONLINE_REGULAR_MOB_CAP = 28;
export const ONLINE_REGULAR_MOB_SPAWN_RADIUS = 56;
export const ONLINE_REGULAR_MOB_DESPAWN_RADIUS = 68;
export const ONLINE_MAX_ATTACK_TOKENS = 6;
export const ONLINE_DROP_MAX_COUNT = 240;
export const ONLINE_IMPORTANT_DROP_MAX_COUNT = 1024;
export const ONLINE_DROP_LIFETIME_SEC = 300;
export const ONLINE_PROJECTILE_MAX_COUNT = 180;
export const ARC1_BOSS_RESPAWN_COOLDOWN_SEC = 600;

// Online chat & Sanctuary warp-home
export const ONLINE_CHAT_MAX_LENGTH = 160;
export const ONLINE_CHAT_HISTORY_LIMIT = 40;
export const ONLINE_CHAT_COOLDOWN_MS = 400;
export const ONLINE_CHAT_AUTO_HIDE_MS = 8_000;
export const ONLINE_CHAT_FADE_MS = 800;
export const ONLINE_WARP_HOME_COOLDOWN_MS = 5_000;
export const ONLINE_NICKNAME_CHANGE_COOLDOWN_MS = 5_000;

export const DEFAULT_ONLINE_SEED = 20260417;
export const DEFAULT_SPAWN_X = 0.5;
export const DEFAULT_SPAWN_Y = 3.2;
export const SPAWN_PROTECT_HALF_EXTENT = 1;

export const MAX_NICKNAME_LENGTH = 20;
export const SCHEMA_VERSION = 1;

export const REMOTE_AVATAR_PALETTE = [
  '#38bdf8',
  '#f59e0b',
  '#34d399',
  '#f472b6',
  '#a78bfa',
  '#fb7185',
  '#2dd4bf',
  '#facc15',
] as const;

export function serverChunkCoord(tileCoord: number): number {
  return Math.floor(tileCoord / SERVER_CHUNK_SIZE);
}

export function serverLocalCoord(tileCoord: number): number {
  const m = tileCoord % SERVER_CHUNK_SIZE;
  return m < 0 ? m + SERVER_CHUNK_SIZE : m;
}

export function serverLocalIndex(lx: number, ly: number): number {
  return ly * SERVER_CHUNK_SIZE + lx;
}

export function serverChunkKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

export function parseServerChunkKey(key: string): { cx: number; cy: number } {
  const idx = key.indexOf(',');
  return {
    cx: Number(key.slice(0, idx)),
    cy: Number(key.slice(idx + 1)),
  };
}
