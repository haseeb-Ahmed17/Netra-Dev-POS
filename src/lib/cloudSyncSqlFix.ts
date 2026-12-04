export type CloudSyncSqlFixKind =
  | 'products_null_fix'
  | 'orders_null_fix'
  | 'staff_pin_lock_fix'
  | 'schema_setup';

export interface CloudSyncSqlSources {
  schemaSql: string;
  productsFixSql: string;
  ordersFixSql: string;
  staffPinFixSql: string;
}

export interface ResolvedCloudSyncSqlFix {
  kind: CloudSyncSqlFixKind;
  migrationName: string;
  sql: string;
}

export function resolveCloudSyncSqlFix(
  error: string,
  sources: CloudSyncSqlSources
): ResolvedCloudSyncSqlFix {
  const msg = String(error || '').trim();

  const isMissingProductsTable =
    /relation\s+"?(?:public\.)?products"?\s+does not exist/i.test(msg) ||
    /Could not find the table\s+'?(?:public\.)?products'?/i.test(msg);

  const isProductsColumnOrNullError =
    !isMissingProductsTable &&
    (/qr_code|wholesale_price|min_stock|reorder_level|batch_number|branch_stock/i.test(
      msg
    ) ||
      (/relation\s+"?(?:public\.)?products"?|column\s+.*\s+of\s+'?products'?/i.test(
        msg
      ) &&
        /null value|violates not-null|23502|brand|variant|does not exist|PGRST204/i.test(
          msg
        )));

  if (isProductsColumnOrNullError) {
    return {
      kind: 'products_null_fix',
      migrationName:
        'supabase/migrations/20261204_products_sync_null_normalization.sql',
      sql: sources.productsFixSql,
    };
  }

  const isMissingOrdersTable =
    /relation\s+"?(?:public\.)?orders"?\s+does not exist/i.test(msg) ||
    /Could not find the table\s+'?(?:public\.)?orders'?/i.test(msg);

  const isOrdersColumnOrNullError =
    !isMissingOrdersTable &&
    (/paid_amount|balance_due|payment_splits|client_tx_ref|orders_payment_method_check/i.test(
      msg
    ) ||
      (/relation\s+"?(?:public\.)?orders"?|column\s+.*\s+of\s+'?orders'?/i.test(
        msg
      ) &&
        /null value|violates not-null|23502|23514|does not exist|PGRST204/i.test(
          msg
        )));

  if (isOrdersColumnOrNullError) {
    return {
      kind: 'orders_null_fix',
      migrationName:
        'supabase/migrations/20261202_orders_sync_null_normalization.sql',
      sql: sources.ordersFixSql,
    };
  }

  if (/staff_pin_lock_enabled/i.test(msg)) {
    return {
      kind: 'staff_pin_lock_fix',
      migrationName:
        'supabase/migrations/20261203_optional_staff_pin_lock.sql',
      sql: sources.staffPinFixSql,
    };
  }

  return {
    kind: 'schema_setup',
    migrationName: 'supabase/schema.sql',
    sql: sources.schemaSql,
  };
}
