export type ToggleableFeatureKey =
  | 'ai_assistant'
  | 'omnichannel'
  | 'external_integrations'
  | 'whatsapp'
  | 'reports_analytics'
  | 'expenses'
  | 'udhaar_khata'
  | 'purchases_vendors'
  | 'multi_branch'
  | 'bulk_import';

export type ProtectedCoreFeatureKey =
  | 'auth'
  | '2fa'
  | 'app_pin'
  | 'billing'
  | 'pos_checkout'
  | 'receipts'
  | 'store_settings'
  | 'saas_admin';

export type FeatureFlagKey = ToggleableFeatureKey | ProtectedCoreFeatureKey;

export type TenantFeatureFlags = Partial<Record<ToggleableFeatureKey, boolean>>;

export interface FeatureFlagDescriptor {
  key: ToggleableFeatureKey;
  labelEn: string;
  labelUr: string;
  descriptionEn: string;
}

export const TOGGLEABLE_FEATURES: readonly FeatureFlagDescriptor[] = [
  {
    key: 'ai_assistant',
    labelEn: 'AI Assistant',
    labelUr: 'AI اسسٹنٹ',
    descriptionEn: 'Server-side AI Q&A and screenshot guidance.',
  },
  {
    key: 'omnichannel',
    labelEn: 'Omnichannel Orders & Storefront',
    labelUr: 'آن لائن آرڈرز اور اسٹور فرنٹ',
    descriptionEn: 'Online storefront catalog and omnichannel order management.',
  },
  {
    key: 'external_integrations',
    labelEn: 'External E-Commerce Integrations',
    labelUr: 'بیرونی ای کامرس انضمام',
    descriptionEn: 'Shopify, WooCommerce, and custom webhook integrations.',
  },
  {
    key: 'whatsapp',
    labelEn: 'WhatsApp Messaging',
    labelUr: 'واٹس ایپ پیغامات',
    descriptionEn: 'Automated WhatsApp notifications and Cloud API sending.',
  },
  {
    key: 'reports_analytics',
    labelEn: 'Reports & Analytics',
    labelUr: 'رپورٹس اور تجزیات',
    descriptionEn: 'Executive sales analytics and profit reports.',
  },
  {
    key: 'expenses',
    labelEn: 'Expenses Module',
    labelUr: 'اخراجات',
    descriptionEn: 'Shop expense tracking and approvals.',
  },
  {
    key: 'udhaar_khata',
    labelEn: 'Udhaar / Khata Ledger',
    labelUr: 'ادھار / کھاتہ',
    descriptionEn: 'Customer credit ledger and repayments.',
  },
  {
    key: 'purchases_vendors',
    labelEn: 'Purchases & Vendors',
    labelUr: 'خریداری اور سپلائرز',
    descriptionEn: 'Supplier directory, POs, and stock receiving.',
  },
  {
    key: 'multi_branch',
    labelEn: 'Multi-Branch & Transfers',
    labelUr: 'متعدد برانچز اور ٹرانسفر',
    descriptionEn: 'Multiple branches and inter-branch stock transfers.',
  },
  {
    key: 'bulk_import',
    labelEn: 'Bulk CSV Import',
    labelUr: 'CSV بلک امپورٹ',
    descriptionEn: 'Bulk product catalog CSV imports.',
  },
] as const;

export const TOGGLEABLE_FEATURE_KEYS = new Set<string>(
  TOGGLEABLE_FEATURES.map((f) => f.key)
);

export const PROTECTED_CORE_FEATURES = new Set<string>([
  'auth',
  '2fa',
  'app_pin',
  'billing',
  'pos_checkout',
  'receipts',
  'store_settings',
  'saas_admin',
]);

export const MIN_AI_DAILY_LIMIT = 0;
export const MAX_AI_DAILY_LIMIT = 5000;

/**
 * Default-allow semantics: missing key or empty `{}` keeps the feature ENABLED
 * so all existing shops retain every existing feature automatically.
 * Protected core features can NEVER be disabled.
 */
export function isFeatureEnabled(
  featureFlags: TenantFeatureFlags | Record<string, unknown> | null | undefined,
  featureKey: FeatureFlagKey
): boolean {
  if (PROTECTED_CORE_FEATURES.has(featureKey)) {
    return true;
  }
  if (!featureFlags || typeof featureFlags !== 'object') {
    return true;
  }
  const value = (featureFlags as Record<string, unknown>)[featureKey];
  return value !== false;
}

