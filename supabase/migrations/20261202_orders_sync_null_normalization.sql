-- =============================================================================
-- Migration: 20261202_orders_sync_null_normalization.sql (ADDITIVE & IDEMPOTENT)
-- Purpose:
--   Compatibility safety net for older cached PWA clients that may submit
--   explicit NULL values for optional NOT NULL columns on public.orders that
--   already have schema-compatible defaults.
--
-- Safety Guarantees:
--   * Additive & idempotent ONLY: does NOT drop existing triggers, policies,
--     constraints, or tables, and preserves existing payment_splits triggers.
--   * NEVER invents or assigns defaults for critical identity/tenant/business
--     columns (id, user_id, receipt_number, payment_method).
--   * Derives NULL paid_amount / balance_due unambiguously from total,
--     payment_method, payment_splits, amount_tendered, and any non-NULL
--     counterpart rather than blindly zeroing financial amounts.
--   * Review carefully and execute manually in Supabase SQL Editor.
-- =============================================================================

begin;

create or replace function public.normalize_orders_optional_defaults()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_positive_total numeric;
  v_had_amount_tendered boolean;
  v_tendered numeric;
  v_split_non_udhaar numeric := 0;
begin
  -- Timestamps & text/jsonb NOT NULL columns with schema defaults
  if new.created_at is null then
    new.created_at := now();
  end if;

  if new.customer_name is null then
    new.customer_name := '';
  end if;

  if new.items is null or jsonb_typeof(new.items) <> 'array' then
    new.items := '[]'::jsonb;
  end if;

  if new.payment_splits is null or jsonb_typeof(new.payment_splits) <> 'array' then
    new.payment_splits := '[]'::jsonb;
  end if;

  if new.cancellation_reason is null then
    new.cancellation_reason := '';
  end if;

  if new.cancelled_by is null then
    new.cancelled_by := '';
  end if;

  if new.branch_name is null then
    new.branch_name := '';
  end if;

  if new.cashier_name is null then
    new.cashier_name := '';
  end if;

  if new.discount_mode is null or btrim(new.discount_mode) = '' then
    new.discount_mode := 'percent';
  end if;

  -- Numeric NOT NULL columns with DEFAULT 0
  if new.subtotal is null then
    new.subtotal := 0;
  end if;

  if new.discount_percent is null then
    new.discount_percent := 0;
  end if;

  if new.discount_amount is null then
    new.discount_amount := 0;
  end if;

  if new.tax_rate is null then
    new.tax_rate := 0;
  end if;

  if new.tax_amount is null then
    new.tax_amount := 0;
  end if;

  if new.total is null then
    new.total := 0;
  end if;

  if new.change_due is null then
    new.change_due := 0;
  end if;

  -- Capture whether amount_tendered was explicitly supplied BEFORE normalizing NULL -> 0,
  -- then derive NULL paid_amount / balance_due unambiguously from order payment data.
  v_had_amount_tendered := (new.amount_tendered is not null);
  v_tendered := greatest(0, round(coalesce(new.amount_tendered, 0)::numeric, 2));

  if new.paid_amount is null or new.balance_due is null then
    v_positive_total := greatest(0, round(coalesce(new.total, 0)::numeric, 2));

    if new.paid_amount is not null and new.balance_due is null then
      new.balance_due := greatest(0, round((v_positive_total - greatest(0, new.paid_amount::numeric))::numeric, 2));
    elsif new.paid_amount is null and new.balance_due is not null then
      new.paid_amount := greatest(0, round((v_positive_total - greatest(0, new.balance_due::numeric))::numeric, 2));
    else
      if jsonb_typeof(new.payment_splits) = 'array' and jsonb_array_length(new.payment_splits) > 0 then
        -- PaymentSplit JSON shape in src/types.ts: { method: PaymentMethod, amount: number, reference?: string }
        select coalesce(
          sum(
            case
              when jsonb_typeof(elem) = 'object'
                   and coalesce(elem ->> 'method', '') <> 'udhaar'
                   and btrim(coalesce(elem ->> 'amount', '')) ~ '^-?\d+(\.\d+)?$'
                then greatest(0, (btrim(elem ->> 'amount'))::numeric)
              else 0
            end
          ),
          0
        )
        into v_split_non_udhaar
        from jsonb_array_elements(new.payment_splits) as elem;

        new.paid_amount := least(v_positive_total, greatest(0, round(v_split_non_udhaar::numeric, 2)));
        new.balance_due := greatest(0, round((v_positive_total - new.paid_amount)::numeric, 2));
      elsif new.payment_method = 'udhaar' then
        new.paid_amount := least(v_positive_total, v_tendered);
        new.balance_due := greatest(0, round((v_positive_total - new.paid_amount)::numeric, 2));
      else
        if v_had_amount_tendered and v_tendered > 0 and v_tendered < v_positive_total then
          new.paid_amount := v_tendered;
          new.balance_due := greatest(0, round((v_positive_total - v_tendered)::numeric, 2));
        else
          new.paid_amount := v_positive_total;
          new.balance_due := 0;
        end if;
      end if;
    end if;
  end if;

  if new.amount_tendered is null then
    new.amount_tendered := 0;
  end if;

  return new;
end;
$$;

revoke all on function public.normalize_orders_optional_defaults() from public, anon;

do $$
begin
  if not exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'orders'
      and t.tgname = 'trg_orders_normalize_optional_defaults'
      and not t.tgisinternal
  ) then
    create trigger trg_orders_normalize_optional_defaults
      before insert or update on public.orders
      for each row
      execute function public.normalize_orders_optional_defaults();
  end if;
end $$;

commit;
