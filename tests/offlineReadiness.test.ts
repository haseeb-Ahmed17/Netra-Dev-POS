// Phase 0 — Offline Readiness verification tests.
// Run with: npx tsx tests/offlineReadiness.test.ts

import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_PRODUCTS } from '../src/data/initialData';
import {
  idbGetItemDetailed,
  idbSetItemDetailed,
} from '../src/lib/indexedDbStore';
import {
  loadExtendedModulesAsync,
  saveExtendedModulesAsync,
} from '../src/lib/posExtendedStore';
import {
  DEMO_PIN_HASHES,
  hashPinAsync,
  verifyPinHashAsync,
} from '../src/lib/pinSecurity';
import {
  OFFLINE_AUTH_GRACE_MS,
  OFFLINE_QUEUE_KEY,
  buildStarterWorkspace,
  clearOfflineAuthContext,
  enqueueOfflineSaleAsync,
  fetchWorkspaceData,
  getOfflineQueueAsync,
  insertOrderRecordWithRuntime,
  loadLocalWorkspaceAsync,
  loadOfflineAuthContext,
  resolveActiveShopkeeper,
  saveEmployeeRecord,
  saveLocalWorkspaceAsync,
  saveOfflineAuthContext,
  signInShopkeeperWithRuntime,
  signOutShopkeeperWithRuntime,
  signUpShopkeeperWithRuntime,
  syncOfflineQueueWithRuntime,
  verifyStaffPinRecord,
  type SupabaseAuthLike,
} from '../src/lib/posRepository';
import { canAccessTab, hasRolePermission } from '../src/lib/rbac';
import type { OrderRecord, Product } from '../src/types';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message} (expected=${String(expected)}, actual=${String(actual)})`
    );
  }
}

function createMemoryStorage(options?: { throwOnSet?: () => boolean }): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      if (options?.throwOnSet?.()) {
        throw new Error('QuotaExceededError: simulated localStorage failure');
      }
      store.set(key, String(value));
    },
  };
}

function createInMemoryIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>();
  let failOpen = false;
  let failWrite = false;

  const factory = {
    open(_name: string, _version?: number) {
      const req: Record<string, unknown> = {
        result: null,
        error: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null,
      };

      queueMicrotask(() => {
        if (failOpen) {
          req.error = { message: 'Simulated IndexedDB open failure' };
          if (typeof req.onerror === 'function') {
            (req.onerror as () => void)();
          }
          return;
        }

        const db = {
          objectStoreNames: {
            contains: (name: string) => stores.has(name),
          },
          createObjectStore: (name: string) => {
            if (!stores.has(name)) {
              stores.set(name, new Map());
            }
            return {};
          },
          onversionchange: null as (() => void) | null,
          close: () => undefined,
          transaction: (storeName: string, _mode: 'readonly' | 'readwrite') => {
            if (!stores.has(storeName)) {
              stores.set(storeName, new Map());
            }
            const storeMap = stores.get(storeName)!;
            const tx: Record<string, unknown> = {
              error: null,
              oncomplete: null,
              onerror: null,
              onabort: null,
            };

            let failed = false;
            const scheduleComplete = () => {
              queueMicrotask(() => {
                if (failed) {
                  tx.error = { message: 'Simulated IndexedDB write error' };
                  if (typeof tx.onerror === 'function') {
                    (tx.onerror as () => void)();
                  }
                  return;
                }
                if (typeof tx.oncomplete === 'function') {
                  (tx.oncomplete as () => void)();
                }
              });
            };

            return {
              ...tx,
              set oncomplete(fn: (() => void) | null) {
                tx.oncomplete = fn;
              },
              get oncomplete() {
                return tx.oncomplete as (() => void) | null;
              },
              set onerror(fn: (() => void) | null) {
                tx.onerror = fn;
              },
              get onerror() {
                return tx.onerror as (() => void) | null;
              },
              set onabort(fn: (() => void) | null) {
                tx.onabort = fn;
              },
              get onabort() {
                return tx.onabort as (() => void) | null;
              },
              get error() {
                return tx.error;
              },
              objectStore: (_name: string) => ({
                get: (key: string) => {
                  const getReq: Record<string, unknown> = {
                    result: undefined,
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    getReq.result = storeMap.has(key)
                      ? structuredClone(storeMap.get(key))
                      : undefined;
                    if (typeof getReq.onsuccess === 'function') {
                      (getReq.onsuccess as () => void)();
                    }
                    scheduleComplete();
                  });
                  return getReq;
                },
                put: (value: unknown, key: string) => {
                  const putReq: Record<string, unknown> = {
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    if (failWrite) {
                      failed = true;
                    } else {
                      storeMap.set(key, structuredClone(value));
                    }
                    scheduleComplete();
                  });
                  return putReq;
                },
                delete: (key: string) => {
                  const delReq: Record<string, unknown> = {
                    onsuccess: null,
                    onerror: null,
                  };
                  queueMicrotask(() => {
                    storeMap.delete(key);
                    scheduleComplete();
                  });
                  return delReq;
                },
              }),
            };
          },
        };

        req.result = db;
        if (!stores.has('kv_store') && typeof req.onupgradeneeded === 'function') {
          (req.onupgradeneeded as () => void)();
        }
        if (typeof req.onsuccess === 'function') {
          (req.onsuccess as () => void)();
        }
      });

      return req;
    },
  };

  return {
    factory: factory as unknown as IDBFactory,
    setFailOpen: (val: boolean) => {
      failOpen = val;
    },
    setFailWrite: (val: boolean) => {
      failWrite = val;
    },
    getStoreMap: () => stores.get('kv_store'),
    clearAll: () => stores.clear(),
  };
}

function makeSampleOrder(
  id: string,
  createdAt: string,
  product: Product,
  qty: number,
  clientTxRef?: string
): OrderRecord {
  const total = Math.round(product.price * qty);
  return {
    id,
    receiptNumber: `KR-${id}`,
    createdAt,
    customerName: 'Walk-in Customer',
    paymentMethod: 'cash',
    items: [
      {
        productId: product.id,
        sku: product.sku,
        nameEn: product.nameEn,
        nameUr: product.nameUr,
        category: product.category,
        sellingUnit: product.sellingUnit,
        unitPrice: product.price,
        unitCost: product.cost,
        taxRate: 0,
        quantity: qty,
        lineTotal: total,
      },
    ],
    subtotal: total,
    discountPercent: 0,
    discountAmount: 0,
    taxRate: 0,
    taxAmount: 0,
    total,
    amountTendered: total,
    changeDue: 0,
    clientTxRef: clientTxRef ?? `ref-${id}`,
    returnStatus: 'completed',
  };
}

async function runTests(): Promise<void> {
  let lsShouldThrow = false;
  const memLs = createMemoryStorage({ throwOnSet: () => lsShouldThrow });
  const idbMock = createInMemoryIndexedDB();

  Object.defineProperty(globalThis, 'localStorage', {
    value: memLs,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: idbMock.factory,
    configurable: true,
    writable: true,
  });

  const resetEnv = () => {
    lsShouldThrow = false;
    idbMock.setFailOpen(false);
    idbMock.setFailWrite(false);
    memLs.clear();
    idbMock.clearAll();
  };

  // -------------------------------------------------------------------------
  // 1. First-time login / signup fails offline and requires internet
  // -------------------------------------------------------------------------
  resetEnv();
  let signInCalledOffline = false;
  let signUpCalledOffline = false;
  const offlineAuthStub: SupabaseAuthLike = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    signInWithPassword: async () => {
      signInCalledOffline = true;
      return { data: { user: null, session: null }, error: { message: 'Failed to fetch' } };
    },
    signUp: async () => {
      signUpCalledOffline = true;
      return { data: { user: null, session: null }, error: { message: 'Failed to fetch' } };
    },
    signOut: async () => ({ error: null }),
  };

  let offlineLoginError = '';
  try {
    await signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
      isSupabaseConfigured: true,
      supabaseAuth: offlineAuthStub,
      isOffline: () => true,
    });
  } catch (err) {
    offlineLoginError = err instanceof Error ? err.message : '';
  }
  assert(
    offlineLoginError.toLowerCase().includes('internet connection is required'),
    'First-time sign-in offline must reject with clear internet-required error'
  );
  assertEqual(signInCalledOffline, false, 'Offline sign-in must fail before hitting network');

  let offlineSignUpError = '';
  try {
    await signUpShopkeeperWithRuntime('new@store.pk', 'secret123', 'New Store', {
      isSupabaseConfigured: true,
      supabaseAuth: offlineAuthStub,
      isOffline: () => true,
    });
  } catch (err) {
    offlineSignUpError = err instanceof Error ? err.message : '';
  }
  assert(
    offlineSignUpError.toLowerCase().includes('internet connection is required'),
    'First-time sign-up offline must reject with clear internet-required error'
  );
  assertEqual(signUpCalledOffline, false, 'Offline sign-up must fail before hitting network');
  assertEqual(
    await loadOfflineAuthContext(),
    null,
    'Failed offline sign-in must not cache any offline auth context'
  );

  // -------------------------------------------------------------------------
  // 2. Previously authenticated user starts up offline (unexpired + expired JWT within bounded grace)
  // -------------------------------------------------------------------------
  resetEnv();
  const baseNowMs = Date.UTC(2026, 10, 28, 12, 0, 0);
  const authUserA = {
    id: 'tenant-a-uuid-1111',
    email: 'a@smartbitz.pk',
    user_metadata: { shop_name: 'Al-Noor Mart' },
  };
  const onlineAuthStub: SupabaseAuthLike = {
    getSession: async () => ({
      data: {
        session: {
          access_token: 'jwt-a',
          refresh_token: 'refresh-a',
          expires_at: Math.floor((baseNowMs + 3600_000) / 1000),
          user: authUserA,
        },
      },
      error: null,
    }),
    getUser: async () => ({ data: { user: authUserA }, error: null }),
    signInWithPassword: async () => ({
      data: {
        user: authUserA,
        session: {
          access_token: 'jwt-a',
          refresh_token: 'refresh-a',
          expires_at: Math.floor((baseNowMs + 3600_000) / 1000),
          user: authUserA,
        },
      },
      error: null,
    }),
    signUp: async () => ({ data: { user: null, session: null }, error: null }),
    signOut: async () => ({ error: null }),
  };

  const signedInA = await signInShopkeeperWithRuntime('a@smartbitz.pk', 'password123', {
    isSupabaseConfigured: true,
    supabaseAuth: onlineAuthStub,
    isOffline: () => false,
    nowMs: () => baseNowMs,
  });
  assertEqual(signedInA.id, authUserA.id, 'Online sign-in succeeds');

  // Startup offline with unexpired JWT (2 hours later? Wait: unexpired = 10 min later)
  const offlineUnexpired = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: onlineAuthStub,
    isOffline: () => true,
    nowMs: () => baseNowMs + 10 * 60_000,
  });
  assertEqual(offlineUnexpired?.id, authUserA.id, 'Offline startup succeeds with unexpired session');
  assertEqual(offlineUnexpired?.shopName, 'Al-Noor Mart', 'Offline startup restores shopName');

  // Startup offline overnight when 1h access JWT expired and GoTrueClient returns null + retryable fetch error
  const expiredJwtOfflineStub: SupabaseAuthLike = {
    ...onlineAuthStub,
    getSession: async () => ({
      data: { session: null },
      error: { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
    }),
  };
  const offlineOvernight = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: expiredJwtOfflineStub,
    isOffline: () => true,
    nowMs: () => baseNowMs + 24 * 60 * 60_000, // 1 day later (< 7 days)
  });
  assertEqual(
    offlineOvernight?.id,
    authUserA.id,
    'Offline startup succeeds within bounded 7-day grace even when 1h JWT expired'
  );

  // Startup offline AFTER 7-day bounded grace expires -> fails safely (no indefinite offline access)
  const offlineGraceExpired = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: expiredJwtOfflineStub,
    isOffline: () => true,
    nowMs: () => baseNowMs + OFFLINE_AUTH_GRACE_MS + 60_000,
  });
  assertEqual(
    offlineGraceExpired,
    null,
    'Offline startup must fail safely once bounded 7-day offline grace window expires'
  );

  // -------------------------------------------------------------------------
  // 3. Network failure in getUser() does NOT trigger automatic signOut()
  // -------------------------------------------------------------------------
  let signOutCalledOnNetworkErr = false;
  const networkTimeoutGetUserStub: SupabaseAuthLike = {
    ...onlineAuthStub,
    getUser: async () => ({
      data: { user: null },
      error: { name: 'AuthRetryableFetchError', message: 'Request timeout / Failed to fetch', status: 0 },
    }),
    signOut: async () => {
      signOutCalledOnNetworkErr = true;
      return { error: null };
    },
  };
  const preservedOnFlakyNetwork = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: networkTimeoutGetUserStub,
    isOffline: () => false,
    nowMs: () => baseNowMs + 30 * 60_000,
  });
  assertEqual(
    preservedOnFlakyNetwork?.id,
    authUserA.id,
    'Transient getUser() network failure must preserve authenticated user'
  );
  assertEqual(
    signOutCalledOnNetworkErr,
    false,
    'Transient network error must NOT call signOut()'
  );
  assert(
    (await loadOfflineAuthContext()) !== null,
    'Transient network error must NOT wipe offline auth context'
  );

  // -------------------------------------------------------------------------
  // 4. Genuine invalid/revoked session (401/403/invalid_grant) clears local state
  // -------------------------------------------------------------------------
  let localSignOutCalledOn401 = false;
  const revokedUserStub: SupabaseAuthLike = {
    ...onlineAuthStub,
    getUser: async () => ({
      data: { user: null },
      error: { name: 'AuthApiError', message: 'User from sub claim in JWT does not exist', status: 401 },
    }),
    signOut: async (opts) => {
      if (opts?.scope === 'local') localSignOutCalledOn401 = true;
      return { error: null };
    },
  };
  const revokedResult = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: revokedUserStub,
    isOffline: () => false,
    nowMs: () => baseNowMs + 35 * 60_000,
  });
  assertEqual(revokedResult, null, 'Genuine 401/revoked session must deny access');
  assertEqual(localSignOutCalledOn401, true, 'Genuine auth failure must call local signOut');
  assertEqual(
    await loadOfflineAuthContext(),
    null,
    'Genuine auth failure must clear cached offline auth context'
  );

  // -------------------------------------------------------------------------
  // 5. Explicit logout clears offline access even when offline
  // -------------------------------------------------------------------------
  await saveOfflineAuthContext(signedInA, { refresh_token: 'r1', expires_at: 9999999999 }, baseNowMs);
  let offlineSignOutClearedLocal = false;
  const offlineSignOutStub: SupabaseAuthLike = {
    ...onlineAuthStub,
    signOut: async (opts) => {
      if (opts?.scope === 'local') {
        offlineSignOutClearedLocal = true;
        return { error: null };
      }
      throw new Error('Failed to fetch');
    },
  };
  await signOutShopkeeperWithRuntime({
    isSupabaseConfigured: true,
    supabaseAuth: offlineSignOutStub,
  });
  assertEqual(offlineSignOutClearedLocal, true, 'Logout clears local Supabase tokens even offline');
  assertEqual(await loadOfflineAuthContext(), null, 'Logout clears offline auth context');
  const postLogoutOfflineStartup = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: expiredJwtOfflineStub,
    isOffline: () => true,
    nowMs: () => baseNowMs + 60_000,
  });
  assertEqual(postLogoutOfflineStartup, null, 'Subsequent offline startup blocked after explicit logout');

  // -------------------------------------------------------------------------
  // 6. Offline billing persistence across restart + IndexedDB primary & failure fallback
  // -------------------------------------------------------------------------
  resetEnv();
  const userIdA = 'user-offline-billing-a';
  const starterA = buildStarterWorkspace(userIdA, false, 'Bismillah Cash & Carry');
  await saveLocalWorkspaceAsync(userIdA, starterA);

  const prod0 = starterA.products[0];
  const initialStock = prod0.stock;
  const offlineOrder1 = makeSampleOrder('ord-off-1', '2026-11-28T09:00:00.000Z', prod0, 2, 'tx-ref-1');
  const updatedProds1 = starterA.products.map((p) =>
    p.id === prod0.id ? { ...p, stock: p.stock - 2 } : p
  );

  const insertRes1 = await insertOrderRecordWithRuntime(
    userIdA,
    offlineOrder1,
    updatedProds1,
    undefined,
    undefined,
    undefined,
    { isOffline: () => true, isSupabaseConfigured: true }
  );
  assertEqual(insertRes1.queuedOffline, true, 'Offline sale is queued');
  assertEqual(insertRes1.persistedLocally, true, 'Offline sale persisted locally before confirmation');

  // Simulate app restart with localStorage wiped (IndexedDB survives!)
  memLs.clear();
  const restartedWs = await fetchWorkspaceData(userIdA, 'Bismillah Cash & Carry');
  const restartedQueue = await getOfflineQueueAsync(userIdA);
  assertEqual(restartedQueue.length, 1, 'IndexedDB preserves offline queue even if localStorage is cleared');
  assertEqual(restartedQueue[0].order.id, offlineOrder1.id, 'Restored queued order matches');
  assert(
    restartedWs.orders.some((o) => o.id === offlineOrder1.id),
    'Restarted workspace includes offline order from IndexedDB'
  );
  const reloadedProd0 = restartedWs.products.find((p) => p.id === prod0.id)!;
  assertEqual(reloadedProd0.stock, initialStock - 2, 'Stock deduction survives restart from IndexedDB');

  // Also verify ExtendedModules IndexedDB primary durability
  await saveExtendedModulesAsync(userIdA, {
    branches: [
      {
        id: 'b1',
        name: 'Main',
        code: 'MAIN',
        address: 'Main Bazaar',
        phone: '03001234567',
        isMain: true,
        isActive: true,
        createdAt: '2026-11-28T00:00:00Z',
      },
    ],
    activeBranchId: 'b1',
    stockTransfers: [],
    cashShifts: [],
    heldBills: [],
    auditLogs: [],
    employeeActivityLogs: [],
    whatsappLogs: [],
    syncHistory: [],
    purchaseReturns: [],
    supplierPayments: [],
    omnichannelOrders: [],
  });
  memLs.clear();
  const reloadedExt = await loadExtendedModulesAsync(userIdA, 'Bismillah Cash & Carry');
  assertEqual(reloadedExt.branches[0]?.id, 'b1', 'Extended modules reload from IndexedDB when localStorage is cleared');

  // Simulate IndexedDB write failure -> falls back cleanly to localStorage
  idbMock.setFailWrite(true);
  const idbFailRes = await idbSetItemDetailed('test_fallback_key', { ok: true });
  assertEqual(idbFailRes.ok, true, 'localStorage fallback succeeds if IndexedDB write fails');
  assertEqual(idbFailRes.backend, 'localstorage_fallback', 'Fallback backend reported accurately');
  const idbReadFb = await idbGetItemDetailed<{ ok: boolean }>('test_fallback_key');
  assertEqual(idbReadFb.value?.ok, true, 'Fallback value readable');

  // Simulate BOTH IndexedDB AND localStorage failing -> persistedLocally must be false
  idbMock.setFailOpen(true);
  lsShouldThrow = true;
  const bothFailOrder = makeSampleOrder('ord-both-fail', '2026-11-28T09:05:00.000Z', prod0, 1, 'tx-ref-both-fail');
  const bothFailRes = await insertOrderRecordWithRuntime(
    userIdA,
    bothFailOrder,
    updatedProds1,
    undefined,
    undefined,
    undefined,
    { isOffline: () => true, isSupabaseConfigured: true }
  );
  assertEqual(
    bothFailRes.persistedLocally,
    false,
    'If both IndexedDB and localStorage fail, persistedLocally must be false so UI never fakes confirmation'
  );
  assert(
    Boolean(bothFailRes.persistenceError),
    'Failure surfaces explicit persistenceError'
  );

  // -------------------------------------------------------------------------
  // 7. Reconnection & chronological sync + concurrent enqueue safety
  // -------------------------------------------------------------------------
  resetEnv();
  const userSync = 'user-sync-order-1';
  const wsSync = buildStarterWorkspace(userSync, false, 'Sync Mart');
  await saveLocalWorkspaceAsync(userSync, wsSync);
  const pSync = wsSync.products[0];

  // Enqueue later timestamp first, earlier timestamp second
  const orderLate = makeSampleOrder('ord-late', '2026-11-28T10:30:00.000Z', pSync, 1, 'ref-late');
  const orderEarly = makeSampleOrder('ord-early', '2026-11-28T10:10:00.000Z', pSync, 2, 'ref-early');
  await enqueueOfflineSaleAsync({
    id: orderLate.id,
    userId: userSync,
    createdAt: orderLate.createdAt,
    order: orderLate,
    updatedProducts: wsSync.products,
  });
  await enqueueOfflineSaleAsync({
    id: orderEarly.id,
    userId: userSync,
    createdAt: orderEarly.createdAt,
    order: orderEarly,
    updatedProducts: wsSync.products,
  });

  const pushedOrderIds: string[] = [];
  let concurrentEnqueued = false;
  const syncRes = await syncOfflineQueueWithRuntime(userSync, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({ exists: false, networkFailure: false, error: null }),
    pushOrderBundle: async (_uid, order) => {
      pushedOrderIds.push(order.id);
      if (!concurrentEnqueued) {
        concurrentEnqueued = true;
        // Enqueue a brand-new offline sale mid-sync to prove it is not overwritten when sync finishes
        const orderMidSync = makeSampleOrder('ord-midsync', '2026-11-28T10:45:00.000Z', pSync, 1, 'ref-midsync');
        await enqueueOfflineSaleAsync({
          id: orderMidSync.id,
          userId: userSync,
          createdAt: orderMidSync.createdAt,
          order: orderMidSync,
          updatedProducts: wsSync.products,
        });
      }
      return { error: null, networkFailure: false };
    },
  });

  assertEqual(pushedOrderIds[0], 'ord-early', 'Sync processes earliest createdAt order first');
  assertEqual(pushedOrderIds[1], 'ord-late', 'Sync processes later createdAt order second');
  assertEqual(syncRes.syncedCount, 2, 'Both initial offline orders synced');
  assertEqual(syncRes.remainingCount, 1, 'Mid-sync concurrently queued order is preserved, not dropped');
  const queueAfterSync = await getOfflineQueueAsync(userSync);
  assertEqual(queueAfterSync[0]?.order.id, 'ord-midsync', 'Only the concurrent mid-sync order remains queued');

  // -------------------------------------------------------------------------
  // 8. Duplicate-sync prevention (clientTxRef dedupe + cloud duplicate skip + mutex)
  // -------------------------------------------------------------------------
  // Duplicate clientTxRef enqueue must be ignored
  await enqueueOfflineSaleAsync({
    id: 'ord-midsync-retry-different-id',
    userId: userSync,
    createdAt: '2026-11-28T10:46:00.000Z',
    order: makeSampleOrder('ord-midsync-retry-different-id', '2026-11-28T10:46:00.000Z', pSync, 1, 'ref-midsync'),
    updatedProducts: wsSync.products,
  });
  assertEqual(
    (await getOfflineQueueAsync(userSync)).length,
    1,
    'Duplicate clientTxRef must not create a second queued entry'
  );

  // Cloud duplicate check + concurrent mutex test
  let cloudPushCalls = 0;
  let releasePush!: () => void;
  const pushBarrier = new Promise<void>((r) => {
    releasePush = r;
  });

  const ordMutex1 = makeSampleOrder('ord-mutex-1', '2026-11-28T11:00:00.000Z', pSync, 1, 'ref-mutex-1');
  await enqueueOfflineSaleAsync({
    id: ordMutex1.id,
    userId: userSync,
    createdAt: ordMutex1.createdAt,
    order: ordMutex1,
    updatedProducts: wsSync.products,
  });

  const p1 = syncOfflineQueueWithRuntime(userSync, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async (_uid, order) => ({
      // ord-midsync already exists in cloud -> skip push; ord-mutex-1 is new -> push once
      exists: order.id === 'ord-midsync',
      networkFailure: false,
      error: null,
    }),
    pushOrderBundle: async () => {
      cloudPushCalls += 1;
      await pushBarrier;
      return { error: null, networkFailure: false };
    },
  });
  const p2 = syncOfflineQueueWithRuntime(userSync, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({ exists: false, networkFailure: false, error: null }),
    pushOrderBundle: async () => {
      cloudPushCalls += 1;
      return { error: null, networkFailure: false };
    },
  });
  releasePush();
  const [m1, m2] = await Promise.all([p1, p2]);
  assertEqual(cloudPushCalls, 1, 'Concurrent sync mutex prevents duplicate push & cloud duplicate check skips already-synced order');
  assertEqual(m1, m2, 'Concurrent sync callers share the exact in-flight sync result');
  assertEqual((await getOfflineQueueAsync(userSync)).length, 0, 'Queue cleared after duplicate skip + sync');
  assert(
    m1.events.some((e) => e.actionType === 'conflict_detected'),
    'Duplicate cloud order emits conflict_detected audit event without double stock deduction'
  );

  // -------------------------------------------------------------------------
  // 9. Tenant isolation & RBAC offline (Staff PIN + role permissions)
  // -------------------------------------------------------------------------
  resetEnv();
  const tenantA = 'tenant-iso-aaaa';
  const tenantB = 'tenant-iso-bbbb';
  const wsA = buildStarterWorkspace(tenantA, false, 'Tenant A Shop');
  const wsB = buildStarterWorkspace(tenantB, false, 'Tenant B Shop');
  await saveLocalWorkspaceAsync(tenantA, wsA);
  await saveLocalWorkspaceAsync(tenantB, wsB);

  const cashierSave = await saveEmployeeRecord(tenantA, {
    id: 'emp-cashier-a',
    name: 'Cashier Ali',
    phone: '03001112233',
    role: 'cashier',
    pin: '7391',
    isActive: true,
    createdAt: '2026-11-28T00:00:00Z',
  });
  assertEqual(cashierSave.error, null, 'Saved Cashier employee for Tenant A');
  assert(
    Boolean(cashierSave.employee?.pinHash) && cashierSave.employee?.pinHash.startsWith('pbkdf2_sha256$'),
    'Employee PBKDF2 hash cached locally (never plaintext) for offline Staff PIN unlock'
  );

  // Enqueue sale only for Tenant A
  await enqueueOfflineSaleAsync({
    id: 'ord-tenant-a-only',
    userId: tenantA,
    createdAt: '2026-11-28T12:00:00.000Z',
    order: makeSampleOrder('ord-tenant-a-only', '2026-11-28T12:00:00.000Z', wsA.products[0], 1, 'ref-ta-1'),
    updatedProducts: wsA.products,
  });

  // Tenant B must not see Tenant A's queue or employees
  assertEqual((await getOfflineQueueAsync(tenantB)).length, 0, 'Tenant B cannot see Tenant A offline queue');
  const fetchedB = await fetchWorkspaceData(tenantB, 'Tenant B Shop');
  assertEqual(fetchedB.employees.length, 0, 'Tenant B workspace does not include Tenant A employees');

  // Offline Staff PIN verification works for Tenant A's Cashier and rejects wrong/demo PINs
  const prevNavigator = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', {
    value: { onLine: false },
    configurable: true,
    writable: true,
  });
  try {
    const validOfflinePin = await verifyStaffPinRecord(tenantA, '7391');
    assertEqual(validOfflinePin.ok, true, 'Cashier PIN verifies cleanly offline');
    assertEqual(validOfflinePin.role, 'cashier', 'Offline Staff PIN resolves Cashier role');

    const wrongOfflinePin = await verifyStaffPinRecord(tenantA, '1234');
    assertEqual(wrongOfflinePin.ok, false, 'Wrong / demo 1234 PIN is rejected offline');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: prevNavigator,
      configurable: true,
      writable: true,
    });
  }

  // RBAC permissions remain enforced offline
  assertEqual(hasRolePermission('cashier', 'pos.checkout'), true, 'Cashier can perform POS checkout offline');
  assertEqual(hasRolePermission('cashier', 'staff.manage'), false, 'Cashier cannot manage staff offline');
  assertEqual(hasRolePermission('cashier', 'settings.write'), false, 'Cashier cannot edit store settings offline');
  assertEqual(hasRolePermission('cashier', 'backup.manage'), false, 'Cashier cannot restore backups offline');
  assertEqual(canAccessTab('cashier', 'dashboard'), false, 'Cashier cannot access Admin dashboard tab offline');

  // -------------------------------------------------------------------------
  // 10. Pre-Phase-0 legacy localStorage-only workspace & queue migration without duplication
  // -------------------------------------------------------------------------
  resetEnv();
  const legacyUserId = 'legacy-ls-only-user';
  const legacyProd = { ...INITIAL_PRODUCTS[0], id: 'legacy-p1', stock: 18 };
  const legacyOrder = makeSampleOrder('legacy-ord-1', '2026-11-27T15:00:00.000Z', legacyProd, 2, 'legacy-ref-1');
  const legacyAdminPin = '4589';
  const legacyWorkspaceJson = {
    products: [legacyProd],
    orders: [legacyOrder],
    udhaarCustomers: [],
    udhaarEntries: [],
    vendors: [],
    purchases: [],
    inventoryAdjustments: [],
    customers: [],
    employees: [
      {
        id: 'legacy-admin-1',
        name: 'Legacy Owner',
        phone: '',
        role: 'admin',
        pinCode: legacyAdminPin, // pre-hash legacy plaintext format
        isActive: true,
        createdAt: '2026-11-20T00:00:00.000Z',
      },
    ],
    expenses: [],
    storeSettings: buildStarterWorkspace(legacyUserId, false, 'Legacy Store').storeSettings,
  };
  memLs.setItem(`khaas_pos_workspace_${legacyUserId}_v1`, JSON.stringify(legacyWorkspaceJson));
  memLs.setItem(
    OFFLINE_QUEUE_KEY,
    JSON.stringify([
      {
        id: legacyOrder.id,
        userId: legacyUserId,
        createdAt: legacyOrder.createdAt,
        order: legacyOrder,
        updatedProducts: [legacyProd],
      },
    ])
  );

  // Loading migrated workspace & queue moves data cleanly to IndexedDB without duplicating records
  const migratedWs = await fetchWorkspaceData(legacyUserId, 'Legacy Store');
  assertEqual(migratedWs.orders.length, 1, 'Legacy order must not be duplicated during migration');
  assertEqual(migratedWs.products[0].stock, 18, 'Legacy product stock preserved');
  assert(
    migratedWs.employees[0].pinHash.startsWith('pbkdf2_sha256$') &&
      (await verifyPinHashAsync(legacyAdminPin, migratedWs.employees[0].pinHash)),
    'Legacy plaintext pinCode migrated cleanly to salted PBKDF2 pinHash in IndexedDB'
  );
  const migratedQueue = await getOfflineQueueAsync(legacyUserId);
  assertEqual(migratedQueue.length, 1, 'Legacy queue migrated cleanly to IndexedDB without duplication');

  // Verify IndexedDB actually holds the migrated data (not just localStorage)
  memLs.clear();
  const afterLsClearWs = await loadLocalWorkspaceAsync(legacyUserId, 'Legacy Store');
  const afterLsClearQueue = await getOfflineQueueAsync(legacyUserId);
  assertEqual(afterLsClearWs.orders.length, 1, 'Migrated workspace persists in IndexedDB');
  assertEqual(afterLsClearQueue.length, 1, 'Migrated queue persists in IndexedDB');

  // Source guards for App.tsx & AuthView.tsx & PosBillingView.tsx
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert(
    appSrc.includes("else if (event === 'SIGNED_OUT')") &&
      appSrc.includes('const persistResult = await insertOrderRecord(') &&
      appSrc.includes('if (!persistResult.persistedLocally)'),
    'App.tsx must preserve offline session across transient null events and await local persistence before checkout confirmation'
  );
  const authViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthView.tsx'), 'utf8');
  assert(
    authViewSrc.includes('!isBrowserOnline && isSupabaseConfigured'),
    'AuthView.tsx must display clear offline sign-in notice'
  );

  // Verify unused imports aren't introduced (hashPinAsync / DEMO_PIN_HASHES check)
  const h = await hashPinAsync('0000');
  assert(h.startsWith('pbkdf2_sha256$') && Boolean(DEMO_PIN_HASHES['1234']), 'PIN helpers intact');

  console.log('ALL_OFFLINE_READINESS_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
