import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hashAppPinAsync, isValidAppPinFormat, verifyAppPinHashAsync } from './src/lib/pinSecurity';
import type { AccountSecuritySettingsSummary } from './src/types';

export interface SecurityAuthEnvConfig {
  appPinMaxAttempts?: number;
  appPinLockoutSeconds?: number;
}

export interface VerifiedPasswordAuthResult {
  ok: boolean;
  status?: number;
  error?: string;
  user?: {
    id: string;
    email: string;
    shopName: string;
    emailConfirmed?: boolean;
  };
  session?: {
    access_token: string;
    refresh_token: string;
    expires_at?: number;
    token_type?: string;
  };
}

export type PasswordVerifierFn = (
  email: string,
  password: string
) => Promise<VerifiedPasswordAuthResult>;

export interface SecurityUserRecord {
  user_id: string;
  email_2fa_enabled: boolean;
  email_2fa_enabled_at: string | null;
  app_pin_enabled: boolean;
  app_pin_hash: string | null;
  app_pin_version: number;
  app_pin_updated_at: string | null;
  failed_pin_attempts: number;
  pin_locked_until: string | null;
  last_security_verified_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SecurityAuditEventRecord {
  id: string;
  user_id: string;
  event_type: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

export class SecurityAuthMemoryStore {
  settings = new Map<string, SecurityUserRecord>();
  auditEvents: SecurityAuditEventRecord[] = [];
}

export interface SecurityRouteDeps {
  adminSupabase: SupabaseClient | null;
  supabaseUrl: string;
  supabaseAnonKey: string;
  signingKey?: string;
  memoryStore?: SecurityAuthMemoryStore;
  env?: SecurityAuthEnvConfig;
  passwordVerifierOverride?: PasswordVerifierFn;
  nowMs?: () => number;
  authenticateReq: (
    req: Request
  ) => Promise<{ id: string; email: string; emailConfirmed: boolean; jwt: string } | null>;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function redactSensitiveTokens(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bre_[A-Za-z0-9_]{6,}\b/g, 're_[REDACTED]');
}

export function resolveSecurityAuthConfig(
  override?: SecurityAuthEnvConfig
): Required<SecurityAuthEnvConfig> {
  return {
    appPinMaxAttempts: clampInt(
      override?.appPinMaxAttempts ?? process.env.APP_PIN_MAX_ATTEMPTS,
      5,
      2,
      10
    ),
    appPinLockoutSeconds: clampInt(
      override?.appPinLockoutSeconds ?? process.env.APP_PIN_LOCKOUT_SECONDS,
      300,
      10,
      3600
    ),
  };
}

function isMissingSecurityTable(err?: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    /Could not find the table|relation .* does not exist/i.test(err.message || '')
  );
}

function defaultSecurityRecord(userId: string, nowIso: string): SecurityUserRecord {
  return {
    user_id: userId,
    email_2fa_enabled: false,
    email_2fa_enabled_at: null,
    app_pin_enabled: false,
    app_pin_hash: null,
    app_pin_version: 1,
    app_pin_updated_at: null,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    last_security_verified_at: null,
    created_at: nowIso,
    updated_at: nowIso,
  };
}

function toSafeSummary(row: SecurityUserRecord): AccountSecuritySettingsSummary {
  return {
    appPinEnabled: Boolean(row.app_pin_enabled),
    appPinVersion: Number(row.app_pin_version) || 1,
    appPinUpdatedAt: row.app_pin_updated_at,
    failedPinAttempts: Number(row.failed_pin_attempts) || 0,
    pinLockedUntil: row.pin_locked_until,
    lastSecurityVerifiedAt: row.last_security_verified_at,
  };
}

export function registerSecurityAuthRoutes(app: Express, deps: SecurityRouteDeps): void {
  const getConfig = () => resolveSecurityAuthConfig(deps.env);
  const mem = deps.memoryStore ?? new SecurityAuthMemoryStore();
  const getNowMs = () => (deps.nowMs ? deps.nowMs() : Date.now());

  const getSecurityRecord = async (userId: string): Promise<SecurityUserRecord> => {
    const nowIso = new Date(getNowMs()).toISOString();
    if (deps.adminSupabase && !deps.memoryStore) {
      const { data, error } = await deps.adminSupabase
        .from('user_security_settings')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();
      if (!error && data) {
        return data as SecurityUserRecord;
      }
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    const existing = mem.settings.get(userId);
    if (existing) return existing;
    const fresh = defaultSecurityRecord(userId, nowIso);
    mem.settings.set(userId, fresh);
    return fresh;
  };

  const saveSecurityRecord = async (record: SecurityUserRecord): Promise<SecurityUserRecord> => {
    const updated: SecurityUserRecord = {
      ...record,
      updated_at: new Date(getNowMs()).toISOString(),
    };
    mem.settings.set(updated.user_id, updated);

    if (deps.adminSupabase && !deps.memoryStore) {
      const { data, error } = await deps.adminSupabase
        .from('user_security_settings')
        .upsert(updated, { onConflict: 'user_id' })
        .select('*')
        .single();
      if (!error && data) {
        const persisted = data as SecurityUserRecord;
        mem.settings.set(updated.user_id, persisted);
        return persisted;
      }
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    return updated;
  };

  const recordAudit = async (
    userId: string,
    eventType: string,
    metadata: Record<string, unknown> = {}
  ): Promise<void> => {
    const entry: SecurityAuditEventRecord = {
      id: crypto.randomUUID(),
      user_id: userId,
      event_type: eventType,
      metadata,
      created_at: new Date(getNowMs()).toISOString(),
    };
    mem.auditEvents.unshift(entry);
    if (mem.auditEvents.length > 300) mem.auditEvents.length = 300;
    if (deps.adminSupabase && !deps.memoryStore) {
      try {
        await deps.adminSupabase.from('security_audit_events').insert(entry);
      } catch {
        // non-blocking audit log insert
      }
    }
  };

  const verifyPassword = async (
    email: string,
    password: string
  ): Promise<VerifiedPasswordAuthResult> => {
    if (deps.passwordVerifierOverride) {
      return deps.passwordVerifierOverride(email, password);
    }
    if (!deps.supabaseUrl || !deps.supabaseAnonKey) {
      return {
        ok: false,
        status: 503,
        error: 'Supabase authentication is not configured on the server.',
      };
    }
    try {
      const ephemeral = createClient(deps.supabaseUrl, deps.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      });
      const { data, error } = await ephemeral.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password,
      });
      if (error || !data?.user || !data?.session) {
        return {
          ok: false,
          status: 401,
          error: error?.message || 'Invalid email or password.',
        };
      }
      const u = data.user;
      return {
        ok: true,
        user: {
          id: u.id,
          email: (u.email || email).trim().toLowerCase(),
          shopName: (u.user_metadata?.shop_name as string) || 'Khaas Retail',
          emailConfirmed: Boolean(
            u.email_confirmed_at || (u as { confirmed_at?: string | null }).confirmed_at
          ),
        },
        session: {
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at,
          token_type: data.session.token_type,
        },
      };
    } catch {
      return {
        ok: false,
        status: 503,
        error: 'Authentication service is temporarily unreachable.',
      };
    }
  };

