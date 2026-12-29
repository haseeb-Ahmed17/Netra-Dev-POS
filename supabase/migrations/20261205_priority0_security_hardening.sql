-- =============================================================================
-- Migration: 20261205_priority0_security_hardening.sql
-- Status: ADDITIVE & IDEMPOTENT — DO NOT AUTO-EXECUTE ON PRODUCTION
--
-- Priority 0 Security Fixes Included:
--   1. Protect public.employees.pin_hash & pin_code with column-level privileges
--      and maintain safe non-secret metadata (has_pin, pin_state) + RPC directory.
--   2. Lock down public.subscriptions so tenants cannot self-insert/upgrade plans;
--      add trusted SECURITY DEFINER RPC provision_initial_trial_subscription().
--   3. Harden public.audit_logs as append-only with actor role integrity trigger.
--   4. Harden public.cash_shifts to protect closed shifts and financial totals.
--   5. Harden public.employee_activity_logs with tenant/RBAC isolation & append-only.
--   6. Harden public.whatsapp_logs with RBAC read/update/delete protection.
--   7. Harden public.apply_order_stock_delta(jsonb) against arbitrary stock changes,
--      negative drift, cross-tenant IDs, and missing inventory audit trails.
--
-- Preservation Guarantees:
--   * Never drops tables, resets schemas, or deletes existing users, staff, PINs,
--     subscriptions, payment history, or business records.
--   * Never deletes or overwrites existing public.super_admins entries.
--   * Never hardcodes any founder email address.
--
-- Prerequisites:
--   * Execute AFTER 20261122, 20261123, 20261124, 20261125, and 20261203.
--   * Take a database backup / snapshot before running in Supabase SQL Editor.
-- =============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. PROTECT STAFF PIN HASHES & EXPOSE SAFE PIN METADATA ONLY
-- ---------------------------------------------------------------------------
alter table if exists public.employees
  add column if not exists has_pin boolean not null default false;

alter table if exists public.employees
  add column if not exists pin_state text not null default 'unconfigured';

alter table if exists public.employees drop constraint if exists employees_pin_state_check;
alter table if exists public.employees
  add constraint employees_pin_state_check
  check (pin_state in ('hashed', 'legacy_4digit', 'unconfigured'));

create or replace function public.sync_employee_pin_metadata()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  v_hash text := btrim(coalesce(new.pin_hash, ''));
  v_code text := btrim(coalesce(new.pin_code, ''));
begin
  if v_hash like '$2%' or v_hash like 'pbkdf2_sha256$%' or v_code like '$2%' or v_code like 'pbkdf2_sha256$%' then
    new.has_pin := true;
    new.pin_state := 'hashed';
  elsif v_code ~ '^\d{4}$' then
    new.has_pin := true;
    new.pin_state := 'legacy_4digit';
  else
    new.has_pin := false;
    new.pin_state := 'unconfigured';
  end if;
  return new;
end;
$$;

revoke all on function public.sync_employee_pin_metadata() from public, anon;

drop trigger if exists trg_employees_sync_pin_metadata on public.employees;
create trigger trg_employees_sync_pin_metadata
  before insert or update of pin_hash, pin_code on public.employees
  for each row
  execute function public.sync_employee_pin_metadata();

-- Safe metadata backfill (reads pin_hash/pin_code ONLY to compute has_pin/pin_state;
-- never modifies or deletes pin_hash or pin_code values).
update public.employees
set
  has_pin = case
    when btrim(coalesce(pin_hash, '')) like '$2%'
      or btrim(coalesce(pin_hash, '')) like 'pbkdf2_sha256$%'
      or btrim(coalesce(pin_code, '')) like '$2%'
      or btrim(coalesce(pin_code, '')) like 'pbkdf2_sha256$%'
      or btrim(coalesce(pin_code, '')) ~ '^\d{4}$'
    then true
    else false
  end,
  pin_state = case
    when btrim(coalesce(pin_hash, '')) like '$2%'
      or btrim(coalesce(pin_hash, '')) like 'pbkdf2_sha256$%'
      or btrim(coalesce(pin_code, '')) like '$2%'
      or btrim(coalesce(pin_code, '')) like 'pbkdf2_sha256$%'
    then 'hashed'
    when btrim(coalesce(pin_code, '')) ~ '^\d{4}$'
    then 'legacy_4digit'
    else 'unconfigured'
  end
