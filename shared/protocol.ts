import { Direction } from '../src/types/world';

export type OnlineConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface RemotePlayerSnapshot {
  playerId: string;
  nickname: string;
  color: string;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  swinging: boolean;
  dashing: boolean;
}

export interface SelfPlayerSnapshot {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  lastProcessedSeq: number;
}

export type ClientToServerMessage =
  | {
      type: 'auth';
      nickname?: string;
      token?: string;
    }
  | {
      type: 'input';
      seq: number;
      moveX: number;
      moveY: number;
      dt: number;
      facingX: number;
      facingY: number;
      dash?: boolean;
    }
  | {
      type: 'mine';
      tx: number;
      ty: number;
      power?: number;
      bareHand?: boolean;
    }
  | {
      type: 'place';
      tx: number;
      ty: number;
      itemId: string;
      dir?: Direction;
    }
  | {
      type: 'ping';
      clientTime: number;
    };

export type ServerToClientMessage =
  | {
      type: 'welcome';
      playerId: string;
      nickname: string;
      token: string;
      seed: number;
      worldTick: number;
      x: number;
      y: number;
      hp: number;
      maxHp: number;
      color: string;
      onlineCount: number;
    }
  | {
      type: 'chunk_data';
      cx: number;
      cy: number;
      cellsBase64: string;
    }
  | {
      type: 'chunk_unload';
      cx: number;
      cy: number;
    }
  | {
      type: 'tile_delta';
      tx: number;
      ty: number;
      cell: number;
      damaged?: boolean;
      destroyed?: boolean;
      resisted?: boolean;
      placed?: boolean;
      actorId?: string;
    }
  | {
      type: 'state_snapshot';
      tick: number;
      self: SelfPlayerSnapshot;
      players: RemotePlayerSnapshot[];
      onlineCount: number;
    }
  | {
      type: 'player_left';
      playerId: string;
      onlineCount: number;
    }
  | {
      type: 'pong';
      clientTime: number;
      serverTime: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

export function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Strip control characters and collapse whitespace; safe plain text for React text bindings
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 20);
}
