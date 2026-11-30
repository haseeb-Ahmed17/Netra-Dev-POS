// Orders Synchronization Regression Tests
// Run with: npx tsx tests/ordersSyncRegression.test.ts

import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_PRODUCTS } from '../src/data/initialData';
import {
  ALLOWED_ORDER_PAYMENT_METHODS,
  buildStarterWorkspace,
  getOfflineQueueAsync,
  insertOrderRecordWithRuntime,
  mapOrderToRow,
  OFFLINE_QUEUE_KEY,
  pushOrderBundleToSupabase,
  saveLocalWorkspaceAsync,
  saveOfflineQueueAsync,
  syncOfflineQueueWithRuntime,
  updateOrderReturnRecordWithRuntime,
  validateOrderInsertFields,
  type SupabaseOrdersClientLike,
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
            if (!stores.has(name)) stores.set(name, new Map());
            return {};
          },
          onversionchange: null,
          close: () => undefined,
          transaction: (storeName: string) => {
            if (!stores.has(storeName)) stores.set(storeName, new Map());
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
              objectStore: () => ({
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
      return req;
    },
  } as unknown as IDBFactory;
}

// Strict PostgreSQL simulator matching public.orders constraints in
// supabase/schema.sql + 20261124_commercial_pos_suite.sql
const ORDERS_NOT_NULL_COLUMNS = [
  'id',
  'user_id',
  'receipt_number',
  'created_at',
  'customer_name',
  'payment_method',
  'items',
  'subtotal',
  'discount_percent',
  'discount_amount',
  'tax_rate',
  'tax_amount',
  'total',
  'amount_tendered',
  'change_due',
  'return_status',
  'refunded_amount',
  'return_note',
  'transaction_id',
  'branch_name',
  'cashier_name',
  'payment_splits',
  'discount_mode',
  'paid_amount',
  'balance_due',
  'cancellation_reason',
  'cancelled_by',
] as const;

const ALLOWED_METHODS_SET = new Set<string>(ALLOWED_ORDER_PAYMENT_METHODS);

function validateSimulatedPostgresOrderRow(
  row: Record<string, unknown>
): string | null {
  for (const col of ORDERS_NOT_NULL_COLUMNS) {
    if (row[col] === null || row[col] === undefined) {
      return `null value in column "${col}" of relation "orders" violates not-null constraint`;
    }
  }
  if (typeof row.id !== 'string' || !row.id.trim()) {
    return 'null value in column "id" of relation "orders" violates not-null constraint';
  }
  if (typeof row.user_id !== 'string' || !row.user_id.trim()) {
    return 'null value in column "user_id" of relation "orders" violates not-null constraint';
  }
  if (typeof row.receipt_number !== 'string' || !row.receipt_number.trim()) {
    return 'null value in column "receipt_number" of relation "orders" violates not-null constraint';
  }
  if (
    typeof row.payment_method !== 'string' ||
    !ALLOWED_METHODS_SET.has(row.payment_method)
  ) {
    return `new row for relation "orders" violates check constraint "orders_payment_method_check"`;
  }
  if (!Array.isArray(row.payment_splits)) {
    return 'invalid input syntax for type jsonb on payment_splits';
  }
  if (!Array.isArray(row.items)) {
    return 'invalid input syntax for type jsonb on items';
  }
  return null;
}

function createStrictSupabaseSimulator() {
  const persistedOrders = new Map<string, Record<string, unknown>>();
  const stockDeltaCalls: Array<Array<{ product_id: string; delta: number }>> = [];
  let failNextNetwork = false;

  const client: SupabaseOrdersClientLike = {
    from: (table: string) => ({
      upsert: async (values) => {
        if (failNextNetwork) {
          failNextNetwork = false;
          throw new Error('Failed to fetch');
        }
        const rows = Array.isArray(values) ? values : [values];
        if (table === 'orders') {
          for (const row of rows) {
            const pgErr = validateSimulatedPostgresOrderRow(row);
            if (pgErr) {
              return { error: { message: pgErr } };
            }
            const id = String(row.id);
            persistedOrders.set(id, structuredClone(row));
          }
        }
        return { error: null };
      },
    }),
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'apply_order_stock_delta' && Array.isArray(args.p_deltas)) {
        stockDeltaCalls.push(
          args.p_deltas as Array<{ product_id: string; delta: number }>
        );
      }
      return { error: null };
    },
  };

  return {
    client,
    persistedOrders,
    stockDeltaCalls,
    setFailNextNetwork: (v: boolean) => {
      failNextNetwork = v;
    },
  };
}

