import crypto from 'node:crypto';
import type { Express, Request, Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hashAppPinAsync, isValidAppPinFormat, verifyAppPinHashAsync } from './src/lib/pinSecurity';
import type { AccountSecuritySettingsSummary, EmailOtpPurpose } from './src/types';

export interface SecurityAuthEnvConfig {
  resendApiKey?: string;
  emailFrom?: string;
  emailWebhookUrl?: string;
  otpTtlSeconds?: number;
  resendCooldownSeconds?: number;
  otpMaxAttempts?: number;
  appPinMaxAttempts?: number;
  appPinLockoutSeconds?: number;
  rateLimitWindowSeconds?: number;
  rateLimitMaxPerWindow?: number;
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

export interface SecurityEmailDispatchPayload {
  to: string;
  purpose: EmailOtpPurpose;
  code: string;
  expiresInMinutes: number;
  shopName?: string;
}

export type SecurityEmailSenderFn = (
  payload: SecurityEmailDispatchPayload
) => Promise<{ ok: boolean; provider?: string; error?: string }>;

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

export interface SecurityOtpChallengeRecord {
  id: string;
  user_id: string | null;
  email: string;
  purpose: EmailOtpPurpose;
  code_hash: string;
  salt: string;
  encrypted_session: string | null;
  attempts: number;
  max_attempts: number;
  resend_count: number;
  resend_available_at: string;
  expires_at: string;
  consumed_at: string | null;
  created_at: string;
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
  challenges = new Map<string, SecurityOtpChallengeRecord>();
  auditEvents: SecurityAuditEventRecord[] = [];
  usedRecoveryChallengeIds = new Set<string>();
}

export interface SecurityRouteDeps {
  adminSupabase: SupabaseClient | null;
  supabaseUrl: string;
  supabaseAnonKey: string;
  signingKey: string;
  memoryStore?: SecurityAuthMemoryStore;
  env?: SecurityAuthEnvConfig;
  emailSenderOverride?: SecurityEmailSenderFn;
  passwordVerifierOverride?: PasswordVerifierFn;
  nowMs?: () => number;
  emailFetchOverride?: typeof fetch;
  authenticateReq: (
    req: Request
  ) => Promise<{ id: string; email: string; emailConfirmed: boolean; jwt: string } | null>;
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

function stripZeroWidthAndControl(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF\r\n]/g, '').trim();
}

function stripMatchingOuterQuotes(value: string): string {
  let cleaned = stripZeroWidthAndControl(value);
  while (
    cleaned.length >= 2 &&
    ((cleaned.startsWith('"') && cleaned.endsWith('"')) ||
      (cleaned.startsWith("'") && cleaned.endsWith("'")))
  ) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

function sanitizeResendApiKey(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = stripMatchingOuterQuotes(raw);
  if (/^bearer\s+/i.test(cleaned)) {
    cleaned = cleaned.replace(/^bearer\s+/i, '').trim();
  }
  return cleaned;
}

function sanitizeEmailFromEnv(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return stripMatchingOuterQuotes(raw);
}

function sanitizeEmailWebhookEnv(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return stripMatchingOuterQuotes(raw);
}

const EMAIL_ADDRESS_RE = /^[^\s@<>()[\],;:]+@[^\s@<>()[\],;:]+\.[^\s@<>()[\],;:]{2,}$/;

export function parseSenderEmailHeader(rawFrom: string): {
  valid: boolean;
  fromHeader: string;
  address: string;
  domain: string;
  isPlaceholderDomain: boolean;
} {
  const normalized = sanitizeEmailFromEnv(rawFrom);
  if (!normalized) {
    return {
      valid: false,
      fromHeader: '',
      address: '',
      domain: '',
      isPlaceholderDomain: false,
    };
  }
  const angleMatch = /^(?:(.*?)\s*)?<([^<>]+)>$/.exec(normalized);
  const candidateEmail = (angleMatch ? angleMatch[2] : normalized).trim().toLowerCase();
  const valid = EMAIL_ADDRESS_RE.test(candidateEmail);
  const domain = valid ? candidateEmail.split('@')[1] || '' : '';
  const isPlaceholderDomain = domain === 'yourdomain.com';
  return {
    valid,
    fromHeader: normalized,
    address: candidateEmail,
    domain,
    isPlaceholderDomain,
  };
}

function redactSensitiveTokens(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bre_[A-Za-z0-9_]{6,}\b/g, 're_[REDACTED]');
}

