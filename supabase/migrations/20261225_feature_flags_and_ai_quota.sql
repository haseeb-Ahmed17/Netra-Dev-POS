-- =============================================================================
-- Migration: 20261225_feature_flags_and_ai_quota.sql
-- Purpose:
--   1. Add per-tenant feature_flags (jsonb NOT NULL DEFAULT '{}'::jsonb) and
--      optional ai_daily_limit (integer NULL; NULL = server default, 0 = disabled)
--      to public.subscriptions.
--   2. Create public.ai_usage_daily and public.ai_quota_reservations tables
--      with NO foreign keys to auth.users so historical AI usage records are
--      preserved even if an auth account is deleted.
--      NOTE: Orphaned usage records may remain after account deletion and
--      should be handled by a future scheduled retention policy.
--   3. Create four atomic SECURITY INVOKER RPC functions accessible strictly
--      by service_role (never PUBLIC, anon, or authenticated):
--        - public.reserve_ai_daily_quota(uuid, uuid, integer, date)
--        - public.commit_ai_daily_quota(uuid, uuid)
--        - public.refund_ai_daily_quota(uuid, uuid)
--        - public.get_ai_daily_quota_usage(uuid, integer, date)
--
-- Backend Contract Parity (serverAiAssistant.ts / serverApp.ts):
--   * reserve_ai_daily_quota returns:
--       (allowed, status, usage_date, used_count, remaining_count, daily_limit, already_reserved)
--     statuses: 'reserved' | 'committed' | 'refunded' | 'limit_reached' |
--               'disabled' | 'cross_tenant_conflict'
--   * commit_ai_daily_quota returns:
--       (ok, status, usage_date, used_count, remaining_count)
--     statuses: 'committed' | 'already_committed' | 'already_refunded' |
--               'cross_tenant_conflict' | 'not_found'
--   * refund_ai_daily_quota returns:
--       (ok, status, usage_date, used_count, remaining_count)
--     statuses: 'refunded' | 'already_refunded' | 'already_committed' |
--               'cross_tenant_conflict' | 'not_found'
--   * get_ai_daily_quota_usage returns:
--       (usage_date, used_count, remaining_count, daily_limit)
--   * NULL daily limit means configured server default (subscriptions.ai_daily_limit
--     if non-NULL, else 50), NEVER 0. Only an explicit 0 disables AI.
--   * Strict canonical lock order across reserve/commit/refund prevents deadlocks:
--       pg_advisory_xact_lock(user_id, usage_date)
--         -> ai_quota_reservations (request_id) FOR UPDATE
--         -> ai_usage_daily (user_id, usage_date) FOR UPDATE
--
-- SAFETY:
--   - Additive and idempotent. Does NOT drop, truncate, or alter existing data.
--   - Read-only preflight validates existing columns, defaults, CHECK constraints,
--     primary keys, indexes, foreign keys, RLS state/policies, direct ACL grants,
--     effective privileges, and existing RPC function signatures/return shapes.
--   - Aborts clearly without destructive changes if anything is incompatible.
--   - DO NOT run automatically from application code. Review and execute
--     manually in Supabase SQL Editor when approved.
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- 1. Read-Only Preflight: Existing public.subscriptions Columns & Constraints
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_sub_relid oid;
  v_relkind "char";
  v_col RECORD;
  v_default_norm text;
  v_con RECORD;
  v_condef_norm text;
  v_expected_jsonb_default text := $def$'{}'::jsonb$def$;
  v_expected_jsonb_default_bare text := $def$'{}'$def$;
