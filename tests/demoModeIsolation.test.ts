import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEMO_APP_PIN_STATE_KEY,
  DEMO_APP_PIN_UNLOCKED_KEY,
  DEMO_EXTENDED_KEY,
  DEMO_OFFLINE_QUEUE_KEY,
  DEMO_PRODUCTS_CACHE_KEY,
  DEMO_SESSION_KEY,
  DEMO_STAFF_SESSION_KEY,
  DEMO_STORAGE_PREFIX,
  DEMO_SUBSCRIPTIONS_KEY,
  DEMO_USER_ID,
  DEMO_WORKSPACE_KEY,
  hasPersistedDemoSession,
  isCloudAllowed,
  isDemoModeActive,
  isDemoStorageKey,
} from '../src/lib/demoMode.ts';
import {
  getExtendedModulesStorageKey,
  resetDemoExtendedModules,
} from '../src/lib/posExtendedStore.ts';
import {
  adminUpdateSubscription,
  adminUpdateSubscriptionMeta,
  askAiAssistant,
  checkIsSuperAdmin,
  deleteProductRecord,
  enqueueOfflineSaleAsync,
  ensureOwnerStaffRlsSession,
  ensureUserSubscription,
  enterDemoSession,
  exitDemoSession,
  fetchAiAssistantStatus,
  fetchAllSubscriptions,
  fetchWorkspaceData,
  getOfflineQueueAsync,
  insertOrderRecordWithRuntime,
  OFFLINE_AUTH_CONTEXT_KEY,
  OFFLINE_QUEUE_KEY,
  requestPasswordReset,
  resetUserDemoWorkspace,
  revokeStaffSessionOnServer,
  syncOfflineQueueWithRuntime,
  updateOrderReturnRecordWithRuntime,
  upsertProductRecord,
} from '../src/lib/posRepository.ts';
import {
  disableAppPin,
  fetchAccountSecuritySettings,
  getAppPinStateStorageKey,
  getAppPinUnlockedSessionKey,
  setOrChangeAppPin,
} from '../src/lib/securityClient.ts';
import type { OrderRecord, Product, SubscriptionRecord } from '../src/types.ts';

class MemoryStorage implements Storage {
  private store = new Map<string, string>();
  get length(): number {
    return this.store.size;
  }
  clear(): void {
    this.store.clear();
  }
  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) as string) : null;
  }
  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries(this.store.entries());
  }
}

function makeSampleProduct(id: string): Product {
  return {
    id,
    sku: `SKU-${id}`,
    barcode: '8961000000001',
    nameEn: 'Demo Tea Pack',
    nameUr: 'ڈیمو چائے',
    category: 'beverages',
    price: 450,
    cost: 300,
    stock: 20,
    minStock: 5,
    taxRate: 0,
    sellingUnit: 'piece',
    image: '',
  };
}

function makeSampleOrder(id: string): OrderRecord {
  return {
    id,
    receiptNumber: `DM-${id}`,
    createdAt: new Date().toISOString(),
    customerName: 'Demo Walk-in',
    customerPhone: '0300-1112233',
    paymentMethod: 'cash',
    items: [
      {
        productId: 'demo-prod-1',
        sku: 'SKU-demo-prod-1',
        nameEn: 'Demo Tea Pack',
        nameUr: 'ڈیمو چائے',
        category: 'beverages',
        unitPrice: 450,
        unitCost: 300,
        taxRate: 0,
        quantity: 2,
        lineTotal: 900,
      },
    ],
    subtotal: 900,
    discountPercent: 0,
    discountAmount: 0,
    taxRate: 0,
    taxAmount: 0,
    total: 900,
    amountTendered: 1000,
    changeDue: 100,
    returnStatus: 'completed',
    refundedAmount: 0,
  };
}