where has_pin is distinct from (
    btrim(coalesce(pin_hash, '')) like '$2%'
    or btrim(coalesce(pin_hash, '')) like 'pbkdf2_sha256$%'
    or btrim(coalesce(pin_code, '')) like '$2%'
    or btrim(coalesce(pin_code, '')) like 'pbkdf2_sha256$%'
    or btrim(coalesce(pin_code, '')) ~ '^\d{4}$'
  )
  or pin_state is distinct from (
    case
      when btrim(coalesce(pin_hash, '')) like '$2%'
        or btrim(coalesce(pin_hash, '')) like 'pbkdf2_sha256$%'
        or btrim(coalesce(pin_code, '')) like '$2%'
        or btrim(coalesce(pin_code, '')) like 'pbkdf2_sha256$%'
      then 'hashed'
      when btrim(coalesce(pin_code, '')) ~ '^\d{4}$'
      then 'legacy_4digit'
      else 'unconfigured'
    end
  );

-- Column-level privilege lockdown: authenticated clients can NEVER read or write pin_hash/pin_code directly.
-- PIN creation, rotation, and verification MUST go through SECURITY DEFINER RPCs or server service_role APIs.
revoke all on table public.employees from anon, public;
revoke select, insert, update, delete, truncate on table public.employees from authenticated;

grant select (
  id,
  user_id,
  name,
  phone,
  role,
  is_active,
  branch_id,
  shift_assignment,
  custom_permissions,
  has_pin,
  pin_state,
  pin_updated_at,
  created_at
) on table public.employees to authenticated;

grant insert (
  id,
  user_id,
  name,
  phone,
  role,
  is_active,
  branch_id,
  shift_assignment,
  custom_permissions,
  created_at
) on table public.employees to authenticated;

grant update (
  name,
  phone,
  role,
  is_active,
  branch_id,
  shift_assignment,
  custom_permissions
) on table public.employees to authenticated;

grant delete on table public.employees to authenticated;
grant all privileges on table public.employees to service_role;

