import 'dotenv/config';
import crypto from 'node:crypto';
import express, { type Request, type Response } from 'express';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { hasRolePermission, sanitizeCustomPermissions, type RoleAction } from './src/lib/rbac';
import {
  classifyEmployeePin,
  hashPinAsync,
  isDemoFixturePinHash,
  isValidPinFormat,
  isStoredPinHash,
  REDACTED_PIN_SENTINEL,
  verifyPinHashAsync,
} from './src/lib/pinSecurity';
import type { EmployeeRole, ShopSubscriptionStatus } from './src/types';
import {
  formatAiDailyLimitDiff,
  formatFeatureFlagsDiff,
  isFeatureEnabled,
  normalizeAiDailyLimit,
  parseStoredFeatureFlags,
  resolveEffectiveAiDailyLimit,
  sanitizeFeatureFlagsPatch,
  type FeatureFlagKey,
  type TenantFeatureFlags,
} from './src/lib/featureFlags';
import {
  AiMinuteRateLimiter,
  AiQuotaUnavailableError,
  SafePosHowToCache,
  SupabaseAiQuotaStore,
  buildAiAssistantStatusPayloadFromUsage,
  generatePosAssistantReply,
  mapAiProviderError,
  resolveAiAssistantConfig,
  validateAiAssistRequestBody,
  type AiGenerateContentFn,
  type AiQuotaStore,
} from './serverAiAssistant';
import {
  OmnichannelMemoryStore,
  registerOmnichannelRoutes,
  type OmnichannelRouteDeps,
} from './serverOmnichannelOrders';
import {
  ExternalIntegrationsMemoryStore,
  registerExternalIntegrationRoutes,
  type ExternalIntegrationsEnvConfig,
} from './serverExternalIntegrations';
import {
  SecurityAuthMemoryStore,
  registerSecurityAuthRoutes,
  type PasswordVerifierFn,
  type SecurityAuthEnvConfig,
} from './serverSecurityAuth';
import {
  AttemptLockoutTracker,
  MissingSecuritySecretError,
  RATE_LIMIT_RULES,
  SecurityEventMonitor,
  SessionRevocationStore,
  SharedRateLimiter,
  clearSecureStaffCookie,
  createHttpSecurityMiddleware,
  extractValidPasswordResetRedirect,
  getClientIp,
  hashIdentifier,
  resolveLoginLockoutConfig,
  resolveStaffPinLockoutConfig,
  resolveStaffSessionSecret,
  resolveStaffSessionTtlMs,
  setRateLimitHeaders,
  type RateLimitRule,
} from './serverSecurityCore';

function isRpcMissingError(message?: string | null): boolean {
  return /PGRST202|Could not find the function/i.test(message || '');
}

function isTableMissingError(err?: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === 'PGRST205' ||
    err.code === '42P01' ||
    /Could not find the table|relation .* does not exist/i.test(err.message || '')
  );
}

function isMissingColumnError(err?: { code?: string; message?: string } | null): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    /column .* does not exist|Could not find the .* column/i.test(err.message || '')
  );
}

function timingSafePinEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function normalizeEmployeeRole(value: unknown): EmployeeRole {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'admin' || raw === 'manager' || raw === 'cashier') {
    return raw;
  }
  return 'cashier';
}

function rowHasConfiguredPin(row: Record<string, unknown>): boolean {
  const pinHash = typeof row.pin_hash === 'string' ? row.pin_hash.trim() : '';
  const pinCode = typeof row.pin_code === 'string' ? row.pin_code.trim() : '';
  if (isDemoFixturePinHash(pinHash) || isDemoFixturePinHash(pinCode)) {
    return false;
  }
  return (
    isStoredPinHash(pinHash) ||
    isStoredPinHash(pinCode) ||
    isValidPinFormat(pinCode)
  );
}

function classifyPinState(
  row: Record<string, unknown>
): 'hashed' | 'demo_fixture' | 'legacy_4digit' | 'unconfigured' {
  return classifyEmployeePin({
    pinHash: typeof row.pin_hash === 'string' ? row.pin_hash : undefined,
    pinCode: typeof row.pin_code === 'string' ? row.pin_code : undefined,
  });
}

async function selectEmployeesWithSchemaFallback(
  client: SupabaseClient,
  userId: string,
  options?: { employeeId?: string; activeOnly?: boolean }
): Promise<{ rows: Array<Record<string, unknown>>; supportsPinHashColumn: boolean; error: { code?: string; message: string } | null }> {
  let query = client
    .from('employees')
    .select('id, name, phone, role, is_active, pin_hash, pin_code, created_at')
    .eq('user_id', userId);
  if (options?.activeOnly) query = query.eq('is_active', true);
  if (options?.employeeId) query = query.eq('id', options.employeeId);
  const res = await query;

  if (!res.error) {
    return {
      rows: (res.data || []) as Array<Record<string, unknown>>,
      supportsPinHashColumn: true,
      error: null,
    };
  }

  if (!isMissingColumnError(res.error)) {
    return { rows: [], supportsPinHashColumn: true, error: res.error };
  }

  let legacyQuery = client
    .from('employees')
    .select('id, name, phone, role, is_active, pin_code, created_at')
    .eq('user_id', userId);
  if (options?.activeOnly) legacyQuery = legacyQuery.eq('is_active', true);
  if (options?.employeeId) legacyQuery = legacyQuery.eq('id', options.employeeId);
  const legacyRes = await legacyQuery;
  return {
    rows: (legacyRes.data || []) as Array<Record<string, unknown>>,
    supportsPinHashColumn: false,
    error: legacyRes.error,
  };
}

const SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '';
const SUPABASE_ANON_KEY =
  process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || '';
const WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || '';
const WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || 'v20.0';

function getStaffSessionSigningKey(): Buffer {
  return resolveStaffSessionSecret().key;
}

const hasPublicSupabase =
  SUPABASE_URL.startsWith('https://') &&
  !SUPABASE_URL.includes('YOUR_PROJECT_REF') &&
  SUPABASE_ANON_KEY.length > 20 &&
  !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE_ANON_KEY');

const hasServiceRole =
  hasPublicSupabase &&
  SUPABASE_SERVICE_ROLE_KEY.length > 20 &&
  !SUPABASE_SERVICE_ROLE_KEY.includes('YOUR_');

const adminSupabase: SupabaseClient | null = hasServiceRole
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