test('Phase 3D: all Demo Mode storage keys stay inside smartbitz_demo_* namespace', () => {
  const demoKeys = [
    DEMO_SESSION_KEY,
    DEMO_WORKSPACE_KEY,
    DEMO_EXTENDED_KEY,
    DEMO_PRODUCTS_CACHE_KEY,
    DEMO_OFFLINE_QUEUE_KEY,
    DEMO_SUBSCRIPTIONS_KEY,
    DEMO_STAFF_SESSION_KEY,
    DEMO_APP_PIN_STATE_KEY,
    DEMO_APP_PIN_UNLOCKED_KEY,
  ];
  for (const key of demoKeys) {
    assert.ok(key.startsWith(DEMO_STORAGE_PREFIX), `Expected ${key} to start with ${DEMO_STORAGE_PREFIX}`);
    assert.equal(isDemoStorageKey(key), true);
  }

  assert.equal(getExtendedModulesStorageKey(DEMO_USER_ID), DEMO_EXTENDED_KEY);
  assert.equal(getExtendedModulesStorageKey('real-owner-1'), 'khaas_pos_extended_real-owner-1_v1');

  assert.equal(getAppPinStateStorageKey(DEMO_USER_ID), DEMO_APP_PIN_STATE_KEY);
  assert.equal(getAppPinUnlockedSessionKey(DEMO_USER_ID), DEMO_APP_PIN_UNLOCKED_KEY);
  assert.equal(getAppPinStateStorageKey('real-owner-1'), 'smartbitz_app_pin_state_real-owner-1_v1');
  assert.equal(getAppPinUnlockedSessionKey('real-owner-1'), 'smartbitz_app_pin_unlocked_real-owner-1_v1');
});