BEGIN
  v_sub_relid := pg_catalog.to_regclass('public.subscriptions');
  IF v_sub_relid IS NULL THEN
    RAISE EXCEPTION 'Preflight aborted: public.subscriptions table does not exist.';
  END IF;

  SELECT c.relkind INTO v_relkind
  FROM pg_catalog.pg_class AS c
  WHERE c.oid = v_sub_relid;
  IF v_relkind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Preflight aborted: public.subscriptions is not an ordinary table (relkind=%).', v_relkind;
  END IF;

  -- Check feature_flags if it already exists
  SELECT
    pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
    a.attnotnull AS is_notnull,
    a.attidentity AS identity_kind,
    a.attgenerated AS generated_kind,
    (ad.oid IS NOT NULL AND ad.adbin IS NOT NULL) AS has_default,
    CASE
      WHEN ad.oid IS NOT NULL AND ad.adbin IS NOT NULL
        THEN pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)
      ELSE NULL
    END AS default_expr
  INTO v_col
  FROM pg_catalog.pg_attribute AS a
  LEFT JOIN pg_catalog.pg_attrdef AS ad
    ON ad.adrelid = a.attrelid
   AND ad.adnum = a.attnum
  WHERE a.attrelid = v_sub_relid
    AND a.attname = 'feature_flags'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF FOUND THEN
    IF v_col.col_type IS DISTINCT FROM 'jsonb' THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.feature_flags has incompatible type "%" (expected jsonb).', v_col.col_type;
    END IF;
    IF v_col.is_notnull IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.feature_flags must be NOT NULL.';
    END IF;
    IF v_col.identity_kind IS DISTINCT FROM ''::"char" OR v_col.generated_kind IS DISTINCT FROM ''::"char" THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.feature_flags must be an ordinary column.';
    END IF;
    IF NOT v_col.has_default OR v_col.default_expr IS NULL THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.feature_flags is missing required default %.', v_expected_jsonb_default;
    END IF;
    v_default_norm := pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.btrim(v_col.default_expr)),
      '\s+',
      '',
      'g'
    );
    IF v_default_norm NOT IN (v_expected_jsonb_default, v_expected_jsonb_default_bare) THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.feature_flags has unexpected default "%" (expected %).', v_col.default_expr, v_expected_jsonb_default;
    END IF;
  END IF;

  -- Check CHECK constraints named or referencing feature_flags
  FOR v_con IN
    SELECT
      con.conname,
      con.convalidated,
      pg_catalog.pg_get_constraintdef(con.oid, false) AS condef
    FROM pg_catalog.pg_constraint AS con
    WHERE con.conrelid = v_sub_relid
      AND con.contype = 'c'
      AND (
        con.conname = 'subscriptions_feature_flags_is_object'
        OR pg_catalog.pg_get_constraintdef(con.oid, false) ILIKE '%feature_flags%'
      )
  LOOP
    IF v_con.convalidated IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Preflight aborted: CHECK constraint "%" on public.subscriptions.feature_flags is NOT VALID.', v_con.conname;
    END IF;
    v_condef_norm := pg_catalog.regexp_replace(
      pg_catalog.lower(v_con.condef),
      '[\s\(\)]+',
      '',
      'g'
    );
    IF v_condef_norm NOT IN (
      $chk$checkjsonb_typeoffeature_flags='object'::text$chk$,
      $chk$checkjsonb_typeoffeature_flags='object'$chk$
    ) THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible CHECK constraint "%" on public.subscriptions.feature_flags: %', v_con.conname, v_con.condef;
    END IF;
  END LOOP;

  -- Check ai_daily_limit if it already exists
  SELECT
    pg_catalog.format_type(a.atttypid, a.atttypmod) AS col_type,
    a.attnotnull AS is_notnull,
    a.attidentity AS identity_kind,
    a.attgenerated AS generated_kind,
    (ad.oid IS NOT NULL AND ad.adbin IS NOT NULL) AS has_default,
    CASE
      WHEN ad.oid IS NOT NULL AND ad.adbin IS NOT NULL
        THEN pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)
      ELSE NULL
    END AS default_expr
  INTO v_col
  FROM pg_catalog.pg_attribute AS a
  LEFT JOIN pg_catalog.pg_attrdef AS ad
    ON ad.adrelid = a.attrelid
   AND ad.adnum = a.attnum
  WHERE a.attrelid = v_sub_relid
    AND a.attname = 'ai_daily_limit'
    AND a.attnum > 0
    AND NOT a.attisdropped;

  IF FOUND THEN
    IF v_col.col_type IS DISTINCT FROM 'integer' THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.ai_daily_limit has incompatible type "%" (expected integer).', v_col.col_type;
    END IF;
    IF v_col.is_notnull IS DISTINCT FROM false THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.ai_daily_limit must be nullable (NULL = server default, 0 = disabled).';
    END IF;
    IF v_col.identity_kind IS DISTINCT FROM ''::"char" OR v_col.generated_kind IS DISTINCT FROM ''::"char" THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.ai_daily_limit must be an ordinary column.';
    END IF;
    IF v_col.has_default OR v_col.default_expr IS NOT NULL THEN
      RAISE EXCEPTION 'Preflight aborted: public.subscriptions.ai_daily_limit must have NO default (found "%").', coalesce(v_col.default_expr, '<present>');
    END IF;
  END IF;

  -- Check CHECK constraints named or referencing ai_daily_limit
  FOR v_con IN
    SELECT
      con.conname,
      con.convalidated,
      pg_catalog.pg_get_constraintdef(con.oid, false) AS condef
    FROM pg_catalog.pg_constraint AS con
    WHERE con.conrelid = v_sub_relid
      AND con.contype = 'c'
      AND (
        con.conname = 'subscriptions_ai_daily_limit_bounds'
        OR pg_catalog.pg_get_constraintdef(con.oid, false) ILIKE '%ai_daily_limit%'
      )
  LOOP
    IF v_con.convalidated IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'Preflight aborted: CHECK constraint "%" on public.subscriptions.ai_daily_limit is NOT VALID.', v_con.conname;
    END IF;
    v_condef_norm := pg_catalog.regexp_replace(
      pg_catalog.lower(v_con.condef),
      '[\s\(\)]+',
      '',
      'g'
    );
    IF v_condef_norm NOT IN (
      'checkai_daily_limitisnullorai_daily_limit>=0andai_daily_limit<=5000',
      'checkai_daily_limitisnullorai_daily_limit<=5000andai_daily_limit>=0'
    ) THEN
      RAISE EXCEPTION 'Preflight aborted: incompatible CHECK constraint "%" on public.subscriptions.ai_daily_limit: %', v_con.conname, v_con.condef;
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 2. Read-Only Preflight: Existing AI Quota Tables (if present)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_relid oid;
  v_relkind "char";
  v_col_count integer;
  v_bad_col RECORD;
  v_pk_cols text[];
  v_fk_count integer;
  v_con RECORD;
  v_chk_count integer;
  v_condef_norm text;
  v_idx_rec RECORD;
  v_rls boolean;
  v_pol RECORD;
  v_direct_bad_acl integer;
