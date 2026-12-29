import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';

// =============================================================================
// 1. SAFE HASHING, TIMING-SAFE COMPARISON & CLIENT IP HELPERS
// =============================================================================

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function isProductionRuntime(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'production' || Boolean(env.VERCEL);
}

export class MissingSecuritySecretError extends Error {
  readonly code = 'SECURITY_CONFIG_MISSING';
  readonly status = 503;

  constructor(message = 'Required server security secret is missing or invalid.') {
    super(message);
    this.name = 'MissingSecuritySecretError';
  }
}

function isValidIpLiteral(candidate: string): boolean {
  return Boolean(candidate && candidate.length <= 64 && /^[a-fA-F0-9.:]+$/.test(candidate));
}

export function getClientIp(req: Request): string {
  // Prefer Vercel's edge-overwritten header first so clients cannot spoof X-Forwarded-For.
  const vercelForwarded = req.header('x-vercel-forwarded-for');
  if (vercelForwarded) {
    const first = vercelForwarded.split(',')[0]?.trim() || '';
    if (isValidIpLiteral(first)) {
      return first;
    }
  }

  // Express populates req.ip using configured trust proxy depth (1 hop).
  const expressIp = (req.ip || '').replace(/^::ffff:/, '').trim();
  if (isValidIpLiteral(expressIp) && expressIp !== '127.0.0.1' && expressIp !== '::1') {
    return expressIp;
  }

  const realIp = (req.header('x-real-ip') || '').trim();
  if (isValidIpLiteral(realIp)) {
    return realIp;
  }

  // Fall back to the RIGHTMOST hop in x-forwarded-for (closest to trusted proxy),
  // never the attacker-controlled leftmost client-supplied entry.
  const forwarded = req.header('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded
      .split(',')
      .map((part) => part.trim())
      .filter((part) => isValidIpLiteral(part));
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }

  const remote = (req.socket?.remoteAddress || req.ip || 'unknown').replace(/^::ffff:/, '');
  return remote.slice(0, 64);
}

export function hashIdentifier(raw: string): string {
  return sha256Hex(raw.trim().toLowerCase()).slice(0, 32);
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}

function isMissingSecurityObjectError(err?: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST202' ||
    err.code === 'PGRST205' ||
    err.code === '42883' ||
    err.code === '42P01' ||
    err.code === '42703' ||
    /Could not find the (function|table|column)|relation .* does not exist|function .* does not exist|column .* does not exist/i.test(
      err.message || ''
    )
  );
}

// =============================================================================
// 2. SECURITY EVENT SANITIZER & MONITORING
// =============================================================================

export type SecurityEventType =
  | 'login_succeeded'
  | 'login_failed'
  | 'login_lockout'
  | 'password_recovery_requested'
  | 'staff_pin_failed'
  | 'staff_pin_lockout'
  | 'session_violation'
  | 'session_revoked'
  | 'session_expired'
  | 'unauthorized_request'
  | 'unauthorized_admin_access'
  | 'rate_limit_exceeded'
  | 'csrf_violation'
  | 'cors_violation';

export type SecurityEventSeverity = 'info' | 'warning' | 'critical';