-- Safe RPC returning staff list without pin_hash/pin_code strictly scoped to auth.uid()
create or replace function public.get_staff_directory()
returns table (
  id text,
  user_id uuid,
  name text,
  phone text,
  role text,
  is_active boolean,
  branch_id text,
  shift_assignment text,
  custom_permissions jsonb,
  has_pin boolean,
  pin_state text,
  pin_updated_at timestamptz,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = public, auth
as $$
  select
    e.id,
    e.user_id,
    e.name,
    e.phone,
    e.role,
    e.is_active,
    e.branch_id,
    e.shift_assignment,
    e.custom_permissions,
    e.has_pin,
    e.pin_state,
    e.pin_updated_at,
    e.created_at
  from public.employees e
  where e.user_id = auth.uid()
  order by e.created_at asc;
$$;

revoke all on function public.get_staff_directory() from public, anon;
grant execute on function public.get_staff_directory() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. SECURE SUBSCRIPTION PLANS (NO TENANT SELF-INSERT / SELF-UPGRADE)
-- ---------------------------------------------------------------------------
revoke all on table public.subscriptions from anon, public;
revoke insert, update, delete, truncate on table public.subscriptions from authenticated;
grant select on table public.subscriptions to authenticated;
grant all privileges on table public.subscriptions to service_role;

alter table public.subscriptions enable row level security;

drop policy if exists "Users read own subscription" on public.subscriptions;
create policy "Users read own subscription"
  on public.subscriptions
  for select
  to authenticated
  using (auth.uid() = user_id or public.is_super_admin());

drop policy if exists "Users create initial trial subscription" on public.subscriptions;
drop policy if exists "Super admin creates subscriptions" on public.subscriptions;
create policy "Super admin creates subscriptions"
  on public.subscriptions
  for insert
  to authenticated
  with check (public.is_super_admin());

drop policy if exists "Super admin manages all subscriptions" on public.subscriptions;
create policy "Super admin manages all subscriptions"
  on public.subscriptions
  for update
  to authenticated
  using (public.is_super_admin())
  with check (public.is_super_admin());

drop policy if exists "Super admin deletes subscriptions" on public.subscriptions;
create policy "Super admin deletes subscriptions"
  on public.subscriptions
  for delete
  to authenticated
  using (public.is_super_admin());

-- Trusted initial Trial provisioning RPC (accepts ZERO client plan/expiry/limit parameters)
create or replace function public.provision_initial_trial_subscription()
returns jsonb
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_existing public.subscriptions%rowtype;
  v_created public.subscriptions%rowtype;
  v_email text := '';
  v_shop_name text := '';
  v_now timestamptz := now();
  v_expires timestamptz := now() + interval '30 days';
begin
  if v_uid is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  select * into v_existing
  from public.subscriptions s
  where s.user_id = v_uid
  limit 1;

  if found then
    return to_jsonb(v_existing);
  end if;

  select
    lower(coalesce(u.email, '')),
    left(btrim(coalesce(u.raw_user_meta_data ->> 'shop_name', '')), 120)
  into v_email, v_shop_name
  from auth.users u
  where u.id = v_uid
  limit 1;

  insert into public.subscriptions (
    user_id,
    email,
    shop_name,
    plan_name,
    expires_at,
    is_blocked,
    status,
    trial_ends_at,
    max_branches,
    max_employees,
    payment_history,
    created_at,
    updated_at
  )
  values (
    v_uid,
    v_email,
    v_shop_name,
    'Trial',
    v_expires,
    false,
    'active',
    v_expires,
    3,
    15,
    '[]'::jsonb,
    v_now,
    v_now
  )
  on conflict (user_id) do nothing
  returning * into v_created;

  if v_created.user_id is null then
    select * into v_created
    from public.subscriptions s
    where s.user_id = v_uid
    limit 1;
  end if;

  return to_jsonb(v_created);
end;
$$;

revoke all on function public.provision_initial_trial_subscription() from public, anon;
grant execute on function public.provision_initial_trial_subscription() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. APPEND-ONLY HARDENING: public.audit_logs
-- ---------------------------------------------------------------------------
revoke all on table public.audit_logs from anon, public;
revoke update, delete, truncate on table public.audit_logs from authenticated;
grant select, insert on table public.audit_logs to authenticated;
grant all privileges on table public.audit_logs to service_role;

alter table public.audit_logs enable row level security;

drop policy if exists "Tenant owns audit logs" on public.audit_logs;
drop policy if exists "Tenant reads audit logs" on public.audit_logs;
drop policy if exists "Tenant inserts audit logs" on public.audit_logs;
drop policy if exists "RBAC read audit logs" on public.audit_logs;
drop policy if exists "RBAC insert audit logs" on public.audit_logs;

create policy "Tenant reads audit logs"
  on public.audit_logs
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Tenant inserts audit logs"
  on public.audit_logs
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "RBAC read audit logs"
  on public.audit_logs
  as restrictive
  for select
  to authenticated
  using (public.is_staff_role_in(array['admin', 'manager']));

create policy "RBAC insert audit logs"
  on public.audit_logs
  as restrictive
  for insert
  to authenticated
  with check (public.is_staff_role_in(array['admin', 'manager', 'cashier']));

create or replace function public.enforce_audit_logs_integrity()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_db_role text := coalesce(nullif(current_setting('role', true), ''), '');
  v_verified_role text;
begin
  if v_db_role = 'service_role' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    raise exception 'audit_logs is append-only; updates and deletes are forbidden.'
      using errcode = '42501';
  end if;

  if auth.uid() is null then
    raise exception 'Authentication required to write audit logs.' using errcode = '42501';
  end if;

  v_verified_role := coalesce(public.current_staff_role(), 'admin');
  new.user_id := auth.uid();
  new.actor_role := v_verified_role;
  if new.created_at is null then
    new.created_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_audit_logs_integrity() from public, anon;

drop trigger if exists trg_audit_logs_integrity on public.audit_logs;
create trigger trg_audit_logs_integrity
  before insert or update or delete on public.audit_logs
  for each row
  execute function public.enforce_audit_logs_integrity();

-- ---------------------------------------------------------------------------
-- 4. PROTECT FINANCIAL TOTALS & SHIFT CLOSURES: public.cash_shifts
-- ---------------------------------------------------------------------------
revoke all on table public.cash_shifts from anon, public;
revoke delete, truncate on table public.cash_shifts from authenticated;
grant select, insert, update on table public.cash_shifts to authenticated;
grant all privileges on table public.cash_shifts to service_role;

alter table public.cash_shifts enable row level security;

drop policy if exists "Tenant owns cash shifts" on public.cash_shifts;
drop policy if exists "Tenant reads cash shifts" on public.cash_shifts;
drop policy if exists "Tenant inserts cash shifts" on public.cash_shifts;
drop policy if exists "Tenant updates cash shifts" on public.cash_shifts;
drop policy if exists "RBAC cash shifts write" on public.cash_shifts;
drop policy if exists "RBAC cash shifts insert" on public.cash_shifts;
drop policy if exists "RBAC cash shifts update" on public.cash_shifts;
drop policy if exists "RBAC cash shifts delete" on public.cash_shifts;

create policy "Tenant reads cash shifts"
  on public.cash_shifts
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Tenant inserts cash shifts"
  on public.cash_shifts
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "Tenant updates cash shifts"
  on public.cash_shifts
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "RBAC cash shifts insert"
  on public.cash_shifts
  as restrictive
  for insert
  to authenticated
  with check (
    case
      when status = 'closed' then public.is_staff_role_in(array['admin', 'manager'])
      else public.is_staff_role_in(array['admin', 'manager', 'cashier'])
    end
  );

create policy "RBAC cash shifts update"
  on public.cash_shifts
  as restrictive
  for update
  to authenticated
  using (public.is_staff_role_in(array['admin', 'manager', 'cashier']))
  with check (
    case
      when status = 'closed' then public.is_staff_role_in(array['admin', 'manager'])
      else public.is_staff_role_in(array['admin', 'manager', 'cashier'])
    end
  );

create policy "RBAC cash shifts delete"
  on public.cash_shifts
  as restrictive
  for delete
  to authenticated
  using (public.is_staff_role_in(array['admin']));

create or replace function public.protect_cash_shifts_totals()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_db_role text := coalesce(nullif(current_setting('role', true), ''), '');
  v_staff_role text;
begin
  if v_db_role = 'service_role' then
    return new;
  end if;

  if new.opening_cash < 0
     or new.expected_cash < 0
     or new.cash_sales_total < 0
     or new.cash_refunds_total < 0
     or new.cash_in_total < 0
     or new.cash_out_total < 0
     or new.expense_total < 0 then
    raise exception 'Cash shift financial totals cannot be negative.' using errcode = '22023';
  end if;

  if tg_op = 'UPDATE' then
    -- Closed shifts are immutable for non-service-role callers
    if old.status = 'closed' then
      raise exception 'Closed cash shifts are immutable and cannot be modified or reopened.'
        using errcode = '42501';
    end if;

    -- Prevent tenant reassignment or identity spoofing
    if new.user_id is distinct from old.user_id then
      raise exception 'Cannot reassign cash shift tenant.' using errcode = '42501';
    end if;

    v_staff_role := public.current_staff_role();
    if v_staff_role = 'cashier' then
      if new.status is distinct from old.status
         or new.opening_cash is distinct from old.opening_cash
         or new.cashier_id is distinct from old.cashier_id
         or new.cashier_name is distinct from old.cashier_name
         or new.started_at is distinct from old.started_at
         or new.closed_at is distinct from old.closed_at
         or new.closed_by_id is distinct from old.closed_by_id
         or new.closed_by_name is distinct from old.closed_by_name
         or new.actual_cash is distinct from old.actual_cash
         or new.cash_difference is distinct from old.cash_difference then
        raise exception 'Cashiers cannot alter opening cash, shift identity, or close shifts.'
          using errcode = '42501';
      end if;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.protect_cash_shifts_totals() from public, anon;

drop trigger if exists trg_cash_shifts_protect_totals on public.cash_shifts;
create trigger trg_cash_shifts_protect_totals
  before insert or update on public.cash_shifts
  for each row
  execute function public.protect_cash_shifts_totals();

-- ---------------------------------------------------------------------------
-- 5. HARDEN public.employee_activity_logs (TENANT + RBAC + APPEND-ONLY)
-- ---------------------------------------------------------------------------
revoke all on table public.employee_activity_logs from anon, public;
revoke update, delete, truncate on table public.employee_activity_logs from authenticated;
grant select, insert on table public.employee_activity_logs to authenticated;
grant all privileges on table public.employee_activity_logs to service_role;

alter table public.employee_activity_logs enable row level security;

drop policy if exists "Tenant owns employee activity logs" on public.employee_activity_logs;
drop policy if exists "Tenant reads employee activity logs" on public.employee_activity_logs;
drop policy if exists "Tenant inserts employee activity logs" on public.employee_activity_logs;
drop policy if exists "RBAC read employee activity logs" on public.employee_activity_logs;
drop policy if exists "RBAC insert employee activity logs" on public.employee_activity_logs;

create policy "Tenant reads employee activity logs"
  on public.employee_activity_logs
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Tenant inserts employee activity logs"
  on public.employee_activity_logs
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "RBAC read employee activity logs"
  on public.employee_activity_logs
  as restrictive
  for select
  to authenticated
  using (public.is_staff_role_in(array['admin', 'manager']));

create policy "RBAC insert employee activity logs"
  on public.employee_activity_logs
  as restrictive
  for insert
  to authenticated
  with check (public.is_staff_role_in(array['admin', 'manager', 'cashier']));

create or replace function public.enforce_employee_activity_integrity()
returns trigger
language plpgsql
security definer
set search_path = public, auth
as $$
declare
  v_db_role text := coalesce(nullif(current_setting('role', true), ''), '');
begin
  if v_db_role = 'service_role' then
    if tg_op = 'DELETE' then
      return old;
    end if;
    return new;
  end if;

  if tg_op in ('UPDATE', 'DELETE') then
    raise exception 'employee_activity_logs is append-only; updates and deletes are forbidden.'
      using errcode = '42501';
  end if;

  if auth.uid() is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;

  new.user_id := auth.uid();
  new.role := coalesce(public.current_staff_role(), 'admin');
  if new.created_at is null then
    new.created_at := now();
  end if;
  return new;
end;
$$;

revoke all on function public.enforce_employee_activity_integrity() from public, anon;

drop trigger if exists trg_employee_activity_integrity on public.employee_activity_logs;
create trigger trg_employee_activity_integrity
  before insert or update or delete on public.employee_activity_logs
  for each row
  execute function public.enforce_employee_activity_integrity();

-- ---------------------------------------------------------------------------
-- 6. HARDEN public.whatsapp_logs (PREVENT UNAUTHORIZED ACCESS & TAMPERING)
-- ---------------------------------------------------------------------------
revoke all on table public.whatsapp_logs from anon, public;
revoke delete, truncate on table public.whatsapp_logs from authenticated;
grant select, insert, update on table public.whatsapp_logs to authenticated;
grant all privileges on table public.whatsapp_logs to service_role;

alter table public.whatsapp_logs enable row level security;

drop policy if exists "Tenant owns whatsapp logs" on public.whatsapp_logs;
drop policy if exists "Tenant reads whatsapp logs" on public.whatsapp_logs;
drop policy if exists "Tenant inserts whatsapp logs" on public.whatsapp_logs;
drop policy if exists "Tenant updates whatsapp logs" on public.whatsapp_logs;
drop policy if exists "RBAC read whatsapp logs" on public.whatsapp_logs;
drop policy if exists "RBAC insert whatsapp logs" on public.whatsapp_logs;
drop policy if exists "RBAC update whatsapp logs" on public.whatsapp_logs;
drop policy if exists "RBAC delete whatsapp logs" on public.whatsapp_logs;

create policy "Tenant reads whatsapp logs"
  on public.whatsapp_logs
  for select
  to authenticated
  using (auth.uid() = user_id);

create policy "Tenant inserts whatsapp logs"
  on public.whatsapp_logs
  for insert
  to authenticated
  with check (auth.uid() = user_id);

create policy "Tenant updates whatsapp logs"
  on public.whatsapp_logs
  for update
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "RBAC read whatsapp logs"
  on public.whatsapp_logs
  as restrictive
  for select
  to authenticated
  using (public.is_staff_role_in(array['admin', 'manager']));

create policy "RBAC insert whatsapp logs"
  on public.whatsapp_logs
  as restrictive
  for insert
  to authenticated
  with check (public.is_staff_role_in(array['admin', 'manager', 'cashier']));

create policy "RBAC update whatsapp logs"
  on public.whatsapp_logs
  as restrictive
  for update
  to authenticated
  using (public.is_staff_role_in(array['admin', 'manager']))
  with check (public.is_staff_role_in(array['admin', 'manager']));

create policy "RBAC delete whatsapp logs"
  on public.whatsapp_logs
  as restrictive
  for delete
  to authenticated
  using (public.is_staff_role_in(array['admin']));

-- ---------------------------------------------------------------------------
-- 7. HARDEN public.apply_order_stock_delta(p_deltas jsonb)
-- ---------------------------------------------------------------------------
create or replace function public.apply_order_stock_delta(p_deltas jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_role text;
  v_max_abs_delta numeric;
  v_entry jsonb;
  v_line record;
  v_prod public.products%rowtype;
  v_delta numeric(12,3);
  v_prev_stock numeric(12,3);
  v_new_stock numeric(12,3);
  v_updated integer := 0;
  v_actor_name text;
begin
  if v_uid is null or not public.is_staff_role_in(array['admin', 'manager', 'cashier']) then
    raise exception 'Active staff verification required to update inventory stock.' using errcode = '42501';
  end if;

  v_role := coalesce(public.current_staff_role(), 'admin');
  v_max_abs_delta := case when v_role = 'cashier' then 10000 else 100000 end;

  if jsonb_typeof(coalesce(p_deltas, '[]'::jsonb)) <> 'array' then
    raise exception 'Stock deltas payload must be a JSON array.' using errcode = '22023';
  end if;

  if jsonb_array_length(p_deltas) = 0 or jsonb_array_length(p_deltas) > 200 then
    raise exception 'Stock deltas array must contain between 1 and 200 entries.' using errcode = '22023';
  end if;

  -- Validate every entry strictly before locking or mutating rows
  for v_entry in select value from jsonb_array_elements(p_deltas)
  loop
    if jsonb_typeof(v_entry) <> 'object' then
      raise exception 'Each stock delta entry must be an object.' using errcode = '22023';
    end if;

    if nullif(btrim(coalesce(v_entry ->> 'product_id', '')), '') is null then
      raise exception 'Each stock delta entry requires a valid product_id.' using errcode = '22023';
    end if;

    if jsonb_typeof(v_entry -> 'delta') not in ('number', 'string')
       or btrim(coalesce(v_entry ->> 'delta', '')) = ''
       or btrim(v_entry ->> 'delta') ~* '^(nan|[+-]?inf(inity)?)$' then
      raise exception 'Stock delta must be a finite numeric value.' using errcode = '22023';
    end if;

    v_delta := round((v_entry ->> 'delta')::numeric, 3);
    if v_delta = 0 then
      raise exception 'Stock delta cannot be zero.' using errcode = '22023';
    end if;
    if abs(v_delta) > v_max_abs_delta then
      raise exception 'Stock delta magnitude exceeds permitted limit for role %.', v_role using errcode = '42501';
    end if;
  end loop;

  select coalesce(
    nullif(btrim(coalesce(u.raw_user_meta_data ->> 'full_name', '')), ''),
    nullif(btrim(coalesce(u.email, '')), ''),
    v_role
  )
  into v_actor_name
  from auth.users u
  where u.id = v_uid
  limit 1;

  -- Deterministic lock ordering (ORDER BY product_id) prevents concurrent deadlocks
  for v_line in
    select
      btrim(elem ->> 'product_id') as product_id,
      round(sum((elem ->> 'delta')::numeric), 3)::numeric(12,3) as net_delta
    from jsonb_array_elements(p_deltas) as elem
    group by btrim(elem ->> 'product_id')
    order by btrim(elem ->> 'product_id')
  loop
    if v_line.net_delta = 0 then
      continue;
    end if;

    select * into v_prod
    from public.products p
    where p.id = v_line.product_id
      and p.user_id = v_uid
    for update;

    if not found then
      raise exception 'Product % not found or does not belong to this shop.', v_line.product_id
        using errcode = '42501';
    end if;

    v_prev_stock := round(coalesce(v_prod.stock, 0)::numeric, 3);
    v_new_stock := round(v_prev_stock + v_line.net_delta, 3);

    if v_new_stock < 0 then
      raise exception 'Insufficient stock for % (available %, requested delta %).',
        v_prod.name_en, v_prev_stock, v_line.net_delta
        using errcode = '22023';
    end if;

    update public.products
    set stock = v_new_stock,
        updated_at = now()
    where id = v_prod.id
      and user_id = v_uid;

    insert into public.inventory_adjustments (
      id,
      user_id,
      product_id,
      product_name,
      sku,
      selling_unit,
      adjustment_type,
      quantity_change,
      previous_stock,
      new_stock,
      reason,
      actor_name,
      created_at
    ) values (
      gen_random_uuid(),
      v_uid,
      v_prod.id,
      coalesce(v_prod.name_en, ''),
      coalesce(v_prod.sku, ''),
      coalesce(v_prod.selling_unit, 'piece'),
      case when v_line.net_delta < 0 then 'Sale Stock Out' else 'Sale Return In' end,
      v_line.net_delta,
      v_prev_stock,
      v_new_stock,
      'POS Order Stock Delta (' || v_role || ')',
      coalesce(v_actor_name, v_role),
      now()
    );

    v_updated := v_updated + 1;
  end loop;

  return jsonb_build_object('ok', true, 'updated', v_updated);
end;
$$;

revoke all on function public.apply_order_stock_delta(jsonb) from public, anon;
grant execute on function public.apply_order_stock_delta(jsonb) to authenticated, service_role;

commit;

-- =============================================================================
-- POST-MIGRATION VERIFICATION QUERIES (Run manually in Supabase SQL Editor)
-- =============================================================================
-- 1. Confirm authenticated cannot SELECT pin_hash or pin_code on public.employees:
--    select column_name, privilege_type
--    from information_schema.role_column_grants
--    where grantee = 'authenticated' and table_schema = 'public' and table_name = 'employees'
--    order by column_name;
--
-- 2. Confirm authenticated has SELECT only on public.subscriptions:
--    select privilege_type
--    from information_schema.role_table_grants
--    where grantee = 'authenticated' and table_schema = 'public' and table_name = 'subscriptions';
--
-- 3. Confirm append-only privileges on audit_logs & employee_activity_logs:
--    select table_name, privilege_type
--    from information_schema.role_table_grants
--    where grantee = 'authenticated'
--      and table_schema = 'public'
--      and table_name in ('audit_logs', 'employee_activity_logs', 'whatsapp_logs', 'cash_shifts')
--    order by table_name, privilege_type;
--
-- 4. Confirm active triggers:
--    select event_object_table, trigger_name, event_manipulation
--    from information_schema.triggers
--    where trigger_schema = 'public'
--      and trigger_name in (
--        'trg_employees_sync_pin_metadata',
--        'trg_audit_logs_integrity',
--        'trg_cash_shifts_protect_totals',
--        'trg_employee_activity_integrity'
--      )
--    order by event_object_table, trigger_name;
--
-- 5. Confirm existing super_admins preserved:
--    select count(*) from public.super_admins;
--
-- =============================================================================
-- ROLLBACK CONSIDERATIONS (Additive migration — preserve data at all times)
-- =============================================================================
-- * To roll back triggers/column grants temporarily if an old client breaks:
--   - Drop only the new trigger(s) you need to pause (do NOT drop tables or rows).
--   - Never restore broad SELECT on employees.pin_hash or self-INSERT on subscriptions
--     unless strictly required in an isolated emergency maintenance window.
--   - Do NOT drop has_pin / pin_state columns once populated; they are additive.
