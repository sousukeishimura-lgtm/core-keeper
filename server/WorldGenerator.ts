import {
  SERVER_CHUNK_SIZE,
  SERVER_CHUNK_TILE_COUNT,
  serverLocalIndex,
} from '../shared/constants';
import { DEFAULT_WORLD_CONFIG, generateChunkCells } from '../src/simulation/WorldGenerator';
import { CHUNK_SIZE, WorldConfig, localIndex } from '../src/types/world';

const SUB_CHUNKS_PER_MACRO = CHUNK_SIZE / SERVER_CHUNK_SIZE; // 64 / 16 = 4
const MAX_MACRO_CACHE = 128;

/**
 * Deterministic 16x16 chunk generator for the multiplayer server.
 * Slices Abyssal Core's deterministic 64x64 world generator with an LRU macro-chunk
 * cache so biomes, Sanctuary Core Pedestal, walls, and ore veins match 1:1 while
 * keeping each server chunk to 16x16 (1KB).
 */
export class ServerWorldGenerator {
  private readonly config: WorldConfig;
  private readonly macroCache = new Map<string, Uint32Array>();

  constructor(seed: number) {
    this.config = {
      ...DEFAULT_WORLD_CONFIG,
      seed,
      hardMode: false,
    };
  }

  public getSeed(): number {
    return this.config.seed;
  }

  private getMacroChunk(mx: number, my: number): Uint32Array {
    const key = `${mx},${my}`;
    const cached = this.macroCache.get(key);
    if (cached) {
      // Refresh LRU order
      this.macroCache.delete(key);
      this.macroCache.set(key, cached);
      return cached;
    }
    const generated = generateChunkCells(mx, my, this.config);
    this.macroCache.set(key, generated);
    if (this.macroCache.size > MAX_MACRO_CACHE) {
      const oldest = this.macroCache.keys().next().value;
      if (oldest !== undefined) {
        this.macroCache.delete(oldest);
      }
    }
    return generated;
  }

  public generateChunk16(scx: number, scy: number): Uint32Array {
    const mx = Math.floor(scx / SUB_CHUNKS_PER_MACRO);
    const my = Math.floor(scy / SUB_CHUNKS_PER_MACRO);
    const subX = ((scx % SUB_CHUNKS_PER_MACRO) + SUB_CHUNKS_PER_MACRO) % SUB_CHUNKS_PER_MACRO;
    const subY = ((scy % SUB_CHUNKS_PER_MACRO) + SUB_CHUNKS_PER_MACRO) % SUB_CHUNKS_PER_MACRO;

    const macroCells = this.getMacroChunk(mx, my);
    const out = new Uint32Array(SERVER_CHUNK_TILE_COUNT);
    const baseLx = subX * SERVER_CHUNK_SIZE;
    const baseLy = subY * SERVER_CHUNK_SIZE;

    for (let ly = 0; ly < SERVER_CHUNK_SIZE; ly++) {
      const macroRowOffset = localIndex(baseLx, baseLy + ly);
      const outRowOffset = serverLocalIndex(0, ly);
      for (let lx = 0; lx < SERVER_CHUNK_SIZE; lx++) {
        out[outRowOffset + lx] = macroCells[macroRowOffset + lx];
      }
    }
    return out;
  }
}