export interface SecurityEventRecord {
  id: string;
  event_type: SecurityEventType;
  severity: SecurityEventSeverity;
  user_id: string | null;
  ip_hash: string | null;
  route: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

const FORBIDDEN_KEY_PATTERN =
  /pass(word|phrase)?|pin(_?(code|hash|salt|secret))?|token|jwt|secret|api_?key|authorization|cookie|credential|encryption_?key|service_?role|bearer|sbz_/i;

export function sanitizeSecretStrings(input: string): string {
  return input
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, 'Bearer [REDACTED]')
    .replace(/\bsbz_[A-Za-z0-9._\-]+/gi, 'sbz_[REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/g, '[REDACTED_JWT]')
    .replace(/\b(sk|pk|whsec|re|shpat|shpca|ck|cs)_[A-Za-z0-9_\-]{6,}/gi, '$1_[REDACTED]')
    .replace(/\bpbkdf2_sha256\$[^\s"']+/gi, '[REDACTED_HASH]')
    .slice(0, 500);
}

export function sanitizeSecurityMetadata(
  raw: Record<string, unknown> | undefined,
  depth = 0
): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || depth > 3) return {};
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) {
      continue;
    }
    if (value === null || value === undefined) {
      clean[key] = null;
    } else if (typeof value === 'boolean' || typeof value === 'number') {
      clean[key] = Number.isNaN(value) ? null : value;
    } else if (typeof value === 'string') {
      clean[key] = sanitizeSecretStrings(value);
    } else if (Array.isArray(value)) {
      clean[key] = value.slice(0, 20).map((item) =>
        typeof item === 'string'
          ? sanitizeSecretStrings(item)
          : typeof item === 'number' || typeof item === 'boolean'
            ? item
            : '[item]'
      );
    } else if (typeof value === 'object') {
      clean[key] = sanitizeSecurityMetadata(value as Record<string, unknown>, depth + 1);
    }
  }
  return clean;
}

export interface SecurityMonitorDeps {
  adminSupabase?: SupabaseClient | null;
  nowMs?: () => number;
  maxInMemoryEvents?: number;
  disableConsoleLog?: boolean;
}

export class SecurityEventMonitor {
  private readonly events: SecurityEventRecord[] = [];
  private readonly maxEvents: number;
  private readonly nowMs: () => number;
  private readonly adminSupabase: SupabaseClient | null;
  private readonly disableConsoleLog: boolean;

  constructor(deps?: SecurityMonitorDeps) {
    this.adminSupabase = deps?.adminSupabase ?? null;
    this.nowMs = deps?.nowMs ?? (() => Date.now());
    this.maxEvents = deps?.maxInMemoryEvents ?? 500;
    this.disableConsoleLog = Boolean(deps?.disableConsoleLog);
  }

  async log(input: {
    eventType: SecurityEventType;
    severity?: SecurityEventSeverity;
    userId?: string | null;
    ip?: string | null;
    route?: string;
    metadata?: Record<string, unknown>;
  }): Promise<SecurityEventRecord> {
    const severity: SecurityEventSeverity =
      input.severity ??
      (input.eventType === 'session_violation' ||
      input.eventType === 'unauthorized_admin_access' ||
      input.eventType === 'csrf_violation'
        ? 'critical'
        : input.eventType === 'login_succeeded'
          ? 'info'
          : 'warning');

    const record: SecurityEventRecord = {
      id: crypto.randomUUID(),
      event_type: input.eventType,
      severity,
      user_id: input.userId ?? null,
      ip_hash: input.ip ? hashIdentifier(input.ip) : null,
      route: sanitizeSecretStrings(String(input.route || 'unknown')).slice(0, 160),
      metadata: sanitizeSecurityMetadata(input.metadata),
      created_at: new Date(this.nowMs()).toISOString(),
    };

    this.events.unshift(record);
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents;
    }

    if (!this.disableConsoleLog && severity !== 'info' && process.env.NODE_ENV !== 'test') {
      console.warn('[SmartBitz SecurityEvent]', {
        eventType: record.event_type,
        severity: record.severity,
        route: record.route,
        userId: record.user_id ? record.user_id.slice(0, 8) + '…' : null,
        ipHash: record.ip_hash ? record.ip_hash.slice(0, 12) : null,
        metadata: record.metadata,
      });
    }

    if (this.adminSupabase) {
      try {
        await this.adminSupabase.from('security_events').insert(record);
      } catch {
        // Non-blocking: never fail live POS workflows if security_events table is not migrated yet
      }
    }

    return record;
  }

  getRecent(filter?: { userId?: string; eventType?: SecurityEventType; limit?: number }): SecurityEventRecord[] {
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
    return this.events
      .filter((e) => {
        if (filter?.userId && e.user_id !== filter.userId) return false;
        if (filter?.eventType && e.event_type !== filter.eventType) return false;
        return true;
      })
      .slice(0, limit);
  }
}