BEGIN
  -- 2a. Validate public.ai_usage_daily (if already present)
  v_relid := pg_catalog.to_regclass('public.ai_usage_daily');
  IF v_relid IS NOT NULL THEN
    SELECT c.relkind, c.relrowsecurity
    INTO v_relkind, v_rls
    FROM pg_catalog.pg_class AS c
    WHERE c.oid = v_relid;

    IF v_relkind IS DISTINCT FROM 'r' THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily is not an ordinary table (relkind=%).', v_relkind;
    END IF;

    SELECT pg_catalog.count(*) INTO v_col_count
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = v_relid AND a.attnum > 0 AND NOT a.attisdropped;
    IF v_col_count <> 4 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily has % columns (expected 4).', v_col_count;
    END IF;

    -- Exact column types, nullability, identity/generated, and defaults
    SELECT a.attname AS col_name
    INTO v_bad_col
    FROM pg_catalog.pg_attribute AS a
    LEFT JOIN pg_catalog.pg_attrdef AS ad
      ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid = v_relid
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND NOT (
        a.attidentity = ''::"char"
        AND a.attgenerated = ''::"char"
        AND (
          (a.attname = 'user_id'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'uuid'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'usage_date'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'date'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'used_count'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'integer'
            AND a.attnotnull = true
            AND ad.adbin IS NOT NULL
            AND pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)), '\s+', '', 'g') = '0')
          OR (a.attname = 'updated_at'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
            AND a.attnotnull = true
            AND ad.adbin IS NOT NULL
            AND pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)), '\s+', '', 'g') IN ('now()', 'current_timestamp'))
        )
      )
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily column "%" does not match expected type/nullability/default.', v_bad_col.col_name;
    END IF;

    -- PK columns & index
    SELECT pg_catalog.array_agg(a.attname::text ORDER BY k.ord) INTO v_pk_cols
    FROM pg_catalog.pg_constraint AS con
    CROSS JOIN LATERAL pg_catalog.unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
    WHERE con.conrelid = v_relid AND con.contype = 'p';
    IF v_pk_cols IS DISTINCT FROM ARRAY['user_id', 'usage_date']::text[] THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily PK is % (expected [user_id, usage_date]).', v_pk_cols;
    END IF;

    -- Zero foreign keys (no-FK design)
    SELECT pg_catalog.count(*) INTO v_fk_count
    FROM pg_catalog.pg_constraint AS con
    WHERE con.conrelid = v_relid AND con.contype = 'f';
    IF v_fk_count > 0 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily must not have foreign keys (found %).', v_fk_count;
    END IF;

    -- CHECK constraints must have exactly 1 validated constraint matching used_count >= 0
    v_chk_count := 0;
    FOR v_con IN
      SELECT
        con.conname,
        con.convalidated,
        pg_catalog.pg_get_constraintdef(con.oid, false) AS condef
      FROM pg_catalog.pg_constraint AS con
      WHERE con.conrelid = v_relid AND con.contype = 'c'
    LOOP
      v_chk_count := v_chk_count + 1;
      IF v_con.convalidated IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Preflight aborted: CHECK constraint "%" on public.ai_usage_daily is NOT VALID.', v_con.conname;
      END IF;
      v_condef_norm := pg_catalog.regexp_replace(pg_catalog.lower(v_con.condef), '[\s\(\)]+', '', 'g');
      IF v_condef_norm <> 'checkused_count>=0' THEN
        RAISE EXCEPTION 'Preflight aborted: incompatible CHECK constraint "%" on public.ai_usage_daily: %', v_con.conname, v_con.condef;
      END IF;
    END LOOP;
    IF v_chk_count <> 1 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily must have exactly 1 validated CHECK constraint (used_count >= 0); found %.', v_chk_count;
    END IF;

    -- Verify RLS enabled and every policy is strictly service_role ALL (true / true)
    IF NOT coalesce(v_rls, false) THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily must have RLS enabled.';
    END IF;

    FOR v_pol IN
      SELECT policyname, permissive, cmd, roles, qual, with_check
      FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'ai_usage_daily'
    LOOP
      IF v_pol.permissive IS DISTINCT FROM 'PERMISSIVE'
         OR v_pol.cmd IS DISTINCT FROM 'ALL'
         OR v_pol.roles IS DISTINCT FROM ARRAY['service_role']::name[]
         OR pg_catalog.regexp_replace(pg_catalog.lower(coalesce(v_pol.qual, '')), '[\s\(\)]+', '', 'g') <> 'true'
         OR pg_catalog.regexp_replace(pg_catalog.lower(coalesce(v_pol.with_check, '')), '[\s\(\)]+', '', 'g') <> 'true' THEN
        RAISE EXCEPTION 'Preflight aborted: incompatible RLS policy "%" on public.ai_usage_daily.', v_pol.policyname;
      END IF;
    END LOOP;

    -- Direct ACL grants: PUBLIC (grantee=0), anon, authenticated must have NONE
    SELECT pg_catalog.count(*) INTO v_direct_bad_acl
    FROM pg_catalog.pg_class AS c
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
    ) AS acl
    LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = acl.grantee
    WHERE c.oid = v_relid
      AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated'));
    IF v_direct_bad_acl > 0 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_usage_daily has direct ACL grant(s) to PUBLIC, anon, or authenticated.';
    END IF;

    -- Effective privileges: anon/authenticated NONE; service_role ALL DML
    IF pg_catalog.has_table_privilege('anon', 'public.ai_usage_daily', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR pg_catalog.has_table_privilege('authenticated', 'public.ai_usage_daily', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
      RAISE EXCEPTION 'Preflight aborted: anon or authenticated has effective privileges on public.ai_usage_daily.';
    END IF;

    IF NOT (
      pg_catalog.has_table_privilege('service_role', 'public.ai_usage_daily', 'SELECT')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_usage_daily', 'INSERT')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_usage_daily', 'UPDATE')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_usage_daily', 'DELETE')
    ) THEN
      RAISE EXCEPTION 'Preflight aborted: service_role is missing required DML privileges on public.ai_usage_daily.';
    END IF;
  END IF;

  -- 2b. Validate public.ai_quota_reservations (if already present)
  v_relid := pg_catalog.to_regclass('public.ai_quota_reservations');
  IF v_relid IS NOT NULL THEN
    SELECT c.relkind, c.relrowsecurity
    INTO v_relkind, v_rls
    FROM pg_catalog.pg_class AS c
    WHERE c.oid = v_relid;

    IF v_relkind IS DISTINCT FROM 'r' THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations is not an ordinary table (relkind=%).', v_relkind;
    END IF;

    SELECT pg_catalog.count(*) INTO v_col_count
    FROM pg_catalog.pg_attribute AS a
    WHERE a.attrelid = v_relid AND a.attnum > 0 AND NOT a.attisdropped;
    IF v_col_count <> 6 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations has % columns (expected 6).', v_col_count;
    END IF;

    SELECT a.attname AS col_name
    INTO v_bad_col
    FROM pg_catalog.pg_attribute AS a
    LEFT JOIN pg_catalog.pg_attrdef AS ad
      ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
    WHERE a.attrelid = v_relid
      AND a.attnum > 0
      AND NOT a.attisdropped
      AND NOT (
        a.attidentity = ''::"char"
        AND a.attgenerated = ''::"char"
        AND (
          (a.attname = 'request_id'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'uuid'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'user_id'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'uuid'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'usage_date'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'date'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'status'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'text'
            AND a.attnotnull = true
            AND ad.adbin IS NULL)
          OR (a.attname = 'created_at'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
            AND a.attnotnull = true
            AND ad.adbin IS NOT NULL
            AND pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.pg_get_expr(ad.adbin, ad.adrelid, false)), '\s+', '', 'g') IN ('now()', 'current_timestamp'))
          OR (a.attname = 'finalized_at'
            AND pg_catalog.format_type(a.atttypid, a.atttypmod) = 'timestamp with time zone'
            AND a.attnotnull = false
            AND ad.adbin IS NULL)
        )
      )
    LIMIT 1;

    IF FOUND THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations column "%" does not match expected type/nullability/default.', v_bad_col.col_name;
    END IF;

    -- PK column
    SELECT pg_catalog.array_agg(a.attname::text ORDER BY k.ord) INTO v_pk_cols
    FROM pg_catalog.pg_constraint AS con
    CROSS JOIN LATERAL pg_catalog.unnest(con.conkey) WITH ORDINALITY AS k(attnum, ord)
    JOIN pg_catalog.pg_attribute AS a ON a.attrelid = con.conrelid AND a.attnum = k.attnum
    WHERE con.conrelid = v_relid AND con.contype = 'p';
    IF v_pk_cols IS DISTINCT FROM ARRAY['request_id']::text[] THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations PK is % (expected [request_id]).', v_pk_cols;
    END IF;

    -- Zero foreign keys (no-FK design)
    SELECT pg_catalog.count(*) INTO v_fk_count
    FROM pg_catalog.pg_constraint AS con
    WHERE con.conrelid = v_relid AND con.contype = 'f';
    IF v_fk_count > 0 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations must not have foreign keys (found %).', v_fk_count;
    END IF;

    -- CHECK constraints must have exactly 1 validated constraint allowing only ('reserved', 'committed', 'refunded')
    v_chk_count := 0;
    FOR v_con IN
      SELECT
        con.conname,
        con.convalidated,
        pg_catalog.pg_get_constraintdef(con.oid, false) AS condef
      FROM pg_catalog.pg_constraint AS con
      WHERE con.conrelid = v_relid AND con.contype = 'c'
    LOOP
      v_chk_count := v_chk_count + 1;
      IF v_con.convalidated IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Preflight aborted: CHECK constraint "%" on public.ai_quota_reservations is NOT VALID.', v_con.conname;
      END IF;
      v_condef_norm := pg_catalog.regexp_replace(pg_catalog.lower(v_con.condef), '[\s\(\)]+', '', 'g');
      IF v_condef_norm NOT IN (
        $chk$checkstatus=anyarray['reserved'::text,'committed'::text,'refunded'::text]$chk$,
        $chk$checkstatus=anyarray['reserved','committed','refunded']$chk$,
        $chk$checkstatusin'reserved','committed','refunded'$chk$,
        $chk$checkstatusin'reserved'::text,'committed'::text,'refunded'::text$chk$
      ) THEN
        RAISE EXCEPTION 'Preflight aborted: incompatible CHECK constraint "%" on public.ai_quota_reservations: %', v_con.conname, v_con.condef;
      END IF;
    END LOOP;
    IF v_chk_count <> 1 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations must have exactly 1 validated CHECK constraint (status IN (''reserved'', ''committed'', ''refunded'')); found %.', v_chk_count;
    END IF;

    -- Validate idx_ai_quota_reservations_user_date_status if already present
    SELECT
      i.indisvalid,
      i.indisready,
      i.indisunique,
      i.indnkeyatts,
      i.indpred,
      i.indexprs,
      am.amname,
      (
        SELECT pg_catalog.array_agg(a.attname::text ORDER BY k.ord)
        FROM pg_catalog.unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
        JOIN pg_catalog.pg_attribute AS a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      ) AS cols
    INTO v_idx_rec
    FROM pg_catalog.pg_index AS i
    JOIN pg_catalog.pg_class AS ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_namespace AS n ON n.oid = ic.relnamespace
    JOIN pg_catalog.pg_am AS am ON am.oid = ic.relam
    WHERE i.indrelid = v_relid
      AND n.nspname = 'public'
      AND ic.relname = 'idx_ai_quota_reservations_user_date_status';

    IF FOUND THEN
      IF NOT v_idx_rec.indisvalid OR NOT v_idx_rec.indisready
         OR v_idx_rec.amname IS DISTINCT FROM 'btree'
         OR v_idx_rec.indpred IS NOT NULL
         OR v_idx_rec.indexprs IS NOT NULL
         OR v_idx_rec.indisunique IS DISTINCT FROM false
         OR v_idx_rec.indnkeyatts IS DISTINCT FROM 3
         OR v_idx_rec.cols IS DISTINCT FROM ARRAY['user_id', 'usage_date', 'status']::text[] THEN
        RAISE EXCEPTION 'Preflight aborted: existing index idx_ai_quota_reservations_user_date_status does not match expected btree (user_id, usage_date, status) definition.';
      END IF;
    END IF;

    -- Verify RLS enabled and every policy is strictly service_role ALL (true / true)
    IF NOT coalesce(v_rls, false) THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations must have RLS enabled.';
    END IF;

    FOR v_pol IN
      SELECT policyname, permissive, cmd, roles, qual, with_check
      FROM pg_catalog.pg_policies
      WHERE schemaname = 'public' AND tablename = 'ai_quota_reservations'
    LOOP
      IF v_pol.permissive IS DISTINCT FROM 'PERMISSIVE'
         OR v_pol.cmd IS DISTINCT FROM 'ALL'
         OR v_pol.roles IS DISTINCT FROM ARRAY['service_role']::name[]
         OR pg_catalog.regexp_replace(pg_catalog.lower(coalesce(v_pol.qual, '')), '[\s\(\)]+', '', 'g') <> 'true'
         OR pg_catalog.regexp_replace(pg_catalog.lower(coalesce(v_pol.with_check, '')), '[\s\(\)]+', '', 'g') <> 'true' THEN
        RAISE EXCEPTION 'Preflight aborted: incompatible RLS policy "%" on public.ai_quota_reservations.', v_pol.policyname;
      END IF;
    END LOOP;

    -- Direct ACL grants: PUBLIC (grantee=0), anon, authenticated must have NONE
    SELECT pg_catalog.count(*) INTO v_direct_bad_acl
    FROM pg_catalog.pg_class AS c
    CROSS JOIN LATERAL pg_catalog.aclexplode(
      coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))
    ) AS acl
    LEFT JOIN pg_catalog.pg_roles AS r ON r.oid = acl.grantee
    WHERE c.oid = v_relid
      AND (acl.grantee = 0 OR r.rolname IN ('anon', 'authenticated'));
    IF v_direct_bad_acl > 0 THEN
      RAISE EXCEPTION 'Preflight aborted: public.ai_quota_reservations has direct ACL grant(s) to PUBLIC, anon, or authenticated.';
    END IF;

    -- Effective privileges: anon/authenticated NONE; service_role ALL DML
    IF pg_catalog.has_table_privilege('anon', 'public.ai_quota_reservations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER')
       OR pg_catalog.has_table_privilege('authenticated', 'public.ai_quota_reservations', 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER') THEN
      RAISE EXCEPTION 'Preflight aborted: anon or authenticated has effective privileges on public.ai_quota_reservations.';
    END IF;

    IF NOT (
      pg_catalog.has_table_privilege('service_role', 'public.ai_quota_reservations', 'SELECT')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_quota_reservations', 'INSERT')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_quota_reservations', 'UPDATE')
      AND pg_catalog.has_table_privilege('service_role', 'public.ai_quota_reservations', 'DELETE')
    ) THEN
      RAISE EXCEPTION 'Preflight aborted: service_role is missing required DML privileges on public.ai_quota_reservations.';
    END IF;
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. Read-Only Preflight: Existing AI Quota RPC Signatures (abort if conflicting)
-- -----------------------------------------------------------------------------
DO $$
DECLARE
  v_fn RECORD;
  v_expected_args text;
  v_expected_ret text;
  v_actual_args text;
  v_actual_ret text;
