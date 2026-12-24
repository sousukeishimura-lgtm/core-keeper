const DEFAULT_STORAGE_ERROR_MESSAGE =
  'ブラウザの保存領域への書き込みに失敗しました（容量不足またはプライベートモード）';

let globalErrorHandler: ((message: string) => void) | null = null;

export function setLocalStorageErrorHandler(
  handler: ((message: string) => void) | null,
): void {
  globalErrorHandler = handler;
}

/**
 * Safely writes a key/value pair to localStorage, notifying the user on QuotaExceeded / SecurityError
 * instead of silently swallowing failures (Unit 14a P5-13).
 */
export function safeLocalStorageSet(
  key: string,
  value: string,
  onError?: (message: string) => void,
): boolean {
  try {
    const storage =
      typeof window !== 'undefined' && window.localStorage
        ? window.localStorage
        : typeof globalThis !== 'undefined'
          ? globalThis.localStorage
          : undefined;
    if (!storage) return false;
    storage.setItem(key, value);
    return true;
  } catch {
    const notify = onError ?? globalErrorHandler;
    notify?.(DEFAULT_STORAGE_ERROR_MESSAGE);
    return false;
  }
}