  // =========================================================================
  // 1) ACCOUNT SECURITY SETTINGS
  // =========================================================================

  app.get('/api/security/settings', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const row = await getSecurityRecord(user.id);
      return res.json({
        ok: true,
        settings: toSafeSummary(row),
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to load account security settings.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/security/settings', message });
      return res.status(500).json({
        ok: false,
        error: message,
      });
    }
  });

  // =========================================================================
  // 2) OPTIONAL APP PIN MANAGEMENT & VERIFICATION (4-6 DIGITS)
  // =========================================================================

  const checkAndTrackPinVerification = async (
    row: SecurityUserRecord,
    candidatePin: string
  ): Promise<
    | { ok: true; record: SecurityUserRecord }
    | {
        ok: false;
        status: number;
        code: string;
        error: string;
        attemptsRemaining?: number;
        lockedUntil?: string;
        retryAfterSeconds?: number;
      }
  > => {
    const config = getConfig();
    const nowMs = getNowMs();
    if (row.pin_locked_until) {
      const lockMs = new Date(row.pin_locked_until).getTime();
      if (nowMs < lockMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((lockMs - nowMs) / 1000));
        return {
          ok: false,
          status: 429,
          code: 'APP_PIN_LOCKED',
          lockedUntil: row.pin_locked_until,
          retryAfterSeconds,
          attemptsRemaining: 0,
          error: `Too many incorrect PIN attempts. Try again in ${retryAfterSeconds}s or sign out and sign back in.`,
        };
      }
    }