// =============================================================================
// 3. SERVERLESS-COMPATIBLE RATE LIMITER (SUPABASE RPC + BOUNDED MEMORY)
// =============================================================================

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAtMs: number;
  retryAfterSeconds: number;
  source: 'supabase' | 'memory';
}

export interface RateLimitRule {
  scope: string;
  maxRequests: number;
  windowSeconds: number;
}

export const RATE_LIMIT_RULES = {
  AUTH_LOGIN_IP: { scope: 'auth_login_ip', maxRequests: 10, windowSeconds: 60 },
  AUTH_LOGIN_EMAIL: { scope: 'auth_login_email', maxRequests: 8, windowSeconds: 60 },
  AUTH_RECOVERY_IP: { scope: 'auth_recovery_ip', maxRequests: 5, windowSeconds: 300 },
  AUTH_RECOVERY_EMAIL: { scope: 'auth_recovery_email', maxRequests: 3, windowSeconds: 300 },
  STAFF_PIN: { scope: 'staff_pin', maxRequests: 8, windowSeconds: 60 },
  APP_PIN: { scope: 'app_pin', maxRequests: 10, windowSeconds: 60 },
  AI_ASSIST: { scope: 'ai_assist', maxRequests: 12, windowSeconds: 60 },
  SUBSCRIPTIONS: { scope: 'subscriptions', maxRequests: 15, windowSeconds: 60 },
  WHATSAPP_SEND: { scope: 'whatsapp_send', maxRequests: 25, windowSeconds: 60 },
  WEBHOOK_WHATSAPP: { scope: 'webhook_whatsapp', maxRequests: 60, windowSeconds: 60 },
  WEBHOOK_INTEGRATION: { scope: 'webhook_integration', maxRequests: 60, windowSeconds: 60 },
  ADMIN_API: { scope: 'admin_api', maxRequests: 30, windowSeconds: 60 },
  SECURITY_API: { scope: 'security_api', maxRequests: 20, windowSeconds: 60 },
} as const satisfies Record<string, RateLimitRule>;

interface MemoryRateBucket {
  count: number;
  resetAtMs: number;
}

export class SharedRateLimiter {
  private readonly buckets = new Map<string, MemoryRateBucket>();
  private readonly maxBuckets: number;
  private readonly adminSupabase: SupabaseClient | null;
  private readonly nowMs: () => number;
  private rpcUnavailableUntilMs = 0;

  constructor(deps?: {
    adminSupabase?: SupabaseClient | null;
    nowMs?: () => number;
    maxBuckets?: number;
  }) {
    this.adminSupabase = deps?.adminSupabase ?? null;
    this.nowMs = deps?.nowMs ?? (() => Date.now());
    this.maxBuckets = deps?.maxBuckets ?? 20_000;
  }

  private pruneExpired(now: number): void {
    if (this.buckets.size < this.maxBuckets) return;
    for (const [k, v] of this.buckets.entries()) {
      if (now >= v.resetAtMs) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxBuckets) {
      const dropCount = Math.ceil(this.maxBuckets * 0.2);
      let i = 0;
      for (const k of this.buckets.keys()) {
        this.buckets.delete(k);
        if (++i >= dropCount) break;
      }
    }
  }

  private consumeMemory(key: string, maxRequests: number, windowSeconds: number): RateLimitResult {
    const now = this.nowMs();
    const windowMs = windowSeconds * 1000;
    const existing = this.buckets.get(key);

    if (!existing || now >= existing.resetAtMs) {
      this.pruneExpired(now);
      const resetAtMs = now + windowMs;
      this.buckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        resetAtMs,
        retryAfterSeconds: 0,
        source: 'memory',
      };
    }

