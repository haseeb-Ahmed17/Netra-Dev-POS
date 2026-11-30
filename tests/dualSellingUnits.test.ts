// Dual Selling Unit System (Per Piece, Per Weight, Both) verification tests.
// Run with: npx tsx tests/dualSellingUnits.test.ts

import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_PRODUCTS } from '../src/data/initialData';
import { TRANSLATIONS } from '../src/i18n';
import { exportProductsToCsv, parseProductsFromCsv } from '../src/lib/csvUtils';
import {
  addProductToDualCart,
  buildOrderLineItemsFromCart,
  computeReturnAllocationForOrder,
  getCartItemEnteredState,
  removeDualCartItem,
  setDualCartItemDiscount,
  setDualCartQuantity,
  switchDualCartItemMode,
  toggleDualCartItemReturn,
  updateDualCartQuantity,
} from '../src/lib/dualUnitCart';
import {
  buildStarterWorkspace,
  fetchWorkspaceData,
  getOfflineQueueAsync,
  insertOrderRecordWithRuntime,
  saveLocalWorkspaceAsync,
  syncOfflineQueueWithRuntime,
} from '../src/lib/posRepository';
import {
  SELLING_TYPES,
  computeDualUnitLine,
  formatLineItemDisplayQuantity,
  getCartLineKey,
  getOptionalUnitShortcuts,
  isValidSellingType,
  resolveDefaultSellingMode,
  resolveSellingType,
  roundCurrency,
  roundQuantity,
} from '../src/lib/unitUtils';
import { formatWhatsAppReceiptMessage } from '../src/lib/whatsappService';
import type { CartItem, OrderRecord, Product, StoreSettings } from '../src/types';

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

function readRepoFile(relativePath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relativePath), 'utf8');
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

function createInMemoryIndexedDB() {
  const stores = new Map<string, Map<string, unknown>>();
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
          transaction: (storeName: string) => {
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
  };

  return {
    factory: factory as unknown as IDBFactory,
    clearAll: () => stores.clear(),
  };
}