BEGIN
  FOR v_fn IN
    SELECT
      p.oid,
      p.proname,
      p.prokind,
      p.prosecdef,
      l.lanname,
      pg_catalog.pg_get_function_identity_arguments(p.oid) AS ident_args,
      pg_catalog.pg_get_function_result(p.oid) AS result_def
    FROM pg_catalog.pg_proc AS p
    JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
    JOIN pg_catalog.pg_language AS l ON l.oid = p.prolang
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'reserve_ai_daily_quota',
        'commit_ai_daily_quota',
        'refund_ai_daily_quota',
        'get_ai_daily_quota_usage'
      )
  LOOP
    IF v_fn.proname = 'reserve_ai_daily_quota' THEN
      v_expected_args := 'p_user_id uuid, p_request_id uuid, p_daily_limit integer, p_usage_date date';
      v_expected_ret := 'TABLE(allowed boolean, status text, usage_date date, used_count integer, remaining_count integer, daily_limit integer, already_reserved boolean)';
    ELSIF v_fn.proname = 'commit_ai_daily_quota' THEN
      v_expected_args := 'p_user_id uuid, p_request_id uuid';
      v_expected_ret := 'TABLE(ok boolean, status text, usage_date date, used_count integer, remaining_count integer)';
    ELSIF v_fn.proname = 'refund_ai_daily_quota' THEN
      v_expected_args := 'p_user_id uuid, p_request_id uuid';
      v_expected_ret := 'TABLE(ok boolean, status text, usage_date date, used_count integer, remaining_count integer)';
    ELSE
      v_expected_args := 'p_user_id uuid, p_daily_limit integer, p_usage_date date';
      v_expected_ret := 'TABLE(usage_date date, used_count integer, remaining_count integer, daily_limit integer)';
    END IF;

    v_actual_args := pg_catalog.regexp_replace(pg_catalog.lower(btrim(v_fn.ident_args)), '\s+', ' ', 'g');
    v_actual_ret := pg_catalog.regexp_replace(pg_catalog.lower(btrim(v_fn.result_def)), '\s+', ' ', 'g');

    IF v_fn.prokind IS DISTINCT FROM 'f'
       OR v_fn.lanname IS DISTINCT FROM 'plpgsql'
       OR v_fn.prosecdef IS DISTINCT FROM false
       OR v_actual_args <> pg_catalog.lower(v_expected_args)
       OR v_actual_ret <> pg_catalog.lower(v_expected_ret) THEN
      RAISE EXCEPTION 'Preflight aborted: existing function public.%(%) returns "%" (incompatible with expected signature "(%)" returning "%"). Refusing to drop or overwrite automatically.',
        v_fn.proname, v_fn.ident_args, v_fn.result_def, v_expected_args, v_expected_ret;
    END IF;
  END LOOP;