    if (existing.count >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1000));
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSeconds,
        source: 'memory',
      };
    }

    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSeconds: 0,
      source: 'memory',
    };
  }

  async consume(rule: RateLimitRule, identifier: string): Promise<RateLimitResult> {
    const safeKey = `${rule.scope}:${hashIdentifier(identifier)}`;
    const now = this.nowMs();

    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc('consume_rate_limit', {
          p_key: safeKey,
          p_max_requests: rule.maxRequests,
          p_window_seconds: rule.windowSeconds,
        });
        if (!error && data && typeof data === 'object') {
          const row = data as {
            allowed?: boolean;
            remaining?: number;
            reset_at?: string;
            retry_after_seconds?: number;
          };
          const resetAtMs = row.reset_at
            ? new Date(row.reset_at).getTime()
            : now + rule.windowSeconds * 1000;
          return {
            allowed: Boolean(row.allowed),
            remaining: Math.max(0, Number(row.remaining ?? 0)),
            resetAtMs: Number.isFinite(resetAtMs) ? resetAtMs : now + rule.windowSeconds * 1000,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0)),
            source: 'supabase',
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          // Avoid hammering a missing RPC on every request; retry periodically
          this.rpcUnavailableUntilMs = now + 5 * 60_000;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 60_000;
      }
    }

    return this.consumeMemory(safeKey, rule.maxRequests, rule.windowSeconds);
  }
}

export function setRateLimitHeaders(res: Response, result: RateLimitResult, limit: number): void {
  res.setHeader('X-RateLimit-Limit', String(limit));
  res.setHeader('X-RateLimit-Remaining', String(result.remaining));
  res.setHeader('X-RateLimit-Reset', String(Math.ceil(result.resetAtMs / 1000)));
  if (!result.allowed) {
    res.setHeader('Retry-After', String(Math.max(1, result.retryAfterSeconds)));
  }
}

// =============================================================================
// 4. SAFE TEMPORARY LOGIN & STAFF PIN LOCKOUT TRACKER
// =============================================================================

export interface LockoutConfig {
  maxAttempts: number;
  lockoutSeconds: number;
  windowSeconds: number;
}

export function resolveLoginLockoutConfig(env: NodeJS.ProcessEnv = process.env): LockoutConfig {
  return {
    maxAttempts: clampInt(env.LOGIN_MAX_ATTEMPTS, 5, 3, 15),
    lockoutSeconds: clampInt(env.LOGIN_LOCKOUT_SECONDS, 900, 60, 3600),
    windowSeconds: 900,
  };
}

export function resolveStaffPinLockoutConfig(env: NodeJS.ProcessEnv = process.env): LockoutConfig {
  return {
    maxAttempts: clampInt(env.STAFF_PIN_MAX_ATTEMPTS, 5, 3, 15),
    lockoutSeconds: clampInt(env.STAFF_PIN_LOCKOUT_SECONDS, 300, 60, 3600),
    windowSeconds: 600,
  };
}

interface LockoutEntry {
  attempts: number;
  windowStartMs: number;
  lockedUntilMs: number | null;
}

export interface LockoutStatus {
  locked: boolean;
  attempts: number;
  remainingAttempts: number;
  lockedUntilMs: number | null;
  retryAfterSeconds: number;
}

export class AttemptLockoutTracker {
  private readonly entries = new Map<string, LockoutEntry>();
  private readonly adminSupabase: SupabaseClient | null;
  private readonly nowMs: () => number;
  private readonly scope: string;
  private rpcUnavailableUntilMs = 0;

  constructor(deps: {
    scope: string;
    adminSupabase?: SupabaseClient | null;
    nowMs?: () => number;
  }) {
    this.scope = deps.scope;
    this.adminSupabase = deps.adminSupabase ?? null;
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }

  private toKey(identifier: string): string {
    return `${this.scope}:${hashIdentifier(identifier)}`;
  }