function createUserScopedSupabase(jwt: string, staffSessionToken?: string | null): SupabaseClient | null {
  if (!hasPublicSupabase) return null;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${jwt}`,
  };
  if (staffSessionToken) {
    headers['x-staff-session'] = staffSessionToken;
  }
  return createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers },
  });
}

function extractBearerToken(req: Request): string | null {
  const raw = req.header('authorization') || '';
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}

export const DEFAULT_INITIAL_FOUNDER_EMAIL = '';

function stripZeroWidthChars(value: string): string {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, '');
}

export function normalizeEmailForComparison(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let cleaned = stripZeroWidthChars(raw).trim();
  // Strip accidental surrounding quotes (e.g. pasted from .env files into hosting UIs)
  cleaned = cleaned.replace(/^['"]+|['"]+$/g, '').trim();
  return cleaned.toLowerCase();
}

export interface FounderEmailConfigResolution {
  effectiveFounderEmail: string;
  founderEmailSource: 'env_override' | 'unconfigured';
  rawEnvHadSurroundingQuotes: boolean;
  rawEnvHadWhitespace: boolean;
}

export function resolveFounderEmailConfig(
  rawEnvValue: unknown = process.env.INITIAL_FOUNDER_EMAIL
): FounderEmailConfigResolution {
  const raw = typeof rawEnvValue === 'string' ? stripZeroWidthChars(rawEnvValue) : '';
  const trimmed = raw.trim();
  const rawEnvHadWhitespace = raw !== trimmed;
  const rawEnvHadSurroundingQuotes =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")));
  const unquoted = trimmed.replace(/^['"]+|['"]+$/g, '').trim().toLowerCase();

  if (unquoted && unquoted !== 'undefined' && unquoted !== 'null') {
    return {
      effectiveFounderEmail: unquoted,
      founderEmailSource: 'env_override',
      rawEnvHadSurroundingQuotes,
      rawEnvHadWhitespace,
    };
  }

  return {
    effectiveFounderEmail: '',
    founderEmailSource: 'unconfigured',
    rawEnvHadSurroundingQuotes,
    rawEnvHadWhitespace,
  };
}

export function maskEmailForDiagnostics(email: string): string {
  const normalized = normalizeEmailForComparison(email);
  if (!normalized) return '(empty)';
  const atIdx = normalized.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = normalized.slice(0, atIdx);
  const domain = normalized.slice(atIdx + 1);
  const maskedLocal =
    local.length <= 2
      ? `${local[0] || ''}***`
      : local.length <= 4
      ? `${local[0]}***${local.slice(-1)}`
      : `${local.slice(0, 3)}***${local.slice(-1)}`;
  return `${maskedLocal}@${domain}`;
}

export interface FounderEmailComparisonResult {
  emailMatchesFounder: boolean;
  domainsMatch: boolean;
  localPartsMatch: boolean;
  emailComparisonSummary:
    | 'exact_match'
    | 'domain_mismatch'
    | 'local_part_mismatch'
    | 'both_local_and_domain_mismatch'
    | 'authenticated_email_missing'
    | 'founder_email_unconfigured';
}

export function compareFounderEmails(
  verifiedEmail: string,
  effectiveFounderEmail: string
): FounderEmailComparisonResult {
  const normalizedUser = normalizeEmailForComparison(verifiedEmail);
  const normalizedFounder = normalizeEmailForComparison(effectiveFounderEmail);

  if (!normalizedFounder) {
    return {
      emailMatchesFounder: false,
      domainsMatch: false,
      localPartsMatch: false,
      emailComparisonSummary: 'founder_email_unconfigured',
    };
  }
  if (!normalizedUser) {
    return {
      emailMatchesFounder: false,
      domainsMatch: false,
      localPartsMatch: false,
      emailComparisonSummary: 'authenticated_email_missing',
    };
  }

  const [userLocal = '', userDomain = ''] = normalizedUser.split('@');
  const [founderLocal = '', founderDomain = ''] = normalizedFounder.split('@');
  const domainsMatch = Boolean(userDomain && founderDomain && userDomain === founderDomain);
  const localPartsMatch = Boolean(userLocal && founderLocal && userLocal === founderLocal);
  const emailMatchesFounder = normalizedUser === normalizedFounder;

  const emailComparisonSummary: FounderEmailComparisonResult['emailComparisonSummary'] =
    emailMatchesFounder
      ? 'exact_match'
      : localPartsMatch && !domainsMatch
      ? 'domain_mismatch'
      : !localPartsMatch && domainsMatch
      ? 'local_part_mismatch'
      : 'both_local_and_domain_mismatch';

  return {
    emailMatchesFounder,
    domainsMatch,
    localPartsMatch,
    emailComparisonSummary,
  };
}

function resolveSuperAdminAllowlist(
  rawEnvValue: string | undefined = process.env.SUPER_ADMIN_USER_IDS
): Set<string> {
  return new Set(
    (rawEnvValue || '')
      .replace(/['"]/g, '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  );
}

interface ServerSaasAuditLog {
  id: string;
  actor_user_id?: string | null;
  actor_email: string;
  target_user_id: string;
  target_email: string;
  target_shop_name: string;
  action: string;
  previous_status?: string | null;
  new_status?: string | null;
  details: string;
  created_at: string;
}

const platformAuditMemoryLog: ServerSaasAuditLog[] = [];
const unmigratedStatusOverlay = new Map<
  string,
  { status: ShopSubscriptionStatus; suspendedReason?: string; suspendedAt?: string }
>();

async function recordSaasAuditLog(
  client: SupabaseClient | null,
  entry: Omit<ServerSaasAuditLog, 'id' | 'created_at'>
): Promise<ServerSaasAuditLog> {
  const full: ServerSaasAuditLog = {
    id: `saas-audit-${crypto.randomUUID()}`,
    ...entry,
    created_at: new Date().toISOString(),
  };
  platformAuditMemoryLog.unshift(full);
  if (platformAuditMemoryLog.length > 200) {
    platformAuditMemoryLog.length = 200;
  }

  if (client) {
    try {
      await client.from('saas_audit_logs').insert(full);
    } catch {
      // Non-blocking when saas_audit_logs migration hasn't been applied yet
    }
  }
  return full;
}

export interface VerifiedSupabaseUser {
  id: string;
  email: string;
  emailConfirmed: boolean;
  appMetadataRole?: string;
  jwt: string;
}

async function authenticateSupabaseRequest(req: Request): Promise<VerifiedSupabaseUser | null> {
  if (!hasPublicSupabase) return null;
  const jwt = extractBearerToken(req);
  if (!jwt) return null;

  const client = adminSupabase ?? createUserScopedSupabase(jwt);
  if (!client) return null;

  const { data, error } = await client.auth.getUser(jwt);
  if (error || !data?.user) {
    return null;
  }
  const rawRole =
    typeof data.user.app_metadata?.role === 'string'
      ? data.user.app_metadata.role.trim().toLowerCase()
      : undefined;
  return {
    id: data.user.id,
    email: normalizeEmailForComparison(data.user.email || ''),
    emailConfirmed: Boolean(
      data.user.email_confirmed_at ||
        (data.user as { confirmed_at?: string | null }).confirmed_at
    ),
    appMetadataRole: rawRole,
    jwt,
  };
}

export interface SuperAdminDiagnostics {
  hasServiceRole: boolean;
  allowlistMatched: boolean;
  jwtAppMetadataIsSuperAdmin: boolean;
  authAdminLookupSucceeded: boolean;
  authAdminAppMetadataIsSuperAdmin: boolean;
  superAdminsTableAvailable: boolean;
  inSuperAdminsTable: boolean;
  emailMatchesFounder: boolean;
  emailConfirmed: boolean;
  founderEmailSource: 'env_override' | 'unconfigured';
  configuredFounderEmailMasked: string;
  authenticatedUserEmailMasked: string;
  authenticatedEmailSource: 'auth_admin' | 'jwt_user' | 'none';
  rawEnvHadSurroundingQuotes: boolean;
  rawEnvHadWhitespace: boolean;
  domainsMatch: boolean;
  localPartsMatch: boolean;
  emailComparisonSummary: FounderEmailComparisonResult['emailComparisonSummary'];
  founderProvisioningAttempted: boolean;
  founderProvisionedNow: boolean;
  founderProvisioningBlockedReason: string | null;
  rpcFallbackIsSuperAdmin: boolean;
}

export async function verifyIsExplicitSuperAdminWithDiagnostics(
  user: VerifiedSupabaseUser,
  overrides?: {
    adminClient?: SupabaseClient | null;
    userClient?: SupabaseClient | null;
    rawFounderEnv?: unknown;
    rawAllowlistEnv?: string;
  }
): Promise<{ isSuperAdmin: boolean; diagnostics: SuperAdminDiagnostics }> {
  const effectiveAdminClient =
    overrides && 'adminClient' in overrides ? (overrides.adminClient ?? null) : adminSupabase;
  const founderConfig = resolveFounderEmailConfig(
    overrides && 'rawFounderEnv' in overrides
      ? overrides.rawFounderEnv
      : process.env.INITIAL_FOUNDER_EMAIL
  );
  const allowlist = resolveSuperAdminAllowlist(
    overrides && 'rawAllowlistEnv' in overrides
      ? overrides.rawAllowlistEnv
      : process.env.SUPER_ADMIN_USER_IDS
  );

  const initialComparison = compareFounderEmails(
    user.email,
    founderConfig.effectiveFounderEmail
  );

  const diagnostics: SuperAdminDiagnostics = {
    hasServiceRole: Boolean(effectiveAdminClient),
    allowlistMatched: allowlist.has(user.id),
    jwtAppMetadataIsSuperAdmin: user.appMetadataRole === 'super_admin',
    authAdminLookupSucceeded: false,
    authAdminAppMetadataIsSuperAdmin: false,
    superAdminsTableAvailable: false,
    inSuperAdminsTable: false,
    emailMatchesFounder: initialComparison.emailMatchesFounder,
    emailConfirmed: user.emailConfirmed,
    founderEmailSource: founderConfig.founderEmailSource,
    configuredFounderEmailMasked: maskEmailForDiagnostics(founderConfig.effectiveFounderEmail),
    authenticatedUserEmailMasked: maskEmailForDiagnostics(user.email),
    authenticatedEmailSource: user.email ? 'jwt_user' : 'none',
    rawEnvHadSurroundingQuotes: founderConfig.rawEnvHadSurroundingQuotes,
    rawEnvHadWhitespace: founderConfig.rawEnvHadWhitespace,
    domainsMatch: initialComparison.domainsMatch,
    localPartsMatch: initialComparison.localPartsMatch,
    emailComparisonSummary: initialComparison.emailComparisonSummary,
    founderProvisioningAttempted: false,
    founderProvisionedNow: false,
    founderProvisioningBlockedReason: null,
    rpcFallbackIsSuperAdmin: false,
  };

  // 1. Explicit UUID allowlist or server-controlled app_metadata claim
  if (diagnostics.allowlistMatched || diagnostics.jwtAppMetadataIsSuperAdmin) {
    return { isSuperAdmin: true, diagnostics };
  }

  if (effectiveAdminClient) {
    // 2. Authoritative Supabase Auth admin lookup (app_metadata is server-only)
    interface AuthAdminUserRecord {
      id?: string;
      email?: string | null;
      email_confirmed_at?: string | null;
      confirmed_at?: string | null;
      app_metadata?: Record<string, unknown>;
      user_metadata?: Record<string, unknown>;
    }
    let authUser: AuthAdminUserRecord | null = null;
    try {
      const { data: authLookup, error: authErr } =
        await effectiveAdminClient.auth.admin.getUserById(user.id);
      if (!authErr && authLookup?.user) {
        diagnostics.authAdminLookupSucceeded = true;
        authUser = authLookup.user as unknown as AuthAdminUserRecord;
        if (authUser?.app_metadata?.role === 'super_admin') {
          diagnostics.authAdminAppMetadataIsSuperAdmin = true;
          return { isSuperAdmin: true, diagnostics };
        }
      }
    } catch {
      diagnostics.authAdminLookupSucceeded = false;
    }

    // 3. Authoritative public.super_admins table check (if migrated)
    const saLookup = await effectiveAdminClient
      .from('super_admins')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    diagnostics.superAdminsTableAvailable = !isTableMissingError(saLookup.error);
    if (!saLookup.error && saLookup.data?.user_id) {
      diagnostics.inSuperAdminsTable = true;
      // Best-effort sync to app_metadata so future JWT claims include role=super_admin
      if (diagnostics.authAdminLookupSucceeded && authUser?.app_metadata?.role !== 'super_admin') {
        await effectiveAdminClient.auth.admin
          .updateUserById(user.id, {
            app_metadata: {
              ...(authUser?.app_metadata || {}),
              role: 'super_admin',
              super_admin_provisioned_at: new Date().toISOString(),
            },
          })
          .catch(() => undefined);
      }
      return { isSuperAdmin: true, diagnostics };
    }

    // 4. Authoritative Server-Verified Founder Provisioning:
    // Matches the server-verified authenticated user email from Supabase Auth against resolved INITIAL_FOUNDER_EMAIL.
    // Never grants access to unconfirmed accounts or mismatched emails.
    const rawAuthAdminEmail = typeof authUser?.email === 'string' ? authUser.email : '';
    const rawJwtEmail = typeof user.email === 'string' ? user.email : '';
    diagnostics.authenticatedEmailSource = rawAuthAdminEmail.trim()
      ? 'auth_admin'
      : rawJwtEmail.trim()
      ? 'jwt_user'
      : 'none';
    const verifiedEmail = normalizeEmailForComparison(rawAuthAdminEmail || rawJwtEmail);
    diagnostics.authenticatedUserEmailMasked = maskEmailForDiagnostics(verifiedEmail);
    diagnostics.emailConfirmed = Boolean(
      authUser?.email_confirmed_at || authUser?.confirmed_at || user.emailConfirmed
    );

    const comparison = compareFounderEmails(verifiedEmail, founderConfig.effectiveFounderEmail);
    diagnostics.emailMatchesFounder = comparison.emailMatchesFounder;
    diagnostics.domainsMatch = comparison.domainsMatch;
    diagnostics.localPartsMatch = comparison.localPartsMatch;
    diagnostics.emailComparisonSummary = comparison.emailComparisonSummary;

    if (!founderConfig.effectiveFounderEmail) {
      diagnostics.founderProvisioningBlockedReason = 'founder_email_unconfigured';
    } else if (diagnostics.emailMatchesFounder && diagnostics.emailConfirmed) {
      diagnostics.founderProvisioningAttempted = true;
      try {
        const { error: metaErr } = await effectiveAdminClient.auth.admin.updateUserById(user.id, {
          app_metadata: {
            ...(authUser?.app_metadata || {}),
            role: 'super_admin',
            super_admin_provisioned_at: new Date().toISOString(),
          },
        });
        if (!metaErr) {
          diagnostics.founderProvisionedNow = true;
          if (diagnostics.superAdminsTableAvailable) {
            const byEmailUpsert = await effectiveAdminClient
              .from('super_admins')
              .upsert(
                { user_id: user.id, email: verifiedEmail },
                { onConflict: 'email' }
              );
            if (byEmailUpsert.error) {
              await effectiveAdminClient
                .from('super_admins')
                .upsert(
                  { user_id: user.id, email: verifiedEmail },
                  { onConflict: 'user_id' }
                );
            }
          }
          await recordSaasAuditLog(effectiveAdminClient, {
            actor_user_id: user.id,
            actor_email: verifiedEmail,
            target_user_id: user.id,
            target_email: verifiedEmail,
            target_shop_name: String(authUser?.user_metadata?.shop_name || 'Platform Founder'),
            action: 'founder_provisioned',
            previous_status: 'unassigned',
            new_status: 'super_admin',
            details: 'Server-verified Founder Super Admin provisioning succeeded.',
          });
          return { isSuperAdmin: true, diagnostics };
        }
        diagnostics.founderProvisioningBlockedReason = 'auth_admin_update_failed';
      } catch {
        diagnostics.founderProvisioningBlockedReason = 'auth_admin_update_exception';
      }
    } else if (diagnostics.emailMatchesFounder && !diagnostics.emailConfirmed) {
      diagnostics.founderProvisioningBlockedReason = 'email_unconfirmed';
    } else {
      diagnostics.founderProvisioningBlockedReason = 'email_mismatch';
    }
  } else {
    diagnostics.founderProvisioningBlockedReason = 'service_role_unavailable';
  }

  // 5. Postgres RLS / RPC fallback (runs even if adminSupabase failed, e.g. invalid service key)
  const userClient =
    overrides && 'userClient' in overrides
      ? (overrides.userClient ?? null)
      : createUserScopedSupabase(user.jwt);
  if (userClient) {
    const { data: rpcOk, error: rpcErr } = await userClient.rpc('is_super_admin');
    if (!rpcErr && rpcOk === true) {
      diagnostics.rpcFallbackIsSuperAdmin = true;
      return { isSuperAdmin: true, diagnostics };
    }

    const { data, error } = await userClient
      .from('super_admins')
      .select('user_id')
      .eq('user_id', user.id)
      .maybeSingle();
    if (!error && data?.user_id) {
      diagnostics.inSuperAdminsTable = true;
      diagnostics.superAdminsTableAvailable = true;
      return { isSuperAdmin: true, diagnostics };
    }
  }

  return { isSuperAdmin: false, diagnostics };
}

async function verifyIsExplicitSuperAdmin(user: VerifiedSupabaseUser): Promise<boolean> {
  const result = await verifyIsExplicitSuperAdminWithDiagnostics(user);
  return result.isSuperAdmin;
}

export class StaffSessionUnavailableError extends Error {
  readonly code = 'STAFF_SECURITY_UNAVAILABLE';
  readonly httpStatus = 503;

  constructor(message = 'Staff security verification service is temporarily unavailable.') {
    super(message);
    this.name = 'StaffSessionUnavailableError';
  }
}

export class EntitlementsUnavailableError extends Error {
  readonly code = 'ENTITLEMENTS_UNAVAILABLE';
  readonly httpStatus = 503;

  constructor(message = 'Tenant entitlements service is temporarily unavailable.') {
    super(message);
    this.name = 'EntitlementsUnavailableError';
  }
}

export function parseEnforceSubscriptionExpiry(
  raw: string | undefined | null = process.env.ENFORCE_SUBSCRIPTION_EXPIRY
): boolean {
  const normalized = String(raw ?? '').trim().toLowerCase();
  return ['true', '1', 'yes', 'on'].includes(normalized);
}

async function checkTenantOperationalAccess(
  user: VerifiedSupabaseUser,
  deps?: {
    adminClient?: SupabaseClient | null;
    enforceExpiry?: boolean;
    nowMs?: number;
  }
): Promise<{
  allowed: boolean;
  status?: ShopSubscriptionStatus;
  expired?: boolean;
  reason?: string;
}> {
  const effectiveAdmin = deps && 'adminClient' in deps ? deps.adminClient : adminSupabase;
  const client = effectiveAdmin ?? createUserScopedSupabase(user.jwt);
  if (!client) return { allowed: true };

  let subRow: Record<string, unknown> | null = null;
  const primary = await client
    .from('subscriptions')
    .select('is_blocked, status, suspended_reason, expires_at')
    .eq('user_id', user.id)
    .maybeSingle();

  if (!primary.error) {
    subRow = (primary.data as Record<string, unknown> | null) ?? null;
  } else if (isMissingColumnError(primary.error)) {
    const legacy = await client
      .from('subscriptions')
      .select('is_blocked, expires_at')
      .eq('user_id', user.id)
      .maybeSingle();
    if (!legacy.error) {
      subRow = (legacy.data as Record<string, unknown> | null) ?? null;
    }
  }

  const overlay = unmigratedStatusOverlay.get(user.id);
  const rawStatus =
    typeof subRow?.status === 'string' &&
    ['active', 'suspended', 'blocked'].includes(subRow.status)
      ? (subRow.status as ShopSubscriptionStatus)
      : overlay?.status;

  const isBlocked = Boolean(subRow?.is_blocked);
  const effectiveStatus: ShopSubscriptionStatus =
    rawStatus === 'suspended'
      ? 'suspended'
      : rawStatus === 'blocked' || isBlocked
      ? 'blocked'
      : 'active';

  if (effectiveStatus === 'suspended' || effectiveStatus === 'blocked') {
    const reason =
      typeof subRow?.suspended_reason === 'string' && subRow.suspended_reason
        ? subRow.suspended_reason
        : overlay?.suspendedReason || '';
    return {
      allowed: false,
      status: effectiveStatus,
      reason,
    };
  }

  const enforceExpiry = deps?.enforceExpiry ?? parseEnforceSubscriptionExpiry();
  if (enforceExpiry && typeof subRow?.expires_at === 'string' && subRow.expires_at.trim()) {
    const expiresMs = Date.parse(subRow.expires_at);
    const nowMs = deps?.nowMs ?? Date.now();
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return {
        allowed: false,
        status: 'active',
        expired: true,
        reason: 'Subscription expired. Please renew your plan to continue.',
      };
    }
  }

  return { allowed: true, status: 'active' };
}

interface SignedStaffCookiePayload {
  uid: string;
  empId: string;
  role: EmployeeRole;
  exp: number;
  iat?: number;
  jti?: string;
  shop?: string;
  ver?: number;
}

const defaultSessionRevocations = new SessionRevocationStore();

export function signStaffToken(payload: SignedStaffCookiePayload): string {
  const now = Date.now();
  const normalized: SignedStaffCookiePayload = {
    ver: 2,
    uid: payload.uid,
    shop: payload.shop || payload.uid,
    empId: payload.empId,
    role: payload.role,
    iat: payload.iat ?? now,
    exp: payload.exp,
    jti: payload.jti || crypto.randomBytes(16).toString('hex'),
  };
  const body = Buffer.from(JSON.stringify(normalized)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getStaffSessionSigningKey())
    .update(body)
    .digest('base64url');
  return `sbz_${body}.${sig}`;
}

export function verifySignedStaffToken(
  token: string,
  expectedUserId: string,
  revocationStore: SessionRevocationStore = defaultSessionRevocations,
  nowMs = Date.now()
): SignedStaffCookiePayload | null {
  if (!token || !token.startsWith('sbz_')) return null;
  const rest = token.slice(4);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;
  const body = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  const expectedSig = crypto
    .createHmac('sha256', getStaffSessionSigningKey())
    .update(body)
    .digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(body, 'base64url').toString('utf8')
    ) as SignedStaffCookiePayload;
    if (!parsed || typeof parsed !== 'object') return null;
    if (parsed.uid !== expectedUserId) return null;
    if (parsed.shop && parsed.shop !== expectedUserId) return null;
    if (!parsed.empId || typeof parsed.empId !== 'string') return null;
    if (typeof parsed.exp !== 'number' || nowMs > parsed.exp) return null;
    if (typeof parsed.iat === 'number' && parsed.iat > nowMs + 60_000) return null;
    if (!['admin', 'manager', 'cashier'].includes(parsed.role)) return null;
    if (
      revocationStore.isRevoked({
        token,
        jti: parsed.jti,
        userId: parsed.uid,
        employeeId: parsed.empId,
        issuedAtMs: parsed.iat,
        nowMs,
      })
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function decodeStaffTokenUnverifiedForRevocation(token: string): SignedStaffCookiePayload | null {
  if (!token || !token.startsWith('sbz_')) return null;
  const rest = token.slice(4);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0) return null;
  try {
    return JSON.parse(
      Buffer.from(rest.slice(0, dotIdx), 'base64url').toString('utf8')
    ) as SignedStaffCookiePayload;
  } catch {
    return null;
  }
}

async function isStaffPinLockEnabledForUser(
  user: VerifiedSupabaseUser,
  adminClientOverride?: SupabaseClient | null
): Promise<boolean> {
  const effectiveAdmin = adminClientOverride !== undefined ? adminClientOverride : adminSupabase;
  const client = effectiveAdmin ?? createUserScopedSupabase(user.jwt);
  if (!client) return false;
  try {
    const { data, error } = await client
      .from('store_settings')
      .select('staff_pin_lock_enabled')
      .eq('user_id', user.id)
      .maybeSingle();
    if (error) {
      if (isMissingColumnError(error) || isTableMissingError(error)) {
        return false;
      }
      throw new StaffSessionUnavailableError(
        'Unable to verify store staff PIN lock settings. Please retry.'
      );
    }
    return Boolean(
      (data as { staff_pin_lock_enabled?: unknown } | null)?.staff_pin_lock_enabled
    );
  } catch (err) {
    if (err instanceof StaffSessionUnavailableError) throw err;
    throw new StaffSessionUnavailableError(
      'Unable to verify store staff PIN lock settings. Please retry.'
    );
  }
}

async function loadEmployeeStateFromDb(
  client: SupabaseClient | null,
  userId: string,
  employeeId: string | null
): Promise<{ customPermissions: RoleAction[]; deactivated: boolean }> {
  if (!client || !employeeId) return { customPermissions: [], deactivated: false };
  try {
    const { data, error } = await client
      .from('employees')
      .select('custom_permissions, is_active')
      .eq('user_id', userId)
      .eq('id', employeeId)
      .maybeSingle();
    if (error) {
      if (isMissingColumnError(error) || isTableMissingError(error)) {
        return { customPermissions: [], deactivated: false };
      }
      throw new StaffSessionUnavailableError(
        'Unable to verify staff account status. Please retry.'
      );
    }
    if (!data) return { customPermissions: [], deactivated: false };
    const row = data as { custom_permissions?: unknown; is_active?: unknown };
    if (row.is_active === false) {
      return { customPermissions: [], deactivated: true };
    }
    return {
      customPermissions: sanitizeCustomPermissions(row.custom_permissions),
      deactivated: false,
    };
  } catch (err) {
    if (err instanceof StaffSessionUnavailableError) throw err;
    throw new StaffSessionUnavailableError(
      'Unable to verify staff account status. Please retry.'
    );
  }
}

async function resolveVerifiedStaffRole(
  req: Request,
  user: VerifiedSupabaseUser,
  deps?: {
    adminClient?: SupabaseClient | null;
    checkPinLockEnabled?: (u: VerifiedSupabaseUser) => Promise<boolean>;
    revocationStore?: SessionRevocationStore;
    monitor?: SecurityEventMonitor;
    verifyTokenOverride?: (
      token: string,
      u: VerifiedSupabaseUser
    ) => Promise<{ role: EmployeeRole | null; employeeId: string | null; customPermissions?: string[] }>;
  }
): Promise<{ role: EmployeeRole | null; employeeId: string | null; customPermissions: RoleAction[] }> {
  const token = (req.header('x-staff-session') || '').trim();
  const revocationStore = deps?.revocationStore ?? defaultSessionRevocations;
  const effectiveAdmin = deps?.adminClient !== undefined ? deps.adminClient : adminSupabase;
  if (token) {
    if (deps?.verifyTokenOverride) {
      const resolved = await deps.verifyTokenOverride(token, user);
      return {
        role: resolved.role,
        employeeId: resolved.employeeId,
        customPermissions: sanitizeCustomPermissions(resolved.customPermissions),
      };
    }

    let signed: SignedStaffCookiePayload | null = null;
    try {
      signed = verifySignedStaffToken(token, user.id, revocationStore);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: 'session_violation',
            severity: 'critical',
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: 'missing_staff_session_secret' },
          });
        }
        throw err;
      }
      signed = null;
    }

    if (signed) {
      // Cross-instance revocation check against PostgreSQL staff_sessions by jti
      if (effectiveAdmin && signed.jti) {
        try {
          const { data: revData, error: revErr } = await effectiveAdmin
            .from('staff_sessions')
            .select('revoked_at, expires_at')
            .eq('jti', signed.jti)
            .eq('user_id', user.id)
            .maybeSingle();
          if (!revErr && revData) {
            const revRow = revData as { revoked_at?: unknown; expires_at?: unknown };
            const dbExpMs = revRow.expires_at ? new Date(String(revRow.expires_at)).getTime() : NaN;
            if (revRow.revoked_at) {
              revocationStore.revokeToken(token, signed.jti, signed.exp);
              if (deps?.monitor) {
                void deps.monitor.log({
                  eventType: 'session_violation',
                  userId: user.id,
                  ip: getClientIp(req),
                  route: req.path,
                  metadata: { reason: 'cross_instance_revoked_jti' },
                });
              }
              return { role: null, employeeId: null, customPermissions: [] };
            }
            if (Number.isFinite(dbExpMs) && dbExpMs <= Date.now()) {
              return { role: null, employeeId: null, customPermissions: [] };
            }
          } else if (revErr && !isMissingColumnError(revErr) && !isTableMissingError(revErr)) {
            throw new StaffSessionUnavailableError(
              'Unable to verify staff session revocation status. Please retry.'
            );
          }
        } catch (err) {
          if (err instanceof StaffSessionUnavailableError) throw err;
          throw new StaffSessionUnavailableError(
            'Unable to verify staff session revocation status. Please retry.'
          );
        }
      }

      const empState = await loadEmployeeStateFromDb(
        effectiveAdmin ?? createUserScopedSupabase(user.jwt, token),
        user.id,
        signed.empId
      );
      if (empState.deactivated) {
        revocationStore.revokeAllForEmployee(user.id, signed.empId);
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: 'session_violation',
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: 'deactivated_employee_session' },
          });
        }
        return { role: null, employeeId: null, customPermissions: [] };
      }
      return { role: signed.role, employeeId: signed.empId, customPermissions: empState.customPermissions };
    }

    if (effectiveAdmin) {
      if (revocationStore.isRevoked({ token, userId: user.id })) {
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: 'session_violation',
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: 'revoked_staff_token_replay' },
          });
        }
        return { role: null, employeeId: null, customPermissions: [] };
      }
      const { data, error } = await effectiveAdmin
        .from('staff_sessions')
        .select('role, employee_id, expires_at, revoked_at, created_at')
        .eq('token', token)
        .eq('user_id', user.id)
        .maybeSingle();
      // Fallback if revoked_at column is not migrated yet
      let sessionRow: Record<string, unknown> | null = data as Record<string, unknown> | null;
      if (error && isMissingColumnError(error)) {
        const legacy = await effectiveAdmin
          .from('staff_sessions')
          .select('role, employee_id, expires_at')
          .eq('token', token)
          .eq('user_id', user.id)
          .maybeSingle();
        if (legacy.error && !isTableMissingError(legacy.error)) {
          throw new StaffSessionUnavailableError(
            'Unable to verify staff session record. Please retry.'
          );
        }
        sessionRow = legacy.error ? null : (legacy.data as Record<string, unknown> | null);
      } else if (error && !isTableMissingError(error)) {
        throw new StaffSessionUnavailableError(
          'Unable to verify staff session record. Please retry.'
        );
      } else if (error) {
        sessionRow = null;
      }

      if (sessionRow) {
        const revokedAt = sessionRow.revoked_at;
        const expiresAtMs = new Date(String(sessionRow.expires_at || '')).getTime();
        const createdAtMs = sessionRow.created_at
          ? new Date(String(sessionRow.created_at)).getTime()
          : undefined;
        const employeeId = String(sessionRow.employee_id || '');
        if (
          revokedAt ||
          revocationStore.isRevoked({
            token,
            userId: user.id,
            employeeId,
            issuedAtMs: createdAtMs,
          })
        ) {
          if (deps?.monitor) {
            void deps.monitor.log({
              eventType: 'session_violation',
              userId: user.id,
              ip: getClientIp(req),
              route: req.path,
              metadata: { reason: 'revoked_db_staff_session_replay' },
            });
          }
          return { role: null, employeeId: null, customPermissions: [] };
        }
        if (Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()) {
          const empState = await loadEmployeeStateFromDb(
            effectiveAdmin,
            user.id,
            employeeId
          );
          if (empState.deactivated) {
            revocationStore.revokeAllForEmployee(user.id, employeeId);
            return { role: null, employeeId: null, customPermissions: [] };
          }
          return { role: sessionRow.role as EmployeeRole, employeeId, customPermissions: empState.customPermissions };
        }
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: 'session_expired',
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { source: 'staff_sessions' },
          });
        }
      } else if (deps?.monitor && token.startsWith('sbz_')) {
        void deps.monitor.log({
          eventType: 'session_violation',
          userId: user.id,
          ip: getClientIp(req),
          route: req.path,
          metadata: { reason: 'invalid_or_forged_signed_staff_token' },
        });
      }
      return { role: null, employeeId: null, customPermissions: [] };
    }

    const userClient = createUserScopedSupabase(user.jwt, token);
    if (userClient) {
      const { data, error } = await userClient.rpc('current_staff_role');
      if (error && !isRpcMissingError(error.message)) {
        throw new StaffSessionUnavailableError(
          'Unable to verify staff role via database RPC. Please retry.'
        );
      }
      if (!error && typeof data === 'string' && ['admin', 'manager', 'cashier'].includes(data)) {
        return { role: data as EmployeeRole, employeeId: null, customPermissions: [] };
      }
    }

    if (deps?.monitor && token.startsWith('sbz_')) {
      void deps.monitor.log({
        eventType: 'session_violation',
        userId: user.id,
        ip: getClientIp(req),
        route: req.path,
        metadata: { reason: 'invalid_or_forged_signed_staff_token' },
      });
    }
    return { role: null, employeeId: null, customPermissions: [] };
  }

  // When optional Staff PIN / Register Lock is disabled (default), the authenticated
  // store owner JWT session operates with full admin permissions without forcing a PIN popup.
  const pinLockEnabled = deps?.checkPinLockEnabled
    ? await deps.checkPinLockEnabled(user)
    : await isStaffPinLockEnabledForUser(user);
  if (pinLockEnabled) {
    return { role: null, employeeId: null, customPermissions: [] };
  }

  return { role: 'admin', employeeId: null, customPermissions: [] };
}

async function issueFallbackStaffToken(
  userId: string,
  employeeId: string,
  role: EmployeeRole,
  req?: Request,
  adminClientOverride?: SupabaseClient | null
): Promise<{ token: string; signedToken: string; expiresAt: string; jti: string }> {
  const effectiveAdmin = adminClientOverride !== undefined ? adminClientOverride : adminSupabase;
  const nowMs = Date.now();
  const expiresMs = nowMs + resolveStaffSessionTtlMs();
  const expiresAt = new Date(expiresMs).toISOString();
  const jti = crypto.randomBytes(16).toString('hex');
  const signedToken = signStaffToken({
    uid: userId,
    shop: userId,
    empId: employeeId,
    role,
    iat: nowMs,
    exp: expiresMs,
    jti,
    ver: 2,
  });

  if (effectiveAdmin) {
    try {
      const dbToken = crypto.randomBytes(32).toString('hex');
      const baseInsert = {
        token: dbToken,
        user_id: userId,
        employee_id: employeeId,
        role,
        expires_at: expiresAt,
      };
      const extendedInsert = {
        ...baseInsert,
        jti,
        ip_hash: req ? hashIdentifier(getClientIp(req)) : null,
        user_agent_hash: req ? hashIdentifier(req.header('user-agent') || '') : null,
      };
      let { error } = await effectiveAdmin.from('staff_sessions').insert(extendedInsert);
      if (error && isMissingColumnError(error)) {
        const retry = await effectiveAdmin.from('staff_sessions').insert(baseInsert);
        error = retry.error;
      }
      if (!error) {
        return { token: dbToken, signedToken, expiresAt, jti };
      }
    } catch {
      // Fall back to HMAC signedToken if staff_sessions table is not yet migrated
    }
  }

  return { token: signedToken, signedToken, expiresAt, jti };
}

export interface CreatePosExpressAppOptions {
  aiGenerator?: AiGenerateContentFn;
  aiEnv?: Record<string, string | undefined>;
  aiQuotaStoreOverride?: AiQuotaStore;
  enforceSubscriptionExpiryOverride?: boolean;
  tenantEntitlementsOverride?: (user: VerifiedSupabaseUser) => Promise<{
    featureFlags: TenantFeatureFlags;
    aiDailyLimit: number | null;
  }>;
  verifySuperAdminOverride?: (user: VerifiedSupabaseUser) => Promise<boolean>;
  omnichannelStoreOverride?: OmnichannelMemoryStore;
  integrationsStoreOverride?: ExternalIntegrationsMemoryStore;
  externalIntegrationsEnvOverride?: ExternalIntegrationsEnvConfig;
  externalFetchOverride?: typeof fetch;
  whatsappEnvOverride?: OmnichannelRouteDeps['whatsappEnv'];
  whatsappSendOverride?: OmnichannelRouteDeps['whatsappSendOverride'];
  onlineGatewayConfigured?: boolean;
  authenticateOverride?: (req: Request) => Promise<VerifiedSupabaseUser | null>;
  tenantAccessOverride?: (user: VerifiedSupabaseUser) => Promise<{
    allowed: boolean;
    status?: ShopSubscriptionStatus;
    expired?: boolean;
    reason?: string;
  }>;
  staffRoleOverride?: (
    req: Request,
    user: VerifiedSupabaseUser
  ) => Promise<{ role: EmployeeRole | null; employeeId: string | null; customPermissions?: string[] }>;
  staffPinLockEnabledOverride?: (user: VerifiedSupabaseUser) => Promise<boolean>;
  staffTokenVerifyOverride?: (
    token: string,
    user: VerifiedSupabaseUser
  ) => Promise<{ role: EmployeeRole | null; employeeId: string | null; customPermissions?: string[] }>;
  ownerStaffSessionIssueOverride?: (user: VerifiedSupabaseUser) => Promise<{
    token: string;
    employeeId: string;
    role: EmployeeRole;
    expiresAt: string;
  } | null>;
  securityStoreOverride?: SecurityAuthMemoryStore;
  securityEnvOverride?: SecurityAuthEnvConfig;
  securityPasswordVerifierOverride?: PasswordVerifierFn;
  securityNowMsOverride?: () => number;
  passwordRecoveryOverride?: (email: string, redirectTo?: string) => Promise<{ ok: boolean }>;
  securityMonitorOverride?: SecurityEventMonitor;
  rateLimiterOverride?: SharedRateLimiter;
  sessionRevocationStoreOverride?: SessionRevocationStore;
  loginLockoutTrackerOverride?: AttemptLockoutTracker;
  staffPinLockoutTrackerOverride?: AttemptLockoutTracker;
  adminSupabaseOverride?: SupabaseClient | null;
}

export function createPosExpressApp(options?: CreatePosExpressAppOptions) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const effectiveAdminSupabase =
    options?.adminSupabaseOverride !== undefined ? options.adminSupabaseOverride : adminSupabase;
  const enforceSubscriptionExpiry =
    options?.enforceSubscriptionExpiryOverride ?? parseEnforceSubscriptionExpiry();

  const aiMinuteLimiter = new AiMinuteRateLimiter();
  const aiQuotaStore: AiQuotaStore =
    options?.aiQuotaStoreOverride ?? new SupabaseAiQuotaStore(effectiveAdminSupabase);
  const aiHowToCache = new SafePosHowToCache();
  const nowFn = options?.securityNowMsOverride ?? (() => Date.now());
  const securityMonitor =
    options?.securityMonitorOverride ??
    new SecurityEventMonitor({ adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const rateLimiter =
    options?.rateLimiterOverride ??
    new SharedRateLimiter({ adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const sessionRevocations =
    options?.sessionRevocationStoreOverride ?? defaultSessionRevocations;
  const loginLockout =
    options?.loginLockoutTrackerOverride ??
    new AttemptLockoutTracker({ scope: 'auth_login', adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const staffPinLockout =
    options?.staffPinLockoutTrackerOverride ??
    new AttemptLockoutTracker({ scope: 'staff_pin', adminSupabase: effectiveAdminSupabase, nowMs: nowFn });

  const enforceRateLimit = async (
    req: Request,
    res: Response,
    rule: RateLimitRule,
    identifier: string,
    userId?: string | null
  ): Promise<boolean> => {
    const result = await rateLimiter.consume(rule, identifier);
    setRateLimitHeaders(res, result, rule.maxRequests);
    if (!result.allowed) {
      void securityMonitor.log({
        eventType: 'rate_limit_exceeded',
        severity: 'warning',
        userId: userId ?? null,
        ip: getClientIp(req),
        route: req.path,
        metadata: {
          scope: rule.scope,
          retryAfterSeconds: result.retryAfterSeconds,
          source: result.source,
        },
      });
      res.status(429).json({
        ok: false,
        code: 'RATE_LIMIT_EXCEEDED',
        retryAfterSeconds: result.retryAfterSeconds,
        error: `Too many requests. Please wait ${result.retryAfterSeconds}s and try again.`,
      });
      return false;
    }
    return true;
  };

  app.use(createHttpSecurityMiddleware(securityMonitor));

  app.use(
    [
      '/api/webhooks/whatsapp',
      '/api/integrations/shopify/webhooks',
      '/api/integrations/woocommerce/webhooks',
      '/api/integrations/custom/webhooks',
    ],
    express.json({
      limit: '1mb',
      verify: (req, _res, buf) => {
        (req as Request & { rawBody?: Buffer }).rawBody = buf;
      },
    })
  );
  app.use('/api/ai/assist', express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '1mb' }));

  const authenticateReq = options?.authenticateOverride ?? authenticateSupabaseRequest;
  const verifySuperAdmin =
    options?.verifySuperAdminOverride ??
    ((user: VerifiedSupabaseUser) =>
      verifyIsExplicitSuperAdminWithDiagnostics(user, {
        adminClient: effectiveAdminSupabase,
      }).then((r) => r.isSuperAdmin));
  const checkOpAccess =
    options?.tenantAccessOverride ??
    ((user: VerifiedSupabaseUser) =>
      checkTenantOperationalAccess(user, {
        adminClient: effectiveAdminSupabase,
        enforceExpiry: enforceSubscriptionExpiry,
        nowMs: nowFn(),
      }));
  const checkStaffPinLockEnabled =
    options?.staffPinLockEnabledOverride ??
    ((user: VerifiedSupabaseUser) =>
      isStaffPinLockEnabledForUser(user, effectiveAdminSupabase));
  const getTenantEntitlements = async (
    user: VerifiedSupabaseUser
  ): Promise<{ featureFlags: TenantFeatureFlags; aiDailyLimit: number | null }> => {
    if (options?.tenantEntitlementsOverride) {
      return options.tenantEntitlementsOverride(user);
    }
    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return { featureFlags: {}, aiDailyLimit: null };
    }
    try {
      const { data, error } = await client
        .from('subscriptions')
        .select('feature_flags, ai_daily_limit')
        .eq('user_id', user.id)
        .maybeSingle();
      if (error) {
        if (isMissingColumnError(error) || isTableMissingError(error)) {
          return { featureFlags: {}, aiDailyLimit: null };
        }
        throw new EntitlementsUnavailableError();
      }
      if (!data) {
        return { featureFlags: {}, aiDailyLimit: null };
      }
      const row = data as { feature_flags?: unknown; ai_daily_limit?: unknown };
      const limitCheck = normalizeAiDailyLimit(row.ai_daily_limit);
      return {
        featureFlags: parseStoredFeatureFlags(row.feature_flags),
        aiDailyLimit: limitCheck.ok ? limitCheck.value : null,
      };
    } catch (err) {
      if (err instanceof EntitlementsUnavailableError) throw err;
      throw new EntitlementsUnavailableError();
    }
  };
  const resolveStaff =
    options?.staffRoleOverride ??
    ((req: Request, user: VerifiedSupabaseUser) =>
      resolveVerifiedStaffRole(req, user, {
        adminClient: effectiveAdminSupabase,
        checkPinLockEnabled: checkStaffPinLockEnabled,
        revocationStore: sessionRevocations,
        monitor: securityMonitor,
        verifyTokenOverride: options?.staffTokenVerifyOverride,
      }));
  const resolveStaffSafe = async (req: Request, res: Response, user: VerifiedSupabaseUser) => {
    try {
      return await resolveStaff(req, user);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        res.status(503).json({
          ok: false,
          allowed: false,
          code: err.code,
          error: 'Server security configuration is unavailable.',
        });
        return null;
      }
      if (err instanceof StaffSessionUnavailableError) {
        res.status(503).json({
          ok: false,
          allowed: false,
          code: err.code,
          retryable: true,
          error: err.message,
        });
        return null;
      }
      throw err;
    }
  };
  const requireTenantFeature = (featureKey: FeatureFlagKey) => {
    return async (req: Request, res: Response, next: express.NextFunction) => {
      const user = await authenticateReq(req);
      if (!user) {
        return next();
      }
      try {
        const entitlements = await getTenantEntitlements(user);
        if (!isFeatureEnabled(entitlements.featureFlags, featureKey)) {
          return res.status(403).json({
            ok: false,
            code: 'FEATURE_DISABLED',
            feature: featureKey,
            error: `The '${featureKey}' feature is disabled for this shop.`,
          });
        }
        return next();
      } catch (err) {
        if (err instanceof EntitlementsUnavailableError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            retryable: true,
            error: err.message,
          });
        }
        return res.status(503).json({
          ok: false,
          code: 'ENTITLEMENTS_UNAVAILABLE',
          retryable: true,
          error: 'Unable to verify feature access for this shop.',
        });
      }
    };
  };

  // Apply shared rate limiting to sensitive security endpoints
  app.use('/api/security', async (req: Request, res: Response, next) => {
    if (req.path === '/events') return next();
    const ip = getClientIp(req);
    const rule = req.path.includes('app-pin')
      ? RATE_LIMIT_RULES.APP_PIN
      : RATE_LIMIT_RULES.SECURITY_API;
    const ok = await enforceRateLimit(req, res, rule, `${ip}:${req.path}`);
    if (!ok) return;
    return next();
  });

  // =========================================================================
  // HARDENED AUTHENTICATION: LOGIN LOCKOUT, NON-ENUMERATION & RECOVERY
  // =========================================================================
  app.post('/api/auth/login', async (req: Request, res: Response) => {
    const ip = getClientIp(req);
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_LOGIN_IP, ip))) {
      return;
    }

    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!rawEmail || !password || rawEmail.length > 254 || password.length > 256) {
      return res.status(400).json({ ok: false, error: 'Invalid email or password.' });
    }

    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_LOGIN_EMAIL, rawEmail))) {
      return;
    }

    const lockoutConfig = resolveLoginLockoutConfig();
    const lockKeyEmail = `email:${rawEmail}`;
    const lockKeyEmailIp = `email_ip:${rawEmail}|${ip}`;
    const [emailLockStatus, emailIpLockStatus] = await Promise.all([
      loginLockout.getStatus(lockKeyEmail, lockoutConfig),
      loginLockout.getStatus(lockKeyEmailIp, lockoutConfig),
    ]);
    const lockStatus =
      emailLockStatus.locked
        ? emailLockStatus
        : emailIpLockStatus;
    if (lockStatus.locked) {
      res.setHeader('Retry-After', String(Math.max(1, lockStatus.retryAfterSeconds)));
      void securityMonitor.log({
        eventType: 'login_lockout',
        severity: 'warning',
        ip,
        route: '/api/auth/login',
        metadata: { emailHash: hashIdentifier(rawEmail), retryAfterSeconds: lockStatus.retryAfterSeconds },
      });
      return res.status(429).json({
        ok: false,
        code: 'LOGIN_LOCKED',
        retryAfterSeconds: lockStatus.retryAfterSeconds,
        error: `Too many failed sign-in attempts. Please wait ${lockStatus.retryAfterSeconds}s and try again.`,
      });
    }

    const verifyResult = options?.securityPasswordVerifierOverride
      ? await options.securityPasswordVerifierOverride(rawEmail, password)
      : await (async () => {
          if (!hasPublicSupabase) {
            return {
              ok: false,
              status: 503,
              error: 'Authentication service is not configured on the server.',
            };
          }
          try {
            const ephemeral = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
              auth: { persistSession: false, autoRefreshToken: false },
            });
            const { data, error } = await ephemeral.auth.signInWithPassword({
              email: rawEmail,
              password,
            });
            if (error || !data?.user || !data?.session) {
              const status = error?.status;
              if (status && status >= 500) {
                return {
                  ok: false,
                  status: 503,
                  error: 'Authentication service is temporarily unavailable.',
                };
              }
              return { ok: false, status: 401, error: 'Invalid email or password.' };
            }
            return {
              ok: true,
              user: {
                id: data.user.id,
                email: (data.user.email || rawEmail).trim().toLowerCase(),
                shopName: (data.user.user_metadata?.shop_name as string) || 'Khaas Retail',
                emailConfirmed: Boolean(data.user.email_confirmed_at),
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
        })();

    if (!verifyResult.ok || !verifyResult.user || !verifyResult.session) {
      if (verifyResult.status && verifyResult.status >= 500) {
        return res.status(verifyResult.status).json({
          ok: false,
          error: 'Authentication service is temporarily unavailable.',
        });
      }
      const [nextEmailLock, nextIpLock] = await Promise.all([
        loginLockout.recordFailure(lockKeyEmail, lockoutConfig),
        loginLockout.recordFailure(lockKeyEmailIp, lockoutConfig),
      ]);
      const nextLock = nextEmailLock.locked ? nextEmailLock : nextIpLock;
      void securityMonitor.log({
        eventType: nextLock.locked ? 'login_lockout' : 'login_failed',
        severity: 'warning',
        ip,
        route: '/api/auth/login',
        metadata: {
          emailHash: hashIdentifier(rawEmail),
          attempts: nextLock.attempts,
          locked: nextLock.locked,
        },
      });
      if (nextLock.locked) {
        res.setHeader('Retry-After', String(Math.max(1, nextLock.retryAfterSeconds)));
        return res.status(429).json({
          ok: false,
          code: 'LOGIN_LOCKED',
          retryAfterSeconds: nextLock.retryAfterSeconds,
          error: `Too many failed sign-in attempts. Please wait ${nextLock.retryAfterSeconds}s and try again.`,
        });
      }
      // Generic non-enumerating error message regardless of whether email exists
      return res.status(401).json({ ok: false, error: 'Invalid email or password.' });
    }

    await Promise.all([
      loginLockout.clear(lockKeyEmail),
      loginLockout.clear(lockKeyEmailIp),
    ]);
    void securityMonitor.log({
      eventType: 'login_succeeded',
      severity: 'info',
      userId: verifyResult.user.id,
      ip,
      route: '/api/auth/login',
      metadata: { emailHash: hashIdentifier(rawEmail) },
    });

    return res.json({
      ok: true,
      user: verifyResult.user,
      session: verifyResult.session,
    });
  });

  app.post('/api/auth/forgot-password', async (req: Request, res: Response) => {
    const ip = getClientIp(req);
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_RECOVERY_IP, ip))) {
      return;
    }

    const rawEmail = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) && rawEmail.length <= 254;
    if (validEmail) {
      if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_RECOVERY_EMAIL, rawEmail))) {
        return;
      }
    }

    const redirectTo = extractValidPasswordResetRedirect(req.body?.redirectTo, req);
    if (validEmail) {
      try {
        if (options?.passwordRecoveryOverride) {
          await options.passwordRecoveryOverride(rawEmail, redirectTo);
        } else if (hasPublicSupabase) {
          const ephemeral = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: { persistSession: false, autoRefreshToken: false },
          });
          await ephemeral.auth.resetPasswordForEmail(
            rawEmail,
            redirectTo ? { redirectTo } : undefined
          );
        }
      } catch {
        // Swallow upstream details to prevent account enumeration
      }
      void securityMonitor.log({
        eventType: 'password_recovery_requested',
        severity: 'info',
        ip,
        route: '/api/auth/forgot-password',
        metadata: { emailHash: hashIdentifier(rawEmail) },
      });
    }

    // Always return identical non-enumerating success message
    return res.json({
      ok: true,
      message: 'If an account exists for this email, a password reset link has been sent.',
    });
  });

  // Sanitized security events reader (admin/super-admin only; zero secrets/PINs/tokens)
  app.get('/api/security/events', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    const isSuperAdmin = await verifyIsExplicitSuperAdmin(user);
    if (!isSuperAdmin && staff.role !== 'admin') {
      void securityMonitor.log({
        eventType: 'unauthorized_admin_access',
        severity: 'critical',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/security/events',
        metadata: { role: staff.role || 'none' },
      });
      return res.status(403).json({ ok: false, error: 'Admin access required.' });
    }

    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    if (effectiveAdminSupabase) {
      let query = effectiveAdminSupabase
        .from('security_events')
        .select('id, event_type, severity, user_id, ip_hash, route, metadata, created_at')
        .order('created_at', { ascending: false })
        .limit(limit);
      if (!isSuperAdmin) {
        query = query.eq('user_id', user.id);
      }
      const { data, error } = await query;
      if (!error && Array.isArray(data)) {
        return res.json({ ok: true, events: data });
      }
    }

    return res.json({
      ok: true,
      events: securityMonitor.getRecent({
        userId: isSuperAdmin ? undefined : user.id,
        limit,
      }),
    });
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    res.json({
      ok: true,
      supabaseConfigured: hasPublicSupabase,
      adminServiceConfigured: hasServiceRole,
      whatsappConfigured: Boolean(WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
      aiConfigured: aiConfig.configured && aiConfig.enabled,
    });
  });

  // Explicit Super Admin status check (backed strictly by server metadata / public.super_admins, never client flags)
  app.get('/api/admin/me', async (req: Request, res: Response) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.', isSuperAdmin: false });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const result = await verifyIsExplicitSuperAdminWithDiagnostics(user);
    return res.json({
      isSuperAdmin: result.isSuperAdmin,
      userId: user.id,
      diagnostics: result.diagnostics,
    });
  });

  // Trusted server-side initial trial subscription provisioning (never accepts client plan/expiry/limits)
  app.post('/api/subscriptions/ensure', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.SUBSCRIPTIONS, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }

    if (!effectiveAdminSupabase) {
      return res.status(503).json({ error: 'Subscription service unavailable on server.' });
    }

    try {
      const existing = await effectiveAdminSupabase
        .from('subscriptions')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (existing.error) {
        return res.status(500).json({ error: existing.error.message });
      }
      if (existing.data) {
        return res.json({ ok: true, subscription: existing.data, created: false });
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
      let shopName = '';
      let verifiedEmail = (user.email || '').trim().toLowerCase();
      try {
        const { data: authData } = await effectiveAdminSupabase.auth.admin.getUserById(user.id);
        if (authData?.user) {
          if (typeof authData.user.email === 'string' && authData.user.email.trim()) {
            verifiedEmail = authData.user.email.trim().toLowerCase();
          }
          if (typeof authData.user.user_metadata?.shop_name === 'string') {
            shopName = authData.user.user_metadata.shop_name.trim().slice(0, 120);
          }
        }
      } catch {
        // Fallback to verified JWT claims if auth admin lookup fails
      }

      const basePayload = {
        user_id: user.id,
        email: verifiedEmail,
        shop_name: shopName,
        plan_name: 'Trial',
        expires_at: expiresAt.toISOString(),
        is_blocked: false,
        status: 'active',
        trial_ends_at: expiresAt.toISOString(),
        max_branches: 3,
        max_employees: 15,
        payment_history: [],
        created_at: now.toISOString(),
        updated_at: now.toISOString(),
      };

      const insertRes = await effectiveAdminSupabase
        .from('subscriptions')
        .insert(basePayload)
        .select('*')
        .maybeSingle();

      if (!insertRes.error && insertRes.data) {
        return res.status(201).json({ ok: true, subscription: insertRes.data, created: true });
      }

      // If another request provisioned concurrently (23505) or newer columns are not migrated yet (42703)
      if (insertRes.error?.code === '23505') {
        const reread = await effectiveAdminSupabase
          .from('subscriptions')
          .select('*')
          .eq('user_id', user.id)
          .maybeSingle();
        if (!reread.error && reread.data) {
          return res.json({ ok: true, subscription: reread.data, created: false });
        }
      }

      if (insertRes.error && isMissingColumnError(insertRes.error)) {
        const legacyInsert = await effectiveAdminSupabase
          .from('subscriptions')
          .insert({
            user_id: user.id,
            email: verifiedEmail,
            shop_name: shopName,
            plan_name: 'Trial',
            expires_at: expiresAt.toISOString(),
            is_blocked: false,
            created_at: now.toISOString(),
            updated_at: now.toISOString(),
          })
          .select('*')
          .maybeSingle();
        if (!legacyInsert.error && legacyInsert.data) {
          return res.status(201).json({ ok: true, subscription: legacyInsert.data, created: true });
        }
        return res.status(500).json({ error: legacyInsert.error?.message || 'Unable to create trial subscription.' });
      }

      return res.status(500).json({ error: insertRes.error?.message || 'Unable to create trial subscription.' });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to ensure subscription.',
      });
    }
  });

  // List all registered shops, owners, subscriptions, staff counts & audit logs (Super Admin only)
  app.get('/api/admin/subscriptions', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: 'unauthorized_admin_access',
        severity: 'critical',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/admin/subscriptions',
      });
      return res.status(403).json({ error: 'Forbidden: explicit super_admin role required.' });
    }

    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return res.status(503).json({ error: 'Supabase client unavailable on server.' });
    }

    const { data: subRows, error: subErr } = await client
      .from('subscriptions')
      .select('*')
      .order('created_at', { ascending: false });

    if (subErr) {
      return res.status(500).json({ error: subErr.message });
    }

    const subByUserId = new Map<string, Record<string, unknown>>(
      (subRows || []).map((r) => [String((r as Record<string, unknown>).user_id), r as Record<string, unknown>])
    );

    const storeNameByUserId = new Map<string, string>();
    const empStatsByUserId = new Map<
      string,
      { employeeCount: number; activeEmployeeCount: number; adminConfigured: boolean }
    >();
    const authUsersList: Array<{
      id: string;
      email: string;
      shopName?: string;
      createdAt: string;
      lastSignInAt?: string;
    }> = [];

    if (effectiveAdminSupabase) {
      const [usersRes, settingsRes, empPrimary] = await Promise.all([
        effectiveAdminSupabase.auth.admin.listUsers({ page: 1, perPage: 1000 }),
        effectiveAdminSupabase.from('store_settings').select('user_id, store_name'),
        effectiveAdminSupabase.from('employees').select('id, user_id, role, is_active, pin_hash, pin_code'),
      ]);

      if (!usersRes.error && Array.isArray(usersRes.data?.users)) {
        for (const u of usersRes.data.users) {
          authUsersList.push({
            id: u.id,
            email: (u.email || '').trim().toLowerCase(),
            shopName:
              typeof u.user_metadata?.shop_name === 'string' && u.user_metadata.shop_name.trim()
                ? u.user_metadata.shop_name.trim()
                : undefined,
            createdAt: u.created_at || new Date().toISOString(),
            lastSignInAt: u.last_sign_in_at || undefined,
          });
        }
      }

      if (!settingsRes.error && Array.isArray(settingsRes.data)) {
        for (const row of settingsRes.data) {
          const uid = String(row.user_id || '');
          const sname = typeof row.store_name === 'string' ? row.store_name.trim() : '';
          if (uid && sname) {
            storeNameByUserId.set(uid, sname);
          }
        }
      }

      let empRows: Array<Record<string, unknown>> = [];
      if (!empPrimary.error && Array.isArray(empPrimary.data)) {
        empRows = empPrimary.data as Array<Record<string, unknown>>;
      } else if (isMissingColumnError(empPrimary.error)) {
        const empLegacy = await effectiveAdminSupabase
          .from('employees')
          .select('id, user_id, role, is_active, pin_code');
        if (!empLegacy.error && Array.isArray(empLegacy.data)) {
          empRows = empLegacy.data as Array<Record<string, unknown>>;
        }
      }

      for (const row of empRows) {
        const uid = String(row.user_id || '');
        if (!uid) continue;
        const curr = empStatsByUserId.get(uid) ?? {
          employeeCount: 0,
          activeEmployeeCount: 0,
          adminConfigured: false,
        };
        curr.employeeCount += 1;
        const isActive = row.is_active !== false;
        if (isActive) curr.activeEmployeeCount += 1;
        if (normalizeEmployeeRole(row.role) === 'admin' && isActive && rowHasConfiguredPin(row)) {
          curr.adminConfigured = true;
        }
        empStatsByUserId.set(uid, curr);
      }
    }

    const allUserIds = new Set<string>([
      ...subByUserId.keys(),
      ...authUsersList.map((u) => u.id),
    ]);
    const authByUserId = new Map(authUsersList.map((u) => [u.id, u]));

    const merged = Array.from(allUserIds).map((uid) => {
      const row = subByUserId.get(uid);
      const authU = authByUserId.get(uid);
      const empStats = empStatsByUserId.get(uid) ?? {
        employeeCount: 0,
        activeEmployeeCount: 0,
        adminConfigured: false,
      };
      const overlay = unmigratedStatusOverlay.get(uid);
      const createdAt = String(row?.created_at || authU?.createdAt || new Date().toISOString());
      const defaultTrialExpiry = new Date(
        new Date(createdAt).getTime() + 30 * 24 * 60 * 60 * 1000
      ).toISOString();
      const rawStatus =
        typeof row?.status === 'string' && ['active', 'suspended', 'blocked'].includes(row.status)
          ? (row.status as ShopSubscriptionStatus)
          : overlay?.status;
      const isBlocked = Boolean(row?.is_blocked);
      const status: ShopSubscriptionStatus =
        rawStatus === 'suspended'
          ? 'suspended'
          : rawStatus === 'blocked' || isBlocked
          ? 'blocked'
          : 'active';

      return {
        user_id: uid,
        email: String(row?.email || authU?.email || ''),
        shop_name:
          storeNameByUserId.get(uid) ||
          (row?.shop_name ? String(row.shop_name) : '') ||
          authU?.shopName ||
          '',
        plan_name: String(row?.plan_name || '30-Day Free Trial'),
        expires_at: String(row?.expires_at || defaultTrialExpiry),
        is_blocked: status !== 'active' || isBlocked,
        status,
        suspended_reason:
          (typeof row?.suspended_reason === 'string' && row.suspended_reason) ||
          overlay?.suspendedReason ||
          '',
        suspended_at: row?.suspended_at || overlay?.suspendedAt || null,
        trial_ends_at: row?.trial_ends_at || defaultTrialExpiry,
        max_branches: row?.max_branches ?? 3,
        max_employees: row?.max_employees ?? 15,
        payment_history: Array.isArray(row?.payment_history) ? row.payment_history : [],
        feature_flags: parseStoredFeatureFlags(row?.feature_flags),
        ai_daily_limit:
          row?.ai_daily_limit === null || row?.ai_daily_limit === undefined
            ? null
            : Number.isFinite(Number(row.ai_daily_limit))
            ? Number(row.ai_daily_limit)
            : null,
        employee_count: empStats.employeeCount,
        active_employee_count: empStats.activeEmployeeCount,
        admin_configured: empStats.adminConfigured,
        last_sign_in_at: authU?.lastSignInAt ?? null,
        created_at: createdAt,
        updated_at: row?.updated_at || createdAt,
      };
    });

    merged.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));

    let dbAuditRows: ServerSaasAuditLog[] = [];
    const auditRes = await client
      .from('saas_audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (!auditRes.error && Array.isArray(auditRes.data)) {
      dbAuditRows = auditRes.data as ServerSaasAuditLog[];
    }
    const seenIds = new Set(dbAuditRows.map((a) => a.id));
    const combinedLogs = [
      ...dbAuditRows,
      ...platformAuditMemoryLog.filter((a) => !seenIds.has(a.id)),
    ]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 100);

    return res.json({ subscriptions: merged, auditLogs: combinedLogs });
  });

  app.get('/api/admin/audit-logs', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: 'unauthorized_admin_access',
        severity: 'critical',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/admin/audit-logs',
      });
      return res.status(403).json({ error: 'Forbidden: explicit super_admin role required.' });
    }

    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    let dbAuditRows: ServerSaasAuditLog[] = [];
    if (client) {
      const auditRes = await client
        .from('saas_audit_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(100);
      if (!auditRes.error && Array.isArray(auditRes.data)) {
        dbAuditRows = auditRes.data as ServerSaasAuditLog[];
      }
    }
    const seenIds = new Set(dbAuditRows.map((a) => a.id));
    const combinedLogs = [
      ...dbAuditRows,
      ...platformAuditMemoryLog.filter((a) => !seenIds.has(a.id)),
    ]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 100);

    return res.json({ auditLogs: combinedLogs });
  });

  // Update / activate / suspend / block a shopkeeper subscription (Super Admin only)
  app.post('/api/admin/subscriptions/:userId', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: 'unauthorized_admin_access',
        severity: 'critical',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/admin/subscriptions/:userId',
        metadata: { targetUserId: String(req.params.userId || '').slice(0, 64) },
      });
      return res.status(403).json({ error: 'Forbidden: explicit super_admin role required.' });
    }

    const targetUserId = String(req.params.userId || '').trim();
    if (!targetUserId) {
      return res.status(400).json({ error: 'Target userId is required.' });
    }

    const {
      expiresAt,
      isBlocked,
      status,
      suspendedReason,
      planName,
      maxBranches,
      maxEmployees,
      paymentHistory,
      featureFlags,
      aiDailyLimit,
      actionLabel,
    } = req.body as {
      expiresAt?: string;
      isBlocked?: boolean;
      status?: ShopSubscriptionStatus;
      suspendedReason?: string;
      planName?: string;
      maxBranches?: number;
      maxEmployees?: number;
      paymentHistory?: unknown[];
      featureFlags?: unknown;
      aiDailyLimit?: unknown;
      actionLabel?: string;
    };

    let validatedFeaturePatch: TenantFeatureFlags | undefined;
    if (featureFlags !== undefined) {
      const checkedFlags = sanitizeFeatureFlagsPatch(featureFlags);
      if (!checkedFlags.ok) {
        return res.status(400).json({ error: checkedFlags.error });
      }
      validatedFeaturePatch = checkedFlags.patch;
    }

    let hasAiDailyLimitUpdate = false;
    let normalizedAiDailyLimit: number | null = null;
    if (aiDailyLimit !== undefined) {
      const checkedLimit = normalizeAiDailyLimit(aiDailyLimit);
      if (!checkedLimit.ok) {
        return res.status(400).json({ error: checkedLimit.error });
      }
      hasAiDailyLimitUpdate = true;
      normalizedAiDailyLimit = checkedLimit.value;
    }

    const normalizedStatus: ShopSubscriptionStatus | undefined =
      status && ['active', 'suspended', 'blocked'].includes(status)
        ? status
        : typeof isBlocked === 'boolean'
        ? isBlocked
          ? 'blocked'
          : 'active'
        : undefined;

    const effectiveBlocked =
      normalizedStatus !== undefined
        ? normalizedStatus !== 'active'
        : typeof isBlocked === 'boolean'
        ? isBlocked
        : undefined;

    if (targetUserId === user.id && effectiveBlocked === true) {
      return res.status(400).json({
        error: 'Cannot suspend or block the active platform Super Admin account.',
      });
    }

    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return res.status(503).json({ error: 'Supabase client unavailable on server.' });
    }

    const existingSubRes = await client
      .from('subscriptions')
      .select('*')
      .eq('user_id', targetUserId)
      .maybeSingle();

    const existingRow = (existingSubRes.data as Record<string, unknown> | null) ?? null;
    const prevOverlay = unmigratedStatusOverlay.get(targetUserId);
    const previousStatus =
      typeof existingRow?.status === 'string'
        ? existingRow.status
        : existingRow?.is_blocked
        ? prevOverlay?.status || 'blocked'
        : 'active';
    const previousFeatureFlags = parseStoredFeatureFlags(existingRow?.feature_flags);
    const previousAiDailyLimit =
      existingRow?.ai_daily_limit === null || existingRow?.ai_daily_limit === undefined
        ? null
        : Number.isFinite(Number(existingRow.ai_daily_limit))
        ? Number(existingRow.ai_daily_limit)
        : null;

    let targetEmail = String(existingRow?.email || '');
    let targetShopName = String(existingRow?.shop_name || '');
    if ((!targetEmail || !targetShopName) && effectiveAdminSupabase) {
      const authLookup = await effectiveAdminSupabase.auth.admin.getUserById(targetUserId);
      if (!authLookup.error && authLookup.data?.user) {
        targetEmail = targetEmail || (authLookup.data.user.email || '').toLowerCase();
        targetShopName =
          targetShopName || String(authLookup.data.user.user_metadata?.shop_name || '');
      }
    }

    const nowIso = new Date().toISOString();
    const defaultExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    const payload: Record<string, unknown> = {
      updated_at: nowIso,
    };
    if (typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt))) {
      payload.expires_at = expiresAt;
    }
    if (typeof effectiveBlocked === 'boolean') {
      payload.is_blocked = effectiveBlocked;
    }
    if (normalizedStatus) {
      payload.status = normalizedStatus;
      payload.suspended_at = normalizedStatus === 'active' ? null : nowIso;
      payload.suspended_reason =
        normalizedStatus === 'active' ? '' : String(suspendedReason || '').trim();
      if (normalizedStatus === 'active') {
        unmigratedStatusOverlay.delete(targetUserId);
      } else {
        unmigratedStatusOverlay.set(targetUserId, {
          status: normalizedStatus,
          suspendedReason: String(suspendedReason || '').trim(),
          suspendedAt: nowIso,
        });
      }
    }
    if (typeof planName === 'string' && planName.trim()) {
      payload.plan_name = planName.trim();
    }
    if (typeof maxBranches === 'number' && Number.isFinite(maxBranches) && maxBranches >= 1) {
      payload.max_branches = Math.floor(maxBranches);
    }
    if (typeof maxEmployees === 'number' && Number.isFinite(maxEmployees) && maxEmployees >= 1) {
      payload.max_employees = Math.floor(maxEmployees);
    }
    if (Array.isArray(paymentHistory)) {
      payload.payment_history = paymentHistory;
    }
    let nextFeatureFlags: TenantFeatureFlags = previousFeatureFlags;
    if (validatedFeaturePatch !== undefined) {
      nextFeatureFlags = { ...previousFeatureFlags, ...validatedFeaturePatch };
      payload.feature_flags = nextFeatureFlags;
    }
    const nextAiDailyLimit = hasAiDailyLimitUpdate ? normalizedAiDailyLimit : previousAiDailyLimit;
    if (hasAiDailyLimitUpdate) {
      payload.ai_daily_limit = normalizedAiDailyLimit;
    }

    const writeSubscriptionCompat = async (
      fields: Record<string, unknown>
    ): Promise<{ error: { code?: string; message: string } | null }> => {
      const optionalCols = [
        'status',
        'suspended_at',
        'suspended_reason',
        'max_branches',
        'max_employees',
        'payment_history',
        'feature_flags',
        'ai_daily_limit',
      ];
      let candidate = { ...fields };
      for (let attempt = 0; attempt <= optionalCols.length; attempt++) {
        const op = existingRow
          ? await client.from('subscriptions').update(candidate).eq('user_id', targetUserId)
          : await client.from('subscriptions').upsert(
              {
                user_id: targetUserId,
                email: targetEmail || 'owner@store.local',
                shop_name: targetShopName,
                plan_name: String(candidate.plan_name || '30-Day Free Trial'),
                expires_at: String(candidate.expires_at || defaultExpiry),
                is_blocked: Boolean(candidate.is_blocked ?? false),
                created_at: nowIso,
                ...candidate,
              },
              { onConflict: 'user_id' }
            );
        if (!op.error) return { error: null };
        if (!isMissingColumnError(op.error)) return { error: op.error };

        const msg = op.error.message || '';
        const matchedCol = optionalCols.find(
          (col) => col in candidate && new RegExp(`\\b${col}\\b`, 'i').test(msg)
        );
        if (matchedCol) {
          const nextCandidate = { ...candidate };
          delete nextCandidate[matchedCol];
          candidate = nextCandidate;
        } else {
          // Strip all optional extended columns if Postgres didn't identify the exact one
          const coreOnly: Record<string, unknown> = {
            updated_at: nowIso,
          };
          if ('expires_at' in candidate) coreOnly.expires_at = candidate.expires_at;
          if ('is_blocked' in candidate) coreOnly.is_blocked = candidate.is_blocked;
          if ('plan_name' in candidate) coreOnly.plan_name = candidate.plan_name;
          candidate = coreOnly;
        }
      }
      return { error: null };
    };

    const writeRes = await writeSubscriptionCompat(payload);
    if (writeRes.error) {
      return res.status(500).json({ error: writeRes.error.message });
    }

    const nextStatusLabel =
      normalizedStatus ??
      (effectiveBlocked === true ? 'blocked' : effectiveBlocked === false ? 'active' : previousStatus);
    const flagDiffs =
      validatedFeaturePatch !== undefined
        ? formatFeatureFlagsDiff(previousFeatureFlags, nextFeatureFlags)
        : [];
    const aiLimitDiff = hasAiDailyLimitUpdate
      ? formatAiDailyLimitDiff(previousAiDailyLimit, nextAiDailyLimit)
      : null;
    const derivedAction =
      actionLabel ||
      (normalizedStatus === 'suspended'
        ? 'shop_suspended'
        : normalizedStatus === 'blocked'
        ? 'shop_blocked'
        : normalizedStatus === 'active' && previousStatus !== 'active'
        ? 'shop_activated'
        : flagDiffs.length > 0 || aiLimitDiff
        ? 'feature_entitlements_updated'
        : 'subscription_updated');

    const auditEntry = await recordSaasAuditLog(client, {
      actor_user_id: user.id,
      actor_email: user.email,
      target_user_id: targetUserId,
      target_email: targetEmail,
      target_shop_name: targetShopName || targetEmail,
      action: derivedAction,
      previous_status: previousStatus,
      new_status: nextStatusLabel,
      details: [
        planName ? `Plan: ${planName}` : null,
        expiresAt ? `Expires: ${expiresAt.slice(0, 10)}` : null,
        suspendedReason ? `Reason: ${suspendedReason}` : null,
        flagDiffs.length > 0 ? `Features: ${flagDiffs.join(', ')}` : null,
        aiLimitDiff,
      ]
        .filter(Boolean)
        .join(' • ') || `Updated status to ${nextStatusLabel}`,
    });

    return res.json({
      ok: true,
      auditLog: auditEntry,
      featureFlags: nextFeatureFlags,
      aiDailyLimit: nextAiDailyLimit,
    });
  });

  // Authenticated non-secret staff bootstrap inspection & fallback for the signed-in owner's store
  app.get('/api/staff/bootstrap-status', async (req: Request, res: Response) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }

    const userClient = createUserScopedSupabase(user.jwt);
    if (!userClient && !effectiveAdminSupabase) {
      return res.status(503).json({ ok: false, error: 'Supabase client unavailable.' });
    }

    const userLookup = userClient
      ? await selectEmployeesWithSchemaFallback(userClient, user.id)
      : null;

    let effectiveRows = userLookup?.rows ?? [];
    let supportsPinHashColumn = userLookup?.supportsPinHashColumn ?? false;
    let source: 'user_rls' | 'service_role_scoped' = 'user_rls';
    const rlsReadable = Boolean(userLookup && !userLookup.error);
    const rlsError = userLookup?.error?.message ?? null;

    if ((!userLookup || userLookup.error) && effectiveAdminSupabase) {
      const adminLookup = await selectEmployeesWithSchemaFallback(effectiveAdminSupabase, user.id);
      if (adminLookup.error) {
        return res.status(500).json({ ok: false, error: adminLookup.error.message });
      }
      effectiveRows = adminLookup.rows;
      supportsPinHashColumn = adminLookup.supportsPinHashColumn;
      source = 'service_role_scoped';
    } else if (userLookup?.error) {
      return res.status(500).json({ ok: false, error: userLookup.error.message });
    }

    const employees = effectiveRows.map((row) => {
      const pinState = classifyPinState(row);
      const isDemoFixturePin = pinState === 'demo_fixture';
      return {
        id: String(row.id),
        name: String(row.name || ''),
        phone: String(row.phone || ''),
        role: normalizeEmployeeRole(row.role),
        hasPin: !isDemoFixturePin && rowHasConfiguredPin(row),
        isDemoFixturePin,
        pinState,
        isActive: row.is_active !== false,
        createdAt: String(row.created_at || ''),
      };
    });

    const adminConfigured = employees.some(
      (emp) =>
        emp.role === 'admin' &&
        emp.isActive &&
        emp.hasPin &&
        !emp.isDemoFixturePin
    );

    return res.json({
      ok: true,
      userId: user.id,
      source,
      rlsReadable,
      rlsError,
      supportsPinHashColumn,
      employeeCount: employees.length,
      hasConfiguredAdmin: adminConfigured,
      needsInitialAdminSetup: !adminConfigured,
      employees,
    });
  });

  // First-time Admin onboarding: allowed ONLY when the authenticated store owner has no active Admin with a configured PIN.
  app.post('/api/staff/bootstrap-admin', async (req: Request, res: Response) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }

    const body = req.body as {
      name?: string;
      phone?: string;
      pin?: string;
    };
    const cleanName = String(body.name || '').trim();
    const cleanPhone = String(body.phone || '').trim();
    const cleanPin = String(body.pin || '').trim();

    if (!cleanName || cleanName.length > 80) {
      return res.status(400).json({ ok: false, error: 'Valid Admin name (1-80 characters) is required.' });
    }
    if (!isValidPinFormat(cleanPin)) {
      return res.status(400).json({ ok: false, error: 'PIN must be exactly 4 numeric digits.' });
    }
    if (isStoredPinHash(cleanPin)) {
      return res.status(400).json({ ok: false, error: 'Send raw 4-digit PIN only over TLS; never pass precomputed hash.' });
    }

    const userClient = createUserScopedSupabase(user.jwt);
    const dbClient = effectiveAdminSupabase ?? userClient;
    if (!userClient || !dbClient) {
      return res.status(503).json({ ok: false, error: 'Supabase client unavailable.' });
    }

    const existingLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id);
    if (existingLookup.error) {
      return res.status(500).json({ ok: false, error: existingLookup.error.message });
    }

    const existingRows = existingLookup.rows;
    const alreadyConfigured = existingRows.some(
      (r) =>
        normalizeEmployeeRole(r.role) === 'admin' &&
        r.is_active !== false &&
        rowHasConfiguredPin(r)
    );
    if (alreadyConfigured) {
      return res.status(409).json({
        ok: false,
        error: 'An active Store Admin PIN is already configured. Sign in with your Admin PIN to manage staff.',
      });
    }

    // Reuse an existing unconfigured Admin row if one exists so no employee records are deleted
    const unconfiguredAdmin = existingRows.find(
      (r) =>
        normalizeEmployeeRole(r.role) === 'admin' &&
        r.is_active !== false &&
        !rowHasConfiguredPin(r)
    );
    const targetEmployeeId =
      typeof unconfiguredAdmin?.id === 'string' && unconfiguredAdmin.id
        ? unconfiguredAdmin.id
        : `${user.id.slice(0, 8)}-emp-admin`;
    const nowIso = new Date().toISOString();
    const createdAt =
      typeof unconfiguredAdmin?.created_at === 'string' && unconfiguredAdmin.created_at
        ? unconfiguredAdmin.created_at
        : nowIso;

    // Primary path: Postgres pgcrypto RPC (sets bcrypt pin_hash + verifies into staff_sessions)
    const { error: setRpcErr } = await userClient.rpc('set_staff_pin', {
      p_employee_id: targetEmployeeId,
      p_name: cleanName,
      p_role: 'admin',
      p_phone: cleanPhone,
      p_pin: cleanPin,
      p_is_active: true,
    });

    if (!setRpcErr) {
      const { data: verifyData, error: verifyRpcErr } = await userClient.rpc('verify_staff_pin', {
        p_pin: cleanPin,
        p_employee_id: targetEmployeeId,
      });
      const verified = (verifyData || {}) as {
        ok?: boolean;
        token?: string;
        employeeId?: string;
        role?: EmployeeRole;
        expiresAt?: string;
      };
      const jti = crypto.randomBytes(16).toString('hex');
      let signedToken: string;
      try {
        signedToken = signStaffToken({
          uid: user.id,
          shop: user.id,
          empId: targetEmployeeId,
          role: 'admin',
          exp: Date.now() + resolveStaffSessionTtlMs(),
          jti,
        });
      } catch (err) {
        if (err instanceof MissingSecuritySecretError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            error: 'Staff session signing secret is not configured on the server.',
          });
        }
        throw err;
      }
      if (!verifyRpcErr && verified.ok && verified.token && verified.expiresAt) {
        if (effectiveAdminSupabase) {
          try {
            await effectiveAdminSupabase
              .from('staff_sessions')
              .update({
                jti,
                ip_hash: hashIdentifier(getClientIp(req)),
                user_agent_hash: hashIdentifier(req.header('user-agent') || ''),
              })
              .eq('token', verified.token)
              .eq('user_id', user.id);
          } catch {
            // non-blocking if jti column isn't migrated yet
          }
        }
        return res.json({
          ok: true,
          employee: {
            id: targetEmployeeId,
            name: cleanName,
            phone: cleanPhone,
            role: 'admin',
            hasPin: true,
            isActive: true,
            createdAt,
          },
          session: {
            token: verified.token,
            employeeId: targetEmployeeId,
            role: 'admin',
            expiresAt: verified.expiresAt,
            signedToken,
          },
        });
      }
    }

    // Fallback when RPC is not deployed (PGRST202) OR an existing Cashier row triggered 42501 and effectiveAdminSupabase is available
    const canFallback =
      !setRpcErr ||
      isRpcMissingError(setRpcErr.message) ||
      (setRpcErr.code === '42501' && Boolean(effectiveAdminSupabase));
    if (!canFallback) {
      const status = setRpcErr?.code === '42501' ? 403 : 400;
      return res.status(status).json({ ok: false, error: setRpcErr?.message || 'Unable to create initial Admin.' });
    }

    const pbkdf2Hash = await hashPinAsync(cleanPin);
    let upsertErr: { code?: string; message: string } | null = null;
    if (existingLookup.supportsPinHashColumn) {
      const resUp = await dbClient
        .from('employees')
        .upsert(
          {
            id: targetEmployeeId,
            user_id: user.id,
            name: cleanName,
            phone: cleanPhone,
            role: 'admin',
            pin_code: REDACTED_PIN_SENTINEL,
            pin_hash: pbkdf2Hash,
            pin_updated_at: nowIso,
            is_active: true,
            created_at: createdAt,
          },
          { onConflict: 'id' }
        );
      upsertErr = resUp.error;
    }
    if (!existingLookup.supportsPinHashColumn || isMissingColumnError(upsertErr)) {
      const legacyUp = await dbClient
        .from('employees')
        .upsert(
          {
            id: targetEmployeeId,
            user_id: user.id,
            name: cleanName,
            phone: cleanPhone,
            role: 'admin',
            pin_code: pbkdf2Hash,
            is_active: true,
            created_at: createdAt,
          },
          { onConflict: 'id' }
        );
      upsertErr = legacyUp.error;
    }

    if (upsertErr) {
      return res.status(upsertErr.code === '42501' ? 403 : 400).json({
        ok: false,
        error: upsertErr.message,
      });
    }

    let issued: Awaited<ReturnType<typeof issueFallbackStaffToken>>;
    try {
      issued = await issueFallbackStaffToken(user.id, targetEmployeeId, 'admin', req);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        return res.status(503).json({
          ok: false,
          code: err.code,
          error: 'Staff session signing secret is not configured on the server.',
        });
      }
      throw err;
    }

    return res.json({
      ok: true,
      employee: {
        id: targetEmployeeId,
        name: cleanName,
        phone: cleanPhone,
        role: 'admin',
        hasPin: true,
        isActive: true,
        createdAt,
      },
      session: {
        token: issued.token,
        employeeId: targetEmployeeId,
        role: 'admin',
        expiresAt: issued.expiresAt,
        signedToken: issued.signedToken,
      },
    });
  });

  // Verify staff PIN securely via Postgres pgcrypto RPC (or PBKDF2 hash / pre-migration legacy fallback when RPC is absent)
  app.post('/api/staff/verify-pin', async (req: Request, res: Response) => {
    const ip = getClientIp(req);
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.STAFF_PIN, `${user.id}:${ip}`, user.id))) {
      return;
    }

    const pinLockConfig = resolveStaffPinLockoutConfig();
    const { pin, employeeId } = req.body as { pin?: string; employeeId?: string };
    const pinLockKeyScoped = `staff:${user.id}|${String(employeeId || 'any')}`;
    const pinLockKeyIp = `staff_ip:${user.id}|${String(employeeId || 'any')}|${ip}`;
    const [scopedPinLock, ipPinLock] = await Promise.all([
      staffPinLockout.getStatus(pinLockKeyScoped, pinLockConfig),
      staffPinLockout.getStatus(pinLockKeyIp, pinLockConfig),
    ]);
    const pinLockStatus = scopedPinLock.locked ? scopedPinLock : ipPinLock;
    if (pinLockStatus.locked) {
      res.setHeader('Retry-After', String(Math.max(1, pinLockStatus.retryAfterSeconds)));
      void securityMonitor.log({
        eventType: 'staff_pin_lockout',
        severity: 'warning',
        userId: user.id,
        ip,
        route: '/api/staff/verify-pin',
        metadata: { retryAfterSeconds: pinLockStatus.retryAfterSeconds },
      });
      return res.status(429).json({
        ok: false,
        code: 'STAFF_PIN_LOCKED',
        retryAfterSeconds: pinLockStatus.retryAfterSeconds,
        error: `Too many incorrect staff PIN attempts. Wait ${pinLockStatus.retryAfterSeconds}s and try again.`,
      });
    }

    // Verify store is not suspended/blocked before allowing PIN unlock
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        error:
          opAccess.status === 'suspended'
            ? 'This store subscription is currently suspended. POS access is paused while all shop records remain preserved.'
            : 'This store account is blocked. Contact platform support while your shop records remain preserved.',
      });
    }

    const cleanPin = String(pin || '').trim();
    if (!isValidPinFormat(cleanPin)) {
      return res.status(400).json({ ok: false, error: 'PIN must be exactly 4 numeric digits.' });
    }

    const userClient = createUserScopedSupabase(user.jwt);
    if (!userClient) {
      return res.status(503).json({ ok: false, error: 'Supabase client unavailable.' });
    }

    const { data, error } = await userClient.rpc('verify_staff_pin', {
      p_pin: cleanPin,
      p_employee_id: employeeId || null,
    });

    const result = (data || {}) as {
      ok?: boolean;
      token?: string;
      employeeId?: string;
      name?: string;
      role?: EmployeeRole;
      expiresAt?: string;
      error?: string;
    };

    if (!error && result.ok && result.token && result.employeeId && result.role) {
      const jti = crypto.randomBytes(16).toString('hex');
      let signedToken: string;
      try {
        signedToken = signStaffToken({
          uid: user.id,
          shop: user.id,
          empId: result.employeeId,
          role: result.role,
          exp: Date.now() + resolveStaffSessionTtlMs(),
          jti,
        });
      } catch (err) {
        if (err instanceof MissingSecuritySecretError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            error: 'Staff session signing secret is not configured on the server.',
          });
        }
        throw err;
      }
      if (effectiveAdminSupabase) {
        try {
          await effectiveAdminSupabase
            .from('staff_sessions')
            .update({
              jti,
              ip_hash: hashIdentifier(ip),
              user_agent_hash: hashIdentifier(req.header('user-agent') || ''),
            })
            .eq('token', result.token)
            .eq('user_id', user.id);
        } catch {
          // non-blocking if jti column isn't migrated yet
        }
      }
      await Promise.all([
        staffPinLockout.clear(pinLockKeyScoped),
        staffPinLockout.clear(pinLockKeyIp),
      ]);
      return res.json({
        ok: true,
        token: result.token,
        employeeId: result.employeeId,
        name: result.name,
        role: result.role,
        expiresAt: result.expiresAt,
        signedToken,
      });
    }

    const dbClient = effectiveAdminSupabase ?? userClient;
    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id, {
      employeeId: employeeId || undefined,
      activeOnly: true,
    });
    for (const row of empLookup.rows) {
      const storedHash = typeof row.pin_hash === 'string' ? row.pin_hash.trim() : '';
      const storedPinCode = typeof row.pin_code === 'string' ? row.pin_code.trim() : '';
      const hashCandidate = storedHash.startsWith('pbkdf2_sha256$')
        ? storedHash
        : storedPinCode.startsWith('pbkdf2_sha256$')
        ? storedPinCode
        : '';

      const hashMatches = hashCandidate
        ? await verifyPinHashAsync(cleanPin, hashCandidate)
        : isValidPinFormat(storedPinCode) && timingSafePinEquals(cleanPin, storedPinCode);

      if (hashMatches) {
        const empId = String(row.id);
        const empRole = row.role as EmployeeRole;
        const empName = String(row.name || '');
        let issued: Awaited<ReturnType<typeof issueFallbackStaffToken>>;
        try {
          issued = await issueFallbackStaffToken(user.id, empId, empRole, req);
        } catch (err) {
          if (err instanceof MissingSecuritySecretError) {
            return res.status(503).json({
              ok: false,
              code: err.code,
              error: 'Staff session signing secret is not configured on the server.',
            });
          }
          throw err;
        }
        await Promise.all([
          staffPinLockout.clear(pinLockKeyScoped),
          staffPinLockout.clear(pinLockKeyIp),
        ]);
        return res.json({
          ok: true,
          token: issued.token,
          employeeId: empId,
          name: empName,
          role: empRole,
          expiresAt: issued.expiresAt,
          signedToken: issued.signedToken,
        });
      }
    }

    if (error && !isRpcMissingError(error.message)) {
      return res.status(400).json({ ok: false, error: error.message });
    }

    const [nextScopedPinLock, nextIpPinLock] = await Promise.all([
      staffPinLockout.recordFailure(pinLockKeyScoped, pinLockConfig),
      staffPinLockout.recordFailure(pinLockKeyIp, pinLockConfig),
    ]);
    const nextPinLock = nextScopedPinLock.locked ? nextScopedPinLock : nextIpPinLock;
    void securityMonitor.log({
      eventType: nextPinLock.locked ? 'staff_pin_lockout' : 'staff_pin_failed',
      severity: 'warning',
      userId: user.id,
      ip,
      route: '/api/staff/verify-pin',
      metadata: {
        employeeId: employeeId ? String(employeeId).slice(0, 64) : 'any',
        attempts: nextPinLock.attempts,
        locked: nextPinLock.locked,
      },
    });
    if (nextPinLock.locked) {
      res.setHeader('Retry-After', String(Math.max(1, nextPinLock.retryAfterSeconds)));
      return res.status(429).json({
        ok: false,
        code: 'STAFF_PIN_LOCKED',
        retryAfterSeconds: nextPinLock.retryAfterSeconds,
        error: `Too many incorrect staff PIN attempts. Wait ${nextPinLock.retryAfterSeconds}s and try again.`,
      });
    }

    return res.status(401).json({
      ok: false,
      error: result.error || 'Invalid or inactive staff PIN.',
    });
  });

  // Revoke active staff session server-side (prevents replay of logged-out tokens)
  app.post('/api/staff/logout', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    const token = (req.header('x-staff-session') || '').trim();
    if (!user) {
      res.setHeader('Set-Cookie', clearSecureStaffCookie(req.secure || req.header('x-forwarded-proto') === 'https'));
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }

    if (token) {
      const decoded = decodeStaffTokenUnverifiedForRevocation(token);
      if (decoded && decoded.uid === user.id) {
        sessionRevocations.revokeToken(token, decoded.jti, decoded.exp);
      } else {
        sessionRevocations.revokeToken(token, undefined, Date.now() + resolveStaffSessionTtlMs());
      }

      if (effectiveAdminSupabase) {
        const revokedAtIso = new Date().toISOString();
        try {
          await effectiveAdminSupabase
            .from('staff_sessions')
            .update({ revoked_at: revokedAtIso, revoked_reason: 'logout' })
            .eq('token', token)
            .eq('user_id', user.id);
        } catch {
          // non-blocking if revoked_at column isn't migrated yet
        }
        if (decoded && decoded.uid === user.id && decoded.jti) {
          try {
            await effectiveAdminSupabase
              .from('staff_sessions')
              .update({ revoked_at: revokedAtIso, revoked_reason: 'logout' })
              .eq('jti', decoded.jti)
              .eq('user_id', user.id);
          } catch {
            // non-blocking if jti/revoked_at columns aren't migrated yet
          }
        }
      }

      void securityMonitor.log({
        eventType: 'session_revoked',
        severity: 'info',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/staff/logout',
        metadata: { scope: 'single_session' },
      });
    }

    res.setHeader('Set-Cookie', clearSecureStaffCookie(req.secure || req.header('x-forwarded-proto') === 'https'));
    return res.json({ ok: true });
  });

  // Admin-only: revoke all active staff sessions for the shop or a specific employee
  app.post('/api/staff/sessions/revoke-all', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.SECURITY_API, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== 'admin') {
      void securityMonitor.log({
        eventType: 'unauthorized_admin_access',
        severity: 'critical',
        userId: user.id,
        ip: getClientIp(req),
        route: '/api/staff/sessions/revoke-all',
        metadata: { role: staff.role || 'none' },
      });
      return res.status(403).json({ ok: false, error: 'Only an Admin can revoke staff sessions.' });
    }

    const employeeId =
      typeof req.body?.employeeId === 'string' && req.body.employeeId.trim()
        ? req.body.employeeId.trim()
        : null;
    if (employeeId) {
      sessionRevocations.revokeAllForEmployee(user.id, employeeId);
    } else {
      sessionRevocations.revokeAllForUser(user.id);
    }

    if (effectiveAdminSupabase) {
      try {
        let query = effectiveAdminSupabase
          .from('staff_sessions')
          .update({ revoked_at: new Date().toISOString(), revoked_reason: 'admin_revoke_all' })
          .eq('user_id', user.id);
        if (employeeId) {
          query = query.eq('employee_id', employeeId);
        }
        await query;
      } catch {
        // non-blocking if revoked_at column isn't migrated yet
      }
    }

    void securityMonitor.log({
      eventType: 'session_revoked',
      severity: 'info',
      userId: user.id,
      ip: getClientIp(req),
      route: '/api/staff/sessions/revoke-all',
      metadata: { scope: employeeId ? 'employee' : 'all_shop_sessions' },
    });

    return res.json({ ok: true, scope: employeeId ? 'employee' : 'all_shop_sessions' });
  });

  // Issue a scoped DB-backed owner session when Staff PIN Lock is disabled (never bypasses enabled lock)
  app.post('/api/staff/owner-session', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }

    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        error:
          opAccess.status === 'suspended'
            ? 'This store subscription is currently suspended. POS access is paused while all shop records remain preserved.'
            : 'This store account is blocked. Contact platform support while your shop records remain preserved.',
      });
    }

    const pinLockEnabled = await checkStaffPinLockEnabled(user);
    if (pinLockEnabled) {
      return res.status(403).json({
        ok: false,
        error: 'Staff PIN lock is enabled for this store. Unlock with your 4-digit staff PIN.',
      });
    }

    if (options?.ownerStaffSessionIssueOverride) {
      const issuedOverride = await options.ownerStaffSessionIssueOverride(user);
      return res.json({ ok: true, session: issuedOverride });
    }

    const userClient = createUserScopedSupabase(user.jwt);
    const dbClient = effectiveAdminSupabase ?? userClient;
    if (!dbClient) {
      const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
      const signedToken = signStaffToken({
        uid: user.id,
        empId: `${user.id.slice(0, 8)}-owner`,
        role: 'admin',
        exp: Date.now() + 12 * 60 * 60 * 1000,
      });
      return res.json({
        ok: true,
        session: {
          token: signedToken,
          employeeId: `${user.id.slice(0, 8)}-owner`,
          role: 'admin',
          expiresAt,
          signedToken,
        },
      });
    }

    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id, {
      activeOnly: true,
    });
    if (empLookup.error) {
      return res.status(500).json({ ok: false, error: empLookup.error.message });
    }

    const activeAdminRow = empLookup.rows.find(
      (r) => normalizeEmployeeRole(r.role) === 'admin'
    );
    if (!activeAdminRow) {
      return res.json({ ok: true, session: null });
    }

    const empId = String(activeAdminRow.id);
    const issued = await issueFallbackStaffToken(user.id, empId, 'admin', req, effectiveAdminSupabase);
    return res.json({
      ok: true,
      session: {
        token: issued.token,
        employeeId: empId,
        role: 'admin',
        expiresAt: issued.expiresAt,
        signedToken: issued.signedToken,
      },
    });
  });

  // Create or update staff employee (enforces Admin role server-side & hashes PIN)
  app.post('/api/staff/save-employee', async (req: Request, res: Response) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const opAccess = await checkTenantOperationalAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        error:
          opAccess.status === 'suspended'
            ? 'Store access is suspended. Staff changes are disabled while records remain preserved.'
            : 'Store account is blocked.',
      });
    }

    const staffToken = (req.header('x-staff-session') || '').trim();
    const userClient = createUserScopedSupabase(user.jwt, staffToken || null);
    if (!userClient) {
      return res.status(503).json({ error: 'Supabase client unavailable.' });
    }

    const body = req.body as {
      id?: string;
      name?: string;
      role?: EmployeeRole;
      phone?: string;
      pin?: string;
      isActive?: boolean;
    };

    if (!body.id || !body.name || !body.role) {
      return res.status(400).json({ error: 'Employee id, name, and role are required.' });
    }
    if (!['admin', 'manager', 'cashier'].includes(body.role)) {
      return res.status(400).json({ error: 'Invalid employee role.' });
    }
    if (body.pin && body.pin !== REDACTED_PIN_SENTINEL && !isValidPinFormat(body.pin)) {
      return res.status(400).json({ error: 'PIN must be exactly 4 numeric digits.' });
    }
    if (body.pin && isStoredPinHash(body.pin)) {
      return res.status(400).json({ error: 'Send raw 4-digit PIN only over TLS; never pass precomputed hash.' });
    }

    const { data, error } = await userClient.rpc('set_staff_pin', {
      p_employee_id: body.id,
      p_name: body.name,
      p_role: body.role,
      p_phone: body.phone || '',
      p_pin: body.pin && body.pin !== REDACTED_PIN_SENTINEL ? body.pin : null,
      p_is_active: typeof body.isActive === 'boolean' ? body.isActive : true,
    });

    if (!error) {
      return res.json(data || { ok: true });
    }

    const allowUnlockedOwnerFallback =
      error.code === '42501' &&
      !staffToken &&
      !(await checkStaffPinLockEnabled(user)) &&
      Boolean(effectiveAdminSupabase);

    if (!isRpcMissingError(error.message) && !allowUnlockedOwnerFallback) {
      const status = error.code === '42501' ? 403 : error.code === '23505' ? 409 : 400;
      return res.status(status).json({ error: error.message });
    }

    // Fallback when Postgres RPC is not yet deployed or Staff PIN Lock is disabled for owner:
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== 'admin') {
      return res.status(403).json({ error: 'Only an authenticated Admin can manage staff accounts.' });
    }

    const dbClient = effectiveAdminSupabase ?? userClient;
    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id);
    if (empLookup.error) {
      return res.status(500).json({ error: empLookup.error.message });
    }
    const existingList = empLookup.rows;
    const existingRow = existingList.find((r) => String(r.id) === body.id);
    const cleanPin = body.pin && body.pin !== REDACTED_PIN_SENTINEL ? body.pin.trim() : '';
    if (!existingRow && !cleanPin) {
      return res.status(400).json({ error: 'A 4-digit PIN is required when adding a new employee.' });
    }
    if (cleanPin) {
      for (const other of existingList) {
        if (String(other.id) !== body.id) {
          const otherHash =
            typeof other.pin_hash === 'string' && other.pin_hash.startsWith('pbkdf2_sha256$')
              ? other.pin_hash
              : typeof other.pin_code === 'string' && other.pin_code.startsWith('pbkdf2_sha256$')
              ? other.pin_code
              : '';
          if (otherHash && (await verifyPinHashAsync(cleanPin, otherHash))) {
            return res.status(409).json({ error: 'This 4-digit PIN is already assigned to another staff member.' });
          }
          if (
            !otherHash &&
            typeof other.pin_code === 'string' &&
            isValidPinFormat(other.pin_code) &&
            timingSafePinEquals(cleanPin, other.pin_code.trim())
          ) {
            return res.status(409).json({ error: 'This 4-digit PIN is already assigned to another staff member.' });
          }
        }
      }
    }

    const existingHash =
      typeof existingRow?.pin_hash === 'string' && existingRow.pin_hash
        ? existingRow.pin_hash
        : typeof existingRow?.pin_code === 'string'
        ? existingRow.pin_code
        : undefined;
    const nextHash = cleanPin ? await hashPinAsync(cleanPin) : existingHash;

    let upsertErr: { code?: string; message: string } | null = null;
    if (empLookup.supportsPinHashColumn) {
      const payload: Record<string, unknown> = {
        id: body.id,
        user_id: user.id,
        name: body.name.trim(),
        phone: (body.phone || '').trim(),
        role: body.role,
        pin_code: REDACTED_PIN_SENTINEL,
        is_active: typeof body.isActive === 'boolean' ? body.isActive : true,
      };
      if (nextHash) {
        payload.pin_hash = nextHash;
        payload.pin_updated_at = new Date().toISOString();
      }
      const resUp = await dbClient.from('employees').upsert(payload, { onConflict: 'id' });
      upsertErr = resUp.error;
    }

    if (!empLookup.supportsPinHashColumn || isMissingColumnError(upsertErr)) {
      const legacyPayload: Record<string, unknown> = {
        id: body.id,
        user_id: user.id,
        name: body.name.trim(),
        phone: (body.phone || '').trim(),
        role: body.role,
        pin_code: nextHash || REDACTED_PIN_SENTINEL,
        is_active: typeof body.isActive === 'boolean' ? body.isActive : true,
      };
      const legacyUp = await dbClient.from('employees').upsert(legacyPayload, { onConflict: 'id' });
      upsertErr = legacyUp.error;
    }

    if (upsertErr) {
      return res.status(upsertErr.code === '42501' ? 403 : 400).json({ error: upsertErr.message });
    }
    return res.json({ ok: true, id: body.id, role: body.role, hasPin: Boolean(nextHash) });
  });

  // Delete staff employee (enforces Admin role server-side)
  app.delete('/api/staff/:id', async (req: Request, res: Response) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required.' });
    }

    const opAccess = await checkTenantOperationalAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        error:
          opAccess.status === 'suspended'
            ? 'Store access is suspended. Staff changes are disabled while records remain preserved.'
            : 'Store account is blocked.',
      });
    }

    const staffToken = (req.header('x-staff-session') || '').trim();
    const userClient = createUserScopedSupabase(user.jwt, staffToken || null);
    if (!userClient) {
      return res.status(503).json({ error: 'Supabase client unavailable.' });
    }

    const targetId = String(req.params.id || '').trim();
    const { data, error } = await userClient.rpc('delete_staff_member', {
      p_employee_id: targetId,
    });

    if (!error) {
      return res.json(data || { ok: true });
    }
    const allowUnlockedOwnerDeleteFallback =
      error.code === '42501' &&
      !staffToken &&
      !(await checkStaffPinLockEnabled(user)) &&
      Boolean(effectiveAdminSupabase);

    if (!isRpcMissingError(error.message) && !allowUnlockedOwnerDeleteFallback) {
      const status = error.code === '42501' ? 403 : 400;
      return res.status(status).json({ error: error.message });
    }

    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== 'admin') {
      return res.status(403).json({ error: 'Only an authenticated Admin can remove staff accounts.' });
    }
    const dbClient = effectiveAdminSupabase ?? userClient;
    const { error: delErr } = await dbClient
      .from('employees')
      .delete()
      .eq('id', targetId)
      .eq('user_id', user.id);
    if (delErr) {
      return res.status(400).json({ error: delErr.message });
    }
    return res.json({ ok: true });
  });

  // Server-side RBAC authorization preflight check for privileged POS mutations
  app.post('/api/rbac/authorize', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ allowed: false, error: 'Authentication required.' });
    }

    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        allowed: false,
        error:
          opAccess.status === 'suspended'
            ? 'Store access is currently suspended. POS billing is disabled while all shop records remain preserved.'
            : 'Store account is blocked.',
      });
    }

    // Strictly ignore any client-supplied customPermissions.
    // Authorization relies ONLY on the verified server/database staff role and DB custom_permissions.
    const { action } = req.body as { action?: RoleAction };
    if (!action) {
      return res.status(400).json({ allowed: false, error: 'Action parameter is required.' });
    }

    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        allowed: false,
        error: 'Verified staff PIN session is required.',
      });
    }

    const dbCustomPermissions = sanitizeCustomPermissions(
      'customPermissions' in staff ? staff.customPermissions : []
    );
    if (!hasRolePermission(staff.role, action, dbCustomPermissions)) {
      return res.status(403).json({
        allowed: false,
        role: staff.role,
        error: `Role '${staff.role}' is not authorized to perform '${action}'.`,
      });
    }

    return res.json({ allowed: true, role: staff.role, employeeId: staff.employeeId });
  });

  // Server-side WhatsApp Cloud API delivery proxy (credentials strictly server-only in process.env)
  app.post('/api/whatsapp/send', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ delivered: false, configured: false, error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.WHATSAPP_SEND, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }

    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        delivered: false,
        configured: false,
        code: opAccess.expired ? 'SUBSCRIPTION_EXPIRED' : 'STORE_ACCESS_RESTRICTED',
        error: opAccess.expired
          ? opAccess.reason || 'Subscription expired.'
          : 'Store access is suspended or blocked.',
      });
    }

    try {
      const entitlements = await getTenantEntitlements(user);
      if (!isFeatureEnabled(entitlements.featureFlags, 'whatsapp')) {
        return res.status(403).json({
          delivered: false,
          configured: false,
          code: 'FEATURE_DISABLED',
          feature: 'whatsapp',
          error: 'WhatsApp messaging is disabled for this shop.',
        });
      }
    } catch {
      return res.status(503).json({
        delivered: false,
        configured: false,
        code: 'ENTITLEMENTS_UNAVAILABLE',
        retryable: true,
        error: 'Unable to verify WhatsApp feature access. Please retry.',
      });
    }

    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        delivered: false,
        configured: false,
        error: 'Verified staff PIN session is required.',
      });
    }

    if (!hasRolePermission(staff.role, 'whatsapp.send')) {
      return res.status(403).json({
        delivered: false,
        configured: false,
        error: 'Not authorized to dispatch WhatsApp messages.',
      });
    }

    const { phone, to, text, message } = req.body as {
      phone?: string;
      to?: string;
      text?: string;
      message?: string;
      messageType?: string;
    };
    const digits = String(phone || to || '').replace(/[^\d]/g, '');
    const normalizedPhone = digits.startsWith('0') && digits.length >= 10
      ? `92${digits.slice(1)}`
      : digits;
    const messageBody = String(text || message || '').trim();

    if (normalizedPhone.length < 10 || !messageBody) {
      return res.status(400).json({
        delivered: false,
        configured: Boolean(WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
        error: 'Valid recipient phone number and non-empty message text are required.',
      });
    }

    if (!WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
      return res.status(200).json({
        delivered: false,
        configured: false,
        error: 'WhatsApp Cloud API credentials are not configured on the server. Use manual WhatsApp share fallback.',
      });
    }

    try {
      const endpoint = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: normalizedPhone,
          type: 'text',
          text: {
            preview_url: false,
            body: messageBody.slice(0, 4096),
          },
        }),
      });

      const payload = (await upstream.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: { message?: string };
      };

      if (!upstream.ok) {
        return res.status(502).json({
          delivered: false,
          configured: true,
          error: payload.error?.message || `WhatsApp Graph API returned HTTP ${upstream.status}.`,
        });
      }

      return res.json({
        delivered: true,
        configured: true,
        providerMessageId: payload.messages?.[0]?.id,
      });
    } catch (err) {
      return res.status(502).json({
        delivered: false,
        configured: true,
        error: err instanceof Error ? err.message : 'Network error calling WhatsApp Cloud API.',
      });
    }
  });

  // Optional Server-Side AI Assistant Status (strictly authenticated & tenant/staff isolated)
  app.get('/api/ai/status', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ available: false, error: 'Authentication required.' });
    }

    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        available: false,
        code: opAccess.expired ? 'SUBSCRIPTION_EXPIRED' : 'STORE_ACCESS_RESTRICTED',
        error: opAccess.expired
          ? opAccess.reason || 'Subscription expired.'
          : opAccess.status === 'suspended'
          ? 'Store access is suspended. AI Assistant is unavailable while records remain preserved.'
          : 'Store account is blocked.',
      });
    }

    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        available: false,
        error: 'Verified staff PIN session is required.',
      });
    }

    if (!hasRolePermission(staff.role, 'ai.assist')) {
      return res.status(403).json({
        available: false,
        error: `Role '${staff.role}' is not authorized to access AI Assistant.`,
      });
    }

    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    let entitlements: { featureFlags: TenantFeatureFlags; aiDailyLimit: number | null };
    try {
      entitlements = await getTenantEntitlements(user);
    } catch {
      return res.status(503).json({
        available: false,
        code: 'ENTITLEMENTS_UNAVAILABLE',
        retryable: true,
        error: 'Unable to verify AI Assistant entitlement for this shop. Please retry.',
      });
    }

    const featureEnabled = isFeatureEnabled(entitlements.featureFlags, 'ai_assistant');
    const effectiveDailyLimit = resolveEffectiveAiDailyLimit(
      entitlements.aiDailyLimit,
      aiConfig.dailyLimitPerTenant
    );

    if (!featureEnabled || effectiveDailyLimit === 0) {
      return res.json(
        buildAiAssistantStatusPayloadFromUsage(
          aiConfig,
          { dailyLimit: effectiveDailyLimit, usedToday: 0, remainingToday: 0 },
          { featureEnabled }
        )
      );
    }

    try {
      const usage = await aiQuotaStore.getUsage({
        tenantUserId: user.id,
        dailyLimit: effectiveDailyLimit,
        nowMs: nowFn(),
      });
      return res.json(
        buildAiAssistantStatusPayloadFromUsage(aiConfig, usage, { featureEnabled })
      );
    } catch (err) {
      return res.status(503).json({
        available: false,
        code: err instanceof AiQuotaUnavailableError ? err.code : 'AI_QUOTA_UNAVAILABLE',
        retryable: true,
        error:
          err instanceof AiQuotaUnavailableError
            ? err.message
            : 'AI quota service is temporarily unavailable. Please retry.',
      });
    }
  });

  // Optional Server-Side AI Assistant Query & Screenshot Analysis
  app.post('/api/ai/assist', async (req: Request, res: Response) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: 'Authentication required.' });
    }
    if (!(await enforceRateLimit(req, res, RATE_LIMIT_RULES.AI_ASSIST, `${user.id}:${getClientIp(req)}`, user.id))) {
      return;
    }

    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        code: opAccess.expired ? 'SUBSCRIPTION_EXPIRED' : 'STORE_ACCESS_RESTRICTED',
        error: opAccess.expired
          ? opAccess.reason || 'Subscription expired.'
          : opAccess.status === 'suspended'
          ? 'Store access is suspended. AI Assistant is unavailable while records remain preserved.'
          : 'Store account is blocked.',
      });
    }

    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        ok: false,
        error: 'Verified staff PIN session is required.',
      });
    }

    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    const validated = validateAiAssistRequestBody(req.body, aiConfig.maxImageBytes);
    if (!validated.ok) {
      return res.status(validated.status).json({
        ok: false,
        error: validated.error,
      });
    }

    // Strictly ignore any client-supplied customPermissions from request body.
    const aiDbCustomPermissions = sanitizeCustomPermissions(
      'customPermissions' in staff ? staff.customPermissions : []
    );
    if (!hasRolePermission(staff.role, 'ai.assist', aiDbCustomPermissions)) {
      return res.status(403).json({
        ok: false,
        role: staff.role,
        error: `Role '${staff.role}' is not authorized to use AI Assistant.`,
      });
    }

    if (!aiConfig.enabled) {
      return res.status(503).json({
        ok: false,
        configured: aiConfig.configured,
        enabled: false,
        code: 'AI_DISABLED',
        error: 'AI Assistant is currently disabled on the server.',
      });
    }

    if (!aiConfig.configured) {
      return res.status(503).json({
        ok: false,
        configured: false,
        enabled: true,
        code: 'AI_NOT_CONFIGURED',
        error:
          'AI Assistant is not configured on the server yet (OPENROUTER_API_KEY missing). All POS features remain fully operational.',
      });
    }

    let entitlements: { featureFlags: TenantFeatureFlags; aiDailyLimit: number | null };
    try {
      entitlements = await getTenantEntitlements(user);
    } catch {
      return res.status(503).json({
        ok: false,
        code: 'ENTITLEMENTS_UNAVAILABLE',
        retryable: true,
        error: 'Unable to verify AI Assistant entitlement for this shop. Please retry.',
      });
    }

    if (!isFeatureEnabled(entitlements.featureFlags, 'ai_assistant')) {
      return res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        feature: 'ai_assistant',
        error: 'AI Assistant is disabled for this shop by the administrator.',
      });
    }

    const effectiveDailyLimit = resolveEffectiveAiDailyLimit(
      entitlements.aiDailyLimit,
      aiConfig.dailyLimitPerTenant
    );
    if (effectiveDailyLimit === 0) {
      return res.status(403).json({
        ok: false,
        code: 'FEATURE_DISABLED',
        feature: 'ai_assistant',
        error: 'AI Assistant daily quota is set to 0 (disabled) for this shop.',
      });
    }

    const wantsStream =
      validated.value.stream ||
      (req.header('accept') || '').toLowerCase().includes('text/event-stream');

    // Check safe generic how-to cache BEFORE reserving persistent daily quota.
    const cached = aiHowToCache.get({
      model: aiConfig.model,
      staffRole: staff.role,
      input: validated.value,
    });

    if (cached) {
      let cachedUsage: { dailyLimit: number; usedToday: number; remainingToday: number };
      try {
        const currentUsage = await aiQuotaStore.getUsage({
          tenantUserId: user.id,
          dailyLimit: effectiveDailyLimit,
          nowMs: nowFn(),
        });
        cachedUsage = {
          dailyLimit: currentUsage.dailyLimit,
          usedToday: currentUsage.usedToday,
          remainingToday: currentUsage.remainingToday,
        };
      } catch (err) {
        return res.status(503).json({
          ok: false,
          code: err instanceof AiQuotaUnavailableError ? err.code : 'AI_QUOTA_UNAVAILABLE',
          retryable: true,
          error:
            err instanceof AiQuotaUnavailableError
              ? err.message
              : 'AI quota service is temporarily unavailable. Please retry.',
        });
      }

      if (wantsStream) {
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.write(
          `event: chunk\ndata: ${JSON.stringify({ delta: cached.reply, model: cached.model })}\n\n`
        );
        res.write(
          `event: done\ndata: ${JSON.stringify({
            ok: true,
            reply: cached.reply,
            model: cached.model,
            cached: true,
            usage: cachedUsage,
          })}\n\n`
        );
        return res.end();
      }
      return res.json({
        ok: true,
        reply: cached.reply,
        model: cached.model,
        cached: true,
        usage: cachedUsage,
      });
    }

    // Short-window burst rate limit before reserving daily DB quota.
    const burst = aiMinuteLimiter.tryConsume(user.id, aiConfig.rateLimitPerMinute, nowFn());
    if (!burst.allowed) {
      res.setHeader('Retry-After', String(burst.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        configured: true,
        enabled: true,
        code: 'RATE_LIMIT_EXCEEDED',
        error: `Too many AI requests in a short time. Please wait ${burst.retryAfterSeconds}s before asking again.`,
      });
    }

    const requestId = crypto.randomUUID();
    let reservation;
    try {
      reservation = await aiQuotaStore.reserve({
        tenantUserId: user.id,
        requestId,
        dailyLimit: effectiveDailyLimit,
        nowMs: nowFn(),
      });
    } catch (err) {
      aiMinuteLimiter.refund(user.id);
      return res.status(503).json({
        ok: false,
        configured: true,
        enabled: true,
        code: err instanceof AiQuotaUnavailableError ? err.code : 'AI_QUOTA_UNAVAILABLE',
        retryable: true,
        error:
          err instanceof AiQuotaUnavailableError
            ? err.message
            : 'AI quota service is temporarily unavailable. Please retry.',
      });
    }

    if (!reservation.allowed) {
      aiMinuteLimiter.refund(user.id);
      if (reservation.status === 'disabled') {
        return res.status(403).json({
          ok: false,
          configured: true,
          enabled: false,
          code: 'FEATURE_DISABLED',
          feature: 'ai_assistant',
          error: 'AI Assistant is disabled for this shop.',
          usage: {
            dailyLimit: reservation.dailyLimit,
            usedToday: reservation.usedToday,
            remainingToday: reservation.remainingToday,
          },
        });
      }
      if (reservation.status === 'cross_tenant_conflict') {
        return res.status(409).json({
          ok: false,
          code: 'QUOTA_REQUEST_CONFLICT',
          error: 'Quota reservation conflict detected. Please retry.',
        });
      }
      res.setHeader('Retry-After', '3600');
      return res.status(429).json({
        ok: false,
        configured: true,
        enabled: true,
        code: 'DAILY_LIMIT_REACHED',
        error: `Daily AI Assistant limit (${reservation.dailyLimit} requests) reached for this store.`,
        usage: {
          dailyLimit: reservation.dailyLimit,
          usedToday: reservation.usedToday,
          remainingToday: reservation.remainingToday,
        },
      });
    }

    const usageSnapshot = {
      dailyLimit: reservation.dailyLimit,
      usedToday: reservation.usedToday,
      remainingToday: reservation.remainingToday,
    };

    const abortController = new AbortController();
    const onResponseClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', onResponseClose);

    let streamHeadersSent = false;
    let chunksSent = 0;
    let streamCommitted = false;
    let refunded = false;
    let commitPromise: Promise<void> | null = null;

    const triggerCommitOnce = () => {
      streamCommitted = true;
      if (!commitPromise) {
        commitPromise = aiQuotaStore
          .commit({ tenantUserId: user.id, requestId })
          .then(() => undefined)
          .catch(() => {
            // Never refund after stream commitment or commit DB error.
          });
      }
      return commitPromise;
    };

    const ensureStreamHeaders = () => {
      if (!streamHeadersSent) {
        streamHeadersSent = true;
        res.status(200);
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
      }
    };

    try {
      const result = await generatePosAssistantReply({
        input: validated.value,
        staffRole: staff.role,
        config: aiConfig,
        generator: options?.aiGenerator,
        signal: abortController.signal,
        onChunk: wantsStream
          ? (delta, resolvedModel) => {
              if (res.writableEnded || abortController.signal.aborted) return;
              // Lock commitment before any response chunk leaves the server.
              void triggerCommitOnce();
              ensureStreamHeaders();
              chunksSent += 1;
              res.write(
                `event: chunk\ndata: ${JSON.stringify({
                  delta,
                  model: resolvedModel || aiConfig.model,
                })}\n\n`
              );
            }
          : undefined,
      });

      await triggerCommitOnce();

      aiHowToCache.set({
        model: aiConfig.model,
        staffRole: staff.role,
        input: validated.value,
        reply: result.reply,
        resolvedModel: result.model,
      });

      if (wantsStream) {
        ensureStreamHeaders();
        res.write(
          `event: done\ndata: ${JSON.stringify({
            ok: true,
            reply: result.reply,
            model: result.model,
            cached: false,
            usage: usageSnapshot,
          })}\n\n`
        );
        return res.end();
      }

      return res.json({
        ok: true,
        reply: result.reply,
        model: result.model,
        cached: false,
        usage: usageSnapshot,
      });
    } catch (err) {
      let updatedUsage = usageSnapshot;
      if (chunksSent === 0 && !streamCommitted && !refunded) {
        refunded = true;
        aiMinuteLimiter.refund(user.id);
        try {
          const refundRes = await aiQuotaStore.refund({
            tenantUserId: user.id,
            requestId,
          });
          updatedUsage = {
            dailyLimit: reservation.dailyLimit,
            usedToday: refundRes.usedToday,
            remainingToday: Math.max(0, reservation.dailyLimit - refundRes.usedToday),
          };
        } catch {
          // If refund RPC fails, keep reserved snapshot rather than inventing a refund in memory.
        }
      }
      const mapped = mapAiProviderError(err, Boolean(validated.value.attachment));

      if (abortController.signal.aborted && res.writableEnded) {
        return;
      }

      if (streamHeadersSent) {
        if (!res.writableEnded) {
          res.write(
            `event: error\ndata: ${JSON.stringify({
              ok: false,
              code: mapped.code,
              error: mapped.error,
              usage: updatedUsage,
            })}\n\n`
          );
          res.end();
        }
        return;
      }

      return res.status(mapped.status).json({
        ok: false,
        configured: true,
        enabled: true,
        code: mapped.code,
        error: mapped.error,
        usage: updatedUsage,
      });
    } finally {
      res.off('close', onResponseClose);
    }
  });

  // Enforce backend tenant feature flags on authenticated omnichannel & external integration routes.
  // Public storefront (/api/storefront/*), webhooks (/webhooks), and OAuth callback remain unaffected.
  app.use('/api/omnichannel', requireTenantFeature('omnichannel'));
  app.use('/api/integrations', (req: Request, res: Response, next: express.NextFunction) => {
    if (req.path.includes('/webhooks') || req.path.includes('/shopify/oauth/callback')) {
      return next();
    }
    return requireTenantFeature('external_integrations')(req, res, next);
  });

  registerOmnichannelRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    memoryStore: options?.omnichannelStoreOverride,
    authenticateReq,
    checkOpAccess,
    resolveStaff,
    whatsappEnv: options?.whatsappEnvOverride,
    whatsappSendOverride: options?.whatsappSendOverride,
    onlineGatewayConfigured: options?.onlineGatewayConfigured,
    checkWebhookRateLimit: (req, res, scope) =>
      enforceRateLimit(
        req,
        res,
        scope === 'webhook_whatsapp' ? RATE_LIMIT_RULES.WEBHOOK_WHATSAPP : RATE_LIMIT_RULES.WEBHOOK_INTEGRATION,
        getClientIp(req)
      ),
    logSecurityEvent: async ({ eventType, req, metadata }) => {
      await securityMonitor.log({
        eventType,
        ip: getClientIp(req),
        route: req.path,
        metadata,
      });
    },
  });

  registerExternalIntegrationRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    omnichannelMemoryStore: options?.omnichannelStoreOverride,
    integrationsMemoryStore: options?.integrationsStoreOverride,
    authenticateReq,
    checkOpAccess,
    resolveStaff,
    env: options?.externalIntegrationsEnvOverride,
    fetchImpl: options?.externalFetchOverride,
    checkWebhookRateLimit: (req, res) =>
      enforceRateLimit(req, res, RATE_LIMIT_RULES.WEBHOOK_INTEGRATION, getClientIp(req)),
    logSecurityEvent: async ({ eventType, req, metadata }) => {
      await securityMonitor.log({
        eventType,
        ip: getClientIp(req),
        route: req.path,
        metadata,
      });
    },
  });

  let bootSigningKeyHex: string | undefined;
  try {
    bootSigningKeyHex = getStaffSessionSigningKey().toString('hex');
  } catch (err) {
    if (!(err instanceof MissingSecuritySecretError)) {
      throw err;
    }
    // Leave undefined so serverless cold start can still serve /api/health and
    // return structured HTTP 503 responses on endpoints requiring session signing.
    bootSigningKeyHex = undefined;
  }

  registerSecurityAuthRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: SUPABASE_ANON_KEY,
    signingKey: bootSigningKeyHex,
    memoryStore: options?.securityStoreOverride,
    env: options?.securityEnvOverride,
    passwordVerifierOverride: options?.securityPasswordVerifierOverride,
    nowMs: options?.securityNowMsOverride,
    authenticateReq,
  });

  // Safe error handler: convert missing production security secrets to clean 503 JSON
  // and never expose stack traces or secret details to clients.
  app.use((err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
    if (err instanceof MissingSecuritySecretError) {
      return res.status(503).json({
        ok: false,
        code: err.code,
        error: 'Server security configuration is unavailable.',
      });
    }
    return res.status(500).json({
      ok: false,
      error: 'Internal server error.',
    });
  });

  return app;
}