    const valid = await verifyAppPinHashAsync(candidatePin, row.app_pin_hash);
    if (!valid) {
      const nextAttempts = (row.failed_pin_attempts || 0) + 1;
      const shouldLock = nextAttempts >= config.appPinMaxAttempts;
      const lockedUntil = shouldLock
        ? new Date(nowMs + config.appPinLockoutSeconds * 1000).toISOString()
        : null;
      await saveSecurityRecord({
        ...row,
        failed_pin_attempts: nextAttempts,
        pin_locked_until: lockedUntil,
      });
      if (shouldLock) {
        await recordAudit(row.user_id, 'app_pin_locked', { attempts: nextAttempts });
      }
      const remaining = Math.max(0, config.appPinMaxAttempts - nextAttempts);
      return {
        ok: false,
        status: shouldLock ? 429 : 401,
        code: shouldLock ? 'APP_PIN_LOCKED' : 'INVALID_APP_PIN',
        attemptsRemaining: remaining,
        lockedUntil: lockedUntil ?? undefined,
        retryAfterSeconds: shouldLock ? config.appPinLockoutSeconds : undefined,
        error: shouldLock
          ? `Too many incorrect App PIN attempts. Locked for ${config.appPinLockoutSeconds}s. Sign out and sign back in if needed.`
          : `Incorrect App PIN. ${remaining} attempt(s) remaining.`,
      };
    }