  async getStatus(identifier: string, config: LockoutConfig): Promise<LockoutStatus> {
    const key = this.toKey(identifier);
    const now = this.nowMs();

    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc('get_login_lockout_status', {
          p_key: key,
          p_max_attempts: config.maxAttempts,
        });
        if (!error && data && typeof data === 'object') {
          const row = data as {
            locked?: boolean;
            attempts?: number;
            locked_until?: string | null;
            retry_after_seconds?: number;
          };
          const attempts = Number(row.attempts ?? 0);
          return {
            locked: Boolean(row.locked),
            attempts,
            remainingAttempts: Math.max(0, config.maxAttempts - attempts),
            lockedUntilMs: row.locked_until ? new Date(row.locked_until).getTime() : null,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0)),
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          this.rpcUnavailableUntilMs = now + 5 * 60_000;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 60_000;
      }
    }

    const existing = this.entries.get(key);
    if (!existing) {
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0,
      };
    }

    if (existing.lockedUntilMs && now < existing.lockedUntilMs) {
      return {
        locked: true,
        attempts: existing.attempts,
        remainingAttempts: 0,
        lockedUntilMs: existing.lockedUntilMs,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.lockedUntilMs - now) / 1000)),
      };
    }

    if (existing.lockedUntilMs && now >= existing.lockedUntilMs) {
      this.entries.delete(key);
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0,
      };
    }

    if (now - existing.windowStartMs > config.windowSeconds * 1000) {
      this.entries.delete(key);
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0,
      };
    }

    return {
      locked: false,
      attempts: existing.attempts,
      remainingAttempts: Math.max(0, config.maxAttempts - existing.attempts),
      lockedUntilMs: null,
      retryAfterSeconds: 0,
    };
  }

  async recordFailure(identifier: string, config: LockoutConfig): Promise<LockoutStatus> {
    const key = this.toKey(identifier);
    const now = this.nowMs();

    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc('record_failed_login_attempt', {
          p_key: key,
          p_max_attempts: config.maxAttempts,
          p_window_seconds: config.windowSeconds,
          p_lockout_seconds: config.lockoutSeconds,
        });
        if (!error && data && typeof data === 'object') {
          const row = data as {
            locked?: boolean;
            attempts?: number;
            locked_until?: string | null;
            retry_after_seconds?: number;
          };
          const attempts = Number(row.attempts ?? 1);
          return {
            locked: Boolean(row.locked),
            attempts,
            remainingAttempts: Math.max(0, config.maxAttempts - attempts),
            lockedUntilMs: row.locked_until ? new Date(row.locked_until).getTime() : null,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0)),
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          this.rpcUnavailableUntilMs = now + 5 * 60_000;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 60_000;
      }
    }

    const existing = this.entries.get(key);
    if (
      !existing ||
      now - existing.windowStartMs > config.windowSeconds * 1000 ||
      (existing.lockedUntilMs && now >= existing.lockedUntilMs)
    ) {
      const lockedUntilMs =
        1 >= config.maxAttempts ? now + config.lockoutSeconds * 1000 : null;
      this.entries.set(key, { attempts: 1, windowStartMs: now, lockedUntilMs });
      return {
        locked: Boolean(lockedUntilMs),
        attempts: 1,
        remainingAttempts: Math.max(0, config.maxAttempts - 1),
        lockedUntilMs,
        retryAfterSeconds: lockedUntilMs ? config.lockoutSeconds : 0,
      };
    }

    existing.attempts += 1;
    if (existing.attempts >= config.maxAttempts) {
      existing.lockedUntilMs = now + config.lockoutSeconds * 1000;
      return {
        locked: true,
        attempts: existing.attempts,
        remainingAttempts: 0,
        lockedUntilMs: existing.lockedUntilMs,
        retryAfterSeconds: config.lockoutSeconds,
      };
    }

    return {
      locked: false,
      attempts: existing.attempts,
      remainingAttempts: Math.max(0, config.maxAttempts - existing.attempts),
      lockedUntilMs: null,
      retryAfterSeconds: 0,
    };
  }

  async clear(identifier: string): Promise<void> {
    const key = this.toKey(identifier);
    this.entries.delete(key);
    if (this.adminSupabase && this.nowMs() >= this.rpcUnavailableUntilMs) {
      try {
        await this.adminSupabase.rpc('clear_login_attempts', { p_key: key });
      } catch {
        // non-blocking
      }
    }
  }
}

// =============================================================================
// 5. STAFF SESSION SIGNING SECRET, REVOCATION & TOKEN BINDING
// =============================================================================

const EPHEMERAL_STAFF_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');
let warnedMissingStaffSecret = false;