test('Phase 3D: Demo Mode blocks all cloud/fetch/API mutations and never alters real tenant storage', async () => {
  const prevLocalStorage = globalThis.localStorage;
  const prevSessionStorage = globalThis.sessionStorage;
  const prevFetch = globalThis.fetch;

  const ls = new MemoryStorage();
  const ss = new MemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true });
  Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true });

  let fetchCalls = 0;
  Object.defineProperty(globalThis, 'fetch', {
    value: async () => {
      fetchCalls += 1;
      throw new Error('Demo Mode must NEVER invoke fetch!');
    },
    configurable: true,
  });

  // Seed real tenant data that must remain byte-for-byte untouched
  const realUserId = 'real-owner-99';
  const realSessionPayload = JSON.stringify({
    id: realUserId,
    email: 'owner@realshop.pk',
    shopName: 'Real Shop',
  });
  const realAuthContextPayload = JSON.stringify({
    user: { id: realUserId, email: 'owner@realshop.pk', shopName: 'Real Shop' },
    authenticatedOnlineAt: '2026-12-20T00:00:00.000Z',
    offlineGraceUntilMs: Date.now() + 86_400_000,
    lastSessionExpiresAtMs: Date.now() + 3_600_000,
    hasRefreshToken: true,
  });
  const realWorkspaceKey = `khaas_pos_workspace_${realUserId}_v1`;
  const realWorkspacePayload = JSON.stringify({ products: [{ id: 'real-prod-1' }], orders: [] });
  const realQueuePayload = JSON.stringify([
    {
      id: 'real-q-1',
      userId: realUserId,
      createdAt: '2026-12-20T00:00:00.000Z',
      order: makeSampleOrder('real-ord-1'),
      updatedProducts: [],
    },
  ]);
  const realSubsKey = 'khaas_pos_subscriptions_v1';
  const realSubsPayload = JSON.stringify([
    {
      userId: realUserId,
      email: 'owner@realshop.pk',
      shopName: 'Real Shop',
      planName: 'Pro',
      expiresAt: '2027-12-31T00:00:00.000Z',
      isBlocked: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
  ]);

  ls.setItem('khaas_pos_local_session_v1', realSessionPayload);
  ls.setItem(OFFLINE_AUTH_CONTEXT_KEY, realAuthContextPayload);
  ls.setItem(realWorkspaceKey, realWorkspacePayload);
  ls.setItem(OFFLINE_QUEUE_KEY, realQueuePayload);
  ls.setItem(realSubsKey, realSubsPayload);

  try {
    // Cloud is allowed for real tenant before entering Demo Mode
    assert.equal(isCloudAllowed(true, true, realUserId), true);
    assert.equal(isCloudAllowed(true, true, DEMO_USER_ID), false);

    // Enter isolated Demo Mode
    const demoUser = enterDemoSession('Sandbox Mart');
    assert.equal(demoUser.id, DEMO_USER_ID);
    assert.equal(isDemoModeActive(), true);
    assert.equal(hasPersistedDemoSession(), true);
    assert.equal(isCloudAllowed(true, true, realUserId), false);
    assert.equal(isCloudAllowed(true, true, DEMO_USER_ID), false);

    // Workspace load & mutations must stay strictly inside smartbitz_demo_*
    const ws = await fetchWorkspaceData(DEMO_USER_ID, 'Sandbox Mart');
    assert.ok(ws.products.length > 0);
    assert.equal(ls.getItem(DEMO_WORKSPACE_KEY) !== null, true);

    const demoProd = makeSampleProduct('demo-prod-1');
    await upsertProductRecord(DEMO_USER_ID, demoProd);
    await deleteProductRecord(DEMO_USER_ID, 'demo-prod-1');

    // Order insert & return must NOT push to Supabase or enqueue into real netra_offline_queue
    let pushCalled = false;
    let upsertRowCalled = false;
    let deltaCalled = false;
    const demoOrder = makeSampleOrder('demo-ord-1');
    const orderRes = await insertOrderRecordWithRuntime(
      DEMO_USER_ID,
      demoOrder,
      [demoProd],
      undefined,
      undefined,
      undefined,
      {
        isSupabaseConfigured: true,
        isOffline: () => true,
        pushOrderBundle: async () => {
          pushCalled = true;
          return { error: null, networkFailure: false };
        },
      }
    );
    assert.equal(orderRes.syncError, null);
    assert.equal(orderRes.queuedOffline, false);
    assert.equal(pushCalled, false);

    const retErr = await updateOrderReturnRecordWithRuntime(
      DEMO_USER_ID,
      { ...demoOrder, returnStatus: 'refunded', refundedAmount: 900 },
      [demoProd],
      [{ productId: demoProd.id, delta: 2 }],
      {
        isSupabaseConfigured: true,
        upsertOrderRow: async () => {
          upsertRowCalled = true;
          return { error: null };
        },
        applyStockDeltas: async () => {
          deltaCalled = true;
          return null;
        },
      }
    );
    assert.equal(retErr, null);
    assert.equal(upsertRowCalled, false);
    assert.equal(deltaCalled, false);

    // Demo queue enqueue/sync must never touch real netra_offline_queue
    await enqueueOfflineSaleAsync({
      id: 'demo-q-1',
      userId: DEMO_USER_ID,
      createdAt: new Date().toISOString(),
      order: demoOrder,
      updatedProducts: [],
    });
    const demoQueue = await getOfflineQueueAsync(DEMO_USER_ID);
    assert.equal(demoQueue.length, 0);

    const syncRes = await syncOfflineQueueWithRuntime(DEMO_USER_ID, {
      isSupabaseConfigured: true,
      isOffline: () => false,
      pushOrderBundle: async () => {
        pushCalled = true;
        return { error: null, networkFailure: false };
      },
    });
    assert.equal(syncRes.syncedCount, 0);
    assert.equal(pushCalled, false);

    // Super Admin, subscriptions, AI, password reset, security APIs all blocked
    assert.equal(await checkIsSuperAdmin(DEMO_USER_ID), false);
    assert.equal(await checkIsSuperAdmin(realUserId), false);

    const subRes = await ensureUserSubscription(DEMO_USER_ID, 'demo@khaasretail.pk', 'Sandbox Mart');
    assert.equal(subRes.subscription.userId, DEMO_USER_ID);
    assert.equal(subRes.subscription.status, 'active');
    assert.equal(subRes.syncError, null);

    const allSubs = await fetchAllSubscriptions();
    assert.equal(allSubs.subscriptions.length, 0);
    assert.ok(allSubs.error?.includes('Demo Mode'));

    const fakeSub: SubscriptionRecord = {
      userId: realUserId,
      email: 'owner@realshop.pk',
      shopName: 'Real Shop',
      status: 'active',
      planName: 'Pro',
      expiresAt: '2027-12-31T00:00:00.000Z',
      isBlocked: false,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: new Date().toISOString(),
    };
    const upd1 = await adminUpdateSubscription(realUserId, 'block', fakeSub);
    assert.ok(upd1.error?.includes('Demo Mode'));
    const upd2 = await adminUpdateSubscriptionMeta(realUserId, { planName: 'Free' }, fakeSub);
    assert.ok(upd2.error?.includes('Demo Mode'));

    const aiStatus = await fetchAiAssistantStatus();
    assert.equal(aiStatus?.available, false);
    const aiResp = await askAiAssistant({ message: 'Today sales?', language: 'en' });
    assert.equal(aiResp.ok, false);
    if (!aiResp.ok) {
      assert.equal(aiResp.code, 'DEMO_MODE_BLOCKED');
    }

    assert.equal(await ensureOwnerStaffRlsSession(), true);
    await revokeStaffSessionOnServer('fake-staff-token');
    const pwRes = await requestPasswordReset('owner@realshop.pk');
    assert.equal(pwRes.ok, false);

    const secSettings = await fetchAccountSecuritySettings(DEMO_USER_ID);
    assert.equal(secSettings.ok, false);
    await assert.rejects(() => setOrChangeAppPin({ userId: DEMO_USER_ID, newPin: '1234' }));
    await assert.rejects(() => disableAppPin({ userId: DEMO_USER_ID, currentPin: '1234' }));

    // Demo reset stays strictly inside smartbitz_demo_*
    const resetWs = await resetUserDemoWorkspace(DEMO_USER_ID, 'Sandbox Mart');
    assert.ok(resetWs.products.length > 0);
    const resetExt = await resetDemoExtendedModules('Sandbox Mart');
    assert.ok(resetExt.branches.length > 0);
    assert.equal(ls.getItem(DEMO_EXTENDED_KEY) !== null, true);

    // Zero network requests made during the entire Demo Mode session
    assert.equal(fetchCalls, 0);

    // Real tenant keys remain byte-for-byte untouched
    assert.equal(ls.getItem('khaas_pos_local_session_v1'), realSessionPayload);
    assert.equal(ls.getItem(OFFLINE_AUTH_CONTEXT_KEY), realAuthContextPayload);
    assert.equal(ls.getItem(realWorkspaceKey), realWorkspacePayload);
    assert.equal(ls.getItem(OFFLINE_QUEUE_KEY), realQueuePayload);
    assert.equal(ls.getItem(realSubsKey), realSubsPayload);

    // Exit Demo Mode clears demo session state WITHOUT disturbing real auth session
    exitDemoSession();
    assert.equal(isDemoModeActive(), false);
    assert.equal(hasPersistedDemoSession(), false);
    assert.equal(ls.getItem('khaas_pos_local_session_v1'), realSessionPayload);
    assert.equal(ls.getItem(OFFLINE_AUTH_CONTEXT_KEY), realAuthContextPayload);
    assert.equal(ls.getItem(realWorkspaceKey), realWorkspacePayload);
    assert.equal(ls.getItem(OFFLINE_QUEUE_KEY), realQueuePayload);
    assert.equal(ls.getItem(realSubsKey), realSubsPayload);
  } finally {
    exitDemoSession();
    Object.defineProperty(globalThis, 'localStorage', { value: prevLocalStorage, configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: prevSessionStorage, configurable: true });
    Object.defineProperty(globalThis, 'fetch', { value: prevFetch, configurable: true });
  }
});
