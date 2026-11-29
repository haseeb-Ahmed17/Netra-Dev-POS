// IndexedDB persistence layer for reliable offline POS operation.
// Gracefully falls back to localStorage when IndexedDB is unavailable or fails.

const DB_NAME = 'khaas_pos_offline_db';
const DB_VERSION = 1;
const STORE_KV = 'kv_store';

export interface IdbWriteResult {
  ok: boolean;
  backend: 'indexeddb' | 'localstorage_fallback' | 'none';
  error?: string;
}

export interface IdbReadResult<T> {
  value: T | null;
  ok: boolean;
  fromFallback: boolean;
}

function hasIndexedDb(): boolean {
  return typeof globalThis !== 'undefined' && typeof globalThis.indexedDB !== 'undefined';
}

function fallbackStorageKey(key: string): string {
  return `idb_fallback_${key}`;
}

function readFallbackItem<T>(key: string): T | null {
  try {
    const raw = globalThis.localStorage?.getItem(fallbackStorageKey(key));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeFallbackItem<T>(key: string, value: T): { ok: boolean; error?: string } {
  try {
    if (!globalThis.localStorage) {
      return { ok: false, error: 'localStorage unavailable' };
    }
    globalThis.localStorage.setItem(fallbackStorageKey(key), JSON.stringify(value));
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to write fallback storage',
    };
  }
}

function removeFallbackItem(key: string): void {
  try {
    globalThis.localStorage?.removeItem(fallbackStorageKey(key));
  } catch {
    // ignore
  }
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (db: IDBDatabase | null) => {
      if (settled) return;
      settled = true;
      resolve(db);
    };
    try {
      const req = globalThis.indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_KV)) {
          db.createObjectStore(STORE_KV);
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // ignore
          }
        };
        finish(db);
      };
      req.onerror = () => finish(null);
      req.onblocked = () => finish(null);
    } catch {
      finish(null);
    }
  });
}

export async function idbGetItemDetailed<T>(key: string): Promise<IdbReadResult<T>> {
  const db = await openDatabase();
  if (!db) {
    const fallbackVal = readFallbackItem<T>(key);
    return { value: fallbackVal, ok: fallbackVal !== null, fromFallback: true };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: IdbReadResult<T>) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    try {
      const tx = db.transaction(STORE_KV, 'readonly');
      const store = tx.objectStore(STORE_KV);
      const req = store.get(key);
      let reqResult: T | null = null;
      let reqSucceeded = false;

      req.onsuccess = () => {
        reqSucceeded = true;
        reqResult = (req.result as T | undefined) ?? null;
      };
      req.onerror = () => {
        finish({
          value: readFallbackItem<T>(key),
          ok: false,
          fromFallback: true,
        });
      };
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        if (reqSucceeded && reqResult !== null && reqResult !== undefined) {
          finish({ value: reqResult, ok: true, fromFallback: false });
          return;
        }
        const fallbackVal = readFallbackItem<T>(key);
        if (fallbackVal !== null) {
          finish({ value: fallbackVal, ok: true, fromFallback: true });
          return;
        }
        finish({ value: null, ok: reqSucceeded, fromFallback: false });
      };
      tx.onabort = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish({
          value: readFallbackItem<T>(key),
          ok: false,
          fromFallback: true,
        });
      };
      tx.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish({
          value: readFallbackItem<T>(key),
          ok: false,
          fromFallback: true,
        });
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      finish({
        value: readFallbackItem<T>(key),
        ok: false,
        fromFallback: true,
      });
    }
  });
}

export async function idbGetItem<T>(key: string): Promise<T | null> {
  const res = await idbGetItemDetailed<T>(key);
  return res.value;
}

export async function idbSetItemDetailed<T>(
  key: string,
  value: T
): Promise<IdbWriteResult> {
  const db = await openDatabase();
  if (!db) {
    const fb = writeFallbackItem(key, value);
    return fb.ok
      ? { ok: true, backend: 'localstorage_fallback' }
      : { ok: false, backend: 'none', error: fb.error };
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: IdbWriteResult) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      const store = tx.objectStore(STORE_KV);
      store.put(value, key);
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        removeFallbackItem(key);
        finish({ ok: true, backend: 'indexeddb' });
      };
      const handleTxFailure = (txErr?: DOMException | null) => {
        try {
          db.close();
        } catch {
          // ignore
        }
        const fb = writeFallbackItem(key, value);
        if (fb.ok) {
          finish({
            ok: true,
            backend: 'localstorage_fallback',
            error: txErr?.message,
          });
          return;
        }
        finish({
          ok: false,
          backend: 'none',
          error: txErr?.message || fb.error || 'IndexedDB write failed',
        });
      };
      tx.onerror = () => handleTxFailure(tx.error);
      tx.onabort = () => handleTxFailure(tx.error);
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore
      }
      const fb = writeFallbackItem(key, value);
      if (fb.ok) {
        finish({ ok: true, backend: 'localstorage_fallback' });
        return;
      }
      finish({
        ok: false,
        backend: 'none',
        error: err instanceof Error ? err.message : fb.error || 'IndexedDB error',
      });
    }
  });
}

export async function idbSetItem<T>(key: string, value: T): Promise<boolean> {
  const res = await idbSetItemDetailed(key, value);
  return res.ok;
}

export async function idbRemoveItem(key: string): Promise<void> {
  removeFallbackItem(key);
  const db = await openDatabase();
  if (!db) {
    return;
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    try {
      const tx = db.transaction(STORE_KV, 'readwrite');
      tx.objectStore(STORE_KV).delete(key);
      tx.oncomplete = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish();
      };
      tx.onerror = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish();
      };
      tx.onabort = () => {
        try {
          db.close();
        } catch {
          // ignore
        }
        finish();
      };
    } catch {
      try {
        db.close();
      } catch {
        // ignore
      }
      finish();
    }
  });
}

export function isIndexedDbAvailable(): boolean {
  return hasIndexedDb();
}