END $$;

-- -----------------------------------------------------------------------------
-- 4. Additive Columns & Constraints on public.subscriptions
-- -----------------------------------------------------------------------------
ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS feature_flags jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.subscriptions
  ADD COLUMN IF NOT EXISTS ai_daily_limit integer;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.subscriptions'::regclass
      AND conname = 'subscriptions_feature_flags_is_object'
  ) THEN
    ALTER TABLE public.subscriptions
      ADD CONSTRAINT subscriptions_feature_flags_is_object
      CHECK (jsonb_typeof(feature_flags) = 'object');
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint
    WHERE conrelid = 'public.subscriptions'::regclass
      AND conname = 'subscriptions_ai_daily_limit_bounds'
  ) THEN
    ALTER TABLE public.subscriptions
      ADD CONSTRAINT subscriptions_ai_daily_limit_bounds
      CHECK (ai_daily_limit IS NULL OR (ai_daily_limit >= 0 AND ai_daily_limit <= 5000));
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 5. Historical Daily AI Usage & Request-ID Reservation Tables (NO FKs)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ai_usage_daily (
  user_id uuid NOT NULL,
  usage_date date NOT NULL,
  used_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_usage_daily_pkey PRIMARY KEY (user_id, usage_date),
  CONSTRAINT ai_usage_daily_used_count_non_negative CHECK (used_count >= 0)
);