/**
 * Reads a stored feature_flags JSON object safely, keeping only known toggleable
 * boolean entries. Never includes protected core feature keys.
 */
export function parseStoredFeatureFlags(raw: unknown): TenantFeatureFlags {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: TenantFeatureFlags = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (
      TOGGLEABLE_FEATURE_KEYS.has(key) &&
      !PROTECTED_CORE_FEATURES.has(key) &&
      typeof value === 'boolean'
    ) {
      out[key as ToggleableFeatureKey] = value;
    }
  }
  return out;
}

/**
 * Validates and sanitizes an incoming Super Admin feature_flags update patch.
 * Explicitly rejects attempts to disable protected core features.
 */
export function sanitizeFeatureFlagsPatch(
  raw: unknown
):
  | { ok: true; patch: TenantFeatureFlags; rejectedProtectedKeys: string[] }
  | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'featureFlags must be a JSON object.' };
  }

  const patch: TenantFeatureFlags = {};
  const rejectedProtectedKeys: string[] = [];

  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (PROTECTED_CORE_FEATURES.has(key)) {
      if (value === false) {
        rejectedProtectedKeys.push(key);
      }
      continue;
    }
    if (!TOGGLEABLE_FEATURE_KEYS.has(key)) {
      continue;
    }
    if (typeof value !== 'boolean') {
      return {
        ok: false,
        error: `Feature flag "${key}" must be a boolean.`,
      };
    }
    patch[key as ToggleableFeatureKey] = value;
  }

  if (rejectedProtectedKeys.length > 0) {
    return {
      ok: false,
      error: `Protected core features cannot be disabled: ${rejectedProtectedKeys.join(', ')}.`,
    };
  }

  return { ok: true, patch, rejectedProtectedKeys };
}

/**
 * Normalizes per-tenant ai_daily_limit:
 *   - null / undefined / '' => null (use server default)
 *   - 0 => 0 (disabled for this tenant)
 *   - 1..5000 => integer limit
 */
export function normalizeAiDailyLimit(
  raw: unknown
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined || raw === '') {
    return { ok: true, value: null };
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return {
      ok: false,
      error: 'aiDailyLimit must be null (server default) or a whole number between 0 and 5000.',
    };
  }
  if (num < MIN_AI_DAILY_LIMIT || num > MAX_AI_DAILY_LIMIT) {
    return {
      ok: false,
      error: `aiDailyLimit must be between ${MIN_AI_DAILY_LIMIT} and ${MAX_AI_DAILY_LIMIT}.`,
    };
  }
  return { ok: true, value: num };
}

export function resolveEffectiveAiDailyLimit(
  tenantLimit: number | null | undefined,
  serverDefaultLimit: number
): number {
  if (tenantLimit === null || tenantLimit === undefined) {
    return Math.max(1, Math.min(MAX_AI_DAILY_LIMIT, Math.floor(serverDefaultLimit)));
  }
  return Math.max(0, Math.min(MAX_AI_DAILY_LIMIT, Math.floor(tenantLimit)));
}

export function formatFeatureFlagsDiff(
  before: TenantFeatureFlags,
  after: TenantFeatureFlags
): string[] {
  const changes: string[] = [];
  for (const descriptor of TOGGLEABLE_FEATURES) {
    const k = descriptor.key;
    const prev = before[k] !== false;
    const next = after[k] !== false;
    if (prev !== next) {
      changes.push(`${k}: ${prev ? 'on' : 'off'} -> ${next ? 'on' : 'off'}`);
    }
  }
  return changes;
}

export function formatAiDailyLimitDiff(
  before: number | null | undefined,
  after: number | null | undefined
): string | null {
  const normBefore = before === undefined ? null : before;
  const normAfter = after === undefined ? null : after;
  if (normBefore === normAfter) return null;
  const label = (v: number | null) =>
    v === null ? 'default' : v === 0 ? '0 (disabled)' : String(v);
  return `ai_daily_limit: ${label(normBefore)} -> ${label(normAfter)}`;
}
