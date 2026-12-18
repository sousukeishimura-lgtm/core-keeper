import {
  AOI_RADIUS_CHUNKS,
  parseServerChunkKey,
  serverChunkCoord,
  serverChunkKey,
} from '../shared/constants';

export interface AoiChunkCoord {
  cx: number;
  cy: number;
  key: string;
}

export interface AoiDiff {
  entered: AoiChunkCoord[];
  exited: AoiChunkCoord[];
}

/**
 * Manages per-player 5x5 Area of Interest (AOI) chunk subscriptions and global
 * chunk subscriber reference counts for streaming and safe memory unloading.
 */
export class ChunkProjector {
  private readonly playerSubscriptions = new Map<string, Set<string>>();
  private readonly chunkSubscribers = new Map<string, Set<string>>();
  private readonly aoiRadius: number;

  constructor(aoiRadius = AOI_RADIUS_CHUNKS) {
    this.aoiRadius = aoiRadius;
  }

  public updatePlayerAoi(playerId: string, wx: number, wy: number): AoiDiff {
    const pcx = serverChunkCoord(Math.floor(wx));
    const pcy = serverChunkCoord(Math.floor(wy));

    const prev = this.playerSubscriptions.get(playerId) ?? new Set<string>();
    const next = new Set<string>();
    const entered: AoiChunkCoord[] = [];
    const exited: AoiChunkCoord[] = [];

    for (let dy = -this.aoiRadius; dy <= this.aoiRadius; dy++) {
      for (let dx = -this.aoiRadius; dx <= this.aoiRadius; dx++) {
        const cx = pcx + dx;
        const cy = pcy + dy;
        const key = serverChunkKey(cx, cy);
        next.add(key);
        if (!prev.has(key)) {
          entered.push({ cx, cy, key });
          let subs = this.chunkSubscribers.get(key);
          if (!subs) {
            subs = new Set<string>();
            this.chunkSubscribers.set(key, subs);
          }
          subs.add(playerId);
        }
      }
    }

    for (const oldKey of prev) {
      if (!next.has(oldKey)) {
        const { cx, cy } = parseServerChunkKey(oldKey);
        exited.push({ cx, cy, key: oldKey });
        const subs = this.chunkSubscribers.get(oldKey);
        if (subs) {
          subs.delete(playerId);
          if (subs.size === 0) {
            this.chunkSubscribers.delete(oldKey);
          }
        }
      }
    }

    this.playerSubscriptions.set(playerId, next);
    return { entered, exited };
  }

  public removePlayer(playerId: string): string[] {
    const prev = this.playerSubscriptions.get(playerId);
    if (!prev) return [];
    const released: string[] = [];
    for (const key of prev) {
      released.push(key);
      const subs = this.chunkSubscribers.get(key);
      if (subs) {
        subs.delete(playerId);
        if (subs.size === 0) {
          this.chunkSubscribers.delete(key);
        }
      }
    }
    this.playerSubscriptions.delete(playerId);
    return released;
  }

  public getSubscribersForChunkKey(key: string): string[] {
    const subs = this.chunkSubscribers.get(key);
    return subs ? Array.from(subs) : [];
  }

  public getSubscribersForTile(tx: number, ty: number): string[] {
    const key = serverChunkKey(serverChunkCoord(tx), serverChunkCoord(ty));
    return this.getSubscribersForChunkKey(key);
  }

  public isSubscribed(playerId: string, key: string): boolean {
    const subs = this.chunkSubscribers.get(key);
    return Boolean(subs && subs.has(playerId));
  }

  public hasSubscribers(key: string): boolean {
    const subs = this.chunkSubscribers.get(key);
    return Boolean(subs && subs.size > 0);
  }

  public getPlayerSubscriptionCount(playerId: string): number {
    return this.playerSubscriptions.get(playerId)?.size ?? 0;
  }

  public getPlayerSubscribedKeys(playerId: string): string[] {
    const subs = this.playerSubscriptions.get(playerId);
    return subs ? Array.from(subs) : [];
  }
}