async function runTests(): Promise<void> {
  // -------------------------------------------------------------------------
  // 1. Core Unit Types & Shortcuts
  // -------------------------------------------------------------------------
  assertEqual(SELLING_TYPES.length, 3, 'SELLING_TYPES must contain piece, weight, both');
  assert(isValidSellingType('piece'), 'piece selling type valid');
  assert(isValidSellingType('weight'), 'weight selling type valid');
  assert(isValidSellingType('both'), 'both selling type valid');
  assert(!isValidSellingType('unknown'), 'unknown selling type invalid');

  const kgShortcuts = getOptionalUnitShortcuts('kg');
  assertEqual(
    kgShortcuts.map((s) => s.label).join(','),
    '250g,500g,750g,1kg,3kg',
    'KG shortcuts must match 250g, 500g, 750g, 1kg, 3kg'
  );

  // -------------------------------------------------------------------------
  // 2. Pure Per Piece Product + Package Description Preservation
  // -------------------------------------------------------------------------
  const flourBagProduct: Product = {
    id: 'prod-atta-10kg',
    sku: 'ATTA-10',
    barcode: '8964000100101',
    nameEn: 'Chakki Atta 10kg Bag',
    nameUr: 'چکی آٹا 10 کلو تھیلا',
    category: 'pantry',
    sellingUnit: 'piece',
    sellingType: 'piece',
    piecePrice: 1450,
    packageDescription: '10kg bag',
    cost: 1300,
    price: 1450,
    taxRate: 0,
    stock: 20,
    minStock: 4,
    reorderLevel: 8,
    image: '',
  };

  const pieceCalc = computeDualUnitLine({
    product: flourBagProduct,
    enteredQuantity: 2,
  });
  assertEqual(pieceCalc.sellingMode, 'piece', 'Per piece mode resolved');
  assertEqual(pieceCalc.stockQuantity, 2, '2 bags deducts 2 pieces');
  assertEqual(pieceCalc.enteredUnitPrice, 1450, 'Per piece price is 1450');
  assertEqual(pieceCalc.netTotal, 2900, '2 x 1450 = 2900');

  let bagCart = addProductToDualCart([], flourBagProduct);
  bagCart = updateDualCartQuantity(bagCart, flourBagProduct, 1, false, 'piece');
  const bagLineItems = buildOrderLineItemsFromCart(bagCart, [flourBagProduct]);
  assertEqual(bagLineItems.length, 1, '1 bag line item produced');
  assertEqual(bagLineItems[0].packageDescription, '10kg bag', 'packageDescription preserved');
  assertEqual(
    formatLineItemDisplayQuantity(bagLineItems[0], 'en'),
    '2 piece (10kg bag)',
    'Formatted line item includes packageDescription'
  );

  // -------------------------------------------------------------------------
  // 3. Per Weight Product (250g, 500g, 750g, 1kg, 3kg, and custom decimals)
  // -------------------------------------------------------------------------
  const sugarProduct: Product = {
    id: 'prod-sugar-kg',
    sku: 'SUGAR-KG',
    barcode: '8964000200202',
    nameEn: 'White Sugar',
    nameUr: 'سفید چینی',
    category: 'pantry',
    sellingUnit: 'kg',
    sellingType: 'weight',
    weightPrice: 180,
    cost: 155,
    price: 180,
    taxRate: 0,
    stock: 25,
    minStock: 5,
    reorderLevel: 10,
    image: '',
  };

  const shortcutExpectations = [
    { qty: 250, unit: 'g' as const, expectedStock: 0.25, expectedTotal: 45 },
    { qty: 500, unit: 'g' as const, expectedStock: 0.5, expectedTotal: 90 },
    { qty: 750, unit: 'g' as const, expectedStock: 0.75, expectedTotal: 135 },
    { qty: 1, unit: 'kg' as const, expectedStock: 1, expectedTotal: 180 },
    { qty: 3, unit: 'kg' as const, expectedStock: 3, expectedTotal: 540 },
    { qty: 0.35, unit: 'kg' as const, expectedStock: 0.35, expectedTotal: 63 },
    { qty: 1.25, unit: 'kg' as const, expectedStock: 1.25, expectedTotal: 225 },
  ];

  for (const sc of shortcutExpectations) {
    const res = computeDualUnitLine({
      product: sugarProduct,
      sellingMode: 'weight',
      enteredQuantity: sc.qty,
      enteredUnit: sc.unit,
    });
    assertEqual(res.stockQuantity, sc.expectedStock, `Stock deduction for ${sc.qty}${sc.unit}`);
    assertEqual(res.netTotal, sc.expectedTotal, `Total for ${sc.qty}${sc.unit} at Rs.180/kg`);
  }

  // -------------------------------------------------------------------------
  // 4. Both Mode Product (Piece = 10kg Bag @ Rs.3200, Weight = Loose @ Rs.350/kg)
  // -------------------------------------------------------------------------
  const riceProduct: Product = {
    id: 'prod-rice-both',
    sku: 'RICE-BASMATI',
    barcode: '8964000300303',
    nameEn: 'Super Basmati Rice',
    nameUr: 'سپر باسمتی چاول',
    category: 'pantry',
    sellingUnit: 'kg',
    sellingType: 'both',
    piecePrice: 3200,
    weightPrice: 350,
    packageSizeKg: 10,
    packageDescription: '10kg bag',
    cost: 290,
    price: 350,
    taxRate: 0,
    stock: 50,
    minStock: 10,
    reorderLevel: 15,
    image: '',
  };

  // Add 1 piece (10kg bag) -> deducts 10kg, bills 3200
  let riceCart = addProductToDualCart([], riceProduct, { sellingMode: 'piece' });
  assertEqual(riceCart.length, 1, 'Piece line added');
  assertEqual(riceCart[0].quantity, 10, '1 piece of 10kg bag reserves 10kg base stock');
  assertEqual(riceCart[0].enteredQuantity, 1, 'Entered quantity is 1 piece');

  // Add 500g weight on the same product in the SAME cart
  riceCart = addProductToDualCart(riceCart, riceProduct, {
    sellingMode: 'weight',
    enteredQuantity: 500,
    enteredUnit: 'g',
  });
  assertEqual(riceCart.length, 2, 'Piece and Weight lines coexist cleanly for same product');

  const pieceCartLineKey = getCartLineKey(riceProduct.id, false, 'piece');
  const weightCartLineKey = getCartLineKey(riceProduct.id, false, 'weight');
  assert(pieceCartLineKey !== weightCartLineKey, 'Cart line keys distinguish piece and weight modes');

  const dualOrderLines = buildOrderLineItemsFromCart(riceCart, [riceProduct]);
  assertEqual(dualOrderLines.length, 2, 'Both lines serialized into order items');

  const bagOrderLine = dualOrderLines.find((l) => l.sellingMode === 'piece')!;
  const looseOrderLine = dualOrderLines.find((l) => l.sellingMode === 'weight')!;

  assertEqual(bagOrderLine.quantity, 10, 'Bag order line stock quantity is 10kg');
  assertEqual(bagOrderLine.enteredQuantity, 1, 'Bag enteredQuantity is 1');
  assertEqual(bagOrderLine.enteredUnit, 'piece', 'Bag enteredUnit is piece');
  assertEqual(bagOrderLine.enteredUnitPrice, 3200, 'Bag enteredUnitPrice is 3200');
  assertEqual(bagOrderLine.lineTotal, 3200, 'Bag lineTotal is 3200');
  assertEqual(
    formatLineItemDisplayQuantity(bagOrderLine, 'en'),
    '1 piece (10kg bag)',
    'Bag line display includes packageDescription'
  );

  assertEqual(looseOrderLine.quantity, 0.5, 'Loose 500g stock quantity is 0.5kg');
  assertEqual(looseOrderLine.enteredQuantity, 500, 'Loose enteredQuantity is 500');
  assertEqual(looseOrderLine.enteredUnit, 'g', 'Loose enteredUnit is g');
  assertEqual(looseOrderLine.enteredUnitPrice, 350, 'Loose enteredUnitPrice is 350/kg');
  assertEqual(looseOrderLine.lineTotal, 175, 'Loose 500g total is 175');
  assertEqual(
    formatLineItemDisplayQuantity(looseOrderLine, 'en'),
    '500 g',
    'Loose line formats as 500 g'
  );

  // Stock after selling 1 piece (10kg) + 500g (0.5kg) = 50 - 10.5 = 39.5 kg
  const remainingRiceStock = roundQuantity(
    riceProduct.stock - dualOrderLines.reduce((sum, l) => sum + l.quantity, 0)
  );
  assertEqual(remainingRiceStock, 39.5, 'Stock deducted accurately to 39.5 kg');

  // Switch mode on single-line cart (weight -> piece -> weight)
  let switchCart = addProductToDualCart([], riceProduct, {
    sellingMode: 'weight',
    enteredQuantity: 2,
    enteredUnit: 'kg',
  });
  switchCart = switchDualCartItemMode(switchCart, riceProduct, false, 'weight', 'piece');
  assertEqual(switchCart.length, 1, 'Switched to single piece line');
  assertEqual(switchCart[0].sellingMode, 'piece', 'Switched sellingMode is piece');
  assertEqual(switchCart[0].quantity, 10, 'Switched 1 piece consumes 10kg');

  // Item discount & remove check
  switchCart = setDualCartItemDiscount(switchCart, riceProduct.id, false, 10, 'piece');
  const discountedLines = buildOrderLineItemsFromCart(switchCart, [riceProduct]);
  assertEqual(discountedLines[0].itemDiscountAmount, 320, '10% discount on Rs.3200 = Rs.320');
  assertEqual(discountedLines[0].lineTotal, 2880, 'Net total after 10% discount = Rs.2880');
  assertEqual(removeDualCartItem(switchCart, riceProduct.id, false, 'piece').length, 0, 'Remove clears target line');

  // -------------------------------------------------------------------------
  // 5. Strict Negative Stock Prevention Across Piece + Weight Modes
  // -------------------------------------------------------------------------
  const lowRiceProduct: Product = { ...riceProduct, stock: 8 };
  const blockedPieceCart = addProductToDualCart([], lowRiceProduct, { sellingMode: 'piece' });
  assertEqual(
    blockedPieceCart.length,
    0,
    'Cannot add 10kg piece when only 8kg remains in stock'
  );

  // Add 6kg loose, then verify 5kg more clamps to remaining 2kg
  let mixedLowCart = addProductToDualCart([], { ...riceProduct, stock: 15 }, {
    sellingMode: 'piece',
  }); // uses 10 kg (5kg left)
  mixedLowCart = addProductToDualCart(mixedLowCart, { ...riceProduct, stock: 15 }, {
    sellingMode: 'weight',
    enteredQuantity: 2,
    enteredUnit: 'kg',
  }); // uses 2 kg (3kg left)
  mixedLowCart = setDualCartQuantity(
    mixedLowCart,
    { ...riceProduct, stock: 15 },
    10,
    false,
    'kg',
    'weight'
  ); // capped to 5kg (since 10kg used by piece line)
  const weightState = getCartItemEnteredState(
    mixedLowCart.find((i) => i.sellingMode === 'weight')!,
    { ...riceProduct, stock: 15 }
  );
  assertEqual(weightState.stockQuantity, 5, 'Weight line clamped so combined piece + weight <= 15kg');

  // Direct buildOrderLineItemsFromCart safety check prevents exceeding stock even with forged cart
  const forgedCart: CartItem[] = [
    { productId: riceProduct.id, sellingMode: 'piece', enteredUnit: 'piece', enteredQuantity: 1, quantity: 10 },
    { productId: riceProduct.id, sellingMode: 'weight', enteredUnit: 'kg', enteredQuantity: 2, quantity: 2 },
  ];
  const forgedBlocked = buildOrderLineItemsFromCart(forgedCart, [{ ...riceProduct, stock: 11 }]);
  assertEqual(forgedBlocked.length, 1, 'Over-stock second line dropped to prevent negative stock');

  // -------------------------------------------------------------------------
  // 6. Returns, Partial Refunds & POS Return Line Items
  // -------------------------------------------------------------------------
  const dualOrder: OrderRecord = {
    id: 'ord-dual-ret-1',
    receiptNumber: 'KR-DUAL-1',
    createdAt: '2026-11-30T10:00:00.000Z',
    customerId: 'walkin',
    customerName: 'Walk-in Customer',
    items: dualOrderLines, // [10kg bag @ 3200, 500g @ 175]
    subtotal: 3375,
    discountPercent: 0,
    discountAmount: 0,
    taxRate: 0,
    taxAmount: 0,
    total: 3375,
    paymentMethod: 'cash',
    paidAmount: 3375,
    amountTendered: 3375,
    changeDue: 0,
    returnStatus: 'completed',
  };

  // Return 1 bag (itemIndex 0 -> quantity 10kg) + 250g (0.25kg from itemIndex 1 -> 0.5kg)
  const partialReturnAlloc = computeReturnAllocationForOrder(dualOrder, 'refund', [
    { productId: riceProduct.id, quantity: 10, itemIndex: 0 },
    { productId: riceProduct.id, quantity: 0.25, itemIndex: 1 },
  ]);
  assertEqual(
    partialReturnAlloc.restockByProduct.get(riceProduct.id),
    10.25,
    'Returning 1x10kg bag + 250g restocks 10.25kg'
  );
  assertEqual(
    roundCurrency(partialReturnAlloc.returnedSubtotal),
    3287.5,
    'Refund subtotal = Rs.3200 (1 bag) + Rs.87.50 (250g) = Rs.3287.50'
  );

  // POS return toggle creates negative stockQuantity so stock restores
  let retCart = addProductToDualCart([], riceProduct, { sellingMode: 'piece' });
  retCart = toggleDualCartItemReturn(retCart, riceProduct, false, 'piece');
  const posReturnLines = buildOrderLineItemsFromCart(retCart, [riceProduct]);
  assertEqual(posReturnLines[0].quantity, -10, 'POS return line of 1x10kg bag has quantity -10');
  assertEqual(posReturnLines[0].lineTotal, -3200, 'POS return line of 1x10kg bag has lineTotal -3200');

  // -------------------------------------------------------------------------
  // 7. Offline Queue + IndexedDB Persistence + Sync With Dual Units
  // -------------------------------------------------------------------------
  const idbMock = createInMemoryIndexedDB();
  const memLs = createMemoryStorage();
  Object.defineProperty(globalThis, 'indexedDB', { value: idbMock.factory, configurable: true });
  Object.defineProperty(globalThis, 'window', {
    value: { localStorage: memLs, indexedDB: idbMock.factory },
    configurable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', { value: memLs, configurable: true });

  const uid = 'user-dual-unit-offline';
  const starter = buildStarterWorkspace(uid, false, 'Al-Madina Mart');
  starter.products = [riceProduct, sugarProduct, flourBagProduct];
  await saveLocalWorkspaceAsync(uid, starter);

  const offlineProductsAfterSale = starter.products.map((p) =>
    p.id === riceProduct.id ? { ...p, stock: remainingRiceStock } : p
  );
  const offlineDualOrder: OrderRecord = {
    ...dualOrder,
    id: 'ord-dual-offline-1',
    clientTxRef: 'tx-dual-offline-1',
  };

  const offlineInsert = await insertOrderRecordWithRuntime(
    uid,
    offlineDualOrder,
    offlineProductsAfterSale,
    undefined,
    undefined,
    undefined,
    { isOffline: () => true, isSupabaseConfigured: true }
  );
  assertEqual(offlineInsert.queuedOffline, true, 'Dual-unit offline sale queued');
  assertEqual(offlineInsert.persistedLocally, true, 'Dual-unit offline sale saved in IndexedDB');

  // Wipe localStorage to verify IndexedDB survives with dual-unit fields & fractional stock
  memLs.clear();
  const restoredWs = await fetchWorkspaceData(uid, 'Al-Madina Mart');
  const restoredRice = restoredWs.products.find((p) => p.id === riceProduct.id)!;
  assertEqual(restoredRice.sellingType, 'both', 'sellingType survives IndexedDB restart');
  assertEqual(restoredRice.piecePrice, 3200, 'piecePrice survives IndexedDB restart');
  assertEqual(restoredRice.weightPrice, 350, 'weightPrice survives IndexedDB restart');
  assertEqual(restoredRice.packageSizeKg, 10, 'packageSizeKg survives IndexedDB restart');
  assertEqual(restoredRice.stock, 39.5, 'Fractional 39.5kg stock survives IndexedDB restart');

  const restoredOrder = restoredWs.orders.find((o) => o.id === offlineDualOrder.id)!;
  assertEqual(restoredOrder.items[0].enteredUnitPrice, 3200, 'Order line enteredUnitPrice survives');
  assertEqual(restoredOrder.items[1].quantity, 0.5, 'Order line 0.5kg survives');

  let syncedOrdersCount = 0;
  const syncResult = await syncOfflineQueueWithRuntime(uid, {
    isOffline: () => false,
    isSupabaseConfigured: true,
    checkExistingCloudOrder: async () => ({ exists: false, networkFailure: false, error: null }),
    pushOrderBundle: async (_u, ord) => {
      syncedOrdersCount += 1;
      assertEqual(ord.items[0].quantity, 10, 'Synced bag base quantity is 10');
      assertEqual(ord.items[1].quantity, 0.5, 'Synced weight base quantity is 0.5');
      return { error: null, networkFailure: false };
    },
  });
  assertEqual(syncResult.syncedCount, 1, 'Offline dual-unit order synced once');
  assertEqual(syncedOrdersCount, 1, 'Cloud push called exactly once');
  assertEqual((await getOfflineQueueAsync(uid)).length, 0, 'Offline queue empty after sync');

  // -------------------------------------------------------------------------
  // 8. Backwards Compatibility (Legacy Products, Legacy Orders, CSV, WhatsApp)
  // -------------------------------------------------------------------------
  for (const legacyProd of INITIAL_PRODUCTS) {
    const resolvedType = resolveSellingType(legacyProd);
    const defaultMode = resolveDefaultSellingMode(legacyProd);
    assert(
      resolvedType === 'piece' || resolvedType === 'weight',
      `Legacy product ${legacyProd.sku} resolves valid sellingType`
    );
    assert(
      defaultMode === 'piece' || defaultMode === 'weight',
      `Legacy product ${legacyProd.sku} resolves valid default sellingMode`
    );
    const legacyCart = addProductToDualCart([], legacyProd);
    assert(legacyCart.length === 1, `Legacy product ${legacyProd.sku} adds cleanly to dual cart`);
  }

  const legacyOrder: OrderRecord = {
    id: 'ord-legacy-1',
    receiptNumber: 'KR-LEG-1',
    createdAt: '2026-11-01T08:00:00.000Z',
    customerId: 'walkin',
    customerName: 'Walk-in',
    items: [
      {
        productId: INITIAL_PRODUCTS[0].id,
        sku: INITIAL_PRODUCTS[0].sku,
        nameEn: INITIAL_PRODUCTS[0].nameEn,
        nameUr: INITIAL_PRODUCTS[0].nameUr,
        category: INITIAL_PRODUCTS[0].category,
        sellingUnit: 'kg',
        unitPrice: 200,
        unitCost: 170,
        taxRate: 0,
        quantity: 2.5,
        lineTotal: 500,
      },
    ],
    subtotal: 500,
    discountPercent: 0,
    discountAmount: 0,
    taxRate: 0,
    taxAmount: 0,
    total: 500,
    paymentMethod: 'cash',
    paidAmount: 500,
    amountTendered: 500,
    changeDue: 0,
    returnStatus: 'completed',
  };
  assertEqual(
    formatLineItemDisplayQuantity(legacyOrder.items[0], 'en'),
    '2.5 kg',
    'Legacy order line without enteredQuantity formats accurately'
  );
  const legacyReturn = computeReturnAllocationForOrder(legacyOrder, 'refund', [
    { productId: INITIAL_PRODUCTS[0].id, quantity: 1, itemIndex: 0 },
  ]);
  assertEqual(legacyReturn.returnedSubtotal, 200, 'Legacy order partial return refund math works');

  // CSV Export / Import Round-Trip
  const csvExport = exportProductsToCsv([riceProduct, flourBagProduct, sugarProduct]);
  const csvParsed = parseProductsFromCsv(csvExport);
  assertEqual(csvParsed.errors.length, 0, 'CSV round-trip yields zero errors');
  assertEqual(csvParsed.valid.length, 3, 'CSV round-trip imports 3 products');
  const reimportedRice = csvParsed.valid[0];
  assertEqual(reimportedRice.sellingType, 'both', 'CSV preserves sellingType=both');
  assertEqual(reimportedRice.piecePrice, 3200, 'CSV preserves piecePrice');
  assertEqual(reimportedRice.weightPrice, 350, 'CSV preserves weightPrice');
  assertEqual(reimportedRice.packageSizeKg, 10, 'CSV preserves packageSizeKg');
  assertEqual(reimportedRice.packageDescription, '10kg bag', 'CSV preserves packageDescription');

  // WhatsApp Receipt Formatting
  const sampleStore: StoreSettings = {
    storeName: 'SmartBitz Store',
    address: 'Main Market',
    phone: '03001234567',
    taxNumber: '',
    receiptFooter: 'Thank you!',
    defaultTaxRate: 0,
  };
  const waText = formatWhatsAppReceiptMessage({
    shopSettings: sampleStore,
    order: dualOrder,
    customerName: 'Walk-in Customer',
    outstandingBalance: 0,
  });
  assert(
    waText.includes('1 piece (10kg bag)') &&
      waText.includes('500 g') &&
      waText.includes('Rs. 3200') &&
      waText.includes('Rs. 350'),
    'WhatsApp receipt formats both piece+packageDescription and gram lines cleanly with enteredUnitPrice'
  );

  // -------------------------------------------------------------------------
  // 9. i18n Completeness & Non-Destructive Migration Checks
  // -------------------------------------------------------------------------
  const dualKeys: (keyof typeof TRANSLATIONS.en)[] = [
    'sellingTypeLabel',
    'sellingTypePieceLabel',
    'sellingTypeWeightLabel',
    'sellingTypeBothLabel',
    'piecePriceLabel',
    'weightPricePerKgLabel',
    'packageSizeKgLabel',
    'packageDescLabel',
    'dualUnitRequiredError',
    'insufficientStockError',
  ];
  for (const k of dualKeys) {
    assert(Boolean(TRANSLATIONS.en[k]) && Boolean(TRANSLATIONS.ur[k]), `EN & UR translation present for ${String(k)}`);
  }

  const migrationSql = readRepoFile('supabase/migrations/20261130_dual_selling_units.sql');
  assert(
    migrationSql.includes('add column if not exists selling_type') &&
      migrationSql.includes('add column if not exists piece_price') &&
      migrationSql.includes('add column if not exists weight_price') &&
      migrationSql.includes('add column if not exists package_size_kg') &&
      migrationSql.includes('add column if not exists package_description'),
    'Migration adds all 5 nullable dual-unit columns cleanly'
  );
  assert(
    !/\bdrop\s+table\b|\btruncate\b|\bdelete\s+from\b/i.test(migrationSql),
    'Migration is strictly additive with zero destructive SQL'
  );

  console.log('ALL_DUAL_SELLING_UNIT_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