export interface StaffSessionSigningConfig {
  staffSessionSecret?: string;
  ttlHours?: number;
}

export function resolveStaffSessionSecret(override?: string): {
  key: Buffer;
  source: 'env_secret' | 'ephemeral_memory';
} {
  const rawEnv = (override ?? process.env.STAFF_SESSION_SECRET ?? '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  const reusesServiceRoleKey = Boolean(serviceRoleKey && rawEnv && rawEnv === serviceRoleKey);
  const isStrongConfigured =
    rawEnv.length >= 16 &&
    !rawEnv.includes('YOUR_') &&
    !rawEnv.includes('CHANGE_ME') &&
    !reusesServiceRoleKey;

  if (isStrongConfigured) {
    return {
      key: crypto
        .createHmac('sha256', rawEnv)
        .update('smartbitz:staff-session:v2')
        .digest(),
      source: 'env_secret',
    };
  }

  if (isProductionRuntime()) {
    throw new MissingSecuritySecretError(
      reusesServiceRoleKey
        ? 'STAFF_SESSION_SECRET must not reuse SUPABASE_SERVICE_ROLE_KEY.'
        : 'STAFF_SESSION_SECRET must be configured (minimum 16 characters) in production.'
    );
  }

  if (!warnedMissingStaffSecret && process.env.NODE_ENV !== 'test') {
    warnedMissingStaffSecret = true;
    console.warn(
      '[SmartBitz Security] STAFF_SESSION_SECRET is not configured for local development. Using an ephemeral in-memory signing key.'
    );
  }

  return {
    key: crypto
      .createHmac('sha256', EPHEMERAL_STAFF_SIGNING_SECRET)
      .update('smartbitz:staff-session:v2')
      .digest(),
    source: 'ephemeral_memory',
  };
}

export function resolveStaffSessionTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const hours = clampInt(env.STAFF_SESSION_TTL_HOURS, 12, 1, 24);
  return hours * 60 * 60 * 1000;
}

export class SessionRevocationStore {
  private readonly revokedJtis = new Map<string, number>();
  private readonly revokedTokenHashes = new Map<string, number>();
  private readonly userRevokedBeforeMs = new Map<string, number>();
  private readonly employeeRevokedBeforeMs = new Map<string, number>();

  private prune(now: number): void {
    if (this.revokedJtis.size > 5000) {
      for (const [k, exp] of this.revokedJtis.entries()) {
        if (now > exp) this.revokedJtis.delete(k);
      }
    }
    if (this.revokedTokenHashes.size > 5000) {
      for (const [k, exp] of this.revokedTokenHashes.entries()) {
        if (now > exp) this.revokedTokenHashes.delete(k);
      }
    }
  }

  revokeToken(token: string, jti: string | undefined, expiresAtMs: number, nowMs = Date.now()): void {
    this.prune(nowMs);
    const keepUntil = Math.max(expiresAtMs, nowMs + 60_000);
    if (token) {
      this.revokedTokenHashes.set(sha256Hex(token), keepUntil);
    }
    if (jti) {
      this.revokedJtis.set(jti, keepUntil);
    }
  }

  revokeAllForUser(userId: string, nowMs = Date.now()): void {
    this.userRevokedBeforeMs.set(userId, nowMs);
  }

  revokeAllForEmployee(userId: string, employeeId: string, nowMs = Date.now()): void {
    this.employeeRevokedBeforeMs.set(`${userId}:${employeeId}`, nowMs);
  }

  isRevoked(params: {
    token: string;
    jti?: string;
    userId: string;
    employeeId?: string;
    issuedAtMs?: number;
    nowMs?: number;
  }): boolean {
    const now = params.nowMs ?? Date.now();
    if (params.token) {
      const exp = this.revokedTokenHashes.get(sha256Hex(params.token));
      if (exp && now <= exp) return true;
    }
    if (params.jti) {
      const exp = this.revokedJtis.get(params.jti);
      if (exp && now <= exp) return true;
    }
    if (typeof params.issuedAtMs === 'number') {
      const userCutoff = this.userRevokedBeforeMs.get(params.userId);
      if (userCutoff && params.issuedAtMs <= userCutoff) return true;
      if (params.employeeId) {
        const empCutoff = this.employeeRevokedBeforeMs.get(`${params.userId}:${params.employeeId}`);
        if (empCutoff && params.issuedAtMs <= empCutoff) return true;
      }
    }
    return false;
  }
}

