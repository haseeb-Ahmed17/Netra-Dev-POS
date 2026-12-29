-- =============================================================================
-- Migration: 20261227_orders_customer_phone.sql (ADDITIVE & IDEMPOTENT)
-- Purpose:
--   Add independent optional contact number storage (customer_phone) to
--   public.orders without affecting existing customer_name, payment, return,
--   or normalization trigger behavior (20261202_orders_sync_null_normalization).
--
-- Safety Guarantees:
--   * Strictly additive & idempotent.
--   * Read-only preflight validates:
--       1. public.orders exists and is an ordinary table.
--       2. Any pre-existing customer_phone column (exact type, NOT NULL,
--          non-identity/non-generated, and NULL-safe default check).
--       3. Any pre-existing public.normalize_orders_customer_phone() function
--          (return type, language, SECURITY INVOKER, volatility, body).
--       4. Any pre-existing trg_orders_normalize_customer_phone trigger
--          (attached function OID, BEFORE INSERT OR UPDATE FOR EACH ROW,
--          enabled state, no column filter, no WHEN predicate).
--     Aborts clearly if any existing object is incompatible.
--   * Does NOT drop, truncate, reset, or rewrite existing rows or the
--     20261202_orders_sync_null_normalization trigger.
--   * Review carefully and execute manually in Supabase SQL Editor.
--   * DO NOT execute automatically from tooling.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Read-Only Preflight: public.orders, customer_phone, function & trigger
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_orders_relid oid;
  v_relkind "char";
  v_col_attnum smallint;
  v_col_type text;
  v_col_notnull boolean;
  v_col_identity "char";
  v_col_generated "char";
  v_col_has_default boolean;
  v_col_default_expr text;
  v_col_default_norm text;
  v_expected_default text := $def$''::text$def$;
  v_expected_default_bare text := $def$''$def$;
  v_fn_oid oid;
  v_fn_rec RECORD;
  v_fn_src_norm text;
  v_trg_rec RECORD;
  v_expected_tgtype integer := 23; -- ROW(1) | BEFORE(2) | INSERT(4) | UPDATE(16)