COMMENT ON TABLE public.ai_usage_daily IS
  'Per-tenant daily AI usage counter (UTC date). Intentionally omits FK to auth.users to preserve historical usage records; orphaned records require a future retention policy.';

CREATE TABLE IF NOT EXISTS public.ai_quota_reservations (
  request_id uuid NOT NULL,
  user_id uuid NOT NULL,
  usage_date date NOT NULL,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finalized_at timestamptz,
  CONSTRAINT ai_quota_reservations_pkey PRIMARY KEY (request_id),
  CONSTRAINT ai_quota_reservations_status_check CHECK (status IN ('reserved', 'committed', 'refunded'))
);

COMMENT ON TABLE public.ai_quota_reservations IS
  'Per-request AI quota reservations for at-most-once refund and idempotency. Intentionally omits FK to auth.users; orphaned records require a future retention policy.';

CREATE INDEX IF NOT EXISTS idx_ai_quota_reservations_user_date_status
  ON public.ai_quota_reservations (user_id, usage_date, status);

-- -----------------------------------------------------------------------------
-- 6. Strict RLS & Service-Role-Only Table Privileges
-- -----------------------------------------------------------------------------
ALTER TABLE public.ai_usage_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_quota_reservations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.ai_usage_daily FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_usage_daily TO service_role;

REVOKE ALL ON TABLE public.ai_quota_reservations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.ai_quota_reservations TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'ai_usage_daily'
      AND policyname = 'ai_usage_daily_service_role_all'
  ) THEN
    CREATE POLICY ai_usage_daily_service_role_all
      ON public.ai_usage_daily
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_policies
    WHERE schemaname = 'public' AND tablename = 'ai_quota_reservations'
      AND policyname = 'ai_quota_reservations_service_role_all'
  ) THEN
    CREATE POLICY ai_quota_reservations_service_role_all
      ON public.ai_quota_reservations
      FOR ALL
      TO service_role
      USING (true)
      WITH CHECK (true);
  END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 7. Atomic SECURITY INVOKER AI Quota RPC Functions (service_role ONLY)
