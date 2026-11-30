-- ============================================================================
-- SmartBitz POS: Dual Selling Unit System (Per Piece, Per Weight, Both)
-- Additive-only migration: preserves all existing products & historical orders.
-- ============================================================================

alter table public.products
  add column if not exists selling_type text
    check (selling_type is null or selling_type in ('piece', 'weight', 'both'));

alter table public.products
  add column if not exists piece_price numeric;

alter table public.products
  add column if not exists weight_price numeric;

alter table public.products
  add column if not exists package_size_kg numeric(12,3);

alter table public.products
  add column if not exists package_description text;