BEGIN
  v_orders_relid := pg_catalog.to_regclass('public.orders');
  IF v_orders_relid IS NULL THEN
    RAISE EXCEPTION 'Preflight aborted: expected table public.orders does not exist.';
  END IF;

  SELECT c.relkind
  INTO v_relkind
  FROM pg_catalog.pg_class AS c
  WHERE c.oid = v_orders_relid;

  IF v_relkind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Preflight aborted: public.orders is not an ordinary table (relkind=%).', v_relkind;
  END IF;

  -- 1a. Validate existing customer_phone column (if present)
  SELECT
    a.attnum,
    pg_catalog.format_type(a.atttypid, a.atttypmod),
    a.attnotnull,
    a.attidentity,
    a.attgenerated,
    (ad.oid IS NOT NULL AND ad.adbin IS NOT NULL),
    CASE
      WHEN ad.oid IS NOT NULL AND ad.adbin IS NOT NULL
        THEN pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)
      ELSE NULL
    END
  INTO
    v_col_attnum,
    v_col_type,
    v_col_notnull,
    v_col_identity,
    v_col_generated,
    v_col_has_default,
    v_col_default_expr
  FROM pg_catalog.pg_attribute AS a
  LEFT JOIN pg_catalog.pg_attrdef AS ad
    ON ad.adrelid = a.attrelid
   AND ad.adnum = a.attnum
  WHERE a.attrelid = v_orders_relid
    AND a.attname = 'customer_phone'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF v_col_attnum IS NOT NULL THEN
    IF v_col_type IS DISTINCT FROM 'text' THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible public.orders.customer_phone type (expected text, found %).', v_col_type;
    END IF;
    IF v_col_notnull IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible public.orders.customer_phone nullability (expected NOT NULL).';
    END IF;
    IF v_col_identity IS DISTINCT FROM ''::"char" THEN
      RAISE EXCEPTION 'Preflight aborted: public.orders.customer_phone must not be an identity column (attidentity=%).', v_col_identity;
    END IF;
    IF v_col_generated IS DISTINCT FROM ''::"char" THEN
      RAISE EXCEPTION 'Preflight aborted: public.orders.customer_phone must not be a generated column (attgenerated=%).', v_col_generated;
    END IF;
    IF NOT v_col_has_default OR v_col_default_expr IS NULL THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible public.orders.customer_phone default (missing required default %).', v_expected_default;
    END IF;

    v_col_default_norm := pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.btrim(v_col_default_expr)),
      '\s+',
      '',
      'g'
    );
    IF v_col_default_norm NOT IN (v_expected_default, v_expected_default_bare) THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible public.orders.customer_phone default (expected %, found %).', v_expected_default, v_col_default_expr;
    END IF;
  END IF;

  -- 1b. Validate existing public.normalize_orders_customer_phone() function (if present)
  SELECT
    p.oid,
    p.prokind,
    pg_catalog.format_type(p.prorettype, NULL) AS return_type,
    l.lanname,
    p.prosecdef,
    p.provolatile,
    p.prosrc
  INTO v_fn_rec
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
  WHERE n.nspname = 'public'
    AND p.proname = 'normalize_orders_customer_phone'
    AND p.pronargs = 0;

  IF FOUND THEN
    v_fn_oid := v_fn_rec.oid;

    IF v_fn_rec.prokind IS DISTINCT FROM 'f' THEN
      RAISE EXCEPTION 'Preflight aborted: public.normalize_orders_customer_phone() is not an ordinary function (prokind=%).', v_fn_rec.prokind;
    END IF;
    IF v_fn_rec.return_type IS DISTINCT FROM 'trigger' THEN
      RAISE EXCEPTION 'Preflight aborted: public.normalize_orders_customer_phone() has incompatible return type (expected trigger, found %).', v_fn_rec.return_type;
    END IF;
    IF v_fn_rec.lanname IS DISTINCT FROM 'plpgsql' THEN
      RAISE EXCEPTION 'Preflight aborted: public.normalize_orders_customer_phone() has incompatible language (expected plpgsql, found %).', v_fn_rec.lanname;
    END IF;
    IF v_fn_rec.prosecdef IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Preflight aborted: public.normalize_orders_customer_phone() must be SECURITY INVOKER (found SECURITY DEFINER).';
    END IF;
    IF v_fn_rec.provolatile IS DISTINCT FROM 'v' THEN
      RAISE EXCEPTION 'Preflight aborted: public.normalize_orders_customer_phone() has unexpected volatility (expected v, found %).', v_fn_rec.provolatile;
    END IF;

    v_fn_src_norm := pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.btrim(coalesce(v_fn_rec.prosrc, ''))),
      '\s+',
      ' ',
      'g'
    );
    IF v_fn_src_norm NOT IN (
      $src$begin if new.customer_phone is null then new.customer_phone := ''::text; end if; return new; end;$src$,
      $src$begin if new.customer_phone is null then new.customer_phone := ''; end if; return new; end;$src$
    ) THEN
      RAISE EXCEPTION 'Preflight aborted: existing public.normalize_orders_customer_phone() body differs from expected NULL-to-empty-string normalization; refusing to overwrite.';
    END IF;
  END IF;

  -- 1c. Validate existing trigger trg_orders_normalize_customer_phone (if present)
  SELECT
    t.tgfoid,
    t.tgtype,
    t.tgenabled,
    t.tgqual,
    coalesce(pg_catalog.array_length(t.tgattr::smallint[], 1), 0) AS attr_count
  INTO v_trg_rec
  FROM pg_catalog.pg_trigger AS t
  WHERE t.tgrelid = v_orders_relid
    AND t.tgname = 'trg_orders_normalize_customer_phone'
    AND NOT t.tgisinternal;

  IF FOUND THEN
    IF v_fn_oid IS NULL OR v_trg_rec.tgfoid IS DISTINCT FROM v_fn_oid THEN
      RAISE EXCEPTION 'Preflight aborted: existing trigger trg_orders_normalize_customer_phone is attached to an unexpected function (tgfoid=%).', v_trg_rec.tgfoid;
    END IF;
    IF v_trg_rec.tgtype IS DISTINCT FROM v_expected_tgtype THEN
      RAISE EXCEPTION 'Preflight aborted: existing trigger trg_orders_normalize_customer_phone has incompatible timing/events (expected tgtype=%, found %).', v_expected_tgtype, v_trg_rec.tgtype;
    END IF;
    IF v_trg_rec.tgenabled NOT IN ('O', 'A') THEN
      RAISE EXCEPTION 'Preflight aborted: existing trigger trg_orders_normalize_customer_phone is not enabled (tgenabled=%).', v_trg_rec.tgenabled;
    END IF;
    IF v_trg_rec.attr_count <> 0 THEN
      RAISE EXCEPTION 'Preflight aborted: existing trigger trg_orders_normalize_customer_phone is unexpectedly restricted to % column(s).', v_trg_rec.attr_count;
    END IF;
    IF v_trg_rec.tgqual IS NOT NULL THEN
      RAISE EXCEPTION 'Preflight aborted: existing trigger trg_orders_normalize_customer_phone has an unexpected WHEN predicate.';
    END IF;
  END IF;

  -- 1d. Confirm 20261202 normalization trigger is left intact (informational only)
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS t
    WHERE t.tgrelid = v_orders_relid
      AND t.tgname = 'trg_orders_normalize_optional_defaults'
      AND NOT t.tgisinternal
  ) THEN
    RAISE NOTICE 'Note: trg_orders_normalize_optional_defaults (20261202) was not found on public.orders; continuing without modifying it.';
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Conditional Additive Column
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_orders_relid oid := pg_catalog.to_regclass('public.orders');
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = v_orders_relid
      AND a.attname = 'customer_phone'
      AND a.attnum > 0
      AND NOT a.attisdropped
  ) THEN
    ALTER TABLE public.orders
      ADD COLUMN customer_phone text NOT NULL DEFAULT ''::text;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Dedicated NULL-to-empty-string Trigger (leaves 20261202 trigger untouched)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.normalize_orders_customer_phone()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.customer_phone IS NULL THEN
    NEW.customer_phone := ''::text;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_orders_customer_phone() FROM PUBLIC, anon;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_trigger AS t
    JOIN pg_catalog.pg_class AS c ON c.oid = t.tgrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'orders'
      AND t.tgname = 'trg_orders_normalize_customer_phone'
      AND NOT t.tgisinternal
  ) THEN
    CREATE TRIGGER trg_orders_normalize_customer_phone
      BEFORE INSERT OR UPDATE ON public.orders
      FOR EACH ROW
      EXECUTE FUNCTION public.normalize_orders_customer_phone();
  END IF;
END $$;

COMMIT;