export function resolveSecurityAuthConfig(
  override?: SecurityAuthEnvConfig
): Required<Omit<SecurityAuthEnvConfig, 'resendApiKey' | 'emailFrom' | 'emailWebhookUrl'>> & {
  resendApiKey: string;
  emailFrom: string;
  emailWebhookUrl: string;
} {
  return {
    resendApiKey: sanitizeResendApiKey(override?.resendApiKey ?? process.env.RESEND_API_KEY ?? ''),
    emailFrom: sanitizeEmailFromEnv(override?.emailFrom ?? process.env.AUTH_EMAIL_FROM ?? ''),
    emailWebhookUrl: sanitizeEmailWebhookEnv(
      override?.emailWebhookUrl ?? process.env.AUTH_EMAIL_WEBHOOK_URL ?? ''
    ),
    otpTtlSeconds: clampInt(
      override?.otpTtlSeconds ?? process.env.EMAIL_2FA_OTP_TTL_SECONDS,
      600,
      30,
      3600
    ),
    resendCooldownSeconds: clampInt(
      override?.resendCooldownSeconds ?? process.env.EMAIL_2FA_RESEND_COOLDOWN_SECONDS,
      60,
      1,
      600
    ),
    otpMaxAttempts: clampInt(
      override?.otpMaxAttempts ?? process.env.EMAIL_2FA_MAX_ATTEMPTS,
      5,
      2,
      10
    ),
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
    rateLimitWindowSeconds: clampInt(override?.rateLimitWindowSeconds, 900, 30, 3600),
    rateLimitMaxPerWindow: clampInt(override?.rateLimitMaxPerWindow, 8, 2, 30),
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

export function maskEmailAddress(email: string): string {
  const clean = email.trim().toLowerCase();
  const atIdx = clean.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = clean.slice(0, atIdx);
  const domain = clean.slice(atIdx + 1);
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}***@${domain}`;
}

function deriveAesKey(signingKey: string): Buffer {
  return crypto.createHash('sha256').update(`smartbitz-security-v1:${signingKey}`).digest();
}

function sealSessionPayload(payload: unknown, signingKey: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveAesKey(signingKey), iv);
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify(payload), 'utf8'),
    cipher.final(),
  ]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function unsealSessionPayload<T>(sealed: string, signingKey: string): T | null {
  const parts = sealed.split('.');
  if (parts.length !== 3) return null;
  try {
    const iv = Buffer.from(parts[0], 'base64url');
    const tag = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveAesKey(signingKey), iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    return JSON.parse(decrypted) as T;
  } catch {
    return null;
  }
}

function hashOtpCode(challengeId: string, salt: string, code: string, signingKey: string): string {
  return crypto
    .createHmac('sha256', deriveAesKey(signingKey))
    .update(`${challengeId}:${salt}:${code.trim()}`)
    .digest('hex');
}

function timingSafeHexEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateSixDigitOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

interface RecoveryTokenPayload {
  typ: 'pin_recovery';
  cid: string;
  uid: string;
  ver: number;
  exp: number;
}

function signRecoveryToken(payload: RecoveryTokenPayload, signingKey: string): string {
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveAesKey(signingKey))
    .update(`rec:${encoded}`)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

function verifyRecoveryToken(
  token: string,
  signingKey: string,
  nowMs: number
): RecoveryTokenPayload | null {
  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', deriveAesKey(signingKey))
    .update(`rec:${encoded}`)
    .digest('base64url');
  if (!timingSafeHexEquals(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as RecoveryTokenPayload;
    if (
      parsed.typ !== 'pin_recovery' ||
      !parsed.cid ||
      !parsed.uid ||
      !Number.isInteger(parsed.ver) ||
      typeof parsed.exp !== 'number' ||
      nowMs > parsed.exp
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function isEmailProviderConfigured(
  config: ReturnType<typeof resolveSecurityAuthConfig>,
  emailSenderOverride?: SecurityEmailSenderFn
): boolean {
  if (emailSenderOverride) return true;
  if (config.resendApiKey && config.emailFrom) return true;
  if (config.emailWebhookUrl) return true;
  return false;
}

async function dispatchOtpEmail(
  payload: SecurityEmailDispatchPayload,
  config: ReturnType<typeof resolveSecurityAuthConfig>,
  emailSenderOverride?: SecurityEmailSenderFn,
  fetchImpl: typeof fetch = fetch
): Promise<{ ok: boolean; code?: string; error?: string }> {
  if (emailSenderOverride) {
    return emailSenderOverride(payload);
  }

  const recipientEmail = stripZeroWidthAndControl(payload.to).toLowerCase();
  const recipientMasked = maskEmailAddress(recipientEmail);
  if (!EMAIL_ADDRESS_RE.test(recipientEmail)) {
    console.error('[SmartBitz Security Email]', {
      stage: 'invalid_recipient',
      purpose: payload.purpose,
      recipientMasked,
    });
    return {
      ok: false,
      code: 'INVALID_RECIPIENT_EMAIL',
      error: 'Account email address is invalid for OTP delivery.',
    };
  }

  const subjectByPurpose: Record<EmailOtpPurpose, string> = {
    login_2fa: 'Your SmartBitz POS Login Verification Code',
    enable_2fa: 'Confirm Enabling Email 2FA — SmartBitz POS',
    disable_2fa: 'Confirm Disabling Email 2FA — SmartBitz POS',
    pin_recovery: 'SmartBitz POS App PIN Recovery Code',
  };

  const labelByPurpose: Record<EmailOtpPurpose, string> = {
    login_2fa: 'sign in to your SmartBitz POS account',
    enable_2fa: 'enable Email Two-Factor Authentication',
    disable_2fa: 'disable Email Two-Factor Authentication',
    pin_recovery: 'reset your SmartBitz POS App Lock PIN',
  };

  const subject = subjectByPurpose[payload.purpose];
  const plainText = [
    'SmartBitz POS Security Code',
    `Use this 6-digit verification code to ${labelByPurpose[payload.purpose]}: ${payload.code}`,
    `This code expires in ${payload.expiresInMinutes} minute(s). Never share this code with anyone.`,
  ].join('\n\n');
  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #e2e8f0;border-radius:12px;color:#0f172a;">
      <h2 style="margin:0 0 12px 0;font-size:18px;">SmartBitz POS Security Code</h2>
      <p style="margin:0 0 16px 0;font-size:14px;line-height:1.5;color:#334155;">
        Use the 6-digit verification code below to ${labelByPurpose[payload.purpose]}:
      </p>
      <div style="font-family:monospace;font-size:28px;font-weight:700;letter-spacing:0.25em;padding:16px;text-align:center;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:16px;">
        ${payload.code}
      </div>
      <p style="margin:0;font-size:12px;color:#64748b;">
        This code expires in ${payload.expiresInMinutes} minute(s). Never share this code with anyone. If you did not request this, you can safely ignore this email.
      </p>
    </div>
  `.trim();

  if (config.resendApiKey && config.emailFrom) {
    const parsedSender = parseSenderEmailHeader(config.emailFrom);
    if (!parsedSender.valid || parsedSender.isPlaceholderDomain) {
      const reason = parsedSender.isPlaceholderDomain
        ? 'AUTH_EMAIL_FROM still uses placeholder domain yourdomain.com. Configure a verified Resend sender email.'
        : 'AUTH_EMAIL_FROM format is invalid. Use "SmartBitz POS <verified@yourdomain.com>" or "verified@yourdomain.com".';
      console.error('[SmartBitz Security Email]', {
        stage: 'invalid_email_from',
        purpose: payload.purpose,
        recipientMasked,
        senderDomain: parsedSender.domain || '(invalid)',
        isPlaceholderDomain: parsedSender.isPlaceholderDomain,
      });
      return {
        ok: false,
        code: 'INVALID_EMAIL_SENDER',
        error: reason,
      };
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetchImpl('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: parsedSender.fromHeader,
          to: [recipientEmail],
          subject,
          html,
          text: plainText,
        }),
        signal: controller.signal,
      });
      const rawBody = await resp.text().catch(() => '');
      let parsedBody: Record<string, unknown> | null = null;
      if (rawBody) {
        try {
          parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          parsedBody = null;
        }
      }

      if (!resp.ok) {
        const providerName =
          typeof parsedBody?.name === 'string' ? parsedBody.name : undefined;
        const rawProviderMsg =
          typeof parsedBody?.message === 'string'
            ? parsedBody.message
            : typeof parsedBody?.error === 'string'
            ? parsedBody.error
            : !rawBody.trim().startsWith('<')
            ? rawBody
            : '';
        const cleanMsg = redactSensitiveTokens(rawProviderMsg).trim().slice(0, 280);
        console.error('[SmartBitz Security Email]', {
          stage: 'resend_api_rejected',
          purpose: payload.purpose,
          status: resp.status,
          providerName,
          senderDomain: parsedSender.domain,
          recipientMasked,
          message: cleanMsg || `HTTP ${resp.status}`,
        });
        return {
          ok: false,
          code: 'EMAIL_DELIVERY_FAILED',
          error: `Email provider rejected delivery (${resp.status})${cleanMsg ? `: ${cleanMsg}` : ''}.`,
        };
      }

      const emailId = typeof parsedBody?.id === 'string' ? parsedBody.id : undefined;
      console.info('[SmartBitz Security Email]', {
        stage: 'resend_sent',
        purpose: payload.purpose,
        emailId,
        senderDomain: parsedSender.domain,
        recipientMasked,
      });
      return { ok: true };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      const rawErrMsg = isTimeout
        ? 'Email delivery service timed out. Please try again.'
        : err instanceof Error
        ? err.message
        : 'Unable to reach email delivery service.';
      const safeErrMsg = redactSensitiveTokens(rawErrMsg);
      console.error('[SmartBitz Security Email]', {
        stage: 'resend_network_error',
        purpose: payload.purpose,
        senderDomain: parsedSender.domain,
        recipientMasked,
        isTimeout,
        message: safeErrMsg,
      });
      return {
        ok: false,
        code: 'EMAIL_DELIVERY_FAILED',
        error: safeErrMsg,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  if (config.emailWebhookUrl) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 8000);
    try {
      const resp = await fetchImpl(config.emailWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: recipientEmail,
          subject,
          purpose: payload.purpose,
          code: payload.code,
          expiresInMinutes: payload.expiresInMinutes,
          html,
          text: plainText,
        }),
        signal: controller.signal,
      });
      if (!resp.ok) {
        console.error('[SmartBitz Security Email]', {
          stage: 'webhook_rejected',
          purpose: payload.purpose,
          status: resp.status,
          recipientMasked,
        });
        return {
          ok: false,
          code: 'EMAIL_DELIVERY_FAILED',
          error: `Custom email webhook failed (${resp.status}).`,
        };
      }
      return { ok: true };
    } catch (err) {
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      const safeErrMsg = redactSensitiveTokens(
        isTimeout
          ? 'Email delivery webhook timed out. Please try again.'
          : err instanceof Error
          ? err.message
          : 'Unable to reach custom email webhook.'
      );
      console.error('[SmartBitz Security Email]', {
        stage: 'webhook_network_error',
        purpose: payload.purpose,
        recipientMasked,
        isTimeout,
        message: safeErrMsg,
      });
      return {
        ok: false,
        code: 'EMAIL_DELIVERY_FAILED',
        error: safeErrMsg,
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  console.warn('[SmartBitz Security Email]', {
    stage: 'provider_not_configured',
    purpose: payload.purpose,
    hasResendApiKey: Boolean(config.resendApiKey),
    hasEmailFrom: Boolean(config.emailFrom),
    hasEmailWebhookUrl: Boolean(config.emailWebhookUrl),
  });
  return {
    ok: false,
    code: 'EMAIL_PROVIDER_NOT_CONFIGURED',
    error:
      'Transactional email delivery is not configured on the server yet. Set RESEND_API_KEY and AUTH_EMAIL_FROM (or AUTH_EMAIL_WEBHOOK_URL) in server environment variables.',
  };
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

function toSafeSummary(
  row: SecurityUserRecord,
  emailProviderConfigured: boolean
): AccountSecuritySettingsSummary {
  return {
    email2faEnabled: Boolean(row.email_2fa_enabled),
    email2faEnabledAt: row.email_2fa_enabled_at,
    appPinEnabled: Boolean(row.app_pin_enabled),
    appPinVersion: Number(row.app_pin_version) || 1,
    appPinUpdatedAt: row.app_pin_updated_at,
    failedPinAttempts: Number(row.failed_pin_attempts) || 0,
    pinLockedUntil: row.pin_locked_until,
    lastSecurityVerifiedAt: row.last_security_verified_at,
    emailProviderConfigured,
  };
}

export function registerSecurityAuthRoutes(app: Express, deps: SecurityRouteDeps): void {
  const getConfig = () => resolveSecurityAuthConfig(deps.env);
  const config = getConfig();
  const mem = deps.memoryStore ?? new SecurityAuthMemoryStore();
  const getNowMs = () => (deps.nowMs ? deps.nowMs() : Date.now());
  const rateTracker = new Map<string, number[]>();
  const getEmailProviderOk = () =>
    isEmailProviderConfigured(getConfig(), deps.emailSenderOverride);
  const emailProviderOk = getEmailProviderOk();

  const checkRateLimit = (bucketKey: string): { allowed: boolean; retryAfterSeconds: number } => {
    const now = getNowMs();
    const cutoff = now - config.rateLimitWindowSeconds * 1000;
    const prev = (rateTracker.get(bucketKey) ?? []).filter((ts) => ts > cutoff);
    if (prev.length >= config.rateLimitMaxPerWindow) {
      const oldest = prev[0] ?? now;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((oldest + config.rateLimitWindowSeconds * 1000 - now) / 1000)
      );
      rateTracker.set(bucketKey, prev);
      return { allowed: false, retryAfterSeconds };
    }
    prev.push(now);
    rateTracker.set(bucketKey, prev);
    return { allowed: true, retryAfterSeconds: 0 };
  };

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

  const insertChallenge = async (challenge: SecurityOtpChallengeRecord): Promise<void> => {
    mem.challenges.set(challenge.id, challenge);
    if (deps.adminSupabase && !deps.memoryStore) {
      const { error } = await deps.adminSupabase
        .from('security_otp_challenges')
        .insert(challenge);
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
  };

  const getChallenge = async (id: string): Promise<SecurityOtpChallengeRecord | null> => {
    if (deps.adminSupabase && !deps.memoryStore) {
      const { data, error } = await deps.adminSupabase
        .from('security_otp_challenges')
        .select('*')
        .eq('id', id)
        .maybeSingle();
      if (!error && data) {
        return data as SecurityOtpChallengeRecord;
      }
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    return mem.challenges.get(id) ?? null;
  };

  const updateChallenge = async (
    id: string,
    patch: Partial<SecurityOtpChallengeRecord>
  ): Promise<SecurityOtpChallengeRecord | null> => {
    const current = await getChallenge(id);
    if (!current) return null;
    const next: SecurityOtpChallengeRecord = { ...current, ...patch };
    mem.challenges.set(id, next);
    if (deps.adminSupabase && !deps.memoryStore) {
      const { error } = await deps.adminSupabase
        .from('security_otp_challenges')
        .update(patch)
        .eq('id', id);
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    return next;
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

  const createAndSendChallenge = async (params: {
    userId: string;
    email: string;
    purpose: EmailOtpPurpose;
    sessionBundle?: {
      user: { id: string; email: string; shopName: string };
      session: VerifiedPasswordAuthResult['session'];
    };
  }): Promise<
    | {
        ok: true;
        challenge: {
          challengeId: string;
          email: string;
          maskedEmail: string;
          purpose: EmailOtpPurpose;
          expiresAt: string;
          resendAvailableAt: string;
          attemptsRemaining: number;
        };
      }
    | { ok: false; status: number; code: string; error: string; retryAfterSeconds?: number }
  > => {
    const cleanEmail = params.email.trim().toLowerCase();
    const limit = checkRateLimit(`${params.purpose}:${cleanEmail}`);
    if (!limit.allowed) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_RATE_LIMITED',
        retryAfterSeconds: limit.retryAfterSeconds,
        error: `Too many verification code requests. Please wait ${limit.retryAfterSeconds}s and try again.`,
      };
    }

    const nowMs = getNowMs();
    const challengeId = crypto.randomUUID();
    const salt = crypto.randomBytes(16).toString('hex');
    const code = generateSixDigitOtp();
    const codeHash = hashOtpCode(challengeId, salt, code, deps.signingKey);
    const expiresAt = new Date(nowMs + config.otpTtlSeconds * 1000).toISOString();
    const resendAvailableAt = new Date(
      nowMs + config.resendCooldownSeconds * 1000
    ).toISOString();

    const delivery = await dispatchOtpEmail(
      {
        to: cleanEmail,
        purpose: params.purpose,
        code,
        expiresInMinutes: Math.max(1, Math.round(config.otpTtlSeconds / 60)),
        shopName: params.sessionBundle?.user.shopName,
      },
      getConfig(),
      deps.emailSenderOverride,
      deps.emailFetchOverride
    );

    if (!delivery.ok) {
      return {
        ok: false,
        status: delivery.code === 'EMAIL_PROVIDER_NOT_CONFIGURED' ? 503 : 502,
        code: delivery.code || 'EMAIL_DELIVERY_FAILED',
        error:
          delivery.error ||
          'Unable to send verification code email right now. Please try again.',
      };
    }

    const encryptedSession = params.sessionBundle
      ? sealSessionPayload(params.sessionBundle, deps.signingKey)
      : null;

    await insertChallenge({
      id: challengeId,
      user_id: params.userId,
      email: cleanEmail,
      purpose: params.purpose,
      code_hash: codeHash,
      salt,
      encrypted_session: encryptedSession,
      attempts: 0,
      max_attempts: config.otpMaxAttempts,
      resend_count: 0,
      resend_available_at: resendAvailableAt,
      expires_at: expiresAt,
      consumed_at: null,
      created_at: new Date(nowMs).toISOString(),
    });

    return {
      ok: true,
      challenge: {
        challengeId,
        email: cleanEmail,
        maskedEmail: maskEmailAddress(cleanEmail),
        purpose: params.purpose,
        expiresAt,
        resendAvailableAt,
        attemptsRemaining: config.otpMaxAttempts,
      },
    };
  };

  const resendExistingChallenge = async (params: {
    challengeId: string;
    expectedPurpose?: EmailOtpPurpose;
    expectedUserId?: string;
  }): Promise<
    | {
        ok: true;
        challenge: {
          challengeId: string;
          email: string;
          maskedEmail: string;
          purpose: EmailOtpPurpose;
          expiresAt: string;
          resendAvailableAt: string;
          attemptsRemaining: number;
        };
      }
    | { ok: false; status: number; code: string; error: string; retryAfterSeconds?: number }
  > => {
    const existing = await getChallenge(params.challengeId);
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: 'CHALLENGE_NOT_FOUND',
        error: 'Verification session expired or was not found. Please start again.',
      };
    }
    if (params.expectedPurpose && existing.purpose !== params.expectedPurpose) {
      return {
        ok: false,
        status: 400,
        code: 'CHALLENGE_PURPOSE_MISMATCH',
        error: 'Invalid verification challenge.',
      };
    }
    if (params.expectedUserId && existing.user_id !== params.expectedUserId) {
      return {
        ok: false,
        status: 403,
        code: 'CHALLENGE_FORBIDDEN',
        error: 'Verification challenge does not belong to this account.',
      };
    }
    if (existing.consumed_at) {
      return {
        ok: false,
        status: 400,
        code: 'OTP_ALREADY_USED',
        error: 'This verification session has already been completed.',
      };
    }
    if (existing.attempts >= existing.max_attempts) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_MAX_ATTEMPTS',
        error: 'Too many failed verification attempts. Please start a fresh request.',
      };
    }

    const nowMs = getNowMs();
    const cooldownUntilMs = new Date(existing.resend_available_at).getTime();
    if (nowMs < cooldownUntilMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((cooldownUntilMs - nowMs) / 1000));
      return {
        ok: false,
        status: 429,
        code: 'RESEND_COOLDOWN_ACTIVE',
        retryAfterSeconds,
        error: `Please wait ${retryAfterSeconds}s before requesting another code.`,
      };
    }

    if (existing.resend_count >= 5) {
      return {
        ok: false,
        status: 429,
        code: 'RESEND_LIMIT_REACHED',
        error: 'Maximum resend attempts reached. Please restart the verification process.',
      };
    }

    const limit = checkRateLimit(`${existing.purpose}:${existing.email}`);
    if (!limit.allowed) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_RATE_LIMITED',
        retryAfterSeconds: limit.retryAfterSeconds,
        error: `Too many verification code requests. Please wait ${limit.retryAfterSeconds}s and try again.`,
      };
    }

    const newSalt = crypto.randomBytes(16).toString('hex');
    const newCode = generateSixDigitOtp();
    const newHash = hashOtpCode(existing.id, newSalt, newCode, deps.signingKey);
    const expiresAt = new Date(nowMs + config.otpTtlSeconds * 1000).toISOString();
    const resendAvailableAt = new Date(
      nowMs + config.resendCooldownSeconds * 1000
    ).toISOString();

    const delivery = await dispatchOtpEmail(
      {
        to: existing.email,
        purpose: existing.purpose,
        code: newCode,
        expiresInMinutes: Math.max(1, Math.round(config.otpTtlSeconds / 60)),
      },
      getConfig(),
      deps.emailSenderOverride,
      deps.emailFetchOverride
    );

    if (!delivery.ok) {
      return {
        ok: false,
        status: delivery.code === 'EMAIL_PROVIDER_NOT_CONFIGURED' ? 503 : 502,
        code: delivery.code || 'EMAIL_DELIVERY_FAILED',
        error: delivery.error || 'Unable to resend verification email right now.',
      };
    }

    await updateChallenge(existing.id, {
      code_hash: newHash,
      salt: newSalt,
      resend_count: existing.resend_count + 1,
      resend_available_at: resendAvailableAt,
      expires_at: expiresAt,
    });

    return {
      ok: true,
      challenge: {
        challengeId: existing.id,
        email: existing.email,
        maskedEmail: maskEmailAddress(existing.email),
        purpose: existing.purpose,
        expiresAt,
        resendAvailableAt,
        attemptsRemaining: Math.max(0, existing.max_attempts - existing.attempts),
      },
    };
  };

  const verifyChallengeCode = async (params: {
    challengeId: string;
    code: string;
    expectedPurpose: EmailOtpPurpose;
    expectedUserId?: string;
  }): Promise<
    | { ok: true; challenge: SecurityOtpChallengeRecord }
    | { ok: false; status: number; code: string; error: string; attemptsRemaining?: number }
  > => {
    const cleanCode = params.code.trim();
    if (!/^\d{6}$/.test(cleanCode)) {
      return {
        ok: false,
        status: 400,
        code: 'INVALID_OTP_FORMAT',
        error: 'Please enter the 6-digit numeric verification code.',
      };
    }

    const challenge = await getChallenge(params.challengeId);
    if (!challenge || challenge.purpose !== params.expectedPurpose) {
      return {
        ok: false,
        status: 400,
        code: 'CHALLENGE_NOT_FOUND',
        error: 'Verification session is invalid or expired. Please request a new code.',
      };
    }
    if (params.expectedUserId && challenge.user_id !== params.expectedUserId) {
      return {
        ok: false,
        status: 403,
        code: 'CHALLENGE_FORBIDDEN',
        error: 'Verification code does not match your account.',
      };
    }
    if (challenge.consumed_at) {
      return {
        ok: false,
        status: 400,
        code: 'OTP_ALREADY_USED',
        error: 'This verification code has already been used. Please request a new one.',
      };
    }

    const nowMs = getNowMs();
    if (nowMs > new Date(challenge.expires_at).getTime()) {
      return {
        ok: false,
        status: 400,
        code: 'OTP_EXPIRED',
        error: 'Verification code has expired. Please request a new code.',
      };
    }

    if (challenge.attempts >= challenge.max_attempts) {
      return {
        ok: false,
        status: 429,
        code: 'OTP_MAX_ATTEMPTS',
        attemptsRemaining: 0,
        error: 'Too many incorrect verification attempts. Please start again.',
      };
    }

    const candidateHash = hashOtpCode(
      challenge.id,
      challenge.salt,
      cleanCode,
      deps.signingKey
    );

    if (!timingSafeHexEquals(candidateHash, challenge.code_hash)) {
      const nextAttempts = challenge.attempts + 1;
      const remaining = Math.max(0, challenge.max_attempts - nextAttempts);
      await updateChallenge(challenge.id, { attempts: nextAttempts });
      return {
        ok: false,
        status: remaining === 0 ? 429 : 400,
        code: remaining === 0 ? 'OTP_MAX_ATTEMPTS' : 'OTP_INCORRECT',
        attemptsRemaining: remaining,
        error:
          remaining === 0
            ? 'Maximum verification attempts exceeded. Please request a new code.'
            : `Incorrect verification code. ${remaining} attempt(s) remaining.`,
      };
    }

    const consumed = await updateChallenge(challenge.id, {
      consumed_at: new Date(nowMs).toISOString(),
      encrypted_session: null,
    });

    return {
      ok: true,
      challenge: { ...(consumed ?? challenge), encrypted_session: challenge.encrypted_session },
    };
  };

  // =========================================================================
  // 1) EMAIL 2FA LOGIN ROUTES
  // =========================================================================

  app.post('/api/auth/2fa/login-start', async (req: Request, res: Response) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!email || !password) {
        return res.status(400).json({
          ok: false,
          code: 'CREDENTIALS_REQUIRED',
          error: 'Email and password are required.',
        });
      }

      const authRes = await verifyPassword(email, password);
      if (!authRes.ok || !authRes.user || !authRes.session) {
        return res.status(authRes.status ?? 401).json({
          ok: false,
          code: 'INVALID_CREDENTIALS',
          error: authRes.error || 'Invalid email or password.',
        });
      }

      const settings = await getSecurityRecord(authRes.user.id);
      if (!settings.email_2fa_enabled) {
        return res.json({
          ok: true,
          requires2fa: false,
          user: {
            id: authRes.user.id,
            email: authRes.user.email,
            shopName: authRes.user.shopName,
          },
          session: authRes.session,
        });
      }

      const challengeRes = await createAndSendChallenge({
        userId: authRes.user.id,
        email: authRes.user.email,
        purpose: 'login_2fa',
        sessionBundle: {
          user: {
            id: authRes.user.id,
            email: authRes.user.email,
            shopName: authRes.user.shopName,
          },
          session: authRes.session,
        },
      });

      if (challengeRes.ok === false) {
        return res.status(challengeRes.status).json({
          ok: false,
          code: challengeRes.code,
          retryAfterSeconds: challengeRes.retryAfterSeconds,
          error: challengeRes.error,
        });
      }

      return res.json({
        ok: true,
        requires2fa: true,
        challenge: challengeRes.challenge,
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to start Email 2FA sign-in.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/2fa/login-start', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/auth/2fa/login-verify', async (req: Request, res: Response) => {
    try {
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (!challengeId || !code) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_REQUEST',
          error: 'Verification session ID and 6-digit code are required.',
        });
      }

      const verified = await verifyChallengeCode({
        challengeId,
        code,
        expectedPurpose: 'login_2fa',
      });

      if (verified.ok === false) {
        return res.status(verified.status).json({
          ok: false,
          code: verified.code,
          attemptsRemaining: verified.attemptsRemaining,
          error: verified.error,
        });
      }

      const sealed = verified.challenge.encrypted_session;
      const bundle = sealed
        ? unsealSessionPayload<{
            user: { id: string; email: string; shopName: string };
            session: VerifiedPasswordAuthResult['session'];
          }>(sealed, deps.signingKey)
        : null;

      if (!bundle?.user || !bundle?.session) {
        return res.status(400).json({
          ok: false,
          code: 'SESSION_EXPIRED',
          error: 'Login session could not be restored. Please sign in again.',
        });
      }

      const currentSettings = await getSecurityRecord(bundle.user.id);
      await saveSecurityRecord({
        ...currentSettings,
        last_security_verified_at: new Date(getNowMs()).toISOString(),
      });
      await recordAudit(bundle.user.id, '2fa_login_verified', {
        emailMasked: maskEmailAddress(bundle.user.email),
      });

      return res.json({
        ok: true,
        user: bundle.user,
        session: bundle.session,
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to verify 2FA login code.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/2fa/login-verify', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/auth/2fa/login-resend', async (req: Request, res: Response) => {
    try {
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      if (!challengeId) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_REQUEST',
          error: 'Challenge ID is required.',
        });
      }

      const resent = await resendExistingChallenge({
        challengeId,
        expectedPurpose: 'login_2fa',
      });
      if (resent.ok === false) {
        return res.status(resent.status).json({
          ok: false,
          code: resent.code,
          retryAfterSeconds: resent.retryAfterSeconds,
          error: resent.error,
        });
      }
      return res.json({ ok: true, challenge: resent.challenge });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to resend 2FA login code.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/2fa/login-resend', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  // =========================================================================
  // 2) ACCOUNT SECURITY SETTINGS & 2FA ENABLE / DISABLE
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
        settings: toSafeSummary(row, getEmailProviderOk()),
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

  app.post('/api/security/2fa/challenge', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const action = req.body?.action === 'disable' ? 'disable' : req.body?.action === 'enable' ? 'enable' : null;
      const currentPassword =
        typeof req.body?.currentPassword === 'string' ? req.body.currentPassword : '';
      if (!action || !currentPassword) {
        return res.status(400).json({
          ok: false,
          code: 'REAUTH_REQUIRED',
          error: 'Action and current account password are required.',
        });
      }
      if (!user.email) {
        return res.status(400).json({
          ok: false,
          code: 'EMAIL_MISSING',
          error: 'A verified account email is required for Email 2FA.',
        });
      }

      const authCheck = await verifyPassword(user.email, currentPassword);
      if (!authCheck.ok) {
        if (authCheck.status && authCheck.status >= 500) {
          console.error('[SmartBitz Security Route]', {
            route: '/api/security/2fa/challenge',
            stage: 'password_reauth_unavailable',
            status: authCheck.status,
          });
          return res.status(authCheck.status).json({
            ok: false,
            code: 'AUTH_SERVICE_UNAVAILABLE',
            error: authCheck.error || 'Authentication service is temporarily unreachable.',
          });
        }
        return res.status(401).json({
          ok: false,
          code: 'INVALID_PASSWORD',
          error: 'Current account password is incorrect.',
        });
      }
      if (authCheck.user?.id !== user.id) {
        return res.status(401).json({
          ok: false,
          code: 'INVALID_PASSWORD',
          error: 'Current account password is incorrect.',
        });
      }

      const purpose: EmailOtpPurpose = action === 'enable' ? 'enable_2fa' : 'disable_2fa';
      const challengeRes = await createAndSendChallenge({
        userId: user.id,
        email: user.email,
        purpose,
      });
      if (challengeRes.ok === false) {
        return res.status(challengeRes.status).json({
          ok: false,
          code: challengeRes.code,
          retryAfterSeconds: challengeRes.retryAfterSeconds,
          error: challengeRes.error,
        });
      }

      return res.json({
        ok: true,
        challenge: challengeRes.challenge,
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to send 2FA verification email.'
      );
      console.error('[SmartBitz Security Route]', {
        route: '/api/security/2fa/challenge',
        stage: 'unhandled_exception',
        message,
      });
      return res.status(500).json({
        ok: false,
        error: message,
      });
    }
  });

  app.post('/api/security/2fa/challenge-resend', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      if (!challengeId) {
        return res.status(400).json({ ok: false, error: 'Challenge ID is required.' });
      }
      const resent = await resendExistingChallenge({
        challengeId,
        expectedUserId: user.id,
      });
      if (resent.ok === false) {
        return res.status(resent.status).json({
          ok: false,
          code: resent.code,
          retryAfterSeconds: resent.retryAfterSeconds,
          error: resent.error,
        });
      }
      return res.json({ ok: true, challenge: resent.challenge });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to resend verification code.',
      });
    }
  });

  app.post('/api/security/2fa/toggle', async (req: Request, res: Response) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const action = req.body?.action === 'disable' ? 'disable' : req.body?.action === 'enable' ? 'enable' : null;
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';

      if (!action || !challengeId || !code) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_REQUEST',
          error: 'Action, verification challenge ID, and 6-digit code are required.',
        });
      }

      const expectedPurpose: EmailOtpPurpose = action === 'enable' ? 'enable_2fa' : 'disable_2fa';
      const verified = await verifyChallengeCode({
        challengeId,
        code,
        expectedPurpose,
        expectedUserId: user.id,
      });

      if (verified.ok === false) {
        return res.status(verified.status).json({
          ok: false,
          code: verified.code,
          attemptsRemaining: verified.attemptsRemaining,
          error: verified.error,
        });
      }

      const nowIso = new Date(getNowMs()).toISOString();
      const current = await getSecurityRecord(user.id);
      const updated = await saveSecurityRecord({
        ...current,
        email_2fa_enabled: action === 'enable',
        email_2fa_enabled_at: action === 'enable' ? nowIso : current.email_2fa_enabled_at,
        last_security_verified_at: nowIso,
      });

      await recordAudit(
        user.id,
        action === 'enable' ? '2fa_enabled' : '2fa_disabled',
        { emailMasked: maskEmailAddress(user.email) }
      );

      return res.json({
        ok: true,
        settings: toSafeSummary(updated, emailProviderOk),
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update Email 2FA setting.',
      });
    }
  });

  // =========================================================================
  // 3) OPTIONAL APP PIN MANAGEMENT & VERIFICATION (4-6 DIGITS)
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
          error: `Too many incorrect PIN attempts. Try again in ${retryAfterSeconds}s or use Forgot PIN.`,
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
          ? `Too many incorrect App PIN attempts. Locked for ${config.appPinLockoutSeconds}s. Use Forgot PIN to recover via email.`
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
        settings: toSafeSummary(updated, emailProviderOk),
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
        settings: toSafeSummary(updated, emailProviderOk),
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
          settings: toSafeSummary(current, emailProviderOk),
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
        settings: toSafeSummary(pinCheck.record, emailProviderOk),
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : 'Unable to verify App PIN.',
      });
    }
  });

  // =========================================================================
  // 4) FORGOT PIN EMAIL RECOVERY ROUTES (ONLINE ONLY)
  // =========================================================================

  app.post('/api/auth/pin-recovery/start', async (req: Request, res: Response) => {
    try {
      const authUser = await deps.authenticateReq(req);
      if (!authUser) {
        // Unauthenticated recovery lookup must never disclose whether an email exists.
        const candidateEmail =
          typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
        return res.status(200).json({
          ok: true,
          genericAccepted: true,
          maskedEmail: candidateEmail ? maskEmailAddress(candidateEmail) : '***',
          message:
            'Sign in to your account and open the App PIN lock screen to verify your email and reset your App PIN.',
        });
      }

      if (!authUser.email) {
        return res.status(400).json({
          ok: false,
          code: 'EMAIL_MISSING',
          error: 'No verified email address is linked to this account.',
        });
      }

      const settings = await getSecurityRecord(authUser.id);
      if (!settings.app_pin_enabled) {
        return res.status(400).json({
          ok: false,
          code: 'APP_PIN_NOT_ENABLED',
          error: 'App PIN lock is not enabled on this account.',
        });
      }

      const challengeRes = await createAndSendChallenge({
        userId: authUser.id,
        email: authUser.email,
        purpose: 'pin_recovery',
      });

      if (challengeRes.ok === false) {
        return res.status(challengeRes.status).json({
          ok: false,
          code: challengeRes.code,
          retryAfterSeconds: challengeRes.retryAfterSeconds,
          error: challengeRes.error,
        });
      }

      return res.json({
        ok: true,
        challenge: challengeRes.challenge,
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to send PIN recovery verification email.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/pin-recovery/start', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/auth/pin-recovery/resend', async (req: Request, res: Response) => {
    try {
      const authUser = await deps.authenticateReq(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      if (!challengeId) {
        return res.status(400).json({ ok: false, error: 'Challenge ID is required.' });
      }

      const resent = await resendExistingChallenge({
        challengeId,
        expectedPurpose: 'pin_recovery',
        expectedUserId: authUser.id,
      });
      if (resent.ok === false) {
        return res.status(resent.status).json({
          ok: false,
          code: resent.code,
          retryAfterSeconds: resent.retryAfterSeconds,
          error: resent.error,
        });
      }
      return res.json({ ok: true, challenge: resent.challenge });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to resend PIN recovery code.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/pin-recovery/resend', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/auth/pin-recovery/verify', async (req: Request, res: Response) => {
    try {
      const authUser = await deps.authenticateReq(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const challengeId =
        typeof req.body?.challengeId === 'string' ? req.body.challengeId.trim() : '';
      const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
      if (!challengeId || !code) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_REQUEST',
          error: 'Recovery challenge ID and 6-digit verification code are required.',
        });
      }

      const verified = await verifyChallengeCode({
        challengeId,
        code,
        expectedPurpose: 'pin_recovery',
        expectedUserId: authUser.id,
      });

      if (verified.ok === false) {
        return res.status(verified.status).json({
          ok: false,
          code: verified.code,
          attemptsRemaining: verified.attemptsRemaining,
          error: verified.error,
        });
      }

      const current = await getSecurityRecord(authUser.id);
      const nowMs = getNowMs();
      const recoveryToken = signRecoveryToken(
        {
          typ: 'pin_recovery',
          cid: verified.challenge.id,
          uid: authUser.id,
          ver: Number(current.app_pin_version) || 1,
          exp: nowMs + 10 * 60 * 1000,
        },
        deps.signingKey
      );

      return res.json({
        ok: true,
        recoveryToken,
        expiresAt: new Date(nowMs + 10 * 60 * 1000).toISOString(),
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to verify recovery code.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/pin-recovery/verify', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });

  app.post('/api/auth/pin-recovery/complete', async (req: Request, res: Response) => {
    try {
      const authUser = await deps.authenticateReq(req);
      if (!authUser) {
        return res.status(401).json({ ok: false, error: 'Authentication required.' });
      }
      const recoveryToken =
        typeof req.body?.recoveryToken === 'string' ? req.body.recoveryToken.trim() : '';
      const newPin = typeof req.body?.newPin === 'string' ? req.body.newPin.trim() : '';
      const confirmPin =
        typeof req.body?.confirmPin === 'string' ? req.body.confirmPin.trim() : '';

      if (!recoveryToken) {
        return res.status(400).json({
          ok: false,
          code: 'RECOVERY_TOKEN_REQUIRED',
          error: 'Email recovery verification is required before resetting your App PIN.',
        });
      }
      if (!isValidAppPinFormat(newPin)) {
        return res.status(400).json({
          ok: false,
          code: 'INVALID_APP_PIN_FORMAT',
          error: 'New App PIN must be 4 to 6 numeric digits.',
        });
      }
      if (confirmPin && newPin !== confirmPin) {
        return res.status(400).json({
          ok: false,
          code: 'PIN_MISMATCH',
          error: 'New App PIN and confirmation PIN do not match.',
        });
      }

      const nowMs = getNowMs();
      const payload = verifyRecoveryToken(recoveryToken, deps.signingKey, nowMs);
      if (!payload || payload.uid !== authUser.id || mem.usedRecoveryChallengeIds.has(payload.cid)) {
        return res.status(400).json({
          ok: false,
          code: 'RECOVERY_TOKEN_INVALID',
          error: 'Recovery verification has expired or was already used. Please request a new code.',
        });
      }

      const current = await getSecurityRecord(authUser.id);
      if ((Number(current.app_pin_version) || 1) !== payload.ver) {
        return res.status(400).json({
          ok: false,
          code: 'RECOVERY_TOKEN_SUPERSEDED',
          error: 'App PIN was already updated. Please request a new recovery code if needed.',
        });
      }

      mem.usedRecoveryChallengeIds.add(payload.cid);
      const newHash = await hashAppPinAsync(newPin);
      const nowIso = new Date(nowMs).toISOString();
      const updated = await saveSecurityRecord({
        ...current,
        app_pin_enabled: true,
        app_pin_hash: newHash,
        app_pin_version: (Number(current.app_pin_version) || 1) + 1,
        app_pin_updated_at: nowIso,
        failed_pin_attempts: 0,
        pin_locked_until: null,
        last_security_verified_at: nowIso,
      });

      await recordAudit(authUser.id, 'pin_recovery_completed', {
        appPinVersion: updated.app_pin_version,
        emailMasked: maskEmailAddress(authUser.email),
      });

      return res.json({
        ok: true,
        settings: toSafeSummary(updated, getEmailProviderOk()),
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : 'Unable to complete App PIN recovery reset.'
      );
      console.error('[SmartBitz Security Route]', { route: '/api/auth/pin-recovery/complete', message });
      return res.status(500).json({ ok: false, error: message });
    }
  });
}
