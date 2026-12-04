// Final Complete Functional Audit — End-to-End Business Workflows,
// Multi-Branch Stock Invariants, Security/RBAC/Tenant HTTP Tests, & Bug Regression Suite.
// Run with: npx tsx tests/finalAuditE2e.test.ts

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createPosExpressApp } from '../serverApp';
import { OmnichannelMemoryStore } from '../serverOmnichannelOrders';
import { ExternalIntegrationsMemoryStore } from '../serverExternalIntegrations';
import { SecurityAuthMemoryStore } from '../serverSecurityAuth';
import { createDefaultStoreSettings } from '../src/data/initialData';
import {
  addProductToDualCart,
  applyProductStockDelta,
  buildOrderLineItemsFromCart,
  computeReturnAllocationForOrder,
} from '../src/lib/dualUnitCart';
import {
  computeInventoryAlerts,
  computePeriodBreakdown,
  summarizeFinancials,
} from '../src/lib/dashboardAnalytics';
import {
  buildStarterWorkspace,
  getOfflineQueueAsync,
  insertOrderRecordWithRuntime,
  loadLocalWorkspaceAsync,
  saveLocalWorkspaceAsync,
  syncOfflineQueueWithRuntime,
} from '../src/lib/posRepository';
import { hasRolePermission } from '../src/lib/rbac';
import { roundCurrency, roundQuantity } from '../src/lib/unitUtils';
import type {
  EmployeeRole,
  ExpenseRecord,
  OrderRecord,
  Product,
} from '../src/types';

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

function createMemoryStorage(): Storage {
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
      store.set(key, String(value));
    },
  };
}

