import { NET_INPUT_BACKPRESSURE_BYTES } from '../../shared/constants';
import {
  ClientToServerMessage,
  OnlineConnectionStatus,
  PROTOCOL_VERSION,
  ServerToClientMessage,
  sanitizeNickname,
} from '../../shared/protocol';
import { safeLocalStorageSet } from '../storage/safeLocalStorage';

const AUTH_STORAGE_PREFIX = 'abyssal_online_auth_v1';

export interface StoredOnlineIdentity {
  token: string;
  nickname: string;
  playerId: string;
}

export interface NetClientCallbacks {
  onStatusChange: (status: OnlineConnectionStatus) => void;
  onMessage: (msg: ServerToClientMessage) => void;
  onKicked?: (reason: string) => void;
}

export function resolveOnlineProfileName(search = typeof window !== 'undefined' ? window.location.search : ''): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('profile');
    if (!raw) return null;
    const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24);
    return cleaned.length > 0 ? cleaned : null;
  } catch {
    return null;
  }
}

export function getAuthStorageKey(profile: string | null): string {
  return profile ? `${AUTH_STORAGE_PREFIX}:${profile}` : AUTH_STORAGE_PREFIX;
}

export function loadStoredOnlineIdentity(profile: string | null): StoredOnlineIdentity | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(getAuthStorageKey(profile));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredOnlineIdentity>;
    if (
      typeof parsed.token === 'string' &&
      parsed.token.length >= 16 &&
      typeof parsed.nickname === 'string' &&
      typeof parsed.playerId === 'string'
    ) {
      return {
        token: parsed.token,
        nickname: sanitizeNickname(parsed.nickname),
        playerId: parsed.playerId,
      };
    }
  } catch {
    // Ignore storage read errors
  }
  return null;
}

export function saveStoredOnlineIdentity(
  profile: string | null,
  identity: StoredOnlineIdentity,
): void {
  if (typeof window === 'undefined') return;
  safeLocalStorageSet(getAuthStorageKey(profile), JSON.stringify(identity));
}

export interface NetClientOptions {
  createWebSocket?: (url: string) => WebSocket;
  rng?: () => number;
  setTimeoutFn?: (fn: () => void, ms: number) => number;
  clearTimeoutFn?: (id: number) => void;
  setIntervalFn?: (fn: () => void, ms: number) => number;
  clearIntervalFn?: (id: number) => void;
  url?: string;
}

export const PERMANENT_CLOSE_CODES = new Set<number>([4001, 4003]);

export function isPermanentCloseCode(code: number): boolean {
  return PERMANENT_CLOSE_CODES.has(code);
}

/**
 * Exponential backoff (1s -> 2s -> 4s -> 8s) with ±25% jitter to prevent thundering herds.
 */
export function computeReconnectDelayMs(attempt: number, rng: () => number = Math.random): number {
  const safeAttempt = Math.max(1, Math.floor(attempt));
  const base = Math.min(8000, 1000 * Math.pow(2, Math.min(3, safeAttempt - 1)));
  const raw = rng();
  const r = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0.5;
  return Math.round(base * (0.75 + r * 0.5));
}

/**
 * Browser WebSocket client with localStorage persistent reconnect tokens
 * (?profile=<name> multi-window switching) and bounded exponential-backoff reconnection.
 */
export class NetClient {
  private readonly callbacks: NetClientCallbacks;
  private readonly options: NetClientOptions;
  private readonly profile: string | null;

  private ws: WebSocket | null = null;
  private status: OnlineConnectionStatus = 'disconnected';
  private nickname = '';
  private token = '';
  private manualDisconnect = false;
  private reconnectAttempt = 0;
  private reconnectTimer: number | null = null;
  private pingTimer: number | null = null;
  private lastMessageAtMs = 0;

  constructor(callbacks: NetClientCallbacks, options: NetClientOptions = {}) {
    this.callbacks = callbacks;
    this.options = options;
    this.profile = resolveOnlineProfileName();
    const stored = loadStoredOnlineIdentity(this.profile);
    if (stored) {
      this.nickname = stored.nickname;
      this.token = stored.token;
    }
  }

  public getProfile(): string | null {
    return this.profile;
  }

  public getStatus(): OnlineConnectionStatus {
    return this.status;
  }

  public getSavedNickname(): string {
    return this.nickname;
  }

  public getReconnectAttempt(): number {
    return this.reconnectAttempt;
  }

  public connect(requestedNickname?: string): void {
    this.manualDisconnect = false;
    this.reconnectAttempt = 0;
    this.clearTimers();

    const cleaned = sanitizeNickname(requestedNickname);
    if (cleaned) {
      this.nickname = cleaned;
    }

    this.setStatus('connecting');
    this.openSocket();
  }

