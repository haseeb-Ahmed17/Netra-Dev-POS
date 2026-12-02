-- Additive, non-destructive migration making Staff PIN / Register Lock optional and disabled by default.
-- Preserves strict RBAC across verified owner identity/sessions and staff PIN sessions.
-- Safe to run multiple times; never deletes users, employees, PIN hashes, or store records.

begin;

alter table if exists public.store_settings
  add column if not exists staff_pin_lock_enabled boolean not null default false;

-- Enforce employee active status and role integrity (e.role = s.role) when resolving x-staff-session.
create or replace function public.current_staff_role()
returns text
language plpgsql
stable
security definer
set search_path = public, extensions, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_headers jsonb := '{}'::jsonb;
  v_token text;
  v_role text;
begin
  if v_uid is null then
    return null;
  end if;

  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_token := nullif(btrim(coalesce(v_headers ->> 'x-staff-session', '')), '');
  if v_token is null then
    return null;
  end if;

  select e.role
  into v_role
  from public.staff_sessions s
  join public.employees e
    on e.id = s.employee_id
   and e.user_id = s.user_id
  where s.token = v_token
    and s.user_id = v_uid
    and s.expires_at > now()
    and e.is_active = true
    and e.role = s.role
    and e.role in ('admin', 'manager', 'cashier')
  limit 1;

  return v_role;
end;
$$;

revoke all on function public.current_staff_role() from public;
grant execute on function public.current_staff_role() to authenticated, service_role;

create or replace function public.is_staff_role_in(p_allowed text[])
returns boolean
language plpgsql
stable
security definer
set search_path = public, extensions, auth
as $$
declare
  v_uid uuid := auth.uid();
  v_headers jsonb := '{}'::jsonb;
  v_jwt jsonb := '{}'::jsonb;
  v_staff_token text;
  v_effective_role text;
  v_has_employees boolean := false;
  v_staff_pin_lock_enabled boolean := false;
  v_owner_verified boolean := false;
  v_jwt_role text;
  v_jwt_session_id_text text;
  v_jwt_session_uuid uuid;
  v_auth_session_valid boolean := false;
begin
  -- Deny unauthenticated callers or empty role requirements.
  if v_uid is null or coalesce(array_length(p_allowed, 1), 0) = 0 then
    return false;
  end if;

  begin
    v_headers := coalesce(nullif(current_setting('request.headers', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_headers := '{}'::jsonb;
  end;

  v_staff_token := nullif(btrim(coalesce(v_headers ->> 'x-staff-session', '')), '');

  -- 1. If x-staff-session is present, ALWAYS validate it strictly and enforce the employee's
  --    actual assigned role. Invalid, forged, expired, or deactivated tokens fail closed (false).
  if v_staff_token is not null then
    v_effective_role := public.current_staff_role();
    if v_effective_role is null then
      return false;
    end if;
    return v_effective_role = any(p_allowed);
  end if;

  -- 2. Determine whether optional Staff PIN / Register Lock is explicitly enabled (default false).
  begin
    select coalesce(s.staff_pin_lock_enabled, false)
    into v_staff_pin_lock_enabled
    from public.store_settings s
    where s.user_id = v_uid
    limit 1;
  exception when undefined_column then
    v_staff_pin_lock_enabled := false;
  end;

  v_staff_pin_lock_enabled := coalesce(v_staff_pin_lock_enabled, false);

  -- 3. When Staff PIN Lock is enabled and active staff exist without x-staff-session, fail closed.
  if v_staff_pin_lock_enabled then
    select exists (
      select 1
      from public.employees e
      where e.user_id = v_uid
        and e.is_active = true
    )
    into v_has_employees;

    if v_has_employees then
      return false;
    end if;
  end if;

  -- 4. No x-staff-session was sent and PIN Lock is either disabled or store is in 0-staff bootstrap:
  --    verify the caller against auth.users + active auth.sessions + JWT role claims, then enforce
  --    RBAC explicitly using the verified owner role ('admin') against p_allowed.
  begin
    v_jwt := coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
  exception when others then
    v_jwt := '{}'::jsonb;
  end;

  v_jwt_role := nullif(btrim(coalesce(v_jwt ->> 'role', '')), '');
  if v_jwt_role is null or v_jwt_role not in ('authenticated', 'service_role') then
    return false;
  end if;

  select exists (
    select 1
    from auth.users u
    where u.id = v_uid
      and u.deleted_at is null
      and coalesce(u.banned_until, '-infinity'::timestamptz) <= now()
  )
  into v_owner_verified;

  if not coalesce(v_owner_verified, false) then
    return false;
  end if;

  if v_jwt_role <> 'service_role' then
    v_jwt_session_id_text := nullif(btrim(coalesce(v_jwt ->> 'session_id', '')), '');
    if v_jwt_session_id_text is null then
      return false;
    end if;

    begin
      v_jwt_session_uuid := v_jwt_session_id_text::uuid;
      select exists (
        select 1
        from auth.sessions s
        where s.id = v_jwt_session_uuid
          and s.user_id = v_uid
          and (s.not_after is null or s.not_after > now())
      )
      into v_auth_session_valid;
    exception
      when invalid_text_representation or undefined_table or undefined_column or insufficient_privilege then
        v_auth_session_valid := false;
      when others then
        v_auth_session_valid := false;
    end;

    if not coalesce(v_auth_session_valid, false) then
      return false;
    end if;
  end if;

  v_effective_role := 'admin';
  return v_effective_role = any(p_allowed);
end;
$$;

revoke all on function public.is_staff_role_in(text[]) from public;
grant execute on function public.is_staff_role_in(text[]) to authenticated, service_role;

commit;