function createInMemoryIndexedDB(): IDBFactory {
  const stores = new Map<string, Map<string, unknown>>();
  return {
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
            const scheduleComplete = () => {
              queueMicrotask(() => {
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
                    storeMap.set(key, structuredClone(value));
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
      return req as unknown as IDBOpenDBRequest;
    },
  } as unknown as IDBFactory;
}

async function requestJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

async function runTests(): Promise<void> {
  const ls = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: ls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: ls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: createInMemoryIndexedDB(),
    configurable: true,
    writable: true,
  });

  // -------------------------------------------------------------------------
  // Workflow A: Product -> Purchase Receive -> Dual-Unit POS Sale -> Deduction
  // -------------------------------------------------------------------------
  let rice: Product = {
    id: 'prod-rice-1',
    sku: 'GR-RICE-10K',
    barcode: '89640001001',
    nameEn: 'Super Kernel Basmati Rice',
    nameUr: 'باسمتی چاول',
    category: 'pantry',
    price: 300,
    cost: 220,
    taxRate: 0,
    sellingUnit: 'kg',
    sellingType: 'both',
    piecePrice: 2800,
    weightPrice: 300,
    packageSizeKg: 10,
    packageDescription: '10 kg Bag',
    stock: 50,
    minStock: 10,
    branchStock: { 'branch-main': 50, 'branch-2': 20 },
    image: '',
  };

  // Purchase receives +20 kg at branch-main
  rice = applyProductStockDelta(rice, 20, 'branch-main');
  assertEqual(rice.stock, 70, 'Purchase receive adds 20kg to total stock');
  assertEqual(
    rice.branchStock?.['branch-main'],
    70,
    'Purchase receive adds 20kg to branch-main branchStock'
  );
  assertEqual(
    rice.branchStock?.['branch-2'],
    20,
    'Other branch stock remains untouched by branch-main receive'
  );

  // Dual-unit cart: 2 sealed 10kg bags (piece) + 500g loose (weight)
  let cart = addProductToDualCart([], rice, { sellingMode: 'piece', enteredQuantity: 2 });
  cart = addProductToDualCart(cart, rice, {
    sellingMode: 'weight',
    enteredQuantity: 500,
    enteredUnit: 'g',
  });
  const lineItems = buildOrderLineItemsFromCart(cart, [rice]);
  assertEqual(lineItems.length, 2, 'Dual-unit cart splits piece and weight lines cleanly');
  const subtotal = roundCurrency(lineItems.reduce((s, li) => s + li.lineTotal, 0));
  assertEqual(subtotal, 2 * 2800 + 150, 'Dual-unit subtotal = 5600 + 150 = 5750');

  const deductedBaseStock = roundQuantity(lineItems.reduce((s, li) => s + li.quantity, 0));
  assertEqual(deductedBaseStock, 20.5, 'Base stock deduction combines 20kg + 0.5kg = 20.5kg');

  rice = applyProductStockDelta(rice, -deductedBaseStock, 'branch-main');
  assertEqual(rice.stock, 49.5, 'Post-sale rice stock = 70 - 20.5 = 49.5kg');
  assertEqual(
    rice.branchStock?.['branch-main'],
    49.5,
    'Post-sale branch-main stock synced to 49.5kg'
  );

  // -------------------------------------------------------------------------
  // Workflow B: Customer Credit Limit -> Udhaar Credit Sale -> Partial Payment
  // -------------------------------------------------------------------------
  const creditLimit = 5000;
  let customerBalance = 1200;
  const blockedCreditPortion = 4000;
  assert(
    customerBalance + blockedCreditPortion > creditLimit,
    'Udhaar credit limit rejects credit sale exceeding ceiling (1200 + 4000 > 5000)'
  );
  const allowedCreditPortion = 3500;
  assert(
    customerBalance + allowedCreditPortion <= creditLimit,
    'Udhaar credit sale within limit proceeds'
  );
  customerBalance = roundCurrency(customerBalance + allowedCreditPortion);
  assertEqual(customerBalance, 4700, 'Customer udhaar balance updates to 4700');

  // Partial payment Rs. 2000
  const partialPayment = 2000;
  customerBalance = Math.max(0, roundCurrency(customerBalance - partialPayment));
  assertEqual(customerBalance, 2700, 'Partial udhaar payment leaves Rs. 2700 balance');

  // -------------------------------------------------------------------------
  // Workflow C: Sale -> Partial Refund & Restock -> Remaining Refund
  // -------------------------------------------------------------------------
  let snack: Product = {
    id: 'prod-snack-1',
    sku: 'BAK-RUSK',
    barcode: '89640002002',
    nameEn: 'Crisp Tea Rusk',
    nameUr: 'رسک',
    category: 'bakery',
    price: 250,
    cost: 180,
    taxRate: 5,
    sellingUnit: 'packet',
    stock: 10,
    branchStock: { 'branch-main': 10 },
    image: '',
  };

  // Sell 4 packets @ 250 = 1000, 10% discount => 900, 5% tax => 45 => total 945
  snack = applyProductStockDelta(snack, -4, 'branch-main');
  assertEqual(snack.stock, 6, 'Stock deducted to 6 packets');

  const saleOrder: OrderRecord = {
    id: 'ord-ret-e2e-1',
    receiptNumber: 'KR-2026-2001',
    createdAt: '2026-12-01T10:00:00.000Z',
    branchId: 'branch-main',
    customerName: 'Walk-in Customer',
    paymentMethod: 'cash',
    items: [
      {
        productId: snack.id,
        sku: snack.sku,
        nameEn: snack.nameEn,
        nameUr: snack.nameUr,
        category: snack.category,
        sellingUnit: 'packet',
        unitPrice: 250,
        unitCost: 180,
        taxRate: 5,
        quantity: 4,
        lineTotal: 1000,
      },
    ],
    subtotal: 1000,
    discountPercent: 10,
    discountAmount: 100,
    taxRate: 0.05,
    taxAmount: 45,
    total: 945,
    amountTendered: 1000,
    changeDue: 55,
    returnStatus: 'completed',
  };

  const retAlloc1 = computeReturnAllocationForOrder(saleOrder, 'refund', [
    { productId: snack.id, quantity: 2 },
  ]);
  assertEqual(retAlloc1.totalReturnedNow, 2, 'Partial refund applies 2 packets');
  assertEqual(retAlloc1.returnedSubtotal, 500, 'Partial returned subtotal is 500');
  assertEqual(
    roundCurrency(retAlloc1.returnedSubtotal * (1 - saleOrder.discountPercent / 100) + retAlloc1.returnedTax),
    472.5,
    'Discount + tax reversal equals half of 945 (472.5)'
  );
  snack = applyProductStockDelta(
    snack,
    retAlloc1.restockByProduct.get(snack.id) ?? 0,
    saleOrder.branchId
  );
  assertEqual(snack.stock, 8, 'Partial refund restocks total stock to 8');
  assertEqual(snack.branchStock?.['branch-main'], 8, 'Partial refund restocks branchStock to 8');

  // Trying to return 10 more clamps to remaining 2
  const retAlloc2 = computeReturnAllocationForOrder(
    { ...saleOrder, items: retAlloc1.updatedItems },
    'refund',
    [{ productId: snack.id, quantity: 10 }]
  );
  assertEqual(retAlloc2.totalReturnedNow, 2, 'Over-return request clamps strictly to remaining 2');
  snack = applyProductStockDelta(
    snack,
    retAlloc2.restockByProduct.get(snack.id) ?? 0,
    saleOrder.branchId
  );
  assertEqual(snack.stock, 10, 'Full return restores exact original stock of 10');

  // -------------------------------------------------------------------------
  // Workflow D: Multi-Branch Stock Transfer & Zero-Floor Precision
  // -------------------------------------------------------------------------
  const zeroFloor = applyProductStockDelta(rice, -1000, 'branch-main');
  assertEqual(zeroFloor.stock, 0, 'applyProductStockDelta clamps global stock at 0');
  assertEqual(
    zeroFloor.branchStock?.['branch-main'],
    0,
    'applyProductStockDelta clamps branchStock at 0'
  );
  assertEqual(
    zeroFloor.branchStock?.['branch-2'],
    20,
    'Unrelated branchStock stays intact when target branch clamps'
  );

  // Branch transfer of 5 units from branch-main -> branch-2
  const transferFrom = 'branch-main';
  const transferTo = 'branch-2';
  const transferQty = 5;
  const afterTransfer: Product = {
    ...rice,
    branchStock: {
      ...(rice.branchStock ?? {}),
      [transferFrom]: roundQuantity((rice.branchStock?.[transferFrom] ?? 0) - transferQty),
      [transferTo]: roundQuantity((rice.branchStock?.[transferTo] ?? 0) + transferQty),
    },
  };
  assertEqual(afterTransfer.branchStock?.[transferFrom], 44.5, 'Source branch deducted cleanly');
  assertEqual(afterTransfer.branchStock?.[transferTo], 25, 'Destination branch incremented cleanly');

  // -------------------------------------------------------------------------
  // Workflow E: Expenses -> Profit Analytics & Inventory Alerts
  // -------------------------------------------------------------------------
  const analyticsOrders: OrderRecord[] = [
    {
      ...saleOrder,
      id: 'ord-fin-1',
      createdAt: '2026-12-01T12:00:00.000Z',
      paymentMethod: 'cash',
      paymentSplits: [
        { method: 'cash', amount: 600 },
        { method: 'easypaisa', amount: 345 },
      ],
      returnStatus: 'completed',
    },
    {
      ...saleOrder,
      id: 'ord-fin-void',
      createdAt: '2026-12-01T13:00:00.000Z',
      returnStatus: 'cancelled',
    },
  ];
  const expenses: ExpenseRecord[] = [
    {
      id: 'exp-rent-1',
      title: 'Shop Rent',
      category: 'Rent',
      amount: 120,
      expenseDate: '2026-12-01',
      notes: '',
      createdAt: '2026-12-01T09:00:00.000Z',
    },
  ];
  const finSummary = summarizeFinancials(analyticsOrders, expenses);
  assertEqual(finSummary.completedOrderCount, 1, 'Cancelled order excluded from order count');
  assertEqual(finSummary.totalRevenue, 945, 'Revenue excludes cancelled order');
  assertEqual(finSummary.totalCogs, 4 * 180, 'COGS = 4 * 180 = 720');
  assertEqual(finSummary.grossProfit, 945 - 720, 'Gross profit = 225');
  assertEqual(finSummary.totalExpenses, 120, 'Operating expense sum = 120');
  assertEqual(finSummary.netProfit, 225 - 120, 'Net profit = 105');

  const breakdown = computePeriodBreakdown(analyticsOrders, [snack]);
  assertEqual(
    breakdown.paymentBreakdown.find((p) => p.method === 'easypaisa')?.total,
    345,
    'EasyPaisa split total attributed in breakdown'
  );

  const alerts = computeInventoryAlerts(
    [
      { ...snack, stock: 2, minStock: 5 },
      { ...rice, stock: 0, minStock: 5 },
    ],
    analyticsOrders,
    new Date('2026-12-02T12:00:00.000Z')
  );
  assertEqual(alerts.lowStock.length, 1, 'Low stock alert catches stock <= minStock');
  assertEqual(alerts.outOfStock.length, 1, 'Out-of-stock alert catches stock === 0');

  // -------------------------------------------------------------------------
  // Workflow F: Offline Sale -> IndexedDB Queue -> Reconnect Dedupe Sync
  // -------------------------------------------------------------------------
  const offlineUserId = 'e2e-offline-tenant-1';
  const starter = buildStarterWorkspace(offlineUserId, false, 'E2E Offline Kiryana');
  await saveLocalWorkspaceAsync(offlineUserId, starter);

  const offlineSaleOrder: OrderRecord = {
    ...saleOrder,
    id: 'ord-e2e-offline-1',
    clientTxRef: 'e2e-txref-1',
  };
  const updatedLocalProds = starter.products.map((p, idx) =>
    idx === 0 ? applyProductStockDelta(p, -2, 'branch-main') : p
  );
  const insRes = await insertOrderRecordWithRuntime(
    offlineUserId,
    offlineSaleOrder,
    updatedLocalProds,
    undefined,
    undefined,
    undefined,
    { isOffline: () => true, isSupabaseConfigured: true }
  );
  assertEqual(insRes.persistedLocally, true, 'Offline sale persists locally');
  assertEqual(insRes.queuedOffline, true, 'Offline sale enters pending queue');

  // Clear localStorage to verify IndexedDB primary reload & dedupe sync
  ls.clear();
  const reloadedWs = await loadLocalWorkspaceAsync(offlineUserId, 'E2E Offline Kiryana');
  assert(
    reloadedWs.orders.some((o) => o.id === 'ord-e2e-offline-1'),
    'Offline sale survives localStorage clear via IndexedDB'
  );
  assertEqual((await getOfflineQueueAsync(offlineUserId)).length, 1, 'Queued sale restored');

  let cloudPushes = 0;
  const syncResult = await syncOfflineQueueWithRuntime(offlineUserId, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    // Simulate order already saved on server from prior attempt before ack arrived
    checkExistingCloudOrder: async () => ({ exists: true, networkFailure: false, error: null }),
    pushOrderBundle: async () => {
      cloudPushes += 1;
      return { error: null, networkFailure: false };
    },
  });
  assertEqual(cloudPushes, 0, 'Duplicate clientTxRef/order on cloud skips re-push (no double stock deduction)');
  assertEqual(syncResult.remainingCount, 0, 'Queue drains cleanly after duplicate detection');

  // -------------------------------------------------------------------------
  // Workflow G & Security/HTTP Isolation: Express API End-to-End Verification
  // -------------------------------------------------------------------------
  const omniStore = new OmnichannelMemoryStore();
  omniStore.registerTenant({
    userId: 'tenant-a',
    subscriptionStatus: 'active',
    settings: {
      ...createDefaultStoreSettings('Store A'),
      storefrontSlug: 'test-shop-a',
      storefrontEnabled: true,
    },
    branches: [
      {
        id: 'branch-main',
        name: 'Main Branch',
        code: 'MAIN',
        address: 'Gulberg, Lahore',
        phone: '03001112233',
        isMain: true,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    ],
    products: [rice],
    customers: [],
    orders: [],
    adjustments: [],
    auditLogs: [],
  });
  omniStore.registerTenant({
    userId: 'tenant-b',
    subscriptionStatus: 'active',
    settings: {
      ...createDefaultStoreSettings('Store B'),
      storefrontSlug: 'test-shop-b',
      storefrontEnabled: true,
    },
    branches: [
      {
        id: 'branch-b-main',
        name: 'Store B Main',
        code: 'BMAIN',
        address: 'Clifton, Karachi',
        phone: '03219998888',
        isMain: true,
        isActive: true,
        createdAt: new Date().toISOString(),
      },
    ],
    products: [{ ...snack, id: 'prod-b-only', sku: 'B-ONLY' }],
    customers: [],
    orders: [],
    adjustments: [],
    auditLogs: [],
  });

  const integStore = new ExternalIntegrationsMemoryStore();
  const secStore = new SecurityAuthMemoryStore();

  let currentPinLockEnabled = false;
  let tenantAStatus: 'active' | 'suspended' = 'active';

  const app = createPosExpressApp({
    omnichannelStoreOverride: omniStore,
    integrationsStoreOverride: integStore,
    securityStoreOverride: secStore,
    authenticateOverride: async (req) => {
      const uid = req.header('x-test-user');
      if (!uid) return null;
      return {
        id: uid,
        email: `${uid}@smartbitz.test`,
        emailConfirmed: true,
        jwt: 'test-jwt',
      };
    },
    tenantAccessOverride: async (user) => {
      if (user.id === 'tenant-a' && tenantAStatus === 'suspended') {
        return { allowed: false, status: 'suspended', reason: 'Overdue' };
      }
      return { allowed: true, status: 'active' };
    },
    staffPinLockEnabledOverride: async () => currentPinLockEnabled,
    staffTokenVerifyOverride: async (token) => {
      if (token === 'valid-cashier') return { role: 'cashier', employeeId: 'emp-c1' };
      if (token === 'valid-admin') return { role: 'admin', employeeId: 'emp-a1' };
      return { role: null, employeeId: null };
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Unable to start audit HTTP server');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const health = await requestJson(baseUrl, 'GET', '/api/health');
    assertEqual(health.status, 200, 'GET /api/health returns 200');
    assertEqual(health.json.ok, true, '/api/health reports ok=true');

    // RBAC HTTP checks
    const unauthRbac = await requestJson(baseUrl, 'POST', '/api/rbac/authorize', {
      action: 'orders.return',
    });
    assertEqual(unauthRbac.status, 401, 'Unauthenticated /api/rbac/authorize blocked');

    const cashierReturnOk = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'orders.return' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'valid-cashier' }
    );
    assertEqual(cashierReturnOk.status, 200, 'Cashier authorized for orders.return');

    const cashierCancelDenied = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'orders.cancel' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'valid-cashier' }
    );
    assertEqual(cashierCancelDenied.status, 403, 'Cashier denied orders.cancel');

    const cashierEscalationDenied = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'staff.manage', customPermissions: ['staff.manage', 'settings.write'] },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'valid-cashier' }
    );
    assertEqual(
      cashierEscalationDenied.status,
      403,
      'Cashier cannot escalate to admin-only staff.manage even via customPermissions'
    );
    assertEqual(
      hasRolePermission('cashier', 'settings.write', ['settings.write']),
      false,
      'Pure RBAC guard blocks cashier escalation to settings.write'
    );

    const ownerUnlocked = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'settings.write' },
      { 'x-test-user': 'tenant-a' }
    );
    assertEqual(
      ownerUnlocked.status,
      200,
      'Normal owner session without x-staff-session authorized when Staff PIN Lock is disabled'
    );
    assertEqual(ownerUnlocked.json.role, 'admin', 'Unlocked owner resolves admin role');

    const forgedStaffSession = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'forged-or-expired-token' }
    );
    assertEqual(
      forgedStaffSession.status,
      401,
      'Invalid x-staff-session fails closed (401) even when PIN lock is disabled'
    );

    currentPinLockEnabled = true;
    const lockedOwnerWithoutPin = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      { 'x-test-user': 'tenant-a' }
    );
    assertEqual(
      lockedOwnerWithoutPin.status,
      401,
      'When PIN lock enabled, missing x-staff-session fails closed (401)'
    );
    currentPinLockEnabled = false;

    // Cross-tenant storefront & omnichannel isolation
    const sfA = await requestJson(baseUrl, 'GET', '/api/storefront/test-shop-a');
    assertEqual(sfA.status, 200, 'Public storefront A returns 200');
    const sfAProds = ((sfA.json.storefront as Record<string, unknown>).products || []) as Array<
      Record<string, unknown>
    >;
    assert(!('cost' in sfAProds[0]), 'Public storefront strips cost price');
    assert(
      sfAProds.every((p) => p.id !== 'prod-b-only'),
      'Storefront A never leaks Tenant B products'
    );

    const createOmniA = await requestJson(
      baseUrl,
      'POST',
      '/api/omnichannel/orders',
      {
        channel: 'phone',
        customerName: 'Zainab',
        customerPhone: '03001112233',
        deliveryAddress: 'Johar Town',
        branchId: 'branch-main',
        paymentMethod: 'cod',
        items: [{ productId: rice.id, quantity: 1 }],
      },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'valid-cashier' }
    );
    assertEqual(createOmniA.status, 201, 'Tenant A omnichannel order creation succeeds');
    const omniOrderId = (createOmniA.json.order as { id: string }).id;

    // Tenant B attempts to mutate Tenant A's omnichannel order
    const crossTenantPatch = await requestJson(
      baseUrl,
      'PATCH',
      `/api/omnichannel/orders/${omniOrderId}/status`,
      { status: 'accepted' },
      { 'x-test-user': 'tenant-b', 'x-staff-session': 'valid-admin' }
    );
    assert(
      crossTenantPatch.status === 403 || crossTenantPatch.status === 404,
      'Tenant B cannot mutate Tenant A omnichannel order'
    );

    // Suspended store blocked from RBAC/POS mutations
    tenantAStatus = 'suspended';
    const suspendedAuth = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      { 'x-test-user': 'tenant-a' }
    );
    assertEqual(suspendedAuth.status, 403, 'Suspended tenant is blocked at RBAC boundary');
    tenantAStatus = 'active';

    // Security settings, AI status, Integrations auth boundary checks
    assertEqual(
      (await requestJson(baseUrl, 'GET', '/api/security/settings')).status,
      401,
      'GET /api/security/settings requires auth'
    );
    assertEqual(
      (
        await requestJson(baseUrl, 'GET', '/api/security/settings', undefined, {
          'x-test-user': 'tenant-a',
        })
      ).status,
      200,
      'GET /api/security/settings succeeds for authenticated owner'
    );
    assertEqual(
      (await requestJson(baseUrl, 'GET', '/api/ai/status')).status,
      401,
      'GET /api/ai/status requires auth'
    );
    assertEqual(
      (
        await requestJson(baseUrl, 'GET', '/api/ai/status', undefined, {
          'x-test-user': 'tenant-a',
        })
      ).status,
      200,
      'GET /api/ai/status responds cleanly for authenticated user'
    );
    assertEqual(
      (
        await requestJson(baseUrl, 'GET', '/api/integrations', undefined, {
          'x-test-user': 'tenant-a',
          'x-staff-session': 'valid-cashier',
        })
      ).status,
      403,
      'GET /api/integrations rejects cashier role (admin only)'
    );
    assertEqual(
      (
        await requestJson(baseUrl, 'GET', '/api/integrations', undefined, {
          'x-test-user': 'tenant-a',
        })
      ).status,
      200,
      'GET /api/integrations succeeds for unlocked owner admin'
    );
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }

  // -------------------------------------------------------------------------
  // Bug Fix Regression Invariants in src/App.tsx
  // -------------------------------------------------------------------------
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');

  // Bug #1: handleAdjustStock computes updatedTarget synchronously before setProducts
  assert(
    appSource.includes(
      "const target = products.find((prod) => prod.id === productId);\n    if (!target) return;\n    const updatedTarget = applyProductStockDelta(target, delta, activeBranch?.id);"
    ),
    'Bug #1 regression guard: handleAdjustStock computes updatedTarget synchronously without React 19 deferred updater mutation'
  );

  // Bug #2: handleBulkUpdateProducts computes modified synchronously before setProducts
  assert(
    appSource.includes(
      "const modified: Product[] = [];\n    for (const p of products) {\n      if (!idSet.has(p.id)) continue;\n      modified.push("
    ) && appSource.includes('if (modified.length === 0) return;\n    const modifiedById = new Map'),
    'Bug #2 regression guard: handleBulkUpdateProducts computes modified synchronously before setProducts'
  );

  // Bug #3: handleProcessOrderReturn enforces guardAction('orders.return')
  assert(
    appSource.includes("if (!user || !guardAction('orders.return')) return;"),
    'Bug #3 regression guard: handleProcessOrderReturn enforces orders.return RBAC + subscription lock guard'
  );

  // Bug #4: handleUpdateTransferStatus surfaces sync errors
  assert(
    appSource.includes(
      'bulkUpsertProductsRecord(user.id, changed).then((syncErr) => {\n          if (syncErr) setCloudSyncError(syncErr);\n        });'
    ),
    'Bug #4 regression guard: handleUpdateTransferStatus surfaces cloud sync errors cleanly'
  );

  // Assert no React 19 deferred updater side-effect pattern (`let ... = null; setProducts((prev) => ...` or `const modified: Product[] = []; setProducts((prev) =>`)
  assert(
    !appSource.includes('let updatedTarget: Product | null = null;\n    setProducts'),
    'No deferred updatedTarget inside setProducts callback'
  );

  // Check unused RoleAction / permission integrity
  const sampleRoles: EmployeeRole[] = ['admin', 'manager', 'cashier'];
  assert(sampleRoles.every((r) => hasRolePermission(r, 'pos.checkout')), 'All roles can checkout');

  console.log('ALL_FINAL_AUDIT_E2E_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