    const updated = await saveSecurityRecord({
      ...row,
      failed_pin_attempts: 0,
      pin_locked_until: null,
      last_security_verified_at: new Date(nowMs).toISOString(),
    });
    return { ok: true, record: updated };
  };

  app.post('/api/security/app-pin/set', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const newPin = typeof req.body?.newPin === 'string' ? req.body.newPin.trim() : '';
      const currentPin =
        typeof req.body?.currentPin === 'string' ? req.body.currentPin.trim() : '';
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

      if (!isValidAppPinFormat(newPin)) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_APP_PIN_FORMAT',
          error: 'App PIN must be 4 to 6 numeric digits.',
        });
      }

      const current = await getSecurityRecord(user.id);
      const wasEnabled = Boolean(current.app_pin_enabled && current.app_pin_hash);

      if (wasEnabled) {
        if (currentPin) {
          const pinCheck = await checkAndTrackPinVerification(current, currentPin);
          if (pinCheck.ok === false) {
            return res.status(pinCheck.status).json({
              ok: false,
              code: pinCheck.code,
              attemptsRemaining: pinCheck.attemptsRemaining,
              lockedUntil: pinCheck.lockedUntil,
              retryAfterSeconds: pinCheck.retryAfterSeconds,
              error: pinCheck.error,
            });
          }
        } else if (currentPassword && user.email) {
          const authCheck = await verifyPassword(user.email, currentPassword);
          if (!authCheck.ok || authCheck.user?.id !== user.id) {
            return res.status(401).json({
              ok: false,
              code: 'INVALID_PASSWORD',
              error: 'Current password is incorrect.',
            });
          }
        } else {
          return res.status(400).json({
            ok: false,
            code: 'CURRENT_PIN_REQUIRED',
            error: 'Current App PIN or account password is required to change your PIN.',
          });
        }
      }

      const pinHash = await hashAppPinAsync(newPin);
      const nowIso = new Date(getNowMs()).toISOString();
      const latest = await getSecurityRecord(user.id);
      const updated = await saveSecurityRecord({
        ...latest,
        app_pin_enabled: true,
        app_pin_hash: pinHash,
        app_pin_version: (Number(latest.app_pin_version) || 1) + (wasEnabled ? 1 : 0),
        app_pin_updated_at: nowIso,
        failed_pin_attempts: 0,
        pin_locked_until: null,
        last_security_verified_at: nowIso,
      });

      await recordAudit(user.id, wasEnabled ? 'app_pin_changed' : 'app_pin_enabled', {
        appPinVersion: updated.app_pin_version,
      });

      return res.json({
        ok: true,
        settings: toSafeSummary(updated),
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to save App PIN.',
      });
    }
  });

  app.post('/api/security/app-pin/disable', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const currentPin =
        typeof req.body?.currentPin === 'string' ? req.body.currentPin.trim() : '';
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';

      const current = await getSecurityRecord(user.id);
      if (current.app_pin_enabled && current.app_pin_hash) {
        if (currentPin) {
          const pinCheck = await checkAndTrackPinVerification(current, currentPin);
          if (pinCheck.ok === false) {
            return res.status(pinCheck.status).json({
              ok: false,
              code: pinCheck.code,
              attemptsRemaining: pinCheck.attemptsRemaining,
              lockedUntil: pinCheck.lockedUntil,
              retryAfterSeconds: pinCheck.retryAfterSeconds,
              error: pinCheck.error,
            });
          }
        } else if (currentPassword && user.email) {
          const authCheck = await verifyPassword(user.email, currentPassword);
          if (!authCheck.ok || authCheck.user?.id !== user.id) {
            return res.status(401).json({
              ok: false,
              code: 'INVALID_PASSWORD',
              error: 'Current password is incorrect.',
            });
          }
        } else {
          return res.status(400).json({
            ok: false,
            code: 'CURRENT_PIN_REQUIRED',
            error: 'Enter your current App PIN or account password to disable App PIN lock.',
          });
        }
      }

      const nowIso = new Date(getNowMs()).toISOString();
      const updated = await saveSecurityRecord({
        ...current,
        app_pin_enabled: false,
        app_pin_hash: null,
        app_pin_version: (Number(current.app_pin_version) || 1) + 1,
        app_pin_updated_at: nowIso,
        failed_pin_attempts: 0,
        pin_locked_until: null,
        last_security_verified_at: nowIso,
      });

      await recordAudit(user.id, 'app_pin_disabled', {
        appPinVersion: updated.app_pin_version,
      });

      return res.json({
        ok: true,
        settings: toSafeSummary(updated),
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to disable App PIN.',
      });
    }
  });

  app.post('/api/security/app-pin/verify', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const pin = typeof req.body?.pin === 'string' ? req.body.pin.trim() : '';
      if (!isValidAppPinFormat(pin)) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_APP_PIN_FORMAT',
          error: 'App PIN must be 4 to 6 numeric digits.',
        });
      }

      const current = await getSecurityRecord(user.id);
      if (!current.app_pin_enabled || !current.app_pin_hash) {
        return res.json({
          ok: true,
          settings: toSafeSummary(current),
        });
      }

      const pinCheck = await checkAndTrackPinVerification(current, pin);
      if (pinCheck.ok === false) {
        return res.status(pinCheck.status).json({
          ok: false,
          code: pinCheck.code,
          attemptsRemaining: pinCheck.attemptsRemaining,
          lockedUntil: pinCheck.lockedUntil,
          retryAfterSeconds: pinCheck.retryAfterSeconds,
          error: pinCheck.error,
        });
      }

      return res.json({
        ok: true,
        settings: toSafeSummary(pinCheck.record),
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to verify App PIN.',
      });
    }
  });
}