--
-- Canonical Lock Order (deadlock-free across reserve / commit / refund):
--   1. pg_advisory_xact_lock(hashtextextended(user_id || ':' || usage_date, 0))
--   2. public.ai_quota_reservations (request_id) FOR UPDATE
--   3. public.ai_usage_daily (user_id, usage_date) FOR UPDATE
--
-- NULL Daily Limit Semantics:
--   * Explicit p_daily_limit IS NOT NULL -> clamped to [0, 5000] (0 = disabled).
--   * p_daily_limit IS NULL -> use public.subscriptions.ai_daily_limit if non-NULL,
--     otherwise configured default 50. NULL NEVER coerces to 0.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reserve_ai_daily_quota(
  p_user_id uuid,
  p_request_id uuid,
  p_daily_limit integer DEFAULT NULL,
  p_usage_date date DEFAULT ((now() AT TIME ZONE 'UTC')::date)
)
RETURNS TABLE (
  allowed boolean,
  status text,
  usage_date date,
  used_count integer,
  remaining_count integer,
  daily_limit integer,
  already_reserved boolean
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  c_default_daily_limit constant integer := 50;
  v_owner_id uuid;
  v_existing_date date;
  v_existing public.ai_quota_reservations%ROWTYPE;
  v_sub_limit integer;
  v_limit integer;
  v_target_date date := COALESCE(p_usage_date, (now() AT TIME ZONE 'UTC')::date);
  v_lock_date date;
  v_used integer := 0;
  v_inserted integer := 0;
BEGIN
  IF p_user_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id and p_request_id are required';
  END IF;

  -- Resolve effective limit (NULL -> tenant override or server default 50; never 0)
  IF p_daily_limit IS NOT NULL THEN
    v_limit := GREATEST(0, LEAST(5000, p_daily_limit));
  ELSE
    SELECT s.ai_daily_limit INTO v_sub_limit
    FROM public.subscriptions AS s
    WHERE s.user_id = p_user_id;

    IF v_sub_limit IS NOT NULL THEN
      v_limit := GREATEST(0, LEAST(5000, v_sub_limit));
    ELSE
      v_limit := c_default_daily_limit;
    END IF;
  END IF;

  -- Non-locking pre-check to discover canonical usage_date for an existing request_id
  -- without inverting lock order vs commit/refund.
  SELECT r.user_id, r.usage_date
  INTO v_owner_id, v_existing_date
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id;

  IF FOUND THEN
    IF v_owner_id <> p_user_id THEN
      RETURN QUERY SELECT
        false,
        'cross_tenant_conflict'::text,
        v_target_date,
        0,
        0,
        v_limit,
        false;
      RETURN;
    END IF;
    v_lock_date := v_existing_date;
  ELSE
    v_lock_date := v_target_date;
  END IF;

  -- Step 1: Canonical advisory lock FIRST
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || v_lock_date::text, 0)
  );

  -- Step 2: Re-check reservation row WITH FOR UPDATE
  SELECT * INTO v_existing
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id <> p_user_id THEN
      RETURN QUERY SELECT
        false,
        'cross_tenant_conflict'::text,
        v_lock_date,
        0,
        0,
        v_limit,
        false;
      RETURN;
    END IF;

    SELECT COALESCE(u.used_count, 0) INTO v_used
    FROM public.ai_usage_daily AS u
    WHERE u.user_id = p_user_id AND u.usage_date = v_existing.usage_date;

    RETURN QUERY SELECT
      (v_existing.status IN ('reserved', 'committed')),
      v_existing.status,
      v_existing.usage_date,
      COALESCE(v_used, 0),
      GREATEST(0, v_limit - COALESCE(v_used, 0)),
      v_limit,
      true;
    RETURN;
  END IF;

  -- Explicitly disabled for tenant (only when resolved limit is exactly 0)
  IF v_limit = 0 THEN
    SELECT COALESCE(u.used_count, 0) INTO v_used
    FROM public.ai_usage_daily AS u
    WHERE u.user_id = p_user_id AND u.usage_date = v_lock_date;

    RETURN QUERY SELECT
      false,
      'disabled'::text,
      v_lock_date,
      COALESCE(v_used, 0),
      0,
      0,
      false;
    RETURN;
  END IF;

  -- Step 3: Ensure daily row exists and lock it FOR UPDATE
  INSERT INTO public.ai_usage_daily (user_id, usage_date, used_count, updated_at)
  VALUES (p_user_id, v_lock_date, 0, now())
  ON CONFLICT (user_id, usage_date) DO NOTHING;

  SELECT u.used_count INTO v_used
  FROM public.ai_usage_daily AS u
  WHERE u.user_id = p_user_id AND u.usage_date = v_lock_date
  FOR UPDATE;

  IF v_used >= v_limit THEN
    RETURN QUERY SELECT
      false,
      'limit_reached'::text,
      v_lock_date,
      v_used,
      0,
      v_limit,
      false;
    RETURN;
  END IF;

  -- Guard against theoretical simultaneous cross-tenant insert of identical request_id
  INSERT INTO public.ai_quota_reservations (request_id, user_id, usage_date, status, created_at)
  VALUES (p_request_id, p_user_id, v_lock_date, 'reserved', now())
  ON CONFLICT (request_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;
  IF v_inserted = 0 THEN
    SELECT * INTO v_existing
    FROM public.ai_quota_reservations AS r
    WHERE r.request_id = p_request_id;

    IF FOUND AND v_existing.user_id = p_user_id THEN
      SELECT COALESCE(u.used_count, 0) INTO v_used
      FROM public.ai_usage_daily AS u
      WHERE u.user_id = p_user_id AND u.usage_date = v_existing.usage_date;

      RETURN QUERY SELECT
        (v_existing.status IN ('reserved', 'committed')),
        v_existing.status,
        v_existing.usage_date,
        COALESCE(v_used, 0),
        GREATEST(0, v_limit - COALESCE(v_used, 0)),
        v_limit,
        true;
      RETURN;
    END IF;

    RETURN QUERY SELECT
      false,
      'cross_tenant_conflict'::text,
      v_lock_date,
      0,
      0,
      v_limit,
      false;
    RETURN;
  END IF;

  UPDATE public.ai_usage_daily
  SET used_count = public.ai_usage_daily.used_count + 1,
      updated_at = now()
  WHERE public.ai_usage_daily.user_id = p_user_id
    AND public.ai_usage_daily.usage_date = v_lock_date
  RETURNING public.ai_usage_daily.used_count INTO v_used;

  RETURN QUERY SELECT
    true,
    'reserved'::text,
    v_lock_date,
    v_used,
    GREATEST(0, v_limit - v_used),
    v_limit,
    false;
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_ai_daily_quota(
  p_user_id uuid,
  p_request_id uuid
)
RETURNS TABLE (
  ok boolean,
  status text,
  usage_date date,
  used_count integer,
  remaining_count integer
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  c_default_daily_limit constant integer := 50;
  v_owner_id uuid;
  v_lock_date date;
  v_existing public.ai_quota_reservations%ROWTYPE;
  v_sub_limit integer;
  v_limit integer;
  v_used integer := 0;
  v_utc_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_user_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id and p_request_id are required';
  END IF;

  -- Non-locking lookup to obtain usage_date before taking canonical advisory lock
  SELECT r.user_id, r.usage_date
  INTO v_owner_id, v_lock_date
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  IF v_owner_id <> p_user_id THEN
    RETURN QUERY SELECT false, 'cross_tenant_conflict'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  -- Step 1: Canonical advisory lock FIRST
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || v_lock_date::text, 0)
  );

  -- Step 2: Lock reservation row FOR UPDATE
  SELECT * INTO v_existing
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  IF v_existing.user_id <> p_user_id THEN
    RETURN QUERY SELECT false, 'cross_tenant_conflict'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  -- Resolve tenant effective limit for accurate remaining_count (NULL -> default 50)
  SELECT s.ai_daily_limit INTO v_sub_limit
  FROM public.subscriptions AS s
  WHERE s.user_id = p_user_id;
  v_limit := CASE
    WHEN v_sub_limit IS NOT NULL THEN GREATEST(0, LEAST(5000, v_sub_limit))
    ELSE c_default_daily_limit
  END;

  -- Step 3: Read current usage for this tenant/date
  SELECT COALESCE(u.used_count, 0) INTO v_used
  FROM public.ai_usage_daily AS u
  WHERE u.user_id = p_user_id AND u.usage_date = v_existing.usage_date;
  v_used := COALESCE(v_used, 0);

  IF v_existing.status = 'refunded' THEN
    RETURN QUERY SELECT
      false,
      'already_refunded'::text,
      v_existing.usage_date,
      v_used,
      GREATEST(0, v_limit - v_used);
    RETURN;
  END IF;

  IF v_existing.status = 'committed' THEN
    RETURN QUERY SELECT
      true,
      'already_committed'::text,
      v_existing.usage_date,
      v_used,
      GREATEST(0, v_limit - v_used);
    RETURN;
  END IF;

  UPDATE public.ai_quota_reservations
  SET status = 'committed',
      finalized_at = now()
  WHERE public.ai_quota_reservations.request_id = p_request_id;

  RETURN QUERY SELECT
    true,
    'committed'::text,
    v_existing.usage_date,
    v_used,
    GREATEST(0, v_limit - v_used);