export const COOKIE_NAME_STAFF_SESSION = 'sbz_staff_session';

export function buildSecureStaffCookie(token: string, maxAgeSeconds: number, isSecure: boolean): string {
  const parts = [
    `${COOKIE_NAME_STAFF_SESSION}=${encodeURIComponent(token)}`,
    'Path=/api',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    'HttpOnly',
    isSecure ? 'SameSite=None' : 'SameSite=Lax',
  ];
  if (isSecure) {
    parts.push('Secure');
    parts.push('Partitioned');
  }
  return parts.join('; ');
}

export function clearSecureStaffCookie(isSecure: boolean): string {
  return buildSecureStaffCookie('', 0, isSecure);
}

// =============================================================================
// 6. HTTP SECURITY HEADERS, STRICT CORS & CSRF PROTECTION
// =============================================================================

function parseOrigin(raw: string | undefined): string {
  const clean = (raw || '').trim();
  if (!clean || clean === 'MY_APP_URL') return '';
  try {
    return new URL(clean).origin;
  } catch {
    return '';
  }
}

export function resolveAllowedOrigins(req: Request): Set<string> {
  const allowed = new Set<string>();
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) allowed.add(appOrigin);

  const viteApiOrigin = parseOrigin(process.env.VITE_API_ORIGIN);
  if (viteApiOrigin) allowed.add(viteApiOrigin);

  const extra = (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => parseOrigin(s))
    .filter(Boolean);
  for (const origin of extra) allowed.add(origin);

  const forwardedHost = (req.header('x-forwarded-host') || req.header('host') || '')
    .split(',')[0]
    ?.trim();
  if (forwardedHost && /^[a-zA-Z0-9._:\-]+$/.test(forwardedHost)) {
    const proto =
      (req.header('x-forwarded-proto') || req.protocol || 'http').split(',')[0]?.trim() || 'http';
    const hostOrigin = parseOrigin(`${proto}://${forwardedHost}`);
    if (hostOrigin) allowed.add(hostOrigin);
  }
  return allowed;
}

export function isLoopbackOrigin(origin: string): boolean {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}

export function isHttpsRequest(req: Request): boolean {
  const forwardedProto = (req.header('x-forwarded-proto') || '').split(',')[0]?.trim().toLowerCase();
  if (forwardedProto === 'https') return true;
  if (forwardedProto === 'http') return false;
  return req.secure;
}

