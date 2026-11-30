-- Additive, idempotent migration for Email Two-Factor Authentication (2FA),
-- Optional App PIN (4-6 digits), and Forgot PIN Email Recovery.
-- Safe to run multiple times; never drops tables or deletes existing data.

begin;

-- 1) Per-user account security settings (2FA & Optional App PIN)
create table if not exists public.user_security_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email_2fa_enabled boolean not null default false,
  email_2fa_enabled_at timestamptz,
  app_pin_enabled boolean not null default false,
  app_pin_hash text,
  app_pin_version integer not null default 1 check (app_pin_version >= 1),
  app_pin_updated_at timestamptz,
  failed_pin_attempts integer not null default 0 check (failed_pin_attempts >= 0),
  pin_locked_until timestamptz,
  last_security_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_security_settings enable row level security;

drop policy if exists "user_security_settings_owner_select" on public.user_security_settings;
create policy "user_security_settings_owner_select"
  on public.user_security_settings
  for select
  to authenticated
  using (auth.uid() = user_id);

-- Never expose app_pin_hash to browser clients via PostgREST table queries;
-- server routes (/api/security/*) return non-secret status fields only.
revoke all on public.user_security_settings from public, anon;
revoke all on public.user_security_settings from authenticated;
grant select (
  user_id,
  email_2fa_enabled,
  email_2fa_enabled_at,
  app_pin_enabled,
  app_pin_version,
  app_pin_updated_at,
  failed_pin_attempts,
  pin_locked_until,
  last_security_verified_at,
  created_at,
  updated_at
) on public.user_security_settings to authenticated;
grant all on public.user_security_settings to service_role;

-- 2) Server-only OTP challenges for Email 2FA & Forgot PIN Email Recovery
create table if not exists public.security_otp_challenges (
  id uuid primary key,
  user_id uuid references auth.users(id) on delete cascade,
  email text not null,
  purpose text not null check (
    purpose in ('login_2fa', 'enable_2fa', 'disable_2fa', 'pin_recovery')
  ),
  code_hash text not null,
  salt text not null,
  encrypted_session text,
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts >= 1),
  resend_count integer not null default 0 check (resend_count >= 0),
  resend_available_at timestamptz not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_security_otp_challenges_user_purpose
  on public.security_otp_challenges (user_id, purpose, created_at desc);

create index if not exists idx_security_otp_challenges_email_purpose
  on public.security_otp_challenges (lower(email), purpose, created_at desc);

alter table public.security_otp_challenges enable row level security;

-- Strictly server-side only (service_role); never readable or writable from anon/authenticated
revoke all on public.security_otp_challenges from public, anon, authenticated;
grant all on public.security_otp_challenges to service_role;

-- 3) Security audit trail (no OTPs, passwords, PINs, or hashes stored)
create table if not exists public.security_audit_events (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  event_type text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_security_audit_events_user_created
  on public.security_audit_events (user_id, created_at desc);

alter table public.security_audit_events enable row level security;

drop policy if exists "security_audit_events_owner_select" on public.security_audit_events;
create policy "security_audit_events_owner_select"
  on public.security_audit_events
  for select
  to authenticated
  using (auth.uid() = user_id);

revoke all on public.security_audit_events from public, anon, authenticated;
grant select (id, user_id, event_type, metadata, created_at)
  on public.security_audit_events to authenticated;
grant all on public.security_audit_events to service_role;

commit;
