import assert from 'node:assert/strict';
import test from 'node:test';

import {
  filterOrdersInRange,
  resolvePeriodWindow,
  summarizeFinancials,
  toLocalYmd,
} from '../src/lib/dashboardAnalytics.ts';
import { evaluateCashReceived } from '../src/lib/cashPayment.ts';
import { mapOrderToRow } from '../src/lib/posRepository.ts';
import type { ExpenseRecord, OrderRecord } from '../src/types.ts';

function makeOrder(overrides: Partial<OrderRecord> = {}): OrderRecord {
  return {
    id: overrides.id ?? 'ord-1',
    receiptNumber: overrides.receiptNumber ?? 'KR-2026-1001',
    createdAt: overrides.createdAt ?? new Date(2026, 11, 20, 14, 0, 0).toISOString(),
    customerName: overrides.customerName ?? 'Ali Khan',
    customerPhone: overrides.customerPhone,
    paymentMethod: overrides.paymentMethod ?? 'cash',
    items: overrides.items ?? [
      {
        productId: 'p1',
        sku: 'SKU-1',
        nameEn: 'Tea',
        nameUr: 'چائے',
        category: 'beverages',
        unitPrice: 500,
        unitCost: 300,
        taxRate: 0,
        quantity: 2,
        lineTotal: 1000,
      },
    ],
    subtotal: overrides.subtotal ?? 1000,
    discountPercent: overrides.discountPercent ?? 0,
    discountAmount: overrides.discountAmount ?? 0,
    taxRate: overrides.taxRate ?? 0,
    taxAmount: overrides.taxAmount ?? 0,
    total: overrides.total ?? 1000,
    amountTendered: overrides.amountTendered ?? 1000,
    changeDue: overrides.changeDue ?? 0,
    returnStatus: overrides.returnStatus ?? 'completed',
    refundedAmount: overrides.refundedAmount ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Phase 3A: Sales Reports date windows & preserved calculations
// ---------------------------------------------------------------------------

test('resolvePeriodWindow supports last_week as full previous Mon-Sun', () => {
  // Wed 2026-12-23 -> This week starts Mon 2026-12-21
  // Last week: Mon 2026-12-14 .. Sun 2026-12-20
  // Prev comparison week: Mon 2026-12-07 .. Sun 2026-12-13
  const now = new Date(2026, 11, 23, 15, 30, 0);
  const w = resolvePeriodWindow('last_week', '', '', now);

  assert.equal(w.startYmd, '2026-12-14');
  assert.equal(w.endYmd, '2026-12-20');
  assert.equal(w.prevStartYmd, '2026-12-07');
  assert.equal(w.prevEndYmd, '2026-12-13');

  const start = new Date(w.startMs);
  const end = new Date(w.endMs);
  assert.equal(start.getHours(), 0);
  assert.equal(start.getMinutes(), 0);
  assert.equal(start.getSeconds(), 0);
  assert.equal(end.getHours(), 23);
  assert.equal(end.getMinutes(), 59);
  assert.equal(end.getSeconds(), 59);
  assert.equal(end.getMilliseconds(), 999);
});

test('resolvePeriodWindow handles last_week when today is Sunday', () => {
  // Sun 2026-12-27 -> This week starts Mon 2026-12-21
  // Last week: Mon 2026-12-14 .. Sun 2026-12-20
  const now = new Date(2026, 11, 27, 10, 0, 0);
  const w = resolvePeriodWindow('last_week', '', '', now);
  assert.equal(w.startYmd, '2026-12-14');
  assert.equal(w.endYmd, '2026-12-20');
});

test('resolvePeriodWindow supports last_month across year rollover and leap February', () => {
  // Jan 15, 2026 -> last_month is Dec 1..31, 2025; prev is Nov 1..30, 2025
  const janNow = new Date(2026, 0, 15, 9, 0, 0);
  const decWindow = resolvePeriodWindow('last_month', '', '', janNow);
  assert.equal(decWindow.startYmd, '2025-12-01');
  assert.equal(decWindow.endYmd, '2025-12-31');
  assert.equal(decWindow.prevStartYmd, '2025-11-01');
  assert.equal(decWindow.prevEndYmd, '2025-11-30');

  // Mar 10, 2024 (leap year) -> last_month is Feb 1..29, 2024
  const marLeapNow = new Date(2024, 2, 10, 12, 0, 0);
  const febLeapWindow = resolvePeriodWindow('last_month', '', '', marLeapNow);
  assert.equal(febLeapWindow.startYmd, '2024-02-01');
  assert.equal(febLeapWindow.endYmd, '2024-02-29');
  assert.equal(febLeapWindow.prevStartYmd, '2024-01-01');
  assert.equal(febLeapWindow.prevEndYmd, '2024-01-31');
});

test('all existing timeframes and custom reversed range remain intact', () => {
  const now = new Date(2026, 11, 27, 14, 0, 0);
  assert.equal(resolvePeriodWindow('today', '', '', now).startYmd, toLocalYmd(now));
  assert.equal(resolvePeriodWindow('yesterday', '', '', now).startYmd, '2026-12-26');
  assert.equal(resolvePeriodWindow('week', '', '', now).startYmd, '2026-12-21');
  assert.equal(resolvePeriodWindow('month', '', '', now).startYmd, '2026-12-01');
  assert.equal(resolvePeriodWindow('year', '', '', now).startYmd, '2026-01-01');

  const customReversed = resolvePeriodWindow('custom', '2026-12-20', '2026-12-10', now);
  assert.equal(customReversed.startYmd, '2026-12-10');
  assert.equal(customReversed.endYmd, '2026-12-20');
});

test('last_month filtering and summarizeFinancials preserve exact profit math and exclude cancelled', () => {
  const now = new Date(2026, 11, 15, 12, 0, 0); // Dec 2026 -> last_month = Nov 2026
  const w = resolvePeriodWindow('last_month', '', '', now);

  const novStartOrder = makeOrder({
    id: 'o-nov-start',
    createdAt: new Date(2026, 10, 1, 0, 0, 0, 0).toISOString(),
    total: 1000,
    discountAmount: 100,
    taxAmount: 50,
  });
  const novEndOrder = makeOrder({
    id: 'o-nov-end',
    createdAt: new Date(2026, 10, 30, 23, 59, 59, 999).toISOString(),
    total: 500,
    items: [
      {
        productId: 'p2',
        sku: 'SKU-2',
        nameEn: 'Sugar',
        nameUr: 'چینی',
        category: 'pantry',
        unitPrice: 500,
        unitCost: 200,
        taxRate: 0,
        quantity: 1,
        lineTotal: 500,
      },
    ],
  });
  const novCancelled = makeOrder({
    id: 'o-nov-cancel',
    createdAt: new Date(2026, 10, 15, 12, 0, 0).toISOString(),
    total: 9999,
    returnStatus: 'cancelled',
  });
  const decOrder = makeOrder({
    id: 'o-dec',
    createdAt: new Date(2026, 11, 1, 0, 0, 0, 0).toISOString(),
    total: 2000,
  });

  const filtered = filterOrdersInRange(
    [novStartOrder, novEndOrder, novCancelled, decOrder],
    w.startMs,
    w.endMs
  );
  assert.deepEqual(
    filtered.map((o) => o.id),
    ['o-nov-start', 'o-nov-end', 'o-nov-cancel']
  );

  const novExpenses: ExpenseRecord[] = [
    {
      id: 'exp-1',
      title: 'Electricity',
      category: 'Electricity',
      amount: 150,
      expenseDate: '2026-11-12',
      notes: '',
      createdAt: new Date(2026, 10, 12, 10, 0, 0).toISOString(),
    },
  ];
  const summary = summarizeFinancials(filtered, novExpenses, []);
  assert.equal(summary.completedOrderCount, 2);
  assert.equal(summary.totalRevenue, 1500);
  assert.equal(summary.totalCogs, 800); // (300*2) + (200*1)
  assert.equal(summary.grossProfit, 700);
  assert.equal(summary.totalExpenses, 150);
  assert.equal(summary.netProfit, 550);
  assert.equal(summary.totalDiscounts, 100);
  assert.equal(summary.totalTax, 50);
});

// ---------------------------------------------------------------------------
// Phase 3B: Custom Cash Received evaluation & rounding
// ---------------------------------------------------------------------------

test('evaluateCashReceived handles blank, exact, arbitrary overpayment, and decimal rounding', () => {
  const blank = evaluateCashReceived('', 1250.5);
  assert.equal(blank.valid, true);
  assert.equal(blank.status, 'exact');
  assert.equal(blank.amountTendered, 1250.5);
  assert.equal(blank.changeDue, 0);

  const exact = evaluateCashReceived('375', 375);
  assert.equal(exact.valid, true);
  assert.equal(exact.status, 'exact');
  assert.equal(exact.changeDue, 0);

  // Classic floating-point case: 10.30 - 10.10 = 0.1999999999999993
  const decimal = evaluateCashReceived('10.30', 10.1);
  assert.equal(decimal.valid, true);
  assert.equal(decimal.status, 'overpaid');
  assert.equal(decimal.changeDue, 0.2);

  const large = evaluateCashReceived('20000', 14325.75);
  assert.equal(large.valid, true);
  assert.equal(large.status, 'overpaid');
  assert.equal(large.changeDue, 5674.25);
});

test('evaluateCashReceived blocks insufficient, negative, and non-numeric inputs', () => {
  const low = evaluateCashReceived('400', 550.25);
  assert.equal(low.valid, false);
  assert.equal(low.status, 'insufficient');
  assert.equal(low.shortfall, 150.25);
  assert.equal(low.changeDue, 0);

  for (const bad of ['-100', '+500', 'abc', '1e4', '100..5', 'NaN', 'Infinity', -1, NaN, Infinity]) {
    const res = evaluateCashReceived(bad, 500);
    assert.equal(res.valid, false, `Expected invalid for ${String(bad)}`);
    assert.equal(res.status, 'invalid', `Expected invalid status for ${String(bad)}`);
  }
});

// ---------------------------------------------------------------------------
// Phase 3C: Independent Customer Name & Contact Number mapping
// ---------------------------------------------------------------------------

test('mapOrderToRow persists customer_phone independently in extended payload only', () => {
  const nameOnly = makeOrder({ customerName: 'Usman', customerPhone: undefined });
  const extNameOnly = mapOrderToRow(nameOnly, 'user-1', true) as Record<string, unknown>;
  assert.equal(extNameOnly.customer_name, 'Usman');
  assert.equal(extNameOnly.customer_phone, '');

  const phoneOnly = makeOrder({ customerName: '', customerPhone: '0300-1234567' });
  const extPhoneOnly = mapOrderToRow(phoneOnly, 'user-1', true) as Record<string, unknown>;
  assert.equal(extPhoneOnly.customer_name, '');
  assert.equal(extPhoneOnly.customer_phone, '0300-1234567');

  const both = makeOrder({ customerName: 'Zainab', customerPhone: '0311-9876543' });
  const extBoth = mapOrderToRow(both, 'user-1', true) as Record<string, unknown>;
  assert.equal(extBoth.customer_name, 'Zainab');
  assert.equal(extBoth.customer_phone, '0311-9876543');

  // Legacy fallback row omits customer_phone so unmigrated DBs remain compatible
  const legacyBoth = mapOrderToRow(both, 'user-1', false) as Record<string, unknown>;
  assert.equal('customer_phone' in legacyBoth, false);
});