  public disconnect(): void {
    this.manualDisconnect = true;
    this.reconnectAttempt = 0;
    this.clearTimers();
    this.detachAndCloseSocket(1000, 'Client disconnected');
    this.setStatus('disconnected');
  }

  private detachAndCloseSocket(code?: number, reason?: string): void {
    if (!this.ws) return;
    const old = this.ws;
    this.ws = null;
    old.onopen = null;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    try {
      if (code !== undefined) {
        old.close(code, reason);
      } else {
        old.close();
      }
    } catch {
      // Ignore
    }
  }

  public send(msg: ClientToServerMessage): boolean {
    if (!this.ws || this.ws.readyState !== 1) {
      return false;
    }
    if (msg.type === 'input' && this.ws.bufferedAmount > NET_INPUT_BACKPRESSURE_BYTES) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  private monotonicNow(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  private openSocket(): void {
    if (!this.options.createWebSocket && typeof window === 'undefined') return;
    this.detachAndCloseSocket();

    const url =
      this.options.url ??
      `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
    const ws = this.options.createWebSocket ? this.options.createWebSocket(url) : new WebSocket(url);
    this.ws = ws;
    this.lastMessageAtMs = this.monotonicNow();

    const setIntervalFn =
      this.options.setIntervalFn ?? ((fn: () => void, ms: number) => window.setInterval(fn, ms));

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.lastMessageAtMs = this.monotonicNow();
      this.send({
        type: 'auth',
        nickname: this.nickname || undefined,
        token: this.token || undefined,
        protocolVersion: PROTOCOL_VERSION,
      });
      this.pingTimer = setIntervalFn(() => {
        if (this.ws !== ws) return;
        // Detect silently dropped TCP connections behind NAT/proxies (monotonic clock immune to wall-clock jumps)
        if (this.monotonicNow() - this.lastMessageAtMs > 45_000) {
          this.detachAndCloseSocket(4000, 'Heartbeat timeout');
          this.clearTimers();
          if (!this.manualDisconnect) {
            this.scheduleReconnect();
          }
          return;
        }
        this.send({ type: 'ping', clientTime: Date.now() });
      }, 15_000);
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      this.lastMessageAtMs = this.monotonicNow();
      if (typeof event.data !== 'string') return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
        return;
      }
      const msg = parsed as ServerToClientMessage;

      if (msg.type === 'welcome') {
        this.reconnectAttempt = 0;
        if (typeof msg.token === 'string' && msg.token.length >= 16) {
          this.token = msg.token;
        }
        this.nickname = msg.nickname;
        if (this.token.length >= 16) {
          saveStoredOnlineIdentity(this.profile, {
            token: this.token,
            nickname: msg.nickname,
            playerId: msg.playerId,
          });
        }
        this.setStatus('connected');
      }

      this.callbacks.onMessage(msg);
    };

    ws.onclose = (event) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.clearTimers();
      if (this.manualDisconnect) {
        this.setStatus('disconnected');
        return;
      }
      // Permanent close codes (4001: displaced by newer tab, 4003: account creation rate-limited).
      // Do NOT auto-reconnect to avoid infinite kick or retry storms.
      if (isPermanentCloseCode(event.code)) {
        this.manualDisconnect = true;
        this.reconnectAttempt = 0;
        this.setStatus('disconnected');
        const fallbackReason =
          event.code === 4003
            ? 'アカウント作成の回数上限に達しました。しばらくお待ちください'
            : '別のタブから同じプロフィールで接続されました';
        this.callbacks.onKicked?.(event.reason || fallbackReason);
        return;
      }
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles backoff & reconnect cleanly
    };
  }

  private scheduleReconnect(): void {
    this.reconnectAttempt++;
    const delayMs = computeReconnectDelayMs(this.reconnectAttempt, this.options.rng);
    const setTimeoutFn =
      this.options.setTimeoutFn ?? ((fn: () => void, ms: number) => window.setTimeout(fn, ms));
    this.setStatus('reconnecting');
    this.reconnectTimer = setTimeoutFn(() => {
      this.reconnectTimer = null;
      if (!this.manualDisconnect) {
        this.openSocket();
      }
    }, delayMs);
  }

  private clearTimers(): void {
    const clearTimeoutFn = this.options.clearTimeoutFn ?? ((id: number) => window.clearTimeout(id));
    const clearIntervalFn = this.options.clearIntervalFn ?? ((id: number) => window.clearInterval(id));
    if (this.reconnectTimer !== null) {
      clearTimeoutFn(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.pingTimer !== null) {
      clearIntervalFn(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private setStatus(next: OnlineConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    this.callbacks.onStatusChange(next);
  }
}