END;
$$;

CREATE OR REPLACE FUNCTION public.refund_ai_daily_quota(
  p_user_id uuid,
  p_request_id uuid
)
RETURNS TABLE (
  ok boolean,
  status text,
  usage_date date,
  used_count integer,
  remaining_count integer
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  c_default_daily_limit constant integer := 50;
  v_owner_id uuid;
  v_lock_date date;
  v_existing public.ai_quota_reservations%ROWTYPE;
  v_sub_limit integer;
  v_limit integer;
  v_used integer := 0;
  v_utc_today date := (now() AT TIME ZONE 'UTC')::date;
BEGIN
  IF p_user_id IS NULL OR p_request_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id and p_request_id are required';
  END IF;

  -- Non-locking lookup to obtain usage_date before taking canonical advisory lock
  -- (prevents AB-BA deadlock with reserve_ai_daily_quota / commit_ai_daily_quota)
  SELECT r.user_id, r.usage_date
  INTO v_owner_id, v_lock_date
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  IF v_owner_id <> p_user_id THEN
    RETURN QUERY SELECT false, 'cross_tenant_conflict'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  -- Step 1: Canonical advisory lock FIRST
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':' || v_lock_date::text, 0)
  );

  -- Step 2: Lock reservation row FOR UPDATE
  SELECT * INTO v_existing
  FROM public.ai_quota_reservations AS r
  WHERE r.request_id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT false, 'not_found'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  IF v_existing.user_id <> p_user_id THEN
    RETURN QUERY SELECT false, 'cross_tenant_conflict'::text, v_utc_today, 0, 0;
    RETURN;
  END IF;

  -- Resolve tenant effective limit for accurate remaining_count (NULL -> default 50)
  SELECT s.ai_daily_limit INTO v_sub_limit
  FROM public.subscriptions AS s
  WHERE s.user_id = p_user_id;
  v_limit := CASE
    WHEN v_sub_limit IS NOT NULL THEN GREATEST(0, LEAST(5000, v_sub_limit))
    ELSE c_default_daily_limit
  END;

  -- Step 3: Lock daily usage row FOR UPDATE
  SELECT u.used_count INTO v_used
  FROM public.ai_usage_daily AS u
  WHERE u.user_id = p_user_id AND u.usage_date = v_existing.usage_date
  FOR UPDATE;
  v_used := COALESCE(v_used, 0);

  IF v_existing.status = 'committed' THEN
    RETURN QUERY SELECT
      false,
      'already_committed'::text,
      v_existing.usage_date,
      v_used,
      GREATEST(0, v_limit - v_used);
    RETURN;
  END IF;

  IF v_existing.status = 'refunded' THEN
    RETURN QUERY SELECT
      true,
      'already_refunded'::text,
      v_existing.usage_date,
      v_used,
      GREATEST(0, v_limit - v_used);
    RETURN;
  END IF;

  UPDATE public.ai_quota_reservations
  SET status = 'refunded',
      finalized_at = now()
  WHERE public.ai_quota_reservations.request_id = p_request_id;

  UPDATE public.ai_usage_daily
  SET used_count = GREATEST(0, public.ai_usage_daily.used_count - 1),
      updated_at = now()
  WHERE public.ai_usage_daily.user_id = p_user_id
    AND public.ai_usage_daily.usage_date = v_existing.usage_date
  RETURNING public.ai_usage_daily.used_count INTO v_used;
  v_used := COALESCE(v_used, 0);

  RETURN QUERY SELECT
    true,
    'refunded'::text,
    v_existing.usage_date,
    v_used,
    GREATEST(0, v_limit - v_used);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_ai_daily_quota_usage(
  p_user_id uuid,
  p_daily_limit integer DEFAULT NULL,
  p_usage_date date DEFAULT ((now() AT TIME ZONE 'UTC')::date)
)
RETURNS TABLE (
  usage_date date,
  used_count integer,
  remaining_count integer,
  daily_limit integer
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  c_default_daily_limit constant integer := 50;
  v_target_date date := COALESCE(p_usage_date, (now() AT TIME ZONE 'UTC')::date);
  v_sub_limit integer;
  v_limit integer;
  v_used integer := 0;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required';
  END IF;

  IF p_daily_limit IS NOT NULL THEN
    v_limit := GREATEST(0, LEAST(5000, p_daily_limit));
  ELSE
    SELECT s.ai_daily_limit INTO v_sub_limit
    FROM public.subscriptions AS s
    WHERE s.user_id = p_user_id;

    IF v_sub_limit IS NOT NULL THEN
      v_limit := GREATEST(0, LEAST(5000, v_sub_limit));
    ELSE
      v_limit := c_default_daily_limit;
    END IF;
  END IF;

  SELECT COALESCE(u.used_count, 0) INTO v_used
  FROM public.ai_usage_daily AS u
  WHERE u.user_id = p_user_id AND u.usage_date = v_target_date;
  v_used := COALESCE(v_used, 0);

  RETURN QUERY SELECT
    v_target_date,
    v_used,
    GREATEST(0, v_limit - v_used),
    v_limit;
END;
$$;

-- Restrict RPC execution strictly to service_role
REVOKE ALL ON FUNCTION public.reserve_ai_daily_quota(uuid, uuid, integer, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_ai_daily_quota(uuid, uuid, integer, date) TO service_role;

REVOKE ALL ON FUNCTION public.commit_ai_daily_quota(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_ai_daily_quota(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.refund_ai_daily_quota(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.refund_ai_daily_quota(uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_ai_daily_quota_usage(uuid, integer, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_ai_daily_quota_usage(uuid, integer, date) TO service_role;

COMMIT;
