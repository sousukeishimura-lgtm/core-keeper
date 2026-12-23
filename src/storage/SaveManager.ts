import { SavedWorldMeta } from '../types/save';

const DB_NAME = 'abyssal_core_db';
const DB_VERSION = 1;
const STORE_META = 'world_meta';
const STORE_CHUNKS = 'chunk_fallback';
const SETTINGS_KEY = 'abyssal_core_settings_v1';

export interface LocalSettings {
  muted: boolean;
  lastSeed: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_META)) {
        db.createObjectStore(STORE_META, { keyPath: 'worldId' });
      }
      if (!db.objectStoreNames.contains(STORE_CHUNKS)) {
        db.createObjectStore(STORE_CHUNKS);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    req.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
  });
}

export class SaveManager {
  private dbPromise: Promise<IDBDatabase> | null = null;

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = openDb().catch((err) => {
        this.dbPromise = null;
        throw err;
      });
    }
    return this.dbPromise;
  }

  public async requestPersistentStorage(): Promise<{ persisted: boolean; usedKb: number }> {
    let persisted = false;
    let usedKb = 0;
    try {
      if (navigator.storage?.persist) {
        persisted = await navigator.storage.persist();
      }
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        usedKb = Math.round((est.usage ?? 0) / 1024);
      }
    } catch {
      // Ignore storage estimate failure
    }
    return { persisted, usedKb };
  }

  public async getStorageUsageKb(): Promise<number> {
    try {
      if (navigator.storage?.estimate) {
        const est = await navigator.storage.estimate();
        return Math.round((est.usage ?? 0) / 1024);
      }
    } catch {
      // Ignore
    }
    return 0;
  }

  public loadSettings(): LocalSettings {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<LocalSettings>;
        return {
          muted: Boolean(parsed.muted),
          lastSeed: typeof parsed.lastSeed === 'number' ? parsed.lastSeed : 20260417,
        };
      }
    } catch {
      // Ignore
    }
    return { muted: false, lastSeed: 20260417 };
  }

  public saveSettings(settings: LocalSettings): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch {
      // Ignore quota errors
    }
  }

  public async saveWorldMeta(meta: SavedWorldMeta): Promise<boolean> {
    try {
      const db = await this.getDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readwrite');
        tx.objectStore(STORE_META).put(meta);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to save world metadata'));
        tx.onabort = () => reject(tx.error ?? new Error('Save world metadata transaction aborted'));
      });
      return true;
    } catch (err) {
      console.warn('[SaveManager] saveWorldMeta failed:', err);
      return false;
    }
  }

  public async loadWorldMeta(worldId = 'default'): Promise<SavedWorldMeta | null> {
    try {
      const db = await this.getDb();
      return await new Promise<SavedWorldMeta | null>((resolve, reject) => {
        const tx = db.transaction(STORE_META, 'readonly');
        const req = tx.objectStore(STORE_META).get(worldId);
        req.onsuccess = () => resolve((req.result as SavedWorldMeta | undefined) ?? null);
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error ?? new Error('Load world metadata transaction aborted'));
      });
    } catch {
      return null;
    }
  }

  public async saveChunkFallback(worldId: string, cx: number, cy: number, cells: Uint32Array): Promise<boolean> {
    try {
      const db = await this.getDb();
      const key = `${worldId}:${cx},${cy}`;
      const copy = new Uint8Array(cells.slice().buffer);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readwrite');
        tx.objectStore(STORE_CHUNKS).put(copy, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error ?? new Error('Failed to save chunk fallback'));
        tx.onabort = () => reject(tx.error ?? new Error('Save chunk fallback transaction aborted'));
      });
      return true;
    } catch (err) {
      console.warn('[SaveManager] saveChunkFallback failed:', err);
      return false;
    }
  }

  public async loadChunkFallback(worldId: string, cx: number, cy: number): Promise<Uint32Array | null> {
    try {
      const db = await this.getDb();
      const key = `${worldId}:${cx},${cy}`;
      return await new Promise<Uint32Array | null>((resolve, reject) => {
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).get(key);
        req.onsuccess = () => {
          const bytes = req.result as Uint8Array | undefined;
          if (!bytes) {
            resolve(null);
            return;
          }
          resolve(new Uint32Array(bytes.slice().buffer));
        };
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error ?? new Error('Load chunk fallback transaction aborted'));
      });
    } catch {
      return null;
    }
  }

  public async listAllFallbackChunks(
    worldId: string,
  ): Promise<{ cx: number; cy: number; buffer: ArrayBuffer }[]> {
    try {
      const db = await this.getDb();
      const prefix = `${worldId}:`;
      return await new Promise((resolve, reject) => {
        const out: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
        const tx = db.transaction(STORE_CHUNKS, 'readonly');
        const req = tx.objectStore(STORE_CHUNKS).openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) {
            resolve(out);
            return;
          }
          const k = String(cursor.key);
          if (k.startsWith(prefix)) {
            const coords = k.slice(prefix.length).split(',');
            const bytes = cursor.value as Uint8Array;
            out.push({
              cx: Number(coords[0]),
              cy: Number(coords[1]),
              buffer: bytes.slice().buffer,
            });
          }
          cursor.continue();
        };
        req.onerror = () => reject(req.error);
        tx.onabort = () => reject(tx.error ?? new Error('List fallback chunks transaction aborted'));
      });
    } catch {
      return [];
    }
  }

  public async clearWorld(worldId = 'default'): Promise<void> {
    try {
      const db = await this.getDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction([STORE_META, STORE_CHUNKS], 'readwrite');
        tx.objectStore(STORE_META).delete(worldId);
        const prefix = `${worldId}:`;
        const cursorReq = tx.objectStore(STORE_CHUNKS).openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (!cursor) return;
          if (String(cursor.key).startsWith(prefix)) {
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error ?? new Error('Clear world transaction aborted'));
      });
    } catch {
      // Ignore
    }
  }
}