export function buildAppContentSecurityPolicy(req: Request): string {
  const extraConnectOrigins: string[] = [];
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) extraConnectOrigins.push(appOrigin);
  const apiOrigin = parseOrigin(process.env.VITE_API_ORIGIN);
  if (apiOrigin) extraConnectOrigins.push(apiOrigin);
  const supabaseOrigin = parseOrigin(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL);
  if (supabaseOrigin) {
    extraConnectOrigins.push(supabaseOrigin);
    extraConnectOrigins.push(supabaseOrigin.replace(/^https:/, 'wss:'));
  }

  const connectSrc = [
    "'self'",
    'https://*.supabase.co',
    'wss://*.supabase.co',
    'https://graph.facebook.com',
    'https://fonts.googleapis.com',
    'https://fonts.gstatic.com',
    ...Array.from(new Set(extraConnectOrigins)),
  ].join(' ');

  const isLocal = !isHttpsRequest(req) && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.header('host') || '');

  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    `connect-src ${connectSrc}${isLocal ? ' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*' : ''}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self' https://*.google.com https://*.usercontent.goog https://*.run.app",
  ].join('; ');
}

const CSRF_EXEMPT_PREFIXES = [
  '/api/webhooks/',
  '/api/integrations/shopify/webhooks',
  '/api/integrations/woocommerce/webhooks',
  '/api/integrations/custom/webhooks',
  '/api/storefront/',
];

const SENSITIVE_NO_STORE_PREFIXES = [
  '/api/auth/',
  '/api/admin/',
  '/api/staff/',
  '/api/security/',
  '/api/subscriptions/',
  '/api/rbac/',
];

export function createHttpSecurityMiddleware(monitor: SecurityEventMonitor) {
  return (req: Request, res: Response, next: NextFunction) => {
    const pathname = req.path || req.originalUrl || '';
    const isApi = pathname.startsWith('/api/');
    const method = req.method.toUpperCase();
    const isSecure = isHttpsRequest(req);
    const requestOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';

    // Baseline hardening headers (compatible with PWA, Electron, and AI Studio preview iframe)
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Permissions-Policy',
      'camera=(self), microphone=(), geolocation=(), payment=(), usb=()'
    );
    res.setHeader('X-DNS-Prefetch-Control', 'off');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');

    if (isSecure) {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    }

    if (isApi) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      res.setHeader('X-Frame-Options', 'DENY');
      if (SENSITIVE_NO_STORE_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
        res.setHeader('Pragma', 'no-cache');
      }
    } else {
      res.setHeader('Content-Security-Policy', buildAppContentSecurityPolicy(req));
    }

    // Strict CORS allowlist (never emits wildcard '*' on authenticated endpoints)
    const allowedOrigins = resolveAllowedOrigins(req);
    const originAllowed =
      !requestOrigin || isLoopbackOrigin(requestOrigin) || allowedOrigins.has(requestOrigin);

    if (requestOrigin && originAllowed) {
      res.setHeader('Access-Control-Allow-Origin', requestOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, x-staff-session, x-requested-with'
      );
      res.setHeader(
        'Access-Control-Expose-Headers',
        'X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After'
      );
      if (method === 'OPTIONS') {
        return res.status(204).end();
      }
    } else if (requestOrigin && !originAllowed && isApi) {
      const isExemptWebhook = CSRF_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
      if (!isExemptWebhook && ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'].includes(method)) {
        void monitor.log({
          eventType: 'cors_violation',
          severity: 'warning',
          ip: getClientIp(req),
          route: pathname,
          metadata: { method, originHost: requestOrigin.slice(0, 120) },
        });
        return res.status(403).json({ error: 'Cross-origin request blocked by security policy.' });
      }
    }

    // CSRF defense on state-changing API requests (especially cookie-bearing requests)
    if (isApi && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      const isExempt = CSRF_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
      if (!isExempt) {
        const hasCookies = Boolean(req.header('cookie'));
        const hasCustomHeader = Boolean(
          req.header('authorization') ||
            req.header('x-staff-session') ||
            req.header('x-requested-with')
        );
        if (hasCookies && !requestOrigin && !hasCustomHeader) {
          void monitor.log({
            eventType: 'csrf_violation',
            severity: 'critical',
            ip: getClientIp(req),
            route: pathname,
            metadata: { method, reason: 'missing_origin_and_custom_header' },
          });
          return res.status(403).json({ error: 'CSRF validation failed.' });
        }
        if (requestOrigin && !originAllowed) {
          void monitor.log({
            eventType: 'csrf_violation',
            severity: 'critical',
            ip: getClientIp(req),
            route: pathname,
            metadata: { method, reason: 'origin_mismatch' },
          });
          return res.status(403).json({ error: 'CSRF validation failed.' });
        }
      }
    }

    return next();
  };
}

export function extractValidPasswordResetRedirect(raw: unknown, req: Request): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) {
    const appOrigin = parseOrigin(process.env.APP_URL);
    return appOrigin || undefined;
  }
  const parsedOrigin = parseOrigin(raw);
  if (!parsedOrigin) return undefined;
  const allowed = resolveAllowedOrigins(req);
  if (allowed.has(parsedOrigin) || isLoopbackOrigin(parsedOrigin)) {
    return parsedOrigin;
  }
  return undefined;
}
