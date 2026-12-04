-- =============================================================================
-- Migration: 20261204_products_sync_null_normalization.sql (ADDITIVE & IDEMPOTENT)
-- Purpose:
--   Fix "null value in column qr_code of relation products violates not-null
--   constraint" (SQLSTATE 23502) and protect peer optional NOT NULL columns on
--   public.products from explicit NULL values sent by cached PWA clients.
--
-- Design & Business Purpose:
--   * In 20261124_commercial_pos_suite.sql, optional product text/numeric/jsonb
--     attributes (qr_code, brand, variant, wholesale_price, min_stock,
--     reorder_level, batch_number, branch_stock) use NOT NULL with safe defaults
--     ('', 0, 5, 10, '{}'::jsonb). Unassigned qr_code is represented as '' and
--     mapped to undefined in the POS frontend.
--   * PostgreSQL ignores column DEFAULT values when an INSERT/UPSERT explicitly
--     supplies NULL. Normalizing NULL -> schema default in a BEFORE INSERT OR
--     UPDATE trigger preserves NOT NULL integrity and prevents sync failures
--     even for older cached clients without altering or deleting existing rows.
--
-- Safety Guarantees:
--   * Additive & idempotent ONLY: does NOT drop triggers, policies,
--     constraints, columns, or tables, and never resets or deletes any rows.
--   * NEVER invents defaults for required identity/business columns (id,
--     user_id, sku, barcode, name_en, name_ur, category, price) or truly
--     nullable columns (expiry_date, branch_id, selling_type, piece_price,
--     weight_price, package_size_kg, package_description).
-- =============================================================================

begin;

alter table if exists public.products add column if not exists qr_code text not null default '';
alter table if exists public.products add column if not exists brand text not null default '';
alter table if exists public.products add column if not exists variant text not null default '';
alter table if exists public.products add column if not exists wholesale_price numeric not null default 0;
alter table if exists public.products add column if not exists min_stock numeric(12,3) not null default 5;
alter table if exists public.products add column if not exists reorder_level numeric(12,3) not null default 10;
alter table if exists public.products add column if not exists batch_number text not null default '';
alter table if exists public.products add column if not exists expiry_date date;
alter table if exists public.products add column if not exists branch_id text;
alter table if exists public.products add column if not exists branch_stock jsonb not null default '{}'::jsonb;

alter table if exists public.products alter column qr_code set default '';
alter table if exists public.products alter column brand set default '';
alter table if exists public.products alter column variant set default '';
alter table if exists public.products alter column wholesale_price set default 0;
alter table if exists public.products alter column min_stock set default 5;
alter table if exists public.products alter column reorder_level set default 10;
alter table if exists public.products alter column batch_number set default '';
alter table if exists public.products alter column branch_stock set default '{}'::jsonb;

create or replace function public.normalize_products_optional_defaults()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  -- Optional text columns with schema default ''
  if new.qr_code is null then
    new.qr_code := '';
  end if;

  if new.brand is null then
    new.brand := '';
  end if;

  if new.variant is null then
    new.variant := '';
  end if;

  if new.batch_number is null then
    new.batch_number := '';
  end if;

  if new.image_url is null then
    new.image_url := '';
  end if;

  if new.selling_unit is null or btrim(new.selling_unit) = '' then
    new.selling_unit := 'piece';
  end if;

  -- Optional numeric / jsonb / timestamp columns with schema defaults
  if new.wholesale_price is null then
    new.wholesale_price := 0;
  end if;

  if new.cost_price is null then
    new.cost_price := 0;
  end if;

  if new.tax_rate is null then
    new.tax_rate := 0;
  end if;

  if new.stock is null then
    new.stock := 0;
  end if;

  if new.min_stock is null then
    new.min_stock := 5;
  end if;

  if new.reorder_level is null then
    new.reorder_level := 10;
  end if;

  if new.branch_stock is null or jsonb_typeof(new.branch_stock) <> 'object' then
    new.branch_stock := '{}'::jsonb;
  end if;

  if new.created_at is null then
    new.created_at := now();
  end if;

  return new;
end;
$$;

revoke all on function public.normalize_products_optional_defaults() from public, anon;

do $$
begin
  if not exists (
    select 1
    from pg_trigger t
    join pg_class c on c.oid = t.tgrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public'
      and c.relname = 'products'
      and t.tgname = 'trg_products_normalize_optional_defaults'
      and not t.tgisinternal
  ) then
    create trigger trg_products_normalize_optional_defaults
      before insert or update on public.products
      for each row
      execute function public.normalize_products_optional_defaults();
  end if;
end $$;

commit;