function makeBaseOrder(
  id: string,
  product: Product,
  overrides?: Partial<OrderRecord>
): OrderRecord {
  const total = Math.round(product.price * 2);
  return {
    id,
    receiptNumber: `KR-2026-${id}`,
    createdAt: '2026-11-30T10:00:00.000Z',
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
        quantity: 2,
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
    ...overrides,
  };
}

async function runTests(): Promise<void> {
  const memLs = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: memLs,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: createInMemoryIndexedDB(),
    configurable: true,
    writable: true,
  });

  const prod = INITIAL_PRODUCTS[0];
  const tenantA = '11111111-1111-4111-8111-111111111111';
  const tenantB = '22222222-2222-4222-8222-222222222222';

  // -------------------------------------------------------------------------
  // 1. Single-payment sales across all allowed payment methods normalize cleanly
  // -------------------------------------------------------------------------
  for (const method of ALLOWED_ORDER_PAYMENT_METHODS) {
    const isUdhaar = method === 'udhaar';
    const order = makeBaseOrder(`single-${method}`, prod, {
      paymentMethod: method,
      amountTendered: isUdhaar ? 0 : Math.round(prod.price * 2),
      // Explicitly leave optional extended fields undefined to simulate checkout/legacy
      paymentSplits: undefined,
      cancellationReason: undefined,
      cancelledBy: undefined,
      cancelledAt: undefined,
      branchId: undefined,
      branchName: undefined,
      cashierId: undefined,
      cashierName: undefined,
      shiftId: undefined,
      paidAmount: undefined,
      balanceDue: undefined,
      clientTxRef: undefined,
    });
    const row = mapOrderToRow(order, tenantA, true) as Record<string, unknown>;
    const pgErr = validateSimulatedPostgresOrderRow(row);
    assertEqual(pgErr, null, `Single-payment (${method}) must satisfy Postgres NOT NULL & CHECK`);
    assert(Array.isArray(row.payment_splits) && row.payment_splits.length === 0, 'payment_splits normalized to []');
    assertEqual(row.cancellation_reason, '', 'cancellation_reason normalized to empty string');
    assertEqual(row.cancelled_by, '', 'cancelled_by normalized to empty string');
    assertEqual(row.branch_name, '', 'branch_name normalized to empty string');
    assertEqual(row.cashier_name, '', 'cashier_name normalized to empty string');
    assertEqual(row.discount_mode, 'percent', 'discount_mode defaults to percent');
    if (isUdhaar) {
      assertEqual(row.paid_amount, 0, 'udhaar single-payment with 0 tendered derives paid_amount = 0');
      assertEqual(row.balance_due, order.total, 'udhaar single-payment derives balance_due = total');
    } else {
      assertEqual(row.paid_amount, order.total, `${method} single-payment derives paid_amount = total`);
      assertEqual(row.balance_due, 0, `${method} single-payment derives balance_due = 0`);
    }
    // Legitimate nullable columns remain null when omitted
    assertEqual(row.branch_id, null, 'nullable branch_id remains null');
    assertEqual(row.cashier_id, null, 'nullable cashier_id remains null');
    assertEqual(row.shift_id, null, 'nullable shift_id remains null');
    assertEqual(row.customer_id, null, 'nullable customer_id remains null');
    assertEqual(row.udhaar_customer_id, null, 'nullable udhaar_customer_id remains null');
    assertEqual(row.client_tx_ref, null, 'nullable client_tx_ref remains null');
    assertEqual(row.returned_at, null, 'nullable returned_at remains null');
    assertEqual(row.cancelled_at, null, 'nullable cancelled_at remains null');
  }

  // -------------------------------------------------------------------------
  // 1b. Financial correctness for paid_amount & balance_due across all payment flows
  // -------------------------------------------------------------------------
  // Normal cash sale with change given (tendered > total) & missing optional fields
  const cashWithChange = makeBaseOrder('fin-cash-change', prod, {
    paymentMethod: 'cash',
    total: 2846,
    amountTendered: 3000,
    changeDue: 154,
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const cashChangeRow = mapOrderToRow(cashWithChange, tenantA, true) as Record<string, unknown>;
  assertEqual(cashChangeRow.paid_amount, 2846, 'Cash sale with change records paid_amount = total (not 0 and not over-tendered)');
  assertEqual(cashChangeRow.balance_due, 0, 'Cash sale with change has balance_due = 0');

  // Udhaar sale missing paidAmount/balanceDue (tendered = 0)
  const legacyUdhaar = makeBaseOrder('fin-udhaar-legacy', prod, {
    paymentMethod: 'udhaar',
    udhaarCustomerId: 'khata-1',
    total: 3150,
    amountTendered: 0,
    changeDue: 0,
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const udhaarRow = mapOrderToRow(legacyUdhaar, tenantA, true) as Record<string, unknown>;
  assertEqual(udhaarRow.paid_amount, 0, 'Full udhaar order records paid_amount = 0');
  assertEqual(udhaarRow.balance_due, 3150, 'Full udhaar order derives balance_due = total (not 0)');

  // Udhaar sale with explicit paidAmount: 0 and balanceDue: 3150 preserved
  const explicitUdhaar = makeBaseOrder('fin-udhaar-explicit', prod, {
    paymentMethod: 'udhaar',
    total: 3150,
    amountTendered: 0,
    paidAmount: 0,
    balanceDue: 3150,
  });
  const explicitUdhaarRow = mapOrderToRow(explicitUdhaar, tenantA, true) as Record<string, unknown>;
  assertEqual(explicitUdhaarRow.paid_amount, 0, 'Explicit udhaar paid_amount = 0 preserved');
  assertEqual(explicitUdhaarRow.balance_due, 3150, 'Explicit udhaar balance_due = 3150 preserved');

  // Partial payment with explicit paidAmount and balanceDue preserved
  const partialExplicit = makeBaseOrder('fin-partial-explicit', prod, {
    paymentMethod: 'cash',
    total: 1000,
    amountTendered: 600,
    paidAmount: 600,
    balanceDue: 400,
  });
  const partialExplicitRow = mapOrderToRow(partialExplicit, tenantA, true) as Record<string, unknown>;
  assertEqual(partialExplicitRow.paid_amount, 600, 'Partial payment explicit paid_amount preserved');
  assertEqual(partialExplicitRow.balance_due, 400, 'Partial payment explicit balance_due preserved');

  // Partial payment with only paidAmount set -> balanceDue derived
  const partialOnlyPaid = makeBaseOrder('fin-partial-only-paid', prod, {
    paymentMethod: 'cash',
    total: 1000,
    amountTendered: 600,
    paidAmount: 600,
    balanceDue: undefined,
  });
  const partialOnlyPaidRow = mapOrderToRow(partialOnlyPaid, tenantA, true) as Record<string, unknown>;
  assertEqual(partialOnlyPaidRow.paid_amount, 600, 'Partial payment preserves paidAmount = 600');
  assertEqual(partialOnlyPaidRow.balance_due, 400, 'Partial payment derives missing balance_due = 400');

  // Partial payment with only balanceDue set -> paidAmount derived
  const partialOnlyBal = makeBaseOrder('fin-partial-only-bal', prod, {
    paymentMethod: 'udhaar',
    total: 1000,
    amountTendered: 0,
    paidAmount: undefined,
    balanceDue: 400,
  });
  const partialOnlyBalRow = mapOrderToRow(partialOnlyBal, tenantA, true) as Record<string, unknown>;
  assertEqual(partialOnlyBalRow.paid_amount, 600, 'Partial payment derives missing paid_amount = 600 from balanceDue');
  assertEqual(partialOnlyBalRow.balance_due, 400, 'Partial payment preserves balanceDue = 400');

  // Partial payment inferred from 0 < amountTendered < total on cash or udhaar
  const partialCashTendered = makeBaseOrder('fin-partial-cash-tendered', prod, {
    paymentMethod: 'cash',
    total: 1000,
    amountTendered: 600,
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const partialCashTenderedRow = mapOrderToRow(partialCashTendered, tenantA, true) as Record<string, unknown>;
  assertEqual(partialCashTenderedRow.paid_amount, 600, 'Partial cash payment uses amountTendered when < total');
  assertEqual(partialCashTenderedRow.balance_due, 400, 'Partial cash payment derives remaining balance_due');

  const partialUdhaarTendered = makeBaseOrder('fin-partial-udhaar-tendered', prod, {
    paymentMethod: 'udhaar',
    total: 1000,
    amountTendered: 300,
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const partialUdhaarTenderedRow = mapOrderToRow(partialUdhaarTendered, tenantA, true) as Record<string, unknown>;
  assertEqual(partialUdhaarTenderedRow.paid_amount, 300, 'Partial udhaar upfront payment uses amountTendered');
  assertEqual(partialUdhaarTenderedRow.balance_due, 700, 'Partial udhaar upfront payment derives remaining balance_due');

  // Split payments missing paidAmount/balanceDue -> derived from non-udhaar vs udhaar splits
  const splitDerivedWithUdhaar = makeBaseOrder('fin-split-derived-udhaar', prod, {
    paymentMethod: 'cash',
    total: 1100,
    paymentSplits: [
      { method: 'cash', amount: 500 },
      { method: 'jazzcash', amount: 400 },
      { method: 'udhaar', amount: 200 },
    ],
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const splitDerivedRow = mapOrderToRow(splitDerivedWithUdhaar, tenantA, true) as Record<string, unknown>;
  assertEqual(splitDerivedRow.paid_amount, 900, 'Split payment derives paid_amount = sum of non-udhaar splits');
  assertEqual(splitDerivedRow.balance_due, 200, 'Split payment derives balance_due = udhaar portion');

  const splitFullNonUdhaar = makeBaseOrder('fin-split-full', prod, {
    paymentMethod: 'cash',
    total: 1000,
    paymentSplits: [
      { method: 'cash', amount: 600 },
      { method: 'card', amount: 400 },
    ],
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const splitFullRow = mapOrderToRow(splitFullNonUdhaar, tenantA, true) as Record<string, unknown>;
  assertEqual(splitFullRow.paid_amount, 1000, 'Full non-udhaar split derives paid_amount = 1000');
  assertEqual(splitFullRow.balance_due, 0, 'Full non-udhaar split derives balance_due = 0');

  const splitPartial = makeBaseOrder('fin-split-partial', prod, {
    paymentMethod: 'cash',
    total: 1000,
    paymentSplits: [{ method: 'cash', amount: 600 }],
    paidAmount: undefined,
    balanceDue: undefined,
  });
  const splitPartialRow = mapOrderToRow(splitPartial, tenantA, true) as Record<string, unknown>;
  assertEqual(splitPartialRow.paid_amount, 600, 'Partial split derives paid_amount = 600');
  assertEqual(splitPartialRow.balance_due, 400, 'Partial split derives balance_due = 400');

  // Existing valid paidAmount & balanceDue preserved on refunded orders even after total decreases
  const refundedPreserved = makeBaseOrder('fin-refunded-preserved', prod, {
    paymentMethod: 'cash',
    total: 400,
    refundedAmount: 600,
    returnStatus: 'partially_refunded',
    paidAmount: 1000,
    balanceDue: 0,
  });
  const refundedPreservedRow = mapOrderToRow(refundedPreserved, tenantA, true) as Record<string, unknown>;
  assertEqual(refundedPreservedRow.paid_amount, 1000, 'Existing paidAmount on partially refunded order is preserved');
  assertEqual(refundedPreservedRow.balance_due, 0, 'Existing balanceDue on partially refunded order is preserved');

  // -------------------------------------------------------------------------
  // 2. Split payments preserve payment_splits, paid_amount, balance_due, discountMode
  // -------------------------------------------------------------------------
  const sim = createStrictSupabaseSimulator();
  const splitOrder = makeBaseOrder('split-1', prod, {
    paymentMethod: 'cash',
    paymentSplits: [
      { method: 'cash', amount: 500 },
      { method: 'jazzcash', amount: 400, reference: 'JC-7788' },
      { method: 'udhaar', amount: 200 },
    ],
    discountMode: 'fixed',
    paidAmount: 900,
    balanceDue: 200,
    branchId: 'br-main',
    branchName: 'Main Branch',
    cashierId: 'emp-1',
    cashierName: 'Bilal',
    clientTxRef: 'tx-split-1',
  });
  const splitPushRes = await pushOrderBundleToSupabase(
    tenantA,
    splitOrder,
    [prod],
    undefined,
    undefined,
    undefined,
    sim.client
  );
  assertEqual(splitPushRes.error, null, 'Split payment pushes cleanly to simulated Supabase');
  const persistedSplit = sim.persistedOrders.get('split-1')!;
  assertEqual(
    (persistedSplit.payment_splits as unknown[]).length,
    3,
    'Split payment preserves all 3 payment_splits entries'
  );
  assertEqual(persistedSplit.paid_amount, 900, 'Split payment preserves paid_amount');
  assertEqual(persistedSplit.balance_due, 200, 'Split payment preserves balance_due');
  assertEqual(persistedSplit.discount_mode, 'fixed', 'Split payment preserves fixed discount_mode');
  assertEqual(persistedSplit.cancellation_reason, '', 'Non-cancelled split order has empty cancellation_reason');

  // -------------------------------------------------------------------------
  // 3. Existing pending offline orders with missing optional fields survive & sync on retry
  // -------------------------------------------------------------------------
  memLs.clear();
  const wsA = buildStarterWorkspace(tenantA, false, 'SmartBitz Store A');
  await saveLocalWorkspaceAsync(tenantA, wsA);

  // Seed legacy pending offline orders (cash, udhaar, and split) missing optional fields
  // (simulating orders queued before this fix where paymentSplits/paidAmount/balanceDue/cancellationReason/etc. were omitted)
  const legacyPendingOrder = makeBaseOrder('off-legacy-1', prod, {
    clientTxRef: 'legacy-offline-ref-1',
    paymentMethod: 'cash',
  });
  const legacyPendingUdhaar = makeBaseOrder('off-legacy-udhaar', prod, {
    createdAt: '2026-11-30T10:05:00.000Z',
    clientTxRef: 'legacy-offline-ref-udhaar',
    paymentMethod: 'udhaar',
    amountTendered: 0,
  });
  const legacyPendingSplit = makeBaseOrder('off-legacy-split', prod, {
    createdAt: '2026-11-30T10:10:00.000Z',
    clientTxRef: 'legacy-offline-ref-split',
    paymentMethod: 'cash',
    total: 700,
    amountTendered: 700,
    paymentSplits: [
      { method: 'cash', amount: 500 },
      { method: 'udhaar', amount: 200 },
    ],
  });
  for (const legacyOrd of [legacyPendingOrder, legacyPendingUdhaar, legacyPendingSplit]) {
    if (legacyOrd.id !== 'off-legacy-split') {
      delete legacyOrd.paymentSplits;
    }
    delete legacyOrd.cancellationReason;
    delete legacyOrd.cancelledBy;
    delete legacyOrd.branchName;
    delete legacyOrd.cashierName;
    delete legacyOrd.discountMode;
    delete legacyOrd.paidAmount;
    delete legacyOrd.balanceDue;
    delete legacyOrd.returnStatus;
    delete legacyOrd.refundedAmount;
    delete legacyOrd.returnNote;
    delete legacyOrd.transactionId;
  }

  memLs.setItem(
    OFFLINE_QUEUE_KEY,
    JSON.stringify([
      {
        id: legacyPendingOrder.id,
        userId: tenantA,
        createdAt: legacyPendingOrder.createdAt,
        order: legacyPendingOrder,
        updatedProducts: wsA.products,
      },
      {
        id: legacyPendingUdhaar.id,
        userId: tenantA,
        createdAt: legacyPendingUdhaar.createdAt,
        order: legacyPendingUdhaar,
        updatedProducts: wsA.products,
      },
      {
        id: legacyPendingSplit.id,
        userId: tenantA,
        createdAt: legacyPendingSplit.createdAt,
        order: legacyPendingSplit,
        updatedProducts: wsA.products,
      },
    ])
  );

  // First sync attempt hits transient network failure -> pending orders must NOT be deleted
  sim.setFailNextNetwork(true);
  const failedRetry = await syncOfflineQueueWithRuntime(tenantA, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({
      exists: false,
      networkFailure: false,
      error: null,
    }),
    pushOrderBundle: (uid, ord, prods, ue, cust, uc) =>
      pushOrderBundleToSupabase(uid, ord, prods, ue, cust, uc, sim.client),
  });
  assertEqual(failedRetry.offlineStill, true, 'Network failure pauses sync cleanly');
  assertEqual(
    (await getOfflineQueueAsync(tenantA)).length,
    3,
    'Pending offline orders preserved after network failure'
  );

  // Second retry succeeds and normalizes missing optional & financial fields into strict Postgres simulator
  const okRetry = await syncOfflineQueueWithRuntime(tenantA, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({
      exists: false,
      networkFailure: false,
      error: null,
    }),
    pushOrderBundle: (uid, ord, prods, ue, cust, uc) =>
      pushOrderBundleToSupabase(uid, ord, prods, ue, cust, uc, sim.client),
  });
  assertEqual(okRetry.syncError, null, 'Offline legacy orders sync without NOT NULL violation');
  assertEqual(okRetry.syncedCount, 3, 'All 3 offline orders synced');
  assertEqual(okRetry.remainingCount, 0, 'Queue cleared only after confirmed sync');
  assertEqual(
    (await getOfflineQueueAsync(tenantA)).length,
    0,
    'Pending queue empty after confirmed sync'
  );
  const syncedLegacyRow = sim.persistedOrders.get('off-legacy-1')!;
  assertEqual(syncedLegacyRow.cancellation_reason, '', 'Synced offline order has normalized cancellation_reason');
  assertEqual(syncedLegacyRow.cancelled_by, '', 'Synced offline order has normalized cancelled_by');
  assertEqual(syncedLegacyRow.paid_amount, legacyPendingOrder.total, 'Synced offline cash order derives paid_amount = total');
  assertEqual(syncedLegacyRow.balance_due, 0, 'Synced offline cash order derives balance_due = 0');
  assert(
    Array.isArray(syncedLegacyRow.payment_splits) &&
      (syncedLegacyRow.payment_splits as unknown[]).length === 0,
    'Synced offline order has normalized payment_splits []'
  );

  const syncedLegacyUdhaarRow = sim.persistedOrders.get('off-legacy-udhaar')!;
  assertEqual(syncedLegacyUdhaarRow.paid_amount, 0, 'Synced offline udhaar order has paid_amount = 0');
  assertEqual(syncedLegacyUdhaarRow.balance_due, legacyPendingUdhaar.total, 'Synced offline udhaar order derives balance_due = total');

  const syncedLegacySplitRow = sim.persistedOrders.get('off-legacy-split')!;
  assertEqual(syncedLegacySplitRow.paid_amount, 500, 'Synced offline split order derives paid_amount = 500');
  assertEqual(syncedLegacySplitRow.balance_due, 200, 'Synced offline split order derives balance_due = 200');

  // -------------------------------------------------------------------------
  // 4. Duplicate prevention on retry sync (same id/clientTxRef already in cloud)
  // -------------------------------------------------------------------------
  await saveOfflineQueueAsync([
    {
      id: legacyPendingOrder.id,
      userId: tenantA,
      createdAt: legacyPendingOrder.createdAt,
      order: legacyPendingOrder,
      updatedProducts: wsA.products,
    },
  ]);
  const deltaCountBeforeDup = sim.stockDeltaCalls.length;
  const dupSyncRes = await syncOfflineQueueWithRuntime(tenantA, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async (_uid, ord) => ({
      exists: sim.persistedOrders.has(ord.id),
      networkFailure: false,
      error: null,
    }),
    pushOrderBundle: (uid, ord, prods, ue, cust, uc) =>
      pushOrderBundleToSupabase(uid, ord, prods, ue, cust, uc, sim.client),
  });
  assertEqual(dupSyncRes.syncError, null, 'Duplicate skip succeeds cleanly');
  assertEqual(sim.stockDeltaCalls.length, deltaCountBeforeDup, 'Duplicate cloud order must not deduct stock twice');
  assert(
    dupSyncRes.events.some((e) => e.actionType === 'conflict_detected'),
    'Duplicate cloud order emits conflict_detected audit entry'
  );

  // -------------------------------------------------------------------------
  // 5. Cancellation & Returns/Refunds flows normalize cleanly
  // -------------------------------------------------------------------------
  const cancelledOrder: OrderRecord = {
    ...splitOrder,
    returnStatus: 'cancelled',
    cancellationReason: 'Customer changed mind',
    cancelledBy: 'Manager Sana',
    cancelledAt: '2026-11-30T11:00:00.000Z',
  };
  let capturedReturnRow: Record<string, unknown> | null = null;
  const cancelErr = await updateOrderReturnRecordWithRuntime(
    tenantA,
    cancelledOrder,
    [prod],
    [{ productId: prod.id, delta: 2 }],
    {
      isSupabaseConfigured: true,
      applyStockDeltas: async () => null,
      upsertOrderRow: async (row) => {
        capturedReturnRow = row;
        const pgErr = validateSimulatedPostgresOrderRow(row);
        return { error: pgErr ? { message: pgErr } : null };
      },
    }
  );
  assertEqual(cancelErr, null, 'Order cancellation upserts cleanly');
  assertEqual(capturedReturnRow?.['return_status'], 'cancelled', 'Cancelled status persisted');
  assertEqual(capturedReturnRow?.['cancellation_reason'], 'Customer changed mind', 'Cancellation reason persisted');
  assertEqual(capturedReturnRow?.['cancelled_by'], 'Manager Sana', 'Cancelled by persisted');
  assertEqual(capturedReturnRow?.['cancelled_at'], '2026-11-30T11:00:00.000Z', 'Cancelled timestamp persisted');

  const partialRefundOrder = makeBaseOrder('refund-ord-1', prod, {
    returnStatus: 'partially_refunded',
    refundedAmount: Math.round(prod.price),
    returnedAt: '2026-11-30T12:00:00.000Z',
    returnNote: '1 damaged item returned',
  });
  let capturedRefundRow: Record<string, unknown> | null = null;
  const refundErr = await updateOrderReturnRecordWithRuntime(
    tenantA,
    partialRefundOrder,
    [prod],
    [{ productId: prod.id, delta: 1 }],
    {
      isSupabaseConfigured: true,
      applyStockDeltas: async () => null,
      upsertOrderRow: async (row) => {
        capturedRefundRow = row;
        const pgErr = validateSimulatedPostgresOrderRow(row);
        return { error: pgErr ? { message: pgErr } : null };
      },
    }
  );
  assertEqual(refundErr, null, 'Order refund/return upserts cleanly');
  assertEqual(capturedRefundRow?.['return_status'], 'partially_refunded', 'Refund status persisted');
  assertEqual(capturedRefundRow?.['refunded_amount'], Math.round(prod.price), 'Refund amount persisted');
  assertEqual(capturedRefundRow?.['cancellation_reason'], '', 'Refunded non-cancelled order sends empty cancellation_reason');
  assertEqual(capturedRefundRow?.['cancelled_by'], '', 'Refunded non-cancelled order sends empty cancelled_by');

  // -------------------------------------------------------------------------
  // 6. Critical validation rejects missing/invalid id, user_id, receipt_number, payment_method
  // -------------------------------------------------------------------------
  const validBase = makeBaseOrder('valid-check-1', prod);
  assertEqual(validateOrderInsertFields(validBase, tenantA), null, 'Valid order passes validation');

  const invalidCases: Array<{
    label: string;
    order: OrderRecord;
    uid: string;
    expectedFragment: string;
  }> = [
    {
      label: 'missing id',
      order: { ...validBase, id: '   ' },
      uid: tenantA,
      expectedFragment: 'id',
    },
    {
      label: 'missing user_id',
      order: validBase,
      uid: '',
      expectedFragment: 'user_id',
    },
    {
      label: 'missing receipt_number',
      order: { ...validBase, receiptNumber: '' },
      uid: tenantA,
      expectedFragment: 'receipt_number',
    },
    {
      label: 'invalid payment_method',
      order: {
        ...validBase,
        paymentMethod: 'crypto_invalid' as OrderRecord['paymentMethod'],
      },
      uid: tenantA,
      expectedFragment: 'payment_method',
    },
  ];

  for (const tc of invalidCases) {
    // 6a. validateOrderInsertFields & mapOrderToRow
    const vErr = validateOrderInsertFields(tc.order, tc.uid);
    assert(
      Boolean(vErr && vErr.toLowerCase().includes(tc.expectedFragment)),
      `validateOrderInsertFields rejects ${tc.label}`
    );
    let mapThrew = false;
    try {
      mapOrderToRow(tc.order, tc.uid, true);
    } catch {
      mapThrew = true;
    }
    assert(mapThrew, `mapOrderToRow throws on ${tc.label} without inventing values`);

    // 6b. insertOrderRecordWithRuntime (normal checkout)
    let checkoutPushed = false;
    const checkoutRes = await insertOrderRecordWithRuntime(
      tc.uid,
      tc.order,
      wsA.products,
      undefined,
      undefined,
      undefined,
      {
        isOffline: () => false,
        isSupabaseConfigured: true,
        pushOrderBundle: async () => {
          checkoutPushed = true;
          return { error: null, networkFailure: false };
        },
      }
    );
    assertEqual(checkoutPushed, false, `Checkout must not push ${tc.label}`);
    assertEqual(checkoutRes.persistedLocally, false, `Checkout must not persist invalid ${tc.label}`);
    assert(Boolean(checkoutRes.syncError), `Checkout returns syncError for ${tc.label}`);

    // 6c. pushOrderBundleToSupabase
    let supabaseCalled = false;
    const bundleRes = await pushOrderBundleToSupabase(
      tc.uid,
      tc.order,
      wsA.products,
      undefined,
      undefined,
      undefined,
      {
        from: () => ({
          upsert: async () => {
            supabaseCalled = true;
            return { error: null };
          },
        }),
        rpc: async () => ({ error: null }),
      }
    );
    assertEqual(supabaseCalled, false, `pushOrderBundleToSupabase must not upsert ${tc.label}`);
    assert(Boolean(bundleRes.error), `pushOrderBundleToSupabase returns clear error for ${tc.label}`);

    // 6d. updateOrderReturnRecordWithRuntime (returns & cancellations)
    let returnUpserted = false;
    const retErr = await updateOrderReturnRecordWithRuntime(
      tc.uid,
      tc.order,
      wsA.products,
      [],
      {
        isSupabaseConfigured: true,
        upsertOrderRow: async () => {
          returnUpserted = true;
          return { error: null };
        },
      }
    );
    assertEqual(returnUpserted, false, `Return/cancel must not upsert ${tc.label}`);
    assert(Boolean(retErr), `Return/cancel returns error for ${tc.label}`);
  }

  // 6e. Offline queue rejects corrupt queued item lacking receipt_number without deleting queue
  await saveOfflineQueueAsync([
    {
      id: 'corrupt-ord-1',
      userId: tenantA,
      createdAt: '2026-11-30T09:00:00.000Z',
      order: { ...validBase, id: 'corrupt-ord-1', receiptNumber: '' },
      updatedProducts: wsA.products,
    },
  ]);
  let corruptPushed = false;
  const corruptSyncRes = await syncOfflineQueueWithRuntime(tenantA, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({
      exists: false,
      networkFailure: false,
      error: null,
    }),
    pushOrderBundle: async () => {
      corruptPushed = true;
      return { error: null, networkFailure: false };
    },
  });
  assertEqual(corruptPushed, false, 'Offline queue sync must not push order with missing receipt_number');
  assert(
    Boolean(corruptSyncRes.syncError?.includes('receipt_number')),
    'Offline queue sync surfaces clear receipt_number validation error'
  );
  assertEqual(
    (await getOfflineQueueAsync(tenantA)).length,
    1,
    'Offline queue preserves item on validation failure instead of silently discarding'
  );

  // -------------------------------------------------------------------------
  // 7. Tenant isolation & RBAC checks remain intact
  // -------------------------------------------------------------------------
  // Tenant B sync does not touch Tenant A's queued item
  const tenantBSync = await syncOfflineQueueWithRuntime(tenantB, {
    isOffline: () => false,
    isSupabaseConfigured: true,
  });
  assertEqual(tenantBSync.syncedCount, 0, 'Tenant B cannot sync Tenant A queued orders');
  assertEqual(
    (await getOfflineQueueAsync(tenantA)).length,
    1,
    'Tenant A queue untouched by Tenant B sync'
  );

  // RBAC permissions remain unchanged
  assertEqual(hasRolePermission('cashier', 'pos.checkout'), true, 'Cashier allowed pos.checkout');
  assertEqual(hasRolePermission('cashier', 'orders.cancel'), false, 'Cashier denied orders.cancel');
  assertEqual(hasRolePermission('manager', 'orders.cancel'), true, 'Manager allowed orders.cancel');
  assertEqual(canAccessTab('cashier', 'staff'), false, 'Cashier denied staff tab');

  // -------------------------------------------------------------------------
  // 8. Verify additive SQL compatibility migration structure
  // -------------------------------------------------------------------------
  const migrationPath = path.resolve(
    process.cwd(),
    'supabase/migrations/20261202_orders_sync_null_normalization.sql'
  );
  assert(fs.existsSync(migrationPath), 'SQL compatibility migration file must exist');
  const sql = fs.readFileSync(migrationPath, 'utf8');
  assert(!/\bdrop\s+(trigger|policy|constraint|table)\b/i.test(sql), 'Migration must not drop triggers, policies, constraints, or tables');
  for (const col of [
    'created_at',
    'customer_name',
    'items',
    'subtotal',
    'discount_percent',
    'discount_amount',
    'tax_rate',
    'tax_amount',
    'total',
    'amount_tendered',
    'change_due',
    'payment_splits',
    'cancellation_reason',
    'cancelled_by',
    'branch_name',
    'cashier_name',
    'discount_mode',
    'paid_amount',
    'balance_due',
  ]) {
    assert(sql.includes(`new.${col}`), `Migration trigger normalizes ${col}`);
  }
  assert(
    !/new\.(id|user_id|receipt_number|payment_method|return_status|refunded_amount|return_note|transaction_id|udhaar_customer_id|customer_id|branch_id|cashier_id|shift_id|client_tx_ref|returned_at|cancelled_at)\s*:=/i.test(
      sql
    ),
    'Migration must NEVER assign defaults to critical identity/business columns or legitimate nullable columns'
  );
  assert(/before\s+insert\s+or\s+update\s+on\s+public\.orders/i.test(sql), 'Migration defines BEFORE INSERT OR UPDATE trigger on public.orders');
  assert(
    sql.includes('new.payment_method') &&
      sql.includes('v_had_amount_tendered') &&
      sql.includes('v_positive_total') &&
      sql.includes("elem ->> 'method'") &&
      sql.includes("elem ->> 'amount'"),
    'Migration trigger derives NULL paid_amount and balance_due using verified PaymentSplit keys (method, amount), payment_method, and amount_tendered'
  );

  // Confirm serialized PaymentSplit payload uses exact keys `method` and `amount`
  const serializedSplits = JSON.parse(
    JSON.stringify((persistedSplit.payment_splits as Array<Record<string, unknown>>))
  ) as Array<Record<string, unknown>>;
  assert(serializedSplits.length === 3, 'Serialized split array length matches');
  for (const sp of serializedSplits) {
    assert(typeof sp.method === 'string' && sp.method.length > 0, 'Serialized split uses `method` key');
    assert(typeof sp.amount === 'number' && Number.isFinite(sp.amount), 'Serialized split uses `amount` key');
  }

  console.log('ALL_ORDERS_SYNC_REGRESSION_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
