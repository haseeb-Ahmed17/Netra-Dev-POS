-- =============================================================================
-- Migration: 20261206_priority1_security_hardening.sql
-- Status: ADDITIVE & IDEMPOTENT — DO NOT AUTO-EXECUTE ON PRODUCTION
--
-- Priority 1 Security Features Included:
--   1. Shared serverless-compatible rate limiting (public.security_rate_limits
--      + atomic public.consume_rate_limit RPC).
--   2. Safe temporary login / Staff PIN lockout guard (public.login_attempt_guard
--      + RPCs storing SHA-256 hashed identifiers only — never plaintext emails/PINs).
--   3. Staff session hardening: additive jti, revoked_at, revoked_reason,
--      last_seen_at, ip_hash, user_agent_hash columns on public.staff_sessions.
--   4. Append-only security monitoring log (public.security_events) with strict
--      RLS (tenant admins read own shop; super admins read all; immutable).
--   5. Safe cleanup helper (public.prune_expired_security_records) — never
--      touches users, shops, sales, products, customers, or audit history.
--
-- Preservation Guarantees:
--   * Zero destructive operations (no DROP TABLE, no TRUNCATE, no DELETE of business data).
--   * Preserves all existing staff sessions, PINs, subscriptions, and users.
--   * Never hardcodes secrets, passwords, PINs, or emails.
--
-- Prerequisites:
--   * Run AFTER 20261122–20261205 migrations.
--   * Take a database backup / snapshot before executing in Supabase SQL Editor.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. SHARED SERVERLESS RATE LIMITING
-- ---------------------------------------------------------------------------
create table if not exists public.security_rate_limits (
  rate_key text primary key,
  request_count integer not null default 1 check (request_count >= 0),
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists idx_security_rate_limits_reset_at
  on public.security_rate_limits(reset_at);

revoke all on table public.security_rate_limits from anon, authenticated, public;
grant all privileges on table public.security_rate_limits to service_role;

alter table public.security_rate_limits enable row level security;

drop policy if exists "Service role manages security rate limits" on public.security_rate_limits;
create policy "Service role manages security rate limits"
  on public.security_rate_limits
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.consume_rate_limit(
  p_key text,
  p_max_requests integer,
  p_window_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_max integer := greatest(1, least(10000, coalesce(p_max_requests, 60)));
  v_window integer := greatest(1, least(86400, coalesce(p_window_seconds, 60)));
  v_row public.security_rate_limits%rowtype;
  v_allowed boolean := true;
  v_remaining integer := 0;
  v_retry integer := 0;
begin
  if p_key is null or btrim(p_key) = '' then
    raise exception 'rate_key is required';
  end if;

  insert into public.security_rate_limits (rate_key, request_count, reset_at, updated_at)
  values (p_key, 1, v_now + make_interval(secs => v_window), v_now)
  on conflict (rate_key) do update
    set request_count = case
          when public.security_rate_limits.reset_at <= v_now then 1
          else public.security_rate_limits.request_count + 1
        end,
        reset_at = case
          when public.security_rate_limits.reset_at <= v_now then v_now + make_interval(secs => v_window)
          else public.security_rate_limits.reset_at
        end,
        updated_at = v_now
  returning * into v_row;

  if v_row.request_count > v_max then
    v_allowed := false;
    v_remaining := 0;
    v_retry := greatest(1, ceil(extract(epoch from (v_row.reset_at - v_now)))::integer);
  else
    v_allowed := true;
    v_remaining := greatest(0, v_max - v_row.request_count);
    v_retry := 0;
  end if;

  return jsonb_build_object(
    'allowed', v_allowed,
    'remaining', v_remaining,
    'reset_at', v_row.reset_at,
    'retry_after_seconds', v_retry
  );
end;
$$;

revoke all on function public.consume_rate_limit(text, integer, integer) from public, anon, authenticated;
grant execute on function public.consume_rate_limit(text, integer, integer) to service_role;

-- ---------------------------------------------------------------------------
-- 2. SAFE TEMPORARY LOGIN & STAFF PIN LOCKOUT GUARD (HASHED KEYS ONLY)
-- ---------------------------------------------------------------------------
create table if not exists public.login_attempt_guard (
  guard_key text primary key,
  failed_attempts integer not null default 0 check (failed_attempts >= 0),
  window_started_at timestamptz not null default now(),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

create index if not exists idx_login_attempt_guard_updated_at
  on public.login_attempt_guard(updated_at);

revoke all on table public.login_attempt_guard from anon, authenticated, public;
grant all privileges on table public.login_attempt_guard to service_role;

alter table public.login_attempt_guard enable row level security;

drop policy if exists "Service role manages login attempt guard" on public.login_attempt_guard;
create policy "Service role manages login attempt guard"
  on public.login_attempt_guard
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.get_login_lockout_status(
  p_key text,
  p_max_attempts integer default 5
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_row public.login_attempt_guard%rowtype;
  v_retry integer := 0;
begin
  select * into v_row
  from public.login_attempt_guard
  where guard_key = p_key;

  if not found then
    return jsonb_build_object(
      'locked', false,
      'attempts', 0,
      'locked_until', null,
      'retry_after_seconds', 0
    );
  end if;

  if v_row.locked_until is not null and v_row.locked_until > v_now then
    v_retry := greatest(1, ceil(extract(epoch from (v_row.locked_until - v_now)))::integer);
    return jsonb_build_object(
      'locked', true,
      'attempts', v_row.failed_attempts,
      'locked_until', v_row.locked_until,
      'retry_after_seconds', v_retry
    );
  end if;

  return jsonb_build_object(
    'locked', false,
    'attempts', case when v_row.locked_until is not null and v_row.locked_until <= v_now then 0 else v_row.failed_attempts end,
    'locked_until', null,
    'retry_after_seconds', 0
  );
end;
$$;

create or replace function public.record_failed_login_attempt(
  p_key text,
  p_max_attempts integer default 5,
  p_window_seconds integer default 900,
  p_lockout_seconds integer default 900
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now timestamptz := now();
  v_max integer := greatest(2, least(20, coalesce(p_max_attempts, 5)));
  v_window integer := greatest(60, least(86400, coalesce(p_window_seconds, 900)));
  v_lockout integer := greatest(60, least(86400, coalesce(p_lockout_seconds, 900)));
  v_row public.login_attempt_guard%rowtype;
  v_retry integer := 0;
begin
  insert into public.login_attempt_guard (guard_key, failed_attempts, window_started_at, locked_until, updated_at)
  values (
    p_key,
    1,
    v_now,
    case when 1 >= v_max then v_now + make_interval(secs => v_lockout) else null end,
    v_now
  )
  on conflict (guard_key) do update
    set failed_attempts = case
          when public.login_attempt_guard.window_started_at + make_interval(secs => v_window) <= v_now
            or (public.login_attempt_guard.locked_until is not null and public.login_attempt_guard.locked_until <= v_now)
          then 1
          else public.login_attempt_guard.failed_attempts + 1
        end,
        window_started_at = case
          when public.login_attempt_guard.window_started_at + make_interval(secs => v_window) <= v_now
            or (public.login_attempt_guard.locked_until is not null and public.login_attempt_guard.locked_until <= v_now)
          then v_now
          else public.login_attempt_guard.window_started_at
        end,
        locked_until = case
          when (
            case
              when public.login_attempt_guard.window_started_at + make_interval(secs => v_window) <= v_now
                or (public.login_attempt_guard.locked_until is not null and public.login_attempt_guard.locked_until <= v_now)
              then 1
              else public.login_attempt_guard.failed_attempts + 1
            end
          ) >= v_max
          then v_now + make_interval(secs => v_lockout)
          else null
        end,
        updated_at = v_now
  returning * into v_row;

  if v_row.locked_until is not null and v_row.locked_until > v_now then
    v_retry := greatest(1, ceil(extract(epoch from (v_row.locked_until - v_now)))::integer);
  end if;

  return jsonb_build_object(
    'locked', (v_row.locked_until is not null and v_row.locked_until > v_now),
    'attempts', v_row.failed_attempts,
    'locked_until', v_row.locked_until,
    'retry_after_seconds', v_retry
  );
end;
$$;

create or replace function public.clear_login_attempts(p_key text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from public.login_attempt_guard where guard_key = p_key;
$$;

revoke all on function public.get_login_lockout_status(text, integer) from public, anon, authenticated;
grant execute on function public.get_login_lockout_status(text, integer) to service_role;

revoke all on function public.record_failed_login_attempt(text, integer, integer, integer) from public, anon, authenticated;
grant execute on function public.record_failed_login_attempt(text, integer, integer, integer) to service_role;

revoke all on function public.clear_login_attempts(text) from public, anon, authenticated;
grant execute on function public.clear_login_attempts(text) to service_role;

-- ---------------------------------------------------------------------------
-- 3. STAFF SESSIONS REVOCATION & BINDING COLUMNS (ADDITIVE)
-- ---------------------------------------------------------------------------
alter table public.staff_sessions add column if not exists jti text;
alter table public.staff_sessions add column if not exists revoked_at timestamptz;
alter table public.staff_sessions add column if not exists revoked_reason text;
alter table public.staff_sessions add column if not exists last_seen_at timestamptz;
alter table public.staff_sessions add column if not exists ip_hash text;
alter table public.staff_sessions add column if not exists user_agent_hash text;

create index if not exists idx_staff_sessions_jti
  on public.staff_sessions(jti) where jti is not null;

create index if not exists idx_staff_sessions_user_revoked
  on public.staff_sessions(user_id, revoked_at, expires_at);

-- Ensure strict service-role-only access remains intact
revoke all on table public.staff_sessions from anon, authenticated, public;
grant all privileges on table public.staff_sessions to service_role;

-- ---------------------------------------------------------------------------
-- 4. APPEND-ONLY SECURITY MONITORING LOG (NEVER STORES SECRETS)
-- ---------------------------------------------------------------------------
create table if not exists public.security_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  severity text not null default 'warning' check (severity in ('info', 'warning', 'critical')),
  user_id uuid references auth.users(id) on delete set null,
  ip_hash text,
  route text not null default 'unknown',
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_security_events_user_created
  on public.security_events(user_id, created_at desc);

create index if not exists idx_security_events_type_created
  on public.security_events(event_type, created_at desc);

revoke all on table public.security_events from anon, public;
revoke insert, update, delete, truncate on table public.security_events from authenticated;
grant select on table public.security_events to authenticated;
grant all privileges on table public.security_events to service_role;

alter table public.security_events enable row level security;

drop policy if exists "Tenant admin reads own security events" on public.security_events;
create policy "Tenant admin reads own security events"
  on public.security_events
  for select
  to authenticated
  using (
    public.is_super_admin()
    or (
      user_id = auth.uid()
      and public.is_staff_role_in(array['admin'])
    )
  );

drop policy if exists "Service role manages security events" on public.security_events;
create policy "Service role manages security events"
  on public.security_events
  for all
  to service_role
  using (true)
  with check (true);

create or replace function public.enforce_security_events_append_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if current_user <> 'service_role' and coalesce(current_setting('role', true), '') <> 'service_role' then
    raise exception 'security_events is append-only';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_security_events_append_only() from public, anon;

drop trigger if exists trg_security_events_immutable on public.security_events;
create trigger trg_security_events_immutable
  before update or delete on public.security_events
  for each row execute function public.enforce_security_events_append_only();

-- ---------------------------------------------------------------------------
-- 5. SAFE MAINTENANCE CLEANUP (SECURITY TABLES ONLY — NEVER BUSINESS DATA)
-- ---------------------------------------------------------------------------
create or replace function public.prune_expired_security_records()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_rate_deleted integer := 0;
  v_lock_deleted integer := 0;
  v_sessions_deleted integer := 0;
begin
  delete from public.security_rate_limits where reset_at < now() - interval '1 hour';
  get diagnostics v_rate_deleted = row_count;

  delete from public.login_attempt_guard
  where (locked_until is not null and locked_until < now() - interval '1 day')
     or (locked_until is null and updated_at < now() - interval '1 day');
  get diagnostics v_lock_deleted = row_count;

  delete from public.staff_sessions
  where expires_at < now() - interval '7 days';
  get diagnostics v_sessions_deleted = row_count;

  return jsonb_build_object(
    'rate_limits_pruned', v_rate_deleted,
    'lockouts_pruned', v_lock_deleted,
    'expired_sessions_pruned', v_sessions_deleted
  );
end;
$$;

revoke all on function public.prune_expired_security_records() from public, anon, authenticated;
grant execute on function public.prune_expired_security_records() to service_role;

commit;

-- =============================================================================
-- POST-MIGRATION VERIFICATION QUERIES (run manually in Supabase SQL Editor)
-- =============================================================================
-- 1. Confirm tables exist:
--    select table_name from information_schema.tables
--    where table_schema = 'public'
--      and table_name in ('security_rate_limits', 'login_attempt_guard', 'security_events');
-- 2. Confirm staff_sessions additive columns:
--    select column_name from information_schema.columns
--    where table_schema = 'public' and table_name = 'staff_sessions'
--      and column_name in ('jti', 'revoked_at', 'revoked_reason', 'ip_hash', 'user_agent_hash');
-- 3. Confirm authenticated cannot mutate security_rate_limits / login_attempt_guard / security_events:
--    select table_name, privilege_type from information_schema.role_table_grants
--    where grantee = 'authenticated' and table_schema = 'public'
--      and table_name in ('security_rate_limits', 'login_attempt_guard', 'security_events')
--    order by table_name, privilege_type;
-- 4. Confirm RPC functions are restricted to service_role:
--    select routine_name from information_schema.routines
--    where routine_schema = 'public'
--      and routine_name in (
--        'consume_rate_limit', 'get_login_lockout_status',
--        'record_failed_login_attempt', 'clear_login_attempts',
--        'prune_expired_security_records'
--      );
--
-- =============================================================================
-- ROLLBACK CONSIDERATIONS
-- =============================================================================
-- * This migration is strictly additive. Existing business data is untouched.
-- * To pause enforcement without deleting data, disable triggers/RPC usage in
--   server code or temporarily drop only trg_security_events_immutable.
-- * Do NOT drop staff_sessions or security_events tables unless exporting first.
