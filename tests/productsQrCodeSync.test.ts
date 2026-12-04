import fs from 'node:fs';
import path from 'node:path';
import { INITIAL_PRODUCTS } from '../src/data/initialData';
import { resolveCloudSyncSqlFix } from '../src/lib/cloudSyncSqlFix';
import { mapProductToRow } from '../src/lib/posRepository';
import { buildProductQrPayload } from '../src/lib/barcodeScanner';
import type { Product } from '../src/types';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message}\n  Expected: ${String(expected)}\n  Actual:   ${String(actual)}`
    );
  }
}

async function runTests(): Promise<void> {
  const userId = '545272ea-f356-4263-83ca-542f236830b8';

  // 1. All starter products serialize without explicit NULL on NOT NULL extended columns
  for (const starter of INITIAL_PRODUCTS) {
    for (const tier of ['dual_unit', 'extended', 'selling_unit', 'core'] as const) {
      const row = mapProductToRow(starter, userId, tier) as Record<string, unknown>;
      assert(row.id === starter.id, `id preserved for ${starter.id} (${tier})`);
      assert(row.user_id === userId, `user_id preserved for ${starter.id} (${tier})`);
      assert(typeof row.sku === 'string', `sku is non-null string (${tier})`);
      assert(typeof row.barcode === 'string', `barcode is non-null string (${tier})`);
      if (tier === 'dual_unit' || tier === 'extended') {
        assertEqual(row.qr_code, '', `starter product qr_code defaults to '' (${tier})`);
        assertEqual(row.brand, '', `starter product brand defaults to '' (${tier})`);
        assertEqual(row.variant, '', `starter product variant defaults to '' (${tier})`);
        assertEqual(row.wholesale_price, 0, `starter product wholesale_price defaults to 0 (${tier})`);
        assertEqual(row.batch_number, '', `starter product batch_number defaults to '' (${tier})`);
        assert(
          row.branch_stock !== null && typeof row.branch_stock === 'object',
          `starter product branch_stock is non-null object (${tier})`
        );
      }
    }
  }

  // 2. Product with undefined/whitespace qrCode never sends NULL, while explicit qrCode is preserved cleanly
  const minimalProduct: Product = {
    id: 'prod-minimal-1',
    sku: 'SKU-MIN-1',
    barcode: '8961000011111',
    qrCode: undefined,
    nameEn: 'Plain Sugar 1kg',
    nameUr: 'سادہ چینی 1 کلو',
    category: 'pantry',
    price: 165,
    cost: 150,
    taxRate: 0,
    sellingUnit: 'kg',
    stock: 25,
    image: '',
  };

  const minimalRow = mapProductToRow(minimalProduct, userId, 'dual_unit') as Record<string, unknown>;
  assertEqual(minimalRow.qr_code, '', 'undefined qrCode maps to empty string');
  assertEqual(minimalRow.brand, '', 'undefined brand maps to empty string');
  assertEqual(minimalRow.variant, '', 'undefined variant maps to empty string');
  assertEqual(minimalRow.wholesale_price, 0, 'undefined wholesalePrice maps to 0');
  assertEqual(minimalRow.batch_number, '', 'undefined batchNumber maps to empty string');
  assertEqual(minimalRow.min_stock, 5, 'undefined minStock maps to 5');
  assertEqual(minimalRow.reorder_level, 10, 'undefined reorderLevel maps to 10');
  assertEqual(minimalRow.expiry_date, null, 'nullable expiry_date stays null when unset');
  assertEqual(minimalRow.branch_id, null, 'nullable branch_id stays null when unset');

  const withQrProduct: Product = {
    ...minimalProduct,
    id: 'prod-with-qr-1',
    qrCode: '  QR-SUGAR-1KG  ',
    brand: 'Khaas',
    variant: '1kg Pack',
    wholesalePrice: 158,
    batchNumber: 'BATCH-2026-12',
    branchStock: { main: 25 },
  };
  const withQrRow = mapProductToRow(withQrProduct, userId, 'dual_unit') as Record<string, unknown>;
  assertEqual(withQrRow.qr_code, 'QR-SUGAR-1KG', 'populated qrCode is trimmed and preserved');
  assertEqual(withQrRow.brand, 'Khaas', 'populated brand preserved');
  assertEqual(withQrRow.variant, '1kg Pack', 'populated variant preserved');
  assertEqual(withQrRow.wholesale_price, 158, 'populated wholesale_price preserved');
  assertEqual(withQrRow.batch_number, 'BATCH-2026-12', 'populated batch_number preserved');
  assertEqual(
    buildProductQrPayload({
      id: minimalProduct.id,
      sku: minimalProduct.sku,
      barcode: minimalProduct.barcode,
      qrCode: minimalProduct.qrCode,
    }),
    'SBZ-P:8961000011111',
    'QR sticker falls back to SBZ-P barcode token when qrCode is empty'
  );
  assertEqual(
    buildProductQrPayload({
      id: withQrProduct.id,
      sku: withQrProduct.sku,
      barcode: withQrProduct.barcode,
      qrCode: 'QR-SUGAR-1KG',
    }),
    'QR-SUGAR-1KG',
    'Barcode/QR sticker payload continues prioritizing qrCode when set'
  );

  // 3. Error-aware View SQL Fix resolution
  const schemaSql = fs.readFileSync(path.resolve(process.cwd(), 'supabase/schema.sql'), 'utf8');
  const productsFixSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261204_products_sync_null_normalization.sql'),
    'utf8'
  );
  const ordersFixSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261202_orders_sync_null_normalization.sql'),
    'utf8'
  );
  const staffPinFixSql = fs.readFileSync(
    path.resolve(process.cwd(), 'supabase/migrations/20261203_optional_staff_pin_lock.sql'),
    'utf8'
  );

  const sources = { schemaSql, productsFixSql, ordersFixSql, staffPinFixSql };

  const qrNullErrFix = resolveCloudSyncSqlFix(
    'null value in column "qr_code" of relation "products" violates not-null constraint',
    sources
  );
  assertEqual(qrNullErrFix.kind, 'products_null_fix', 'qr_code null violation resolves products SQL fix');
  assertEqual(
    qrNullErrFix.migrationName,
    'supabase/migrations/20261204_products_sync_null_normalization.sql',
    'qr_code fix references 20261204 migration'
  );
  assertEqual(qrNullErrFix.sql, productsFixSql, 'qr_code fix outputs full 20261204 SQL');

  const brandNullErrFix = resolveCloudSyncSqlFix(
    'null value in column "brand" of relation "products" violates not-null constraint',
    sources
  );
  assertEqual(brandNullErrFix.kind, 'products_null_fix', 'products brand null violation resolves products SQL fix');

  const orderNullErrFix = resolveCloudSyncSqlFix(
    'null value in column "paid_amount" of relation "orders" violates not-null constraint',
    sources
  );
  assertEqual(orderNullErrFix.kind, 'orders_null_fix', 'orders null violation resolves orders SQL fix');

  const staffPinErrFix = resolveCloudSyncSqlFix(
    "Could not find the 'staff_pin_lock_enabled' column of 'store_settings' in the schema cache",
    sources
  );
  assertEqual(staffPinErrFix.kind, 'staff_pin_lock_fix', 'staff_pin_lock_enabled error resolves 20261203 SQL fix');

  const missingTableFix = resolveCloudSyncSqlFix(
    'relation "public.products" does not exist',
    sources
  );
  assertEqual(missingTableFix.kind, 'schema_setup', 'missing products table still resolves schema.sql');

  const genericPermFix = resolveCloudSyncSqlFix(
    'permission denied for table products',
    sources
  );
  assertEqual(genericPermFix.kind, 'schema_setup', 'generic permission error still resolves schema.sql');

  // 4. Additive & idempotent SQL invariants on 20261204 migration
  assert(
    !/\bdrop\s+(table|column|trigger|policy|constraint)\b|\bdelete\s+from|\btruncate\b/i.test(
      productsFixSql
    ),
    '20261204 migration is strictly additive and never drops or deletes records'
  );
  assert(
    productsFixSql.includes("alter table if exists public.products add column if not exists qr_code text not null default '';") &&
      productsFixSql.includes('before insert or update on public.products') &&
      productsFixSql.includes('if new.qr_code is null then\n    new.qr_code := \'\';\n  end if;') &&
      productsFixSql.includes('if new.brand is null then') &&
      productsFixSql.includes('if new.variant is null then') &&
      productsFixSql.includes('if new.wholesale_price is null then') &&
      productsFixSql.includes('if new.batch_number is null then') &&
      productsFixSql.includes('if new.branch_stock is null'),
    '20261204 migration defines idempotent columns, defaults, and BEFORE INSERT OR UPDATE normalization trigger'
  );
  assert(
    !/new\.(id|user_id|sku|barcode|name_en|name_ur|category|price|expiry_date|branch_id|selling_type|piece_price|weight_price|package_size_kg|package_description)\s*:=/i.test(
      productsFixSql
    ),
    '20261204 migration never fabricates required business fields or overrides truly nullable columns'
  );

  // 5. CloudSyncBanner uses resolveCloudSyncSqlFix & copies activeSqlFix.sql
  const bannerSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/CloudSyncBanner.tsx'),
    'utf8'
  );
  assert(
    bannerSource.includes('resolveCloudSyncSqlFix') &&
      bannerSource.includes('20261204_products_sync_null_normalization.sql?raw') &&
      bannerSource.includes('navigator.clipboard.writeText(activeSqlFix.sql)') &&
      bannerSource.includes('{activeSqlFix.sql}'),
    'CloudSyncBanner displays and copies activeSqlFix.sql'
  );

  console.log('ALL_PRODUCTS_QR_CODE_SYNC_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
