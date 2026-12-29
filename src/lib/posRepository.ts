import {
  INITIAL_PRODUCTS,
  createDefaultStoreSettings,
  createInitialCustomers,
  createInitialEmployees,
  createInitialExpenses,
  createInitialInventoryAdjustments,
  createInitialOrders,
  createInitialPurchases,
  createInitialUdhaarCustomers,
  createInitialUdhaarEntries,
  createInitialVendors,
} from '../data/initialData';
import { parseStoredFeatureFlags, type TenantFeatureFlags } from './featureFlags';
import type {
  AiAssistantAttachmentPayload,
  AiAssistantHistoryTurn,
  AiAssistantLanguageMode,
  AiAssistantStatusResponse,
  CustomWebsiteCredentialsResult,
  Customer,
  Employee,
  ExpenseRecord,
  ExternalIntegrationSummary,
  IntegrationAuditLogEntry,
  IntegrationProvider,
  InventoryAdjustment,
  OfflineQueuedSale,
  OmnichannelOrder,
  OmnichannelOrderStatus,
  OmnichannelPaymentMethod,
  OmnichannelPaymentStatus,
  OrderChannel,
  OrderRecord,
  Product,
  PublicStorefrontData,
  PurchaseItem,
  PurchaseRecord,
  ReminderSchedule,
  ShopkeeperUser,
  SaasAuditLogEntry,
  ShopSubscriptionStatus,
  StaffSessionInfo,
  StoreSettings,
  SubscriptionRecord,
  SyncHistoryEntry,
  UdhaarCustomer,
  UdhaarEntry,
  Vendor,
} from '../types';
import { getConfiguredApiOrigin, isLoopbackDesktopOrigin, resolveApiUrl } from './apiOrigin';
import { deterministicDemoUuid, generateUuid } from './idUtils';
import {
  idbGetItem,
  idbGetItemDetailed,
  idbRemoveItem,
  idbSetItem,
  idbSetItemDetailed,
  isIndexedDbAvailable,
} from './indexedDbStore';
import {
  classifyEmployeePin,
  DEMO_PIN_HASHES,
  hasConfiguredAdmin,
  hashPinAsync,
  isDemoFixturePinHash,
  isStoredPinHash,
  isValidPinFormat,
  REDACTED_PIN_SENTINEL,
  stripPlaintextPin,
  verifyPinHashAsync,
} from './pinSecurity';
import type { RoleAction } from './rbac';
import {
  buildDemoSubscription,
  buildDemoUser,
  clearPersistedDemoSession,
  DEMO_OFFLINE_QUEUE_KEY,
  DEMO_PRODUCTS_CACHE_KEY,
  DEMO_SHOP_NAME,
  DEMO_USER_ID,
  DEMO_WORKSPACE_KEY,
  isDemoContext,
  isDemoModeActive,
  isDemoUserId,
  persistDemoSession,
  setDemoModeActive,
} from './demoMode';
import {
  getStaffSessionHeaderToken,
  isSupabaseConfigured,
  setStaffSessionHeaderToken,
  supabase,
} from './supabaseClient';
import {
  isValidSellingType,
  normalizeSellingUnit,
  roundCurrency,
  roundQuantity,
} from './unitUtils';

async function getSupabaseAccessToken(forceRefresh = false): Promise<string | null> {
  if (isDemoModeActive()) return null;
  if (!isSupabaseConfigured || !supabase) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return null;
  }
  try {
    if (forceRefresh) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      if (refreshed.session?.access_token) {
        return refreshed.session.access_token;
      }
    }
    const { data } = await supabase.auth.getSession();
    const session = data.session;
    if (!session?.access_token) return null;
    const expiresAtMs = (session.expires_at ?? 0) * 1000;
    if (expiresAtMs > 0 && expiresAtMs <= Date.now() + 60_000) {
      const { data: refreshed } = await supabase.auth.refreshSession();
      return refreshed.session?.access_token ?? session.access_token;
    }
    return session.access_token;
  } catch {
    return null;
  }
}

function isJsonApiResponse(resp: Response): boolean {
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  return contentType.includes('application/json');
}

function isMissingEmployeeColumnError(
  err?: { code?: string; message?: string } | null
): boolean {
  if (!err) return false;
  return (
    err.code === '42703' ||
    /column .* does not exist|Could not find the .* column/i.test(err.message || '')
  );
}

export async function fetchEmployeesWithSchemaFallback(
  client: NonNullable<typeof supabase>,
  userId: string,
  options?: { employeeId?: string; activeOnly?: boolean }
): Promise<{
  data: Array<Record<string, unknown>> | null;
  error: { code?: string; message: string } | null;
  supportsPinHashColumn: boolean;
}> {
  // Never request pin_hash or pin_code directly from client PostgREST queries.
  // Safe PIN metadata (has_pin, pin_state) is exposed via column-level grants and triggers.
  let query = client
    .from('employees')
    .select(
      'id, user_id, name, phone, role, is_active, created_at, branch_id, shift_assignment, custom_permissions, has_pin, pin_state'
    )
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (options?.activeOnly) query = query.eq('is_active', true);
  if (options?.employeeId) query = query.eq('id', options.employeeId);

  const primary = await query;
  if (!primary.error) {
    return {
      data: (primary.data ?? []) as Array<Record<string, unknown>>,
      error: null,
      supportsPinHashColumn: true,
    };
  }
  if (!isMissingEmployeeColumnError(primary.error)) {
    return { data: null, error: primary.error, supportsPinHashColumn: true };
  }

  let legacyQuery = client
    .from('employees')
    .select('id, user_id, name, phone, role, is_active, created_at')
    .eq('user_id', userId)
    .order('created_at', { ascending: true });
  if (options?.activeOnly) legacyQuery = legacyQuery.eq('is_active', true);
  if (options?.employeeId) legacyQuery = legacyQuery.eq('id', options.employeeId);

  const legacy = await legacyQuery;
  return {
    data: (legacy.data ?? null) as Array<Record<string, unknown>> | null,
    error: legacy.error,
    supportsPinHashColumn: false,
  };
}

export async function fetchBootstrapStatusFromServer(): Promise<{
  ok: boolean;
  source?: string;
  rlsReadable?: boolean;
  rlsError?: string | null;
  supportsPinHashColumn?: boolean;
  hasConfiguredAdmin?: boolean;
  employees?: Employee[];
  error?: string;
} | null> {
  if (isDemoModeActive()) return null;
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken || typeof fetch !== 'function') {
    return null;
  }
  try {
    const resp = await fetch(resolveApiUrl('/api/staff/bootstrap-status'), {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!resp.ok || !isJsonApiResponse(resp)) {
      return null;
    }
    const body = (await resp.json()) as {
      ok?: boolean;
      source?: string;
      rlsReadable?: boolean;
      rlsError?: string | null;
      supportsPinHashColumn?: boolean;
      hasConfiguredAdmin?: boolean;
      employees?: Array<{
        id: string;
        name: string;
        phone?: string;
        role: Employee['role'];
        hasPin: boolean;
        isDemoFixturePin?: boolean;
        pinState?: Employee['pinState'];
        isActive: boolean;
        createdAt?: string;
      }>;
    };
    if (!body.ok || !Array.isArray(body.employees)) {
      return null;
    }
    return {
      ok: true,
      source: body.source,
      rlsReadable: body.rlsReadable,
      rlsError: body.rlsError ?? null,
      supportsPinHashColumn: body.supportsPinHashColumn,
      hasConfiguredAdmin: body.hasConfiguredAdmin,
      employees: body.employees.map((e) => {
        const isDemoFixture =
          Boolean(e.isDemoFixturePin) || e.pinState === 'demo_fixture';
        return {
          id: String(e.id),
          name: String(e.name ?? ''),
          phone: String(e.phone ?? ''),
          role: e.role,
          pinHash: '',
          hasPin: isDemoFixture ? false : Boolean(e.hasPin),
          isDemoFixturePin: isDemoFixture,
          pinState: e.pinState,
          isActive: e.isActive !== false,
          createdAt: String(e.createdAt ?? new Date().toISOString()),
        };
      }),
    };
  } catch {
    return null;
  }
}

export async function checkIsSuperAdmin(userId: string): Promise<boolean> {
  if (!userId || !isSupabaseConfigured || !supabase || isDemoContext(userId)) {
    return false;
  }

  let accessToken = await getSupabaseAccessToken();
  if (accessToken && typeof fetch === 'function') {
    try {
      let resp = await fetch(resolveApiUrl('/api/admin/me'), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      if (resp.status === 401) {
        const refreshedToken = await getSupabaseAccessToken(true);
        if (refreshedToken && refreshedToken !== accessToken) {
          accessToken = refreshedToken;
          resp = await fetch(resolveApiUrl('/api/admin/me'), {
            method: 'GET',
            headers: {
              Authorization: `Bearer ${accessToken}`,
            },
          });
        }
      }
      if (resp.ok && isJsonApiResponse(resp)) {
        const body = (await resp.json()) as {
          isSuperAdmin?: boolean;
          diagnostics?: Record<string, unknown>;
        };
        if (typeof console !== 'undefined' && typeof console.info === 'function') {
          console.info('[SmartBitz Admin]', {
            httpStatus: resp.status,
            isSuperAdmin: Boolean(body.isSuperAdmin),
            ...(body.diagnostics ?? {}),
          });
        }
        if (body.isSuperAdmin) {
          return true;
        }
      } else if (typeof console !== 'undefined' && typeof console.info === 'function') {
        console.info('[SmartBitz Admin]', {
          httpStatus: resp.status,
          isSuperAdmin: false,
          fallbackToClientRls: true,
        });
      }
    } catch {
      // Static build / offline fallback handled via RLS-protected RPC/table lookup below
    }
  }

  try {
    const { data: rpcOk, error: rpcErr } = await supabase.rpc('is_super_admin');
    if (!rpcErr && rpcOk === true) {
      return true;
    }
    const { data, error } = await supabase
      .from('super_admins')
      .select('user_id')
      .eq('user_id', userId)
      .maybeSingle();
    if (error) return false;
    return Boolean(data?.user_id);
  } catch {
    return false;
  }
}

export async function authorizeServerAction(
  action: RoleAction,
  _customPermissions?: string[]
): Promise<string | null> {
  if (isDemoModeActive()) {
    return null;
  }
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken || typeof fetch !== 'function') {
    return null;
  }
  const staffToken = getStaffSessionHeaderToken();
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    };
    if (staffToken) {
      headers['x-staff-session'] = staffToken;
    }
    // Never transmit client-supplied customPermissions to server authorization endpoints.
    const resp = await fetch(resolveApiUrl('/api/rbac/authorize'), {
      method: 'POST',
      headers,
      body: JSON.stringify({ action }),
    });
    if (resp.status === 404 || resp.status >= 500 || !isJsonApiResponse(resp)) {
      return null;
    }
    const body = (await resp.json().catch(() => ({}))) as {
      allowed?: boolean;
      error?: string;
    };
    if (!resp.ok || body.allowed === false) {
      return body.error || `Unauthorized to perform action: ${action}`;
    }
    return null;
  } catch {
    return null;
  }
}

export interface ShopkeeperWorkspaceData {
  products: Product[];
  orders: OrderRecord[];
  udhaarCustomers: UdhaarCustomer[];
  udhaarEntries: UdhaarEntry[];
  vendors: Vendor[];
  purchases: PurchaseRecord[];
  inventoryAdjustments: InventoryAdjustment[];
  customers: Customer[];
  employees: Employee[];
  expenses: ExpenseRecord[];
  storeSettings: StoreSettings;
  cloudSyncError?: string | null;
  isOffline?: boolean;
  wasEmployeesBootstrapped?: boolean;
  employeesSource?:
    | 'supabase_direct'
    | 'server_api'
    | 'local_storage_fallback'
    | 'local_mode';
  employeeFallbackReason?: string | null;
  refreshedStaffSession?: {
    token: string;
    employeeId: string;
    role: Employee['role'];
    expiresAt: string;
  } | null;
  localUpdatedAt?: string;
}

interface StoredLocalAccount {
  id: string;
  email: string;
  password: string;
  shopName: string;
}

const LOCAL_ACCOUNTS_KEY = 'khaas_pos_local_accounts_v1';
const LOCAL_SESSION_KEY = 'khaas_pos_local_session_v1';
const LOCAL_SUBSCRIPTIONS_KEY = 'khaas_pos_subscriptions_v1';
export const OFFLINE_QUEUE_KEY = 'netra_offline_queue';
export const OFFLINE_AUTH_CONTEXT_KEY = 'khaas_pos_offline_auth_context_v1';
const IDB_QUEUE_MIGRATED_KEY = 'khaas_pos_idb_queue_migrated_v1';

/**
 * Bounded offline grace window (7 days from the last verified online login or
 * `supabase.auth.getUser()` check). Prevents indefinite offline access when a
 * store remains disconnected for weeks, while surviving normal multi-day outages
 * and 1-hour JWT access-token expiration while offline.
 */
export const OFFLINE_AUTH_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export interface CachedOfflineAuthContext {
  user: ShopkeeperUser;
  authenticatedOnlineAt: string;
  offlineGraceUntilMs: number;
  lastSessionExpiresAtMs: number | null;
  hasRefreshToken: boolean;
}

export interface SupabaseAuthSessionLike {
  access_token?: string;
  refresh_token?: string;
  expires_at?: number;
  user?: {
    id: string;
    email?: string | null;
    user_metadata?: Record<string, unknown>;
  } | null;
}

export interface SupabaseAuthLike {
  getSession: () => Promise<{
    data: { session: SupabaseAuthSessionLike | null };
    error: unknown;
  }>;
  getUser: () => Promise<{
    data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
    };
    error: unknown;
  }>;
  signInWithPassword: (creds: { email: string; password: string }) => Promise<{
    data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
      session: SupabaseAuthSessionLike | null;
    };
    error: { message?: string; status?: number; name?: string } | null;
  }>;
  signUp: (params: {
    email: string;
    password: string;
    options?: { data?: Record<string, unknown> };
  }) => Promise<{
    data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
      session: SupabaseAuthSessionLike | null;
    };
    error: { message?: string; status?: number; name?: string } | null;
  }>;
  signOut: (options?: { scope?: 'global' | 'local' | 'others' }) => Promise<{
    error?: unknown;
  }>;
}

export interface AuthRuntimeOverrides {
  supabaseAuth?: SupabaseAuthLike | null;
  isSupabaseConfigured?: boolean;
  isOffline?: () => boolean;
  nowMs?: () => number;
}

function userDataKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return DEMO_WORKSPACE_KEY;
  }
  return `khaas_pos_workspace_${userId}_v1`;
}

function offlineProductsCacheKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return DEMO_PRODUCTS_CACHE_KEY;
  }
  return `netra_offline_products_${userId}_v1`;
}

export function isNetworkLossError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes('failed to fetch') ||
    lower.includes('networkerror') ||
    lower.includes('network request failed') ||
    lower.includes('load failed') ||
    lower.includes('fetch failed') ||
    lower.includes('err_internet_disconnected') ||
    lower.includes('err_network') ||
    lower.includes('econnrefused') ||
    lower.includes('econnreset') ||
    lower.includes('enotfound') ||
    lower.includes('etimedout') ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('aborted') ||
    lower.includes('offline') ||
    lower.includes('502 bad gateway') ||
    lower.includes('503 service unavailable') ||
    lower.includes('504 gateway timeout')
  );
}

export function isAuthNetworkError(err: unknown): boolean {
  if (!err) return false;
  if (typeof err === 'string') return isNetworkLossError(err);
  const obj = err as {
    name?: string;
    message?: string;
    status?: number;
    code?: string;
    __isAuthError?: boolean;
  };
  const name = String(obj.name || '');
  const msg = String(obj.message || '');
  const status = typeof obj.status === 'number' ? obj.status : undefined;
  if (name === 'AuthRetryableFetchError' || name === 'AbortError') {
    return true;
  }
  if (status === 0 || status === 408 || status === 502 || status === 503 || status === 504) {
    return true;
  }
  if (isNetworkLossError(msg)) {
    return true;
  }
  // If status is explicitly 400/401/403 or message indicates invalid/revoked auth, treat as genuine auth error
  if (status === 400 || status === 401 || status === 403) {
    return false;
  }
  return false;
}

let hydratedOfflineQueueCache: OfflineQueuedSale[] | null = null;
let hydratedDemoQueueCache: OfflineQueuedSale[] | null = null;
const hydratedWorkspacesCache = new Map<string, ShopkeeperWorkspaceData>();

function readLocalStorageQueue(key: string = OFFLINE_QUEUE_KEY): OfflineQueuedSale[] {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as OfflineQueuedSale[]) : [];
  } catch {
    return [];
  }
}

function dedupeOfflineQueue(items: OfflineQueuedSale[]): OfflineQueuedSale[] {
  const result: OfflineQueuedSale[] = [];
  const seenIds = new Set<string>();
  const seenRefs = new Set<string>();
  const sorted = [...items].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
  for (const item of sorted) {
    if (!item || !item.id || !item.order) continue;
    if (seenIds.has(item.id)) continue;
    const ref = item.order.clientTxRef;
    if (ref && seenRefs.has(`${item.userId}:${ref}`)) continue;
    seenIds.add(item.id);
    if (ref) seenRefs.add(`${item.userId}:${ref}`);
    result.push(item);
  }
  return result;
}

export async function getOfflineQueueAsync(
  userId?: string
): Promise<OfflineQueuedSale[]> {
  if (isDemoContext(userId)) {
    const demoLs = readLocalStorageQueue(DEMO_OFFLINE_QUEUE_KEY);
    const demoIdb = await idbGetItemDetailed<OfflineQueuedSale[]>(DEMO_OFFLINE_QUEUE_KEY);
    const resolved = dedupeOfflineQueue(
      Array.isArray(demoIdb.value) && !demoIdb.fromFallback ? demoIdb.value : demoLs
    );
    hydratedDemoQueueCache = resolved;
    return userId ? resolved.filter((item) => item.userId === userId) : resolved;
  }

  const lsQueue = readLocalStorageQueue(OFFLINE_QUEUE_KEY);
  const idbRes = await idbGetItemDetailed<OfflineQueuedSale[]>(OFFLINE_QUEUE_KEY);
  const migrated = await idbGetItem<boolean>(IDB_QUEUE_MIGRATED_KEY);

  let resolved: OfflineQueuedSale[];
  if (!migrated) {
    const idbItems = Array.isArray(idbRes.value) ? idbRes.value : [];
    resolved = dedupeOfflineQueue([...idbItems, ...lsQueue]);
    if (resolved.length > 0 || idbRes.value !== null) {
      await idbSetItemDetailed(OFFLINE_QUEUE_KEY, resolved);
    }
    await idbSetItem(IDB_QUEUE_MIGRATED_KEY, true);
  } else if (Array.isArray(idbRes.value) && !idbRes.fromFallback) {
    resolved = dedupeOfflineQueue(idbRes.value);
  } else if (lsQueue.length > 0) {
    resolved = dedupeOfflineQueue(lsQueue);
    await idbSetItemDetailed(OFFLINE_QUEUE_KEY, resolved);
  } else if (Array.isArray(idbRes.value)) {
    resolved = dedupeOfflineQueue(idbRes.value);
  } else {
    resolved = [];
  }

  hydratedOfflineQueueCache = resolved;
  try {
    globalThis.localStorage?.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(resolved));
  } catch {
    // ignore storage quota errors; IndexedDB retains full queue
  }

  return userId ? resolved.filter((item) => item.userId === userId) : resolved;
}

export async function saveOfflineQueueAsync(
  queue: OfflineQueuedSale[],
  userId?: string
): Promise<{
  ok: boolean;
  backend: 'indexeddb' | 'localstorage_fallback' | 'none';
  error?: string;
}> {
  const cleanQueue = dedupeOfflineQueue(queue);
  const targetDemo =
    isDemoContext(userId) ||
    (cleanQueue.length > 0 && cleanQueue.every((q) => isDemoUserId(q.userId)));

  if (targetDemo) {
    hydratedDemoQueueCache = cleanQueue;
    let lsOk = false;
    try {
      if (globalThis.localStorage) {
        globalThis.localStorage.setItem(DEMO_OFFLINE_QUEUE_KEY, JSON.stringify(cleanQueue));
        lsOk = true;
      }
    } catch {
      // ignore quota error
    }
    const idbRes = await idbSetItemDetailed(DEMO_OFFLINE_QUEUE_KEY, cleanQueue);
    if (idbRes.ok) return idbRes;
    if (lsOk) {
      return { ok: true, backend: 'localstorage_fallback', error: idbRes.error };
    }
    return {
      ok: false,
      backend: 'none',
      error: idbRes.error || 'Unable to persist demo queue locally.',
    };
  }

  hydratedOfflineQueueCache = cleanQueue;

  let lsOk = false;
  try {
    if (globalThis.localStorage) {
      globalThis.localStorage.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(cleanQueue));
      lsOk = true;
    }
  } catch {
    // ignore quota error if IndexedDB succeeds
  }

  const idbRes = await idbSetItemDetailed(OFFLINE_QUEUE_KEY, cleanQueue);
  if (idbRes.ok) {
    void idbSetItem(IDB_QUEUE_MIGRATED_KEY, true);
    return idbRes;
  }
  if (lsOk) {
    return { ok: true, backend: 'localstorage_fallback', error: idbRes.error };
  }
  return {
    ok: false,
    backend: 'none',
    error: idbRes.error || 'Unable to persist offline queue to IndexedDB or localStorage.',
  };
}

export async function enqueueOfflineSaleAsync(item: OfflineQueuedSale): Promise<{
  queue: OfflineQueuedSale[];
  persisted: boolean;
  error?: string;
}> {
  if (isDemoContext(item.userId)) {
    const current = await getOfflineQueueAsync(DEMO_USER_ID);
    return {
      queue: current,
      persisted: true,
    };
  }
  const current = await getOfflineQueueAsync();
  const isDuplicate = current.some(
    (q) =>
      q.id === item.id ||
      (item.order.clientTxRef &&
        q.order.clientTxRef &&
        q.userId === item.userId &&
        q.order.clientTxRef === item.order.clientTxRef)
  );
  const next = isDuplicate
    ? current
    : [
        ...current,
        { ...item, localUpdatedAt: item.localUpdatedAt || new Date().toISOString() },
      ];
  const saveRes = await saveOfflineQueueAsync(next);
  return {
    queue: next.filter((q) => q.userId === item.userId),
    persisted: saveRes.ok,
    error: saveRes.error,
  };
}

export function getOfflineQueue(userId?: string): OfflineQueuedSale[] {
  if (isDemoContext(userId)) {
    const demoLs = readLocalStorageQueue(DEMO_OFFLINE_QUEUE_KEY);
    const source =
      isIndexedDbAvailable() && hydratedDemoQueueCache !== null
        ? hydratedDemoQueueCache
        : demoLs.length > 0
        ? demoLs
        : hydratedDemoQueueCache ?? [];
    return userId ? source.filter((item) => item.userId === userId) : source;
  }
  const lsQueue = readLocalStorageQueue(OFFLINE_QUEUE_KEY);
  const source =
    isIndexedDbAvailable() && hydratedOfflineQueueCache !== null
      ? hydratedOfflineQueueCache
      : lsQueue.length > 0
      ? lsQueue
      : hydratedOfflineQueueCache ?? [];
  return userId ? source.filter((item) => item.userId === userId) : source;
}

function saveOfflineQueue(queue: OfflineQueuedSale[], userId?: string): void {
  const cleanQueue = dedupeOfflineQueue(queue);
  const targetDemo =
    isDemoContext(userId) ||
    (cleanQueue.length > 0 && cleanQueue.every((q) => isDemoUserId(q.userId)));
  if (targetDemo) {
    hydratedDemoQueueCache = cleanQueue;
    try {
      globalThis.localStorage?.setItem(DEMO_OFFLINE_QUEUE_KEY, JSON.stringify(cleanQueue));
    } catch {
      // ignore storage quota errors
    }
    void idbSetItemDetailed(DEMO_OFFLINE_QUEUE_KEY, cleanQueue);
    return;
  }
  hydratedOfflineQueueCache = cleanQueue;
  try {
    globalThis.localStorage?.setItem(OFFLINE_QUEUE_KEY, JSON.stringify(cleanQueue));
  } catch {
    // ignore storage quota errors
  }
  void idbSetItemDetailed(OFFLINE_QUEUE_KEY, cleanQueue).then((res) => {
    if (res.ok) void idbSetItem(IDB_QUEUE_MIGRATED_KEY, true);
  });
}

export function enqueueOfflineSale(item: OfflineQueuedSale): OfflineQueuedSale[] {
  if (isDemoContext(item.userId)) {
    return getOfflineQueue(DEMO_USER_ID);
  }
  const current = getOfflineQueue();
  const isDuplicate = current.some(
    (q) =>
      q.id === item.id ||
      (item.order.clientTxRef &&
        q.order.clientTxRef &&
        q.userId === item.userId &&
        q.order.clientTxRef === item.order.clientTxRef)
  );
  const next = isDuplicate
    ? current
    : [...current, { ...item, localUpdatedAt: item.localUpdatedAt || new Date().toISOString() }];
  saveOfflineQueue(next);
  return next.filter((q) => q.userId === item.userId);
}

function getDemoAccount(): StoredLocalAccount {
  return {
    id: 'demo-shopkeeper-1',
    email: 'demo@khaasretail.pk',
    password: 'password123',
    shopName: 'Khaas Retail Lahore',
  };
}

function loadLocalAccounts(): StoredLocalAccount[] {
  try {
    const raw = localStorage.getItem(LOCAL_ACCOUNTS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed as StoredLocalAccount[];
      }
    }
  } catch {
    // ignore corrupted storage
  }
  const seeded = [getDemoAccount()];
  try {
    localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(seeded));
  } catch {
    // ignore
  }
  return seeded;
}

function saveLocalAccounts(accounts: StoredLocalAccount[]): void {
  try {
    localStorage.setItem(LOCAL_ACCOUNTS_KEY, JSON.stringify(accounts));
  } catch {
    // ignore
  }
}

function buildStarterProducts(userId: string): Product[] {
  const prefix = userId.slice(0, 8);
  return INITIAL_PRODUCTS.map((p) => ({
    ...p,
    id: `${prefix}-${p.id}`,
  }));
}

export function buildStarterWorkspace(
  userId: string,
  includeDemoOrders: boolean,
  shopName?: string
): ShopkeeperWorkspaceData {
  const products = buildStarterProducts(userId);
  const defaultSettings = createDefaultStoreSettings(shopName || 'Khaas Retail');

  if (!includeDemoOrders) {
    return {
      products,
      orders: [],
      udhaarCustomers: [],
      udhaarEntries: [],
      vendors: [],
      purchases: [],
      inventoryAdjustments: [],
      customers: [],
      employees: [],
      expenses: [],
      storeSettings: defaultSettings,
    };
  }
  const prefix = userId.slice(0, 8);
  return {
    products,
    orders: createInitialOrders().map((o) => ({
      ...o,
      id: `${prefix}-${o.id}`,
      customerId: o.customerId
        ? deterministicDemoUuid(userId, o.customerId)
        : undefined,
      udhaarCustomerId: o.udhaarCustomerId
        ? `${prefix}-${o.udhaarCustomerId}`
        : undefined,
      items: o.items.map((item) => ({
        ...item,
        productId: `${prefix}-${item.productId}`,
      })),
    })),
    udhaarCustomers: createInitialUdhaarCustomers().map((c) => ({
      ...c,
      id: `${prefix}-${c.id}`,
    })),
    udhaarEntries: createInitialUdhaarEntries().map((e) => ({
      ...e,
      id: `${prefix}-${e.id}`,
      customerId: `${prefix}-${e.customerId}`,
    })),
    vendors: createInitialVendors().map((v) => ({
      ...v,
      id: deterministicDemoUuid(userId, v.id),
    })),
    purchases: createInitialPurchases().map((p) => {
      const mappedPurchaseId = deterministicDemoUuid(userId, p.id);
      return {
        ...p,
        id: mappedPurchaseId,
        vendorId: deterministicDemoUuid(userId, p.vendorId),
        items: p.items.map((pi) => ({
          ...pi,
          id: deterministicDemoUuid(userId, pi.id),
          purchaseId: mappedPurchaseId,
          productId: `${prefix}-${pi.productId}`,
        })),
      };
    }),
    inventoryAdjustments: createInitialInventoryAdjustments().map((a) => ({
      ...a,
      id: deterministicDemoUuid(userId, a.id),
      productId: `${prefix}-${a.productId}`,
    })),
    customers: createInitialCustomers().map((c) => ({
      ...c,
      id: deterministicDemoUuid(userId, c.id),
    })),
    employees: createInitialEmployees().map((emp) => ({
      ...emp,
      id: `${prefix}-${emp.id}`,
    })),
    expenses: createInitialExpenses().map((exp) => ({
      ...exp,
      id: deterministicDemoUuid(userId, exp.id),
    })),
    storeSettings: defaultSettings,
  };
}

function normalizeEmployeeRecord(raw: unknown, userId?: string): Employee {
  const r = (raw ?? {}) as Record<string, unknown>;
  const legacyPin = typeof r.pinCode === 'string' ? r.pinCode.trim() : '';
  let pinHash = typeof r.pinHash === 'string' ? r.pinHash : '';
  const allowDemo = userId === 'demo-shopkeeper-1';
  if (!pinHash && legacyPin && legacyPin in DEMO_PIN_HASHES && allowDemo) {
    pinHash = DEMO_PIN_HASHES[legacyPin as keyof typeof DEMO_PIN_HASHES];
  }
  const pinState =
    typeof r.pinState === 'string'
      ? (r.pinState as Employee['pinState'])
      : classifyEmployeePin({ pinHash, pinCode: legacyPin });
  const isDemoFixturePin =
    Boolean(r.isDemoFixturePin) ||
    pinState === 'demo_fixture' ||
    isDemoFixturePinHash(pinHash);
  const hasPin =
    !allowDemo && isDemoFixturePin
      ? false
      : Boolean(
          r.hasPin ||
            pinHash ||
            (legacyPin && legacyPin !== REDACTED_PIN_SENTINEL && isValidPinFormat(legacyPin))
        );
  return {
    id: String(r.id ?? ''),
    name: String(r.name ?? ''),
    phone: String(r.phone ?? ''),
    role: (r.role as Employee['role']) || 'cashier',
    pinHash,
    hasPin,
    isDemoFixturePin,
    pinState,
    isActive: r.isActive !== false,
    branchId: typeof r.branchId === 'string' && r.branchId ? r.branchId : undefined,
    shiftAssignment:
      typeof r.shiftAssignment === 'string' && r.shiftAssignment
        ? r.shiftAssignment
        : undefined,
    customPermissions: Array.isArray(r.customPermissions)
      ? r.customPermissions.filter((p): p is string => typeof p === 'string')
      : undefined,
    createdAt: String(r.createdAt ?? new Date().toISOString()),
  };
}

async function migrateLegacyLocalPins(userId: string): Promise<void> {
  const migrateEmployeesPayload = async (
    parsed: Omit<Partial<ShopkeeperWorkspaceData>, 'employees'> & {
      employees?: Array<Record<string, unknown>>;
    }
  ) => {
    if (!Array.isArray(parsed.employees)) return { changed: false, payload: parsed };
    const isDemo = userId === 'demo-shopkeeper-1';
    let changed = false;
    const migrated = await Promise.all(
      parsed.employees.map(async (emp) => {
        const legacyPin = typeof emp.pinCode === 'string' ? emp.pinCode.trim() : '';
        let pinHash = typeof emp.pinHash === 'string' ? emp.pinHash : '';
        if (!pinHash && isValidPinFormat(legacyPin)) {
          pinHash =
            isDemo && legacyPin in DEMO_PIN_HASHES
              ? DEMO_PIN_HASHES[legacyPin as keyof typeof DEMO_PIN_HASHES]
              : await hashPinAsync(legacyPin);
          changed = true;
        }
        if ('pinCode' in emp || 'pin_code' in emp) {
          changed = true;
        }
        const isDemoFixture = !isDemo && isDemoFixturePinHash(pinHash);
        if (isDemoFixture && emp.hasPin !== false) {
          changed = true;
        }
        return {
          ...stripPlaintextPin(emp),
          pinHash: isDemoFixture ? '' : pinHash,
          hasPin: isDemoFixture ? false : Boolean(emp.hasPin || pinHash),
          isDemoFixturePin: isDemoFixture || undefined,
        };
      })
    );
    return {
      changed,
      payload: { ...parsed, employees: migrated },
    };
  };

  try {
    const raw = globalThis.localStorage?.getItem(userDataKey(userId));
    if (raw) {
      const parsed = JSON.parse(raw) as Omit<
        Partial<ShopkeeperWorkspaceData>,
        'employees'
      > & {
        employees?: Array<Record<string, unknown>>;
      };
      const res = await migrateEmployeesPayload(parsed);
      if (res.changed) {
        try {
          globalThis.localStorage?.setItem(
            userDataKey(userId),
            JSON.stringify(res.payload)
          );
        } catch {
          // ignore
        }
      }
    }
  } catch {
    // ignore migration errors on corrupted localStorage
  }

  try {
    const idbRaw = await idbGetItem<
      Omit<Partial<ShopkeeperWorkspaceData>, 'employees'> & {
        employees?: Array<Record<string, unknown>>;
      }
    >(userDataKey(userId));
    if (idbRaw) {
      const res = await migrateEmployeesPayload(idbRaw);
      if (res.changed) {
        await idbSetItem(userDataKey(userId), res.payload);
      }
    }
  } catch {
    // ignore migration errors on corrupted IndexedDB
  }
}

function normalizeParsedWorkspace(
  parsed: Partial<ShopkeeperWorkspaceData>,
  userId: string,
  shopName?: string
): ShopkeeperWorkspaceData {
  const isDemo = userId === 'demo-shopkeeper-1';
  const fallbackEmployees: Employee[] = isDemo
    ? createInitialEmployees().map((emp) => ({
        ...emp,
        id: `${userId.slice(0, 8)}-${emp.id}`,
      }))
    : [];
  const fallbackCustomers = isDemo
    ? createInitialCustomers().map((c) => ({
        ...c,
        id: deterministicDemoUuid(userId, c.id),
      }))
    : [];
  const fallbackExpenses = isDemo
    ? createInitialExpenses().map((exp) => ({
        ...exp,
        id: deterministicDemoUuid(userId, exp.id),
      }))
    : [];
  const normalizedProducts = (parsed.products ?? []).map((p) => ({
    ...p,
    sellingUnit: normalizeSellingUnit(p.sellingUnit),
    stock: roundQuantity(Number(p.stock ?? 0)),
  }));
  const normalizedEmployees = Array.isArray(parsed.employees)
    ? parsed.employees.length > 0
      ? parsed.employees.map((emp) => normalizeEmployeeRecord(emp, userId))
      : fallbackEmployees
    : fallbackEmployees;
  return {
    products: normalizedProducts,
    orders: parsed.orders ?? [],
    udhaarCustomers: parsed.udhaarCustomers ?? [],
    udhaarEntries: parsed.udhaarEntries ?? [],
    vendors: parsed.vendors ?? [],
    purchases: parsed.purchases ?? [],
    inventoryAdjustments: parsed.inventoryAdjustments ?? [],
    customers: parsed.customers ?? fallbackCustomers,
    employees: normalizedEmployees,
    expenses: parsed.expenses ?? fallbackExpenses,
    storeSettings:
      parsed.storeSettings ?? createDefaultStoreSettings(shopName || 'Khaas Retail'),
    localUpdatedAt:
      typeof parsed.localUpdatedAt === 'string' ? parsed.localUpdatedAt : undefined,
  };
}

function readWorkspaceFromLocalStorage(
  userId: string,
  shopName?: string
): ShopkeeperWorkspaceData | null {
  try {
    const raw = globalThis.localStorage?.getItem(userDataKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ShopkeeperWorkspaceData>;
    if (!parsed || typeof parsed !== 'object') return null;
    return normalizeParsedWorkspace(parsed, userId, shopName);
  } catch {
    return null;
  }
}

function sanitizeWorkspaceSnapshot(
  data: ShopkeeperWorkspaceData
): ShopkeeperWorkspaceData {
  const sanitizedEmployees: Employee[] = (data.employees ?? []).map((emp) => ({
    ...(stripPlaintextPin(emp as unknown as Record<string, unknown>) as unknown as Employee),
    pinHash: emp.pinHash ?? '',
    hasPin: Boolean(emp.hasPin || emp.pinHash),
  }));
  return {
    ...data,
    employees: sanitizedEmployees,
    localUpdatedAt: data.localUpdatedAt || new Date().toISOString(),
  };
}

export async function saveLocalWorkspaceAsync(
  userId: string,
  data: ShopkeeperWorkspaceData
): Promise<{
  ok: boolean;
  backend: 'indexeddb' | 'localstorage_fallback' | 'none';
  error?: string;
}> {
  const snapshot = sanitizeWorkspaceSnapshot({
    ...data,
    localUpdatedAt: new Date().toISOString(),
  });
  hydratedWorkspacesCache.set(userId, snapshot);

  let lsOk = false;
  try {
    if (globalThis.localStorage) {
      globalThis.localStorage.setItem(userDataKey(userId), JSON.stringify(snapshot));
      globalThis.localStorage.setItem(
        offlineProductsCacheKey(userId),
        JSON.stringify(snapshot.products)
      );
      lsOk = true;
    }
  } catch {
    // ignore localStorage quota errors; IndexedDB retains full snapshot
  }

  const idbRes = await idbSetItemDetailed(userDataKey(userId), snapshot);
  if (idbRes.ok) {
    return idbRes;
  }
  if (lsOk) {
    return { ok: true, backend: 'localstorage_fallback', error: idbRes.error };
  }
  return {
    ok: false,
    backend: 'none',
    error: idbRes.error || 'Unable to persist workspace locally.',
  };
}

export async function loadLocalWorkspaceAsync(
  userId: string,
  shopName?: string
): Promise<ShopkeeperWorkspaceData> {
  const idbRes = await idbGetItemDetailed<Partial<ShopkeeperWorkspaceData>>(
    userDataKey(userId)
  );
  const idbNorm =
    idbRes.value && typeof idbRes.value === 'object'
      ? normalizeParsedWorkspace(idbRes.value, userId, shopName)
      : null;
  const lsNorm = readWorkspaceFromLocalStorage(userId, shopName);

  let chosen: ShopkeeperWorkspaceData | null = null;
  if (idbNorm && lsNorm) {
    const idbTs = idbNorm.localUpdatedAt ? Date.parse(idbNorm.localUpdatedAt) : 0;
    const lsTs = lsNorm.localUpdatedAt ? Date.parse(lsNorm.localUpdatedAt) : 0;
    if (idbTs > 0 && lsTs > 0) {
      chosen = idbTs >= lsTs ? idbNorm : lsNorm;
    } else if (idbTs > 0) {
      chosen = idbNorm;
    } else if (lsTs > 0) {
      chosen = lsNorm;
    } else {
      // Pre-Phase-0 compatibility: preserve whichever has at least as many orders/records
      const idbWeight = idbNorm.orders.length * 10 + idbNorm.products.length;
      const lsWeight = lsNorm.orders.length * 10 + lsNorm.products.length;
      chosen = lsWeight > idbWeight ? lsNorm : idbNorm;
    }
  } else {
    chosen = idbNorm ?? lsNorm;
  }

  if (chosen) {
    hydratedWorkspacesCache.set(userId, chosen);
    // Migrate localStorage-only or newer data cleanly into IndexedDB without duplicating records
    if (!idbNorm || chosen === lsNorm) {
      await idbSetItemDetailed(userDataKey(userId), sanitizeWorkspaceSnapshot(chosen));
    }
    return chosen;
  }

  const isDemo = userId === 'demo-shopkeeper-1';
  const starter = buildStarterWorkspace(userId, isDemo, shopName);
  await saveLocalWorkspaceAsync(userId, starter);
  return starter;
}

function loadLocalWorkspace(userId: string, shopName?: string): ShopkeeperWorkspaceData {
  const fromLs = readWorkspaceFromLocalStorage(userId, shopName);
  if (fromLs) {
    hydratedWorkspacesCache.set(userId, fromLs);
    return fromLs;
  }
  const fromMemory = hydratedWorkspacesCache.get(userId);
  if (fromMemory) {
    return fromMemory;
  }
  const isDemo = userId === 'demo-shopkeeper-1';
  const starter = buildStarterWorkspace(userId, isDemo, shopName);
  saveLocalWorkspace(userId, starter);
  return starter;
}

function saveLocalWorkspace(userId: string, data: ShopkeeperWorkspaceData): void {
  const snapshot = sanitizeWorkspaceSnapshot({
    ...data,
    localUpdatedAt: new Date().toISOString(),
  });
  hydratedWorkspacesCache.set(userId, snapshot);
  try {
    globalThis.localStorage?.setItem(userDataKey(userId), JSON.stringify(snapshot));
    globalThis.localStorage?.setItem(
      offlineProductsCacheKey(userId),
      JSON.stringify(snapshot.products)
    );
  } catch {
    // ignore
  }
  void idbSetItemDetailed(userDataKey(userId), snapshot);
}

// ---------- Auth API ----------

function readOfflineAuthContextSync(): CachedOfflineAuthContext | null {
  try {
    const raw = globalThis.localStorage?.getItem(OFFLINE_AUTH_CONTEXT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedOfflineAuthContext>;
    if (!parsed?.user?.id || typeof parsed.offlineGraceUntilMs !== 'number') {
      return null;
    }
    return parsed as CachedOfflineAuthContext;
  } catch {
    return null;
  }
}

export async function loadOfflineAuthContext(): Promise<CachedOfflineAuthContext | null> {
  const idbVal = await idbGetItem<CachedOfflineAuthContext>(OFFLINE_AUTH_CONTEXT_KEY);
  if (idbVal?.user?.id && typeof idbVal.offlineGraceUntilMs === 'number') {
    return idbVal;
  }
  const lsVal = readOfflineAuthContextSync();
  if (lsVal) {
    await idbSetItemDetailed(OFFLINE_AUTH_CONTEXT_KEY, lsVal);
    return lsVal;
  }
  return null;
}

export async function saveOfflineAuthContext(
  user: ShopkeeperUser,
  session?: SupabaseAuthSessionLike | null,
  nowMs = Date.now()
): Promise<void> {
  const context: CachedOfflineAuthContext = {
    user: {
      id: user.id,
      email: user.email,
      shopName: user.shopName,
    },
    authenticatedOnlineAt: new Date(nowMs).toISOString(),
    offlineGraceUntilMs: nowMs + OFFLINE_AUTH_GRACE_MS,
    lastSessionExpiresAtMs:
      typeof session?.expires_at === 'number' ? session.expires_at * 1000 : null,
    hasRefreshToken: Boolean(session?.refresh_token),
  };
  try {
    globalThis.localStorage?.setItem(OFFLINE_AUTH_CONTEXT_KEY, JSON.stringify(context));
  } catch {
    // ignore localStorage errors; IndexedDB stores context
  }
  await idbSetItemDetailed(OFFLINE_AUTH_CONTEXT_KEY, context);
}

export async function clearOfflineAuthContext(): Promise<void> {
  try {
    globalThis.localStorage?.removeItem(OFFLINE_AUTH_CONTEXT_KEY);
  } catch {
    // ignore
  }
  await idbRemoveItem(OFFLINE_AUTH_CONTEXT_KEY);
}

export async function resolveActiveShopkeeper(
  overrides?: AuthRuntimeOverrides
): Promise<ShopkeeperUser | null> {
  const useSupabase =
    overrides?.isSupabaseConfigured !== undefined
      ? overrides.isSupabaseConfigured
      : isSupabaseConfigured;
  const authClient =
    overrides?.supabaseAuth !== undefined
      ? overrides.supabaseAuth
      : supabase?.auth ?? null;
  const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
  const offlineNow = overrides?.isOffline
    ? overrides.isOffline()
    : typeof navigator !== 'undefined' && navigator.onLine === false;

  if (useSupabase && authClient) {
    const cachedCtx = await loadOfflineAuthContext();

    let sessionData: { session: SupabaseAuthSessionLike | null } = { session: null };
    let sessionErr: unknown = null;
    try {
      const res = await authClient.getSession();
      sessionData = res.data ?? { session: null };
      sessionErr = res.error ?? null;
    } catch (err) {
      sessionErr = err;
    }

    const session = sessionData.session;

    // Genuine invalid/revoked refresh session error -> clear local auth state immediately
    if (sessionErr && !isAuthNetworkError(sessionErr)) {
      await clearOfflineAuthContext();
      await authClient.signOut({ scope: 'local' }).catch(() => undefined);
      return null;
    }

    // Offline startup path: never auto-sign-out due to absence of internet
    if (offlineNow) {
      if (session?.user) {
        const sessionUser: ShopkeeperUser = {
          id: session.user.id,
          email: session.user.email ?? cachedCtx?.user.email ?? '',
          shopName:
            (session.user.user_metadata?.shop_name as string) ||
            cachedCtx?.user.shopName ||
            'Khaas Retail',
        };
        if (cachedCtx && cachedCtx.user.id === session.user.id) {
          return now <= cachedCtx.offlineGraceUntilMs ? sessionUser : null;
        }
        // Pre-Phase-0 session without cached grace context: allow only while JWT is unexpired
        const jwtExpMs =
          typeof session.expires_at === 'number' ? session.expires_at * 1000 : 0;
        if (jwtExpMs === 0 || jwtExpMs > now) {
          return sessionUser;
        }
        return null;
      }

      // If 1h JWT expired overnight offline, GoTrueClient.getSession() may return null + retryable fetch error
      if (
        cachedCtx &&
        cachedCtx.hasRefreshToken &&
        now <= cachedCtx.offlineGraceUntilMs
      ) {
        return cachedCtx.user;
      }
      return null;
    }

    // Online startup path
    if (!session?.user) {
      // If getSession() failed with a transient network error while a bounded cached context exists, honor grace period
      if (
        sessionErr &&
        isAuthNetworkError(sessionErr) &&
        cachedCtx &&
        cachedCtx.hasRefreshToken &&
        now <= cachedCtx.offlineGraceUntilMs
      ) {
        return cachedCtx.user;
      }
      if (!sessionErr && cachedCtx) {
        await clearOfflineAuthContext();
      }
      return null;
    }

    // Verify cached JWT against Supabase Auth when online
    let userData: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
    } = { user: null };
    let userErr: unknown = null;
    try {
      const res = await authClient.getUser();
      userData = res.data ?? { user: null };
      userErr = res.error ?? null;
    } catch (err) {
      userErr = err;
    }

    if (userErr || !userData.user) {
      if (isAuthNetworkError(userErr)) {
        // Network timeout / unreachable Supabase during startup must NOT log out an authenticated user
        const sessionUser: ShopkeeperUser = {
          id: session.user.id,
          email: session.user.email ?? cachedCtx?.user.email ?? '',
          shopName:
            (session.user.user_metadata?.shop_name as string) ||
            cachedCtx?.user.shopName ||
            'Khaas Retail',
        };
        if (cachedCtx && cachedCtx.user.id === session.user.id) {
          return now <= cachedCtx.offlineGraceUntilMs ? sessionUser : null;
        }
        const jwtExpMs =
          typeof session.expires_at === 'number' ? session.expires_at * 1000 : 0;
        if (jwtExpMs === 0 || jwtExpMs > now) {
          return sessionUser;
        }
        return null;
      }

      // Genuine invalid/revoked session (401/403/invalid_jwt/user_not_found) -> revoke local access
      await clearOfflineAuthContext();
      await authClient.signOut({ scope: 'local' }).catch(() => undefined);
      return null;
    }

    const u = userData.user;
    const verifiedUser: ShopkeeperUser = {
      id: u.id,
      email: u.email ?? '',
      shopName: (u.user_metadata?.shop_name as string) || 'Khaas Retail',
    };
    await saveOfflineAuthContext(verifiedUser, session, now);
    return verifiedUser;
  }

  // Local-only mode (when Supabase is not configured)
  const fromIdb = await idbGetItem<ShopkeeperUser>(LOCAL_SESSION_KEY);
  if (fromIdb?.id) {
    return fromIdb;
  }
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ShopkeeperUser;
    if (parsed?.id) {
      await idbSetItemDetailed(LOCAL_SESSION_KEY, parsed);
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export async function getActiveShopkeeper(): Promise<ShopkeeperUser | null> {
  return resolveActiveShopkeeper();
}

export function formatAuthRequestError(err: unknown, fallback: string): string {
  const obj =
    err && typeof err === 'object'
      ? (err as { name?: unknown; message?: unknown; status?: unknown })
      : null;
  const name = typeof obj?.name === 'string' ? obj.name : '';
  const rawMessage =
    typeof err === 'string'
      ? err.trim()
      : typeof obj?.message === 'string'
        ? obj.message.trim()
        : '';
  const lower = rawMessage.toLowerCase();
  const status =
    typeof obj?.status === 'number' && Number.isFinite(obj.status)
      ? obj.status
      : undefined;

  if (
    name === 'AbortError' ||
    status === 408 ||
    lower.includes('timed out') ||
    lower.includes('timeout') ||
    lower.includes('aborted')
  ) {
    return 'Authentication request timed out. Please try again.';
  }

  if (status !== undefined && status >= 500 && status <= 599) {
    return `Authentication server error (HTTP ${status}). Please try again shortly.`;
  }

  if (
    lower.includes('502 bad gateway') ||
    lower.includes('503 service unavailable') ||
    lower.includes('504 gateway timeout') ||
    lower.includes('internal server error')
  ) {
    return 'Authentication server error. Please try again shortly.';
  }

  if (
    name === 'AuthRetryableFetchError' ||
    status === 0 ||
    isNetworkLossError(rawMessage)
  ) {
    return 'Cannot reach the authentication server. Your internet may be working, but the authentication service is unreachable or misconfigured (for example, a paused project, DNS failure, or blocked request). Please try again later or contact support.';
  }

  if (status === 429) {
    return rawMessage || 'Too many attempts. Please wait a moment and try again.';
  }

  return rawMessage || fallback;
}

export async function signInShopkeeperWithRuntime(
  email: string,
  password: string,
  overrides?: AuthRuntimeOverrides
): Promise<ShopkeeperUser> {
  const normalizedEmail = email.trim().toLowerCase();
  const useSupabase =
    overrides?.isSupabaseConfigured !== undefined
      ? overrides.isSupabaseConfigured
      : isSupabaseConfigured;
  const authClient =
    overrides?.supabaseAuth !== undefined
      ? overrides.supabaseAuth
      : supabase?.auth ?? null;
  const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
  const offlineNow = overrides?.isOffline
    ? overrides.isOffline()
    : typeof navigator !== 'undefined' && navigator.onLine === false;

  if (useSupabase && authClient) {
    if (offlineNow) {
      throw new Error(
        'Internet connection is required for sign-in. Offline mode only works for an already signed-in store.'
      );
    }

    // Prefer hardened server /api/auth/login for rate limiting, lockout & non-enumeration
    // when running against the live app (skip when unit tests inject a mock supabaseAuth client).
    if (!overrides?.supabaseAuth && typeof fetch === 'function') {
      const allowDesktopDirectFallback =
        isLoopbackDesktopOrigin() && !getConfiguredApiOrigin();
      let authoritativeError: Error | null = null;
      let shouldFallbackToDirectAuth = false;

      try {
        const loginResp = await fetch(resolveApiUrl('/api/auth/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-requested-with': 'smartbitz-pos' },
          body: JSON.stringify({ email: normalizedEmail, password }),
        });

        if (loginResp.ok) {
          const payload = (await loginResp.json().catch(() => ({}))) as {
            ok?: boolean;
            user?: { id: string; email?: string; shopName?: string };
            session?: SupabaseAuthSessionLike | null;
          };
          if (payload.ok && payload.user && payload.session?.access_token) {
            if (typeof (authClient as { setSession?: unknown }).setSession === 'function') {
              try {
                await (
                  authClient as unknown as {
                    setSession: (s: { access_token: string; refresh_token: string }) => Promise<unknown>;
                  }
                ).setSession({
                  access_token: payload.session.access_token,
                  refresh_token: payload.session.refresh_token || '',
                });
              } catch {
                // ignore setSession sync failure and proceed with verified session context
              }
            }
            const signedUser: ShopkeeperUser = {
              id: payload.user.id,
              email: payload.user.email ?? normalizedEmail,
              shopName: payload.user.shopName || 'Khaas Retail',
            };
            await saveOfflineAuthContext(signedUser, payload.session, now);
            return signedUser;
          }
          authoritativeError = new Error('Authentication server returned an invalid sign-in response.');
        } else if (loginResp.status === 404 && allowDesktopDirectFallback) {
          shouldFallbackToDirectAuth = true;
        } else {
          // Treat 400, 401, 403, 429, 500, 502, 503 (and web 404) as authoritative so
          // server lockouts, CSRF checks, and rate limits can never be bypassed.
          const errPayload = (await loginResp.json().catch(() => ({}))) as { error?: string };
          const fallbackMsg =
            loginResp.status === 429
              ? 'Too many failed sign-in attempts. Please wait and try again.'
              : loginResp.status === 403
              ? 'Sign-in request was blocked by security policy.'
              : loginResp.status >= 500 || loginResp.status === 404
              ? 'Authentication service is temporarily unavailable. Please try again shortly.'
              : 'Invalid email or password.';
          authoritativeError = new Error(errPayload.error || fallbackMsg);
        }
      } catch (err) {
        if (err instanceof Error && allowDesktopDirectFallback) {
          shouldFallbackToDirectAuth = true;
        } else {
          authoritativeError = new Error(
            'Unable to reach authentication server. Check your connection and try again.'
          );
        }
      }

      if (authoritativeError) {
        throw authoritativeError;
      }
      if (!shouldFallbackToDirectAuth) {
        throw new Error('Authentication service is temporarily unavailable. Please try again shortly.');
      }
    }

    let data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
      session: SupabaseAuthSessionLike | null;
    };
    let error: { message?: string; status?: number; name?: string } | null = null;
    try {
      const res = await authClient.signInWithPassword({
        email: normalizedEmail,
        password,
      });
      data = res.data;
      error = res.error;
    } catch (err) {
      throw new Error(formatAuthRequestError(err, 'Invalid email or password.'));
    }
    if (error) {
      throw new Error(formatAuthRequestError(error, 'Invalid email or password.'));
    }
    if (!data?.user) {
      throw new Error('Invalid email or password.');
    }
    const signedUser: ShopkeeperUser = {
      id: data.user.id,
      email: data.user.email ?? normalizedEmail,
      shopName: (data.user.user_metadata?.shop_name as string) || 'Khaas Retail',
    };
    await saveOfflineAuthContext(signedUser, data.session, now);
    return signedUser;
  }

  const accounts = loadLocalAccounts();
  const found = accounts.find(
    (a) => a.email.toLowerCase() === normalizedEmail && a.password === password
  );
  if (!found) {
    throw new Error('Invalid email or password.');
  }
  const sessionUser: ShopkeeperUser = {
    id: found.id,
    email: found.email,
    shopName: found.shopName,
  };
  try {
    globalThis.localStorage?.setItem(LOCAL_SESSION_KEY, JSON.stringify(sessionUser));
  } catch {
    // ignore
  }
  await idbSetItemDetailed(LOCAL_SESSION_KEY, sessionUser);
  return sessionUser;
}

export async function signInShopkeeper(
  email: string,
  password: string
): Promise<ShopkeeperUser> {
  return signInShopkeeperWithRuntime(email, password);
}

export async function signUpShopkeeperWithRuntime(
  email: string,
  password: string,
  shopName: string,
  overrides?: AuthRuntimeOverrides
): Promise<ShopkeeperUser> {
  const normalizedEmail = email.trim().toLowerCase();
  const cleanShop = shopName.trim() || 'My POS Store';
  const useSupabase =
    overrides?.isSupabaseConfigured !== undefined
      ? overrides.isSupabaseConfigured
      : isSupabaseConfigured;
  const authClient =
    overrides?.supabaseAuth !== undefined
      ? overrides.supabaseAuth
      : supabase?.auth ?? null;
  const now = overrides?.nowMs ? overrides.nowMs() : Date.now();
  const offlineNow = overrides?.isOffline
    ? overrides.isOffline()
    : typeof navigator !== 'undefined' && navigator.onLine === false;

  if (useSupabase && authClient) {
    if (offlineNow) {
      throw new Error(
        'Internet connection is required to create a new store account.'
      );
    }
    let data: {
      user: {
        id: string;
        email?: string | null;
        user_metadata?: Record<string, unknown>;
      } | null;
      session: SupabaseAuthSessionLike | null;
    };
    let error: { message?: string; status?: number; name?: string } | null = null;
    try {
      const res = await authClient.signUp({
        email: normalizedEmail,
        password,
        options: {
          data: { shop_name: cleanShop },
        },
      });
      data = res.data;
      error = res.error;
    } catch (err) {
      throw new Error(formatAuthRequestError(err, 'Account creation failed.'));
    }
    if (error) {
      throw new Error(formatAuthRequestError(error, 'Account creation failed.'));
    }
    if (!data.user) {
      throw new Error('Account creation failed. Please try again.');
    }
    if (!data.session) {
      throw new Error(
        'Check your email to confirm your account before signing in.'
      );
    }
    const signedUser: ShopkeeperUser = {
      id: data.user.id,
      email: data.user.email ?? normalizedEmail,
      shopName: cleanShop,
    };
    await saveOfflineAuthContext(signedUser, data.session, now);
    return signedUser;
  }

  const accounts = loadLocalAccounts();
  if (accounts.some((a) => a.email.toLowerCase() === normalizedEmail)) {
    throw new Error('An account with this email already exists.');
  }
  const newAccount: StoredLocalAccount = {
    id: `shop-${Date.now()}`,
    email: normalizedEmail,
    password,
    shopName: cleanShop,
  };
  saveLocalAccounts([...accounts, newAccount]);

  const sessionUser: ShopkeeperUser = {
    id: newAccount.id,
    email: newAccount.email,
    shopName: newAccount.shopName,
  };
  try {
    globalThis.localStorage?.setItem(LOCAL_SESSION_KEY, JSON.stringify(sessionUser));
  } catch {
    // ignore
  }
  await idbSetItemDetailed(LOCAL_SESSION_KEY, sessionUser);

  // Initialize starter catalog for the new private shopkeeper account
  await saveLocalWorkspaceAsync(
    newAccount.id,
    buildStarterWorkspace(newAccount.id, false, cleanShop)
  );
  return sessionUser;
}

export async function signUpShopkeeper(
  email: string,
  password: string,
  shopName: string
): Promise<ShopkeeperUser> {
  return signUpShopkeeperWithRuntime(email, password, shopName);
}

export async function signOutShopkeeperWithRuntime(
  overrides?: AuthRuntimeOverrides
): Promise<void> {
  const useSupabase =
    overrides?.isSupabaseConfigured !== undefined
      ? overrides.isSupabaseConfigured
      : isSupabaseConfigured;
  const authClient =
    overrides?.supabaseAuth !== undefined
      ? overrides.supabaseAuth
      : supabase?.auth ?? null;

  await clearOfflineAuthContext();

  if (useSupabase && authClient) {
    try {
      await authClient.signOut();
    } catch {
      // ignore network failure during global signOut
    }
    // Always guarantee local session tokens are cleared even when offline
    try {
      await authClient.signOut({ scope: 'local' });
    } catch {
      // ignore
    }
  }

  try {
    globalThis.localStorage?.removeItem(LOCAL_SESSION_KEY);
  } catch {
    // ignore
  }
  await idbRemoveItem(LOCAL_SESSION_KEY);
}

export async function signOutShopkeeper(): Promise<void> {
  return signOutShopkeeperWithRuntime();
}

export function enterDemoSession(shopName: string = DEMO_SHOP_NAME): ShopkeeperUser {
  const demoUser = buildDemoUser(shopName);
  setDemoModeActive(true);
  setStaffSessionHeaderToken(null);
  persistDemoSession(demoUser);
  return demoUser;
}

export function exitDemoSession(): void {
  clearPersistedDemoSession();
  hydratedWorkspacesCache.delete(DEMO_USER_ID);
  hydratedDemoQueueCache = null;
  setStaffSessionHeaderToken(null);
  setDemoModeActive(false);
}

export async function requestPasswordReset(email: string): Promise<{ ok: boolean; message: string }> {
  if (isDemoModeActive()) {
    return {
      ok: false,
      message: 'Password reset is disabled in Demo Mode.',
    };
  }
  const normalizedEmail = email.trim().toLowerCase();
  const safeGenericMessage =
    'If an account exists for this email, a password reset link has been sent.';
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: true, message: safeGenericMessage };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Internet connection is required to request a password reset.');
  }
  const redirectTo =
    typeof window !== 'undefined' && window.location?.origin ? window.location.origin : undefined;

  try {
    const resp = await fetch(resolveApiUrl('/api/auth/forgot-password'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-requested-with': 'smartbitz-pos' },
      body: JSON.stringify({ email: normalizedEmail, redirectTo }),
    });
    if (resp.status === 429) {
      const errBody = (await resp.json().catch(() => ({}))) as { error?: string };
      throw new Error(errBody.error || 'Too many reset requests. Please wait and try again.');
    }
    if (resp.ok) {
      const body = (await resp.json().catch(() => ({}))) as { message?: string };
      return { ok: true, message: body.message || safeGenericMessage };
    }
  } catch (err) {
    if (err instanceof Error && /Too many/i.test(err.message)) {
      throw err;
    }
  }

  // Fallback directly to Supabase password reset if backend endpoint is unreachable
  if (isSupabaseConfigured && supabase) {
    try {
      await supabase.auth.resetPasswordForEmail(
        normalizedEmail,
        redirectTo ? { redirectTo } : undefined
      );
    } catch {
      // Never disclose whether account exists
    }
  }
  return { ok: true, message: safeGenericMessage };
}

export async function revokeStaffSessionOnServer(tokenOverride?: string | null): Promise<void> {
  if (isDemoModeActive()) return;
  const token = (tokenOverride ?? getStaffSessionHeaderToken() ?? '').trim();
  if (!token || !isSupabaseConfigured || !supabase) return;
  try {
    const { data } = await supabase.auth.getSession();
    const accessToken = data.session?.access_token;
    if (!accessToken) return;
    await fetch(resolveApiUrl('/api/staff/logout'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
        'x-staff-session': token,
        'x-requested-with': 'smartbitz-pos',
      },
    });
  } catch {
    // Non-blocking: local session state is still cleared even when offline
  }
}

// ---------- Data Sync API ----------

function mapProductFromRow(row: Record<string, unknown>): Product {
  const rawSellingType =
    typeof row.selling_type === 'string' && isValidSellingType(row.selling_type)
      ? row.selling_type
      : undefined;
  return {
    id: String(row.id),
    sku: String(row.sku),
    barcode: String(row.barcode),
    qrCode: typeof row.qr_code === 'string' && row.qr_code ? row.qr_code : undefined,
    nameEn: String(row.name_en),
    nameUr: String(row.name_ur),
    category: row.category as Product['category'],
    brand: typeof row.brand === 'string' && row.brand ? row.brand : undefined,
    variant: typeof row.variant === 'string' && row.variant ? row.variant : undefined,
    price: Number(row.price),
    wholesalePrice:
      row.wholesale_price !== undefined && row.wholesale_price !== null
        ? Number(row.wholesale_price)
        : undefined,
    cost: Number(row.cost_price ?? row.cost ?? 0),
    taxRate: Number(row.tax_rate ?? 0),
    sellingUnit: normalizeSellingUnit(row.selling_unit as string | undefined),
    sellingType: rawSellingType,
    piecePrice:
      row.piece_price !== undefined && row.piece_price !== null
        ? Number(row.piece_price)
        : undefined,
    weightPrice:
      row.weight_price !== undefined && row.weight_price !== null
        ? Number(row.weight_price)
        : undefined,
    packageSizeKg:
      row.package_size_kg !== undefined && row.package_size_kg !== null
        ? roundQuantity(Number(row.package_size_kg))
        : undefined,
    packageDescription:
      typeof row.package_description === 'string' && row.package_description
        ? row.package_description
        : undefined,
    stock: roundQuantity(Number(row.stock ?? 0)),
    minStock:
      row.min_stock !== undefined && row.min_stock !== null
        ? Number(row.min_stock)
        : undefined,
    reorderLevel:
      row.reorder_level !== undefined && row.reorder_level !== null
        ? Number(row.reorder_level)
        : undefined,
    batchNumber:
      typeof row.batch_number === 'string' && row.batch_number
        ? row.batch_number
        : undefined,
    expiryDate:
      typeof row.expiry_date === 'string' && row.expiry_date
        ? row.expiry_date.slice(0, 10)
        : undefined,
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    branchStock:
      row.branch_stock && typeof row.branch_stock === 'object'
        ? (row.branch_stock as Record<string, number>)
        : undefined,
    image: String(row.image_url ?? row.image ?? ''),
  };
}

export function mapProductToRow(
  product: Product,
  userId: string,
  schemaTier: 'dual_unit' | 'extended' | 'selling_unit' | 'core' = 'dual_unit'
) {
  const safeFiniteNumber = (value: unknown, fallback = 0): number => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(0, parsed) : fallback;
  };
  const safeNonNullText = (value: unknown, trim = false): string => {
    if (typeof value !== 'string') return '';
    return trim ? value.trim() : value;
  };

  const base = {
    id: product.id,
    user_id: userId,
    sku: safeNonNullText(product.sku, true),
    barcode: safeNonNullText(product.barcode, true),
    name_en: safeNonNullText(product.nameEn),
    name_ur: safeNonNullText(product.nameUr),
    category: product.category,
    price: safeFiniteNumber(product.price, 0),
    cost_price: safeFiniteNumber(product.cost, 0),
    tax_rate: safeFiniteNumber(product.taxRate, 0),
    stock: roundQuantity(safeFiniteNumber(product.stock, 0)),
    image_url: safeNonNullText(product.image),
  };
  if (schemaTier === 'core') return base;
  const withUnit = {
    ...base,
    selling_unit: normalizeSellingUnit(product.sellingUnit),
  };
  if (schemaTier === 'selling_unit') return withUnit;
  const withExtended = {
    ...withUnit,
    qr_code: safeNonNullText(product.qrCode, true),
    brand: safeNonNullText(product.brand, true),
    variant: safeNonNullText(product.variant, true),
    wholesale_price: safeFiniteNumber(product.wholesalePrice, 0),
    min_stock: roundQuantity(safeFiniteNumber(product.minStock, 5)),
    reorder_level: roundQuantity(safeFiniteNumber(product.reorderLevel, 10)),
    batch_number: safeNonNullText(product.batchNumber, true),
    expiry_date:
      typeof product.expiryDate === 'string' && product.expiryDate.trim()
        ? product.expiryDate.trim().slice(0, 10)
        : null,
    branch_id:
      typeof product.branchId === 'string' && product.branchId.trim()
        ? product.branchId.trim()
        : null,
    branch_stock:
      product.branchStock && typeof product.branchStock === 'object'
        ? product.branchStock
        : {},
  };
  if (schemaTier === 'extended') return withExtended;
  return {
    ...withExtended,
    selling_type: product.sellingType ?? null,
    piece_price: product.piecePrice ?? null,
    weight_price: product.weightPrice ?? null,
    package_size_kg: product.packageSizeKg ?? null,
    package_description: product.packageDescription ?? null,
  };
}

async function upsertProductsCompat(
  userId: string,
  products: Product[]
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!supabase || products.length === 0) return { error: null };
  const first = await supabase
    .from('products')
    .upsert(products.map((p) => mapProductToRow(p, userId, 'dual_unit')), { onConflict: 'id' });
  if (!first.error) return { error: null };
  if (isMissingColumnError(first.error.message)) {
    const extRes = await supabase
      .from('products')
      .upsert(products.map((p) => mapProductToRow(p, userId, 'extended')), { onConflict: 'id' });
    if (!extRes.error) return { error: null };
    if (isMissingColumnError(extRes.error.message)) {
      const second = await supabase
        .from('products')
        .upsert(products.map((p) => mapProductToRow(p, userId, 'selling_unit')), { onConflict: 'id' });
      if (!second.error) return { error: null };
      if (isMissingColumnError(second.error.message)) {
        const fallback = await supabase
          .from('products')
          .upsert(products.map((p) => mapProductToRow(p, userId, 'core')), { onConflict: 'id' });
        return { error: fallback.error };
      }
      return { error: second.error };
    }
    return { error: extRes.error };
  }
  return { error: first.error };
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) {
        reject(new Error('Invalid image file.'));
        return;
      }
      const img = new Image();
      img.onload = () => {
        const maxDim = 480;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const scale = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * scale);
          height = Math.round(height * scale);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => resolve(result);
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}

export async function uploadProductImage(
  userId: string,
  file: File
): Promise<string> {
  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const ext = file.name.split('.').pop()?.toLowerCase() || 'jpg';
    const safeName = file.name
      .replace(/\.[^/.]+$/, '')
      .replace(/[^a-zA-Z0-9_-]/g, '_')
      .slice(0, 40);
    const objectPath = `${userId}/${Date.now()}-${safeName || 'product'}.${ext}`;

    const { error: uploadError } = await supabase.storage
      .from('product-images')
      .upload(objectPath, file, {
        cacheControl: '3600',
        upsert: true,
        contentType: file.type || 'image/jpeg',
      });

    if (uploadError) {
      return compressImageToDataUrl(file);
    }

    const { data } = supabase.storage
      .from('product-images')
      .getPublicUrl(objectPath);

    return data.publicUrl;
  }

  return compressImageToDataUrl(file);
}

function mapOrderFromRow(row: Record<string, unknown>): OrderRecord {
  const rawStatus = String(row.return_status ?? 'completed');
  const returnStatus: OrderRecord['returnStatus'] =
    rawStatus === 'refunded' ||
    rawStatus === 'partially_refunded' ||
    rawStatus === 'exchanged' ||
    rawStatus === 'cancelled'
      ? rawStatus
      : 'completed';

  return {
    id: String(row.id),
    receiptNumber: String(row.receipt_number),
    createdAt: String(row.created_at),
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    branchName:
      typeof row.branch_name === 'string' && row.branch_name ? row.branch_name : undefined,
    cashierId:
      typeof row.cashier_id === 'string' && row.cashier_id ? row.cashier_id : undefined,
    cashierName:
      typeof row.cashier_name === 'string' && row.cashier_name ? row.cashier_name : undefined,
    shiftId: typeof row.shift_id === 'string' && row.shift_id ? row.shift_id : undefined,
    customerId: row.customer_id ? String(row.customer_id) : undefined,
    customerName: String(row.customer_name ?? ''),
    customerPhone:
      typeof row.customer_phone === 'string' && row.customer_phone.trim()
        ? row.customer_phone.trim()
        : undefined,
    udhaarCustomerId: row.udhaar_customer_id
      ? String(row.udhaar_customer_id)
      : undefined,
    paymentMethod: row.payment_method as OrderRecord['paymentMethod'],
    paymentSplits: Array.isArray(row.payment_splits)
      ? (row.payment_splits as OrderRecord['paymentSplits'])
      : undefined,
    items: (row.items as OrderRecord['items']) ?? [],
    subtotal: Number(row.subtotal),
    discountPercent: Number(row.discount_percent),
    discountMode:
      row.discount_mode === 'fixed' || row.discount_mode === 'percent'
        ? row.discount_mode
        : undefined,
    discountAmount: Number(row.discount_amount),
    taxRate: Number(row.tax_rate),
    taxAmount: Number(row.tax_amount),
    total: Number(row.total),
    paidAmount:
      row.paid_amount !== undefined && row.paid_amount !== null
        ? Number(row.paid_amount)
        : undefined,
    balanceDue:
      row.balance_due !== undefined && row.balance_due !== null
        ? Number(row.balance_due)
        : undefined,
    amountTendered: Number(row.amount_tendered),
    changeDue: Number(row.change_due),
    transactionId: row.transaction_id ? String(row.transaction_id) : undefined,
    clientTxRef:
      typeof row.client_tx_ref === 'string' && row.client_tx_ref
        ? row.client_tx_ref
        : undefined,
    returnStatus,
    refundedAmount: Number(row.refunded_amount ?? 0),
    returnedAt: row.returned_at ? String(row.returned_at) : undefined,
    returnNote: row.return_note ? String(row.return_note) : undefined,
    cancellationReason:
      typeof row.cancellation_reason === 'string' && row.cancellation_reason
        ? row.cancellation_reason
        : undefined,
    cancelledBy:
      typeof row.cancelled_by === 'string' && row.cancelled_by
        ? row.cancelled_by
        : undefined,
    cancelledAt:
      typeof row.cancelled_at === 'string' && row.cancelled_at
        ? row.cancelled_at
        : undefined,
  };
}

export const ALLOWED_ORDER_PAYMENT_METHODS = [
  'cash',
  'card',
  'mobile',
  'jazzcash',
  'easypaisa',
  'bank_transfer',
  'udhaar',
] as const;

const ALLOWED_ORDER_PAYMENT_METHOD_SET = new Set<string>(
  ALLOWED_ORDER_PAYMENT_METHODS
);

const ALLOWED_ORDER_RETURN_STATUSES = new Set<string>([
  'completed',
  'partially_refunded',
  'refunded',
  'exchanged',
  'cancelled',
]);

function hasFiniteOrderNumber(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (typeof value === 'string' && value.trim() !== '') {
    return Number.isFinite(Number(value));
  }
  return false;
}

function toFiniteOrderNumber(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : fallback;
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }
  return fallback;
}

function toNonNullOrderText(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function toNullableOrderText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveOrderPaymentAmounts(order: Partial<OrderRecord>): {
  paidAmount: number;
  balanceDue: number;
} {
  const positiveTotal = Math.max(
    0,
    roundCurrency(toFiniteOrderNumber(order.total, 0))
  );
  const hasPaid = hasFiniteOrderNumber(order.paidAmount);
  const hasBalance = hasFiniteOrderNumber(order.balanceDue);

  if (hasPaid && hasBalance) {
    return {
      paidAmount: Math.max(
        0,
        roundCurrency(toFiniteOrderNumber(order.paidAmount, 0))
      ),
      balanceDue: Math.max(
        0,
        roundCurrency(toFiniteOrderNumber(order.balanceDue, 0))
      ),
    };
  }

  if (hasPaid) {
    const paidAmount = Math.max(
      0,
      roundCurrency(toFiniteOrderNumber(order.paidAmount, 0))
    );
    return {
      paidAmount,
      balanceDue: Math.max(0, roundCurrency(positiveTotal - paidAmount)),
    };
  }

  if (hasBalance) {
    const balanceDue = Math.max(
      0,
      roundCurrency(toFiniteOrderNumber(order.balanceDue, 0))
    );
    return {
      paidAmount: Math.max(0, roundCurrency(positiveTotal - balanceDue)),
      balanceDue,
    };
  }

  if (Array.isArray(order.paymentSplits) && order.paymentSplits.length > 0) {
    const nonUdhaarSplitPaid = roundCurrency(
      order.paymentSplits
        .filter((sp) => sp && sp.method !== 'udhaar')
        .reduce(
          (sum, sp) => sum + Math.max(0, toFiniteOrderNumber(sp.amount, 0)),
          0
        )
    );
    const paidAmount = Math.min(positiveTotal, Math.max(0, nonUdhaarSplitPaid));
    return {
      paidAmount,
      balanceDue: Math.max(0, roundCurrency(positiveTotal - paidAmount)),
    };
  }

  const method =
    typeof order.paymentMethod === 'string' ? order.paymentMethod.trim() : '';
  const hasTendered = hasFiniteOrderNumber(order.amountTendered);
  const tendered = hasTendered
    ? Math.max(0, roundCurrency(toFiniteOrderNumber(order.amountTendered, 0)))
    : 0;

  if (method === 'udhaar') {
    const paidAmount = Math.min(positiveTotal, tendered);
    return {
      paidAmount,
      balanceDue: Math.max(0, roundCurrency(positiveTotal - paidAmount)),
    };
  }

  if (hasTendered && tendered > 0 && tendered < positiveTotal) {
    return {
      paidAmount: tendered,
      balanceDue: Math.max(0, roundCurrency(positiveTotal - tendered)),
    };
  }

  return {
    paidAmount: positiveTotal,
    balanceDue: 0,
  };
}

export function validateOrderInsertFields(
  order: Partial<OrderRecord> | null | undefined,
  userId: string | null | undefined
): string | null {
  if (!order || typeof order !== 'object') {
    return 'Order record is required before synchronization.';
  }
  if (typeof order.id !== 'string' || order.id.trim().length === 0) {
    return 'Order id is required before Supabase synchronization.';
  }
  if (typeof userId !== 'string' || userId.trim().length === 0) {
    return 'Authenticated tenant user_id is required before Supabase synchronization.';
  }
  if (
    typeof order.receiptNumber !== 'string' ||
    order.receiptNumber.trim().length === 0
  ) {
    return 'Order receipt_number is required before Supabase synchronization.';
  }
  const method =
    typeof order.paymentMethod === 'string' ? order.paymentMethod.trim() : '';
  if (!method || !ALLOWED_ORDER_PAYMENT_METHOD_SET.has(method)) {
    return `Invalid or missing order payment_method "${String(
      order.paymentMethod ?? ''
    )}". Allowed values: ${ALLOWED_ORDER_PAYMENT_METHODS.join(', ')}.`;
  }
  return null;
}

export function mapOrderToRow(
  order: OrderRecord,
  userId: string,
  includeExtended = true
) {
  const validationError = validateOrderInsertFields(order, userId);
  if (validationError) {
    throw new Error(validationError);
  }

  const normalizedCreatedAt =
    typeof order.createdAt === 'string' && order.createdAt.trim().length > 0
      ? order.createdAt.trim()
      : new Date().toISOString();
  const normalizedReturnStatus =
    typeof order.returnStatus === 'string' &&
    ALLOWED_ORDER_RETURN_STATUSES.has(order.returnStatus)
      ? order.returnStatus
      : 'completed';
  const { paidAmount, balanceDue } = resolveOrderPaymentAmounts(order);

  const base = {
    id: order.id.trim(),
    user_id: userId.trim(),
    receipt_number: order.receiptNumber.trim(),
    created_at: normalizedCreatedAt,
    customer_id: toNullableOrderText(order.customerId),
    customer_name: toNonNullOrderText(order.customerName, ''),
    udhaar_customer_id: toNullableOrderText(order.udhaarCustomerId),
    payment_method: order.paymentMethod.trim() as OrderRecord['paymentMethod'],
    items: Array.isArray(order.items) ? order.items : [],
    subtotal: toFiniteOrderNumber(order.subtotal, 0),
    discount_percent: toFiniteOrderNumber(order.discountPercent, 0),
    discount_amount: toFiniteOrderNumber(order.discountAmount, 0),
    tax_rate: toFiniteOrderNumber(order.taxRate, 0),
    tax_amount: toFiniteOrderNumber(order.taxAmount, 0),
    total: toFiniteOrderNumber(order.total, 0),
    amount_tendered: toFiniteOrderNumber(order.amountTendered, 0),
    change_due: toFiniteOrderNumber(order.changeDue, 0),
    transaction_id: toNonNullOrderText(order.transactionId, ''),
    return_status: normalizedReturnStatus,
    refunded_amount: toFiniteOrderNumber(order.refundedAmount, 0),
    returned_at: toNullableOrderText(order.returnedAt),
    return_note: toNonNullOrderText(order.returnNote, ''),
  };
  if (!includeExtended) return base;
  return {
    ...base,
    branch_id: toNullableOrderText(order.branchId),
    branch_name: toNonNullOrderText(order.branchName, ''),
    cashier_id: toNullableOrderText(order.cashierId),
    cashier_name: toNonNullOrderText(order.cashierName, ''),
    shift_id: toNullableOrderText(order.shiftId),
    payment_splits: Array.isArray(order.paymentSplits) ? order.paymentSplits : [],
    discount_mode: order.discountMode === 'fixed' ? 'fixed' : 'percent',
    paid_amount: paidAmount,
    balance_due: balanceDue,
    client_tx_ref: toNullableOrderText(order.clientTxRef),
    cancellation_reason: toNonNullOrderText(order.cancellationReason, ''),
    cancelled_by: toNonNullOrderText(order.cancelledBy, ''),
    cancelled_at: toNullableOrderText(order.cancelledAt),
    customer_phone: toNonNullOrderText(order.customerPhone, ''),
  };
}

function mapUdhaarCustomerFromRow(row: Record<string, unknown>): UdhaarCustomer {
  const schedule = (row.reminder_schedule as ReminderSchedule) || 'none';
  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.customer_phone || row.phone || ''),
    notes: String(row.notes ?? ''),
    creditLimit:
      row.credit_limit !== undefined && row.credit_limit !== null
        ? Number(row.credit_limit)
        : undefined,
    discountPercent:
      row.discount_percent !== undefined && row.discount_percent !== null
        ? Number(row.discount_percent)
        : undefined,
    reminderSchedule: schedule,
    dueDate: row.due_date ? String(row.due_date).slice(0, 10) : undefined,
    whatsappOptIn: row.whatsapp_opt_in !== false,
    createdAt: String(row.created_at),
  };
}

function mapUdhaarCustomerToRow(
  customer: UdhaarCustomer,
  userId: string,
  includeExtended = true
) {
  const base = {
    id: customer.id,
    user_id: userId,
    name: customer.name,
    phone: customer.phone,
    customer_phone: customer.phone,
    notes: customer.notes ?? '',
    reminder_schedule: customer.reminderSchedule ?? 'none',
    due_date: customer.dueDate || null,
    created_at: customer.createdAt,
  };
  if (!includeExtended) return base;
  return {
    ...base,
    credit_limit: customer.creditLimit ?? 0,
    discount_percent: customer.discountPercent ?? 0,
    whatsapp_opt_in: customer.whatsappOptIn !== false,
  };
}

function mapUdhaarEntryFromRow(row: Record<string, unknown>): UdhaarEntry {
  return {
    id: String(row.id),
    customerId: String(row.customer_id),
    type: row.type as UdhaarEntry['type'],
    amount: Number(row.amount),
    note: String(row.note ?? ''),
    receiptNumber: row.receipt_number ? String(row.receipt_number) : undefined,
    createdAt: String(row.created_at),
  };
}

function mapVendorFromRow(row: Record<string, unknown>): Vendor {
  return {
    id: String(row.id),
    name: String(row.name),
    company: String(row.company ?? ''),
    phone: String(row.phone ?? ''),
    address: String(row.address ?? ''),
    balance: Number(row.balance ?? 0),
    createdAt: String(row.created_at),
  };
}

function mapVendorToRow(vendor: Vendor, userId: string) {
  return {
    id: vendor.id,
    user_id: userId,
    name: vendor.name,
    company: vendor.company,
    phone: vendor.phone,
    address: vendor.address,
    balance: vendor.balance,
    created_at: vendor.createdAt,
  };
}

export function mapPurchaseItemFromRow(
  row: Record<string, unknown>,
  productsById?: Map<string, Product>
): PurchaseItem {
  const productId = String(row.product_id);
  const prod = productsById?.get(productId);
  const quantity = roundQuantity(Number(row.quantity ?? 0));
  const unitCost = Number(row.unit_cost ?? row.cost_price ?? 0);
  const rawLineTotal = row.line_total;
  const lineTotal =
    rawLineTotal !== undefined && rawLineTotal !== null
      ? Number(rawLineTotal)
      : quantity * unitCost;

  return {
    id: String(row.id),
    purchaseId: String(row.purchase_id),
    productId,
    productName:
      typeof row.product_name === 'string' && row.product_name.trim()
        ? row.product_name
        : prod?.nameEn ?? '',
    sku:
      typeof row.sku === 'string' && row.sku.trim()
        ? row.sku
        : prod?.sku ?? '',
    sellingUnit: normalizeSellingUnit(
      (row.selling_unit as string | undefined) ?? prod?.sellingUnit
    ),
    quantity,
    unitCost,
    lineTotal,
    batchNumber:
      typeof row.batch_number === 'string' && row.batch_number
        ? row.batch_number
        : undefined,
    expiryDate:
      typeof row.expiry_date === 'string' && row.expiry_date
        ? row.expiry_date.slice(0, 10)
        : undefined,
  };
}

export function mapPurchaseFromRow(
  row: Record<string, unknown>,
  itemsByPurchase: Map<string, PurchaseItem[]>,
  vendorsById?: Map<string, Vendor>
): PurchaseRecord {
  const id = String(row.id);
  const vendorId = String(row.vendor_id);
  const vendor = vendorsById?.get(vendorId);
  const resolvedVendorName = vendor
    ? vendor.company
      ? `${vendor.name} (${vendor.company})`
      : vendor.name
    : '';
  const totalAmount = Number(row.total_amount ?? 0);
  const paidAmount = Number(row.paid_amount ?? 0);
  const rawBalanceDue = row.balance_due;
  const balanceDue =
    rawBalanceDue !== undefined && rawBalanceDue !== null
      ? Number(rawBalanceDue)
      : Math.max(0, totalAmount - paidAmount);
  const rawStatus = String(row.status ?? 'received');
  const status: PurchaseRecord['status'] =
    rawStatus === 'ordered' ||
    rawStatus === 'partial' ||
    rawStatus === 'received' ||
    rawStatus === 'returned'
      ? rawStatus
      : 'received';

  return {
    id,
    vendorId,
    vendorName:
      typeof row.vendor_name === 'string' && row.vendor_name.trim()
        ? row.vendor_name
        : resolvedVendorName,
    invoiceNumber: String(row.invoice_number ?? ''),
    status,
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    totalAmount,
    paidAmount,
    balanceDue,
    returnedAmount:
      row.returned_amount !== undefined && row.returned_amount !== null
        ? Number(row.returned_amount)
        : undefined,
    note: String(row.note ?? row.notes ?? ''),
    items: itemsByPurchase.get(id) ?? [],
    createdAt: String(row.created_at),
  };
}

export function mapAdjustmentFromRow(
  row: Record<string, unknown>,
  productsById?: Map<string, Product>
): InventoryAdjustment {
  const productId = String(row.product_id);
  const prod = productsById?.get(productId);
  return {
    id: String(row.id),
    productId,
    productName:
      typeof row.product_name === 'string' && row.product_name.trim()
        ? row.product_name
        : prod?.nameEn ?? '',
    sku:
      typeof row.sku === 'string' && row.sku.trim()
        ? row.sku
        : prod?.sku ?? '',
    sellingUnit: normalizeSellingUnit(
      (row.selling_unit as string | undefined) ?? prod?.sellingUnit
    ),
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    adjustmentType: row.adjustment_type as InventoryAdjustment['adjustmentType'],
    quantityChange: roundQuantity(Number(row.quantity_change ?? 0)),
    previousStock: roundQuantity(Number(row.previous_stock ?? 0)),
    newStock: roundQuantity(Number(row.new_stock ?? 0)),
    reason: String(row.reason ?? ''),
    actorName:
      typeof row.actor_name === 'string' && row.actor_name ? row.actor_name : undefined,
    createdAt: String(row.created_at),
  };
}

function mapCustomerFromRow(row: Record<string, unknown>): Customer {
  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.phone ?? ''),
    address: String(row.address ?? ''),
    balance: Number(row.balance ?? 0),
    creditLimit:
      row.credit_limit !== undefined && row.credit_limit !== null
        ? Number(row.credit_limit)
        : undefined,
    discountPercent:
      row.discount_percent !== undefined && row.discount_percent !== null
        ? Number(row.discount_percent)
        : undefined,
    dueDate:
      typeof row.due_date === 'string' && row.due_date
        ? row.due_date.slice(0, 10)
        : undefined,
    reminderSchedule: (row.reminder_schedule as ReminderSchedule) || undefined,
    notes: typeof row.notes === 'string' ? row.notes : undefined,
    whatsappOptIn: row.whatsapp_opt_in !== false,
    whatsappOptInAt:
      typeof row.whatsapp_opt_in_at === 'string' ? row.whatsapp_opt_in_at : undefined,
    createdAt: String(row.created_at),
  };
}

function mapCustomerToRow(
  customer: Customer,
  userId: string,
  includeExtended = true
) {
  const base = {
    id: customer.id,
    user_id: userId,
    name: customer.name,
    phone: customer.phone ?? '',
    address: customer.address ?? '',
    balance: Math.max(0, customer.balance),
    created_at: customer.createdAt,
  };
  if (!includeExtended) return base;
  return {
    ...base,
    credit_limit: customer.creditLimit ?? 0,
    discount_percent: customer.discountPercent ?? 0,
    due_date: customer.dueDate || null,
    reminder_schedule: customer.reminderSchedule ?? 'none',
    notes: customer.notes ?? '',
    whatsapp_opt_in: customer.whatsappOptIn !== false,
    whatsapp_opt_in_at: customer.whatsappOptInAt ?? null,
  };
}

export function mapEmployeeFromRow(row: Record<string, unknown>): Employee {
  const rawPinCode = typeof row.pin_code === 'string' ? row.pin_code.trim() : '';
  const rawPinHash = typeof row.pin_hash === 'string' ? row.pin_hash.trim() : '';
  const hasExplicitPinFlag = typeof row.has_pin === 'boolean';
  const rawPinState = typeof row.pin_state === 'string' ? row.pin_state.trim() : '';
  const rawRole = String(row.role ?? '').trim().toLowerCase();
  const role: Employee['role'] =
    rawRole === 'admin' || rawRole === 'manager' || rawRole === 'cashier'
      ? rawRole
      : 'cashier';

  const pinState: Employee['pinState'] =
    rawPinState === 'hashed' ||
    rawPinState === 'demo_fixture' ||
    rawPinState === 'legacy_4digit' ||
    rawPinState === 'unconfigured'
      ? rawPinState
      : classifyEmployeePin({ pinHash: rawPinHash, pinCode: rawPinCode });
  const isDemoFixturePin = pinState === 'demo_fixture';
  const hasPin = hasExplicitPinFlag
    ? Boolean(row.has_pin) && !isDemoFixturePin
    : !isDemoFixturePin &&
      (isStoredPinHash(rawPinHash) ||
        isStoredPinHash(rawPinCode) ||
        isValidPinFormat(rawPinCode));

  return {
    id: String(row.id),
    name: String(row.name),
    phone: String(row.phone ?? ''),
    role,
    pinHash: '',
    hasPin,
    isDemoFixturePin,
    pinState,
    isActive: row.is_active !== false,
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    shiftAssignment:
      typeof row.shift_assignment === 'string' && row.shift_assignment
        ? row.shift_assignment
        : undefined,
    customPermissions: Array.isArray(row.custom_permissions)
      ? row.custom_permissions.filter((p): p is string => typeof p === 'string')
      : undefined,
    createdAt: String(row.created_at),
  };
}

function mapEmployeeToRow(employee: Employee, userId: string) {
  return {
    id: employee.id,
    user_id: userId,
    name: employee.name,
    phone: employee.phone,
    role: employee.role,
    pin_code: REDACTED_PIN_SENTINEL,
    is_active: employee.isActive,
    created_at: employee.createdAt,
  };
}

function mapStoreSettingsFromRow(
  row: Record<string, unknown> | null | undefined,
  fallbackShopName?: string
): StoreSettings {
  if (!row) {
    return createDefaultStoreSettings(fallbackShopName || 'Khaas Retail');
  }
  const defaults = createDefaultStoreSettings(fallbackShopName || 'Khaas Retail');
  return {
    ...defaults,
    storeName: String(row.store_name || fallbackShopName || 'Khaas Retail'),
    phone: String(row.phone ?? defaults.phone),
    address: String(row.address ?? defaults.address),
    taxNumber: String(row.tax_number ?? defaults.taxNumber),
    receiptFooter: String(row.receipt_footer ?? defaults.receiptFooter),
    defaultTaxRate:
      row.default_tax_rate !== undefined && row.default_tax_rate !== null
        ? Number(row.default_tax_rate)
        : defaults.defaultTaxRate,
    thermalPaperWidth:
      row.thermal_paper_width === '58mm' || row.thermal_paper_width === '80mm'
        ? row.thermal_paper_width
        : defaults.thermalPaperWidth,
    enabledPaymentMethods: Array.isArray(row.enabled_payment_methods)
      ? (row.enabled_payment_methods as StoreSettings['enabledPaymentMethods'])
      : defaults.enabledPaymentMethods,
    bankName: String(row.bank_name ?? ''),
    bankAccountTitle: String(row.bank_account_title ?? ''),
    bankAccountNumber: String(row.bank_account_number ?? ''),
    jazzcashAccountTitle: String(row.jazzcash_account_title ?? ''),
    jazzcashAccountNumber: String(row.jazzcash_account_number ?? ''),
    easypaisaAccountTitle: String(row.easypaisa_account_title ?? ''),
    easypaisaAccountNumber: String(row.easypaisa_account_number ?? ''),
    autoKickDrawer:
      typeof row.auto_kick_drawer === 'boolean'
        ? row.auto_kick_drawer
        : defaults.autoKickDrawer,
    showCustomerDisplay:
      typeof row.show_customer_display === 'boolean'
        ? row.show_customer_display
        : defaults.showCustomerDisplay,
    whatsappAutoReceipts:
      typeof row.whatsapp_auto_receipts === 'boolean'
        ? row.whatsapp_auto_receipts
        : defaults.whatsappAutoReceipts,
    whatsappTemplateReceipt:
      typeof row.whatsapp_template_receipt === 'string'
        ? row.whatsapp_template_receipt
        : defaults.whatsappTemplateReceipt,
    whatsappTemplateReminder:
      typeof row.whatsapp_template_reminder === 'string'
        ? row.whatsapp_template_reminder
        : defaults.whatsappTemplateReminder,
    storefrontSlug:
      typeof row.storefront_slug === 'string' && row.storefront_slug
        ? row.storefront_slug
        : defaults.storefrontSlug,
    storefrontEnabled:
      typeof row.storefront_enabled === 'boolean'
        ? row.storefront_enabled
        : defaults.storefrontEnabled,
    storefrontDescription:
      typeof row.storefront_description === 'string'
        ? row.storefront_description
        : defaults.storefrontDescription,
    codEnabled:
      typeof row.cod_enabled === 'boolean' ? row.cod_enabled : defaults.codEnabled ?? true,
    whatsappPhoneNumberId:
      typeof row.whatsapp_business_phone_id === 'string'
        ? row.whatsapp_business_phone_id
        : defaults.whatsappPhoneNumberId,
    onlinePaymentEnabled:
      typeof row.online_payment_enabled === 'boolean'
        ? row.online_payment_enabled
        : defaults.onlinePaymentEnabled,
    staffPinLockEnabled:
      typeof row.staff_pin_lock_enabled === 'boolean'
        ? row.staff_pin_lock_enabled
        : defaults.staffPinLockEnabled,
  };
}

function mapStoreSettingsToRow(
  settings: StoreSettings,
  userId: string,
  tier: 'staff_lock' | 'omnichannel' | 'extended' | 'wallets' | 'core' = 'extended'
) {
  const core = {
    user_id: userId,
    store_name: settings.storeName,
    phone: settings.phone,
    address: settings.address,
    tax_number: settings.taxNumber,
    receipt_footer: settings.receiptFooter,
    updated_at: new Date().toISOString(),
  };
  if (tier === 'core') return core;
  const wallets = {
    ...core,
    jazzcash_account_title: settings.jazzcashAccountTitle ?? '',
    jazzcash_account_number: settings.jazzcashAccountNumber ?? '',
    easypaisa_account_title: settings.easypaisaAccountTitle ?? '',
    easypaisa_account_number: settings.easypaisaAccountNumber ?? '',
  };
  if (tier === 'wallets') return wallets;
  const extended = {
    ...wallets,
    default_tax_rate: settings.defaultTaxRate ?? 0,
    thermal_paper_width: settings.thermalPaperWidth ?? '80mm',
    enabled_payment_methods: settings.enabledPaymentMethods ?? [
      'cash',
      'jazzcash',
      'easypaisa',
      'card',
      'bank_transfer',
      'udhaar',
    ],
    bank_name: settings.bankName ?? '',
    bank_account_title: settings.bankAccountTitle ?? '',
    bank_account_number: settings.bankAccountNumber ?? '',
    auto_kick_drawer: Boolean(settings.autoKickDrawer),
    show_customer_display: settings.showCustomerDisplay !== false,
    whatsapp_auto_receipts: Boolean(settings.whatsappAutoReceipts),
    whatsapp_template_receipt: settings.whatsappTemplateReceipt ?? '',
    whatsapp_template_reminder: settings.whatsappTemplateReminder ?? '',
  };
  if (tier === 'extended') return extended;
  const omnichannel = {
    ...extended,
    storefront_slug: settings.storefrontSlug?.trim() || null,
    storefront_enabled: Boolean(settings.storefrontEnabled),
    storefront_description: settings.storefrontDescription ?? '',
    cod_enabled: settings.codEnabled !== false,
    whatsapp_business_phone_id: settings.whatsappPhoneNumberId?.trim() || null,
    online_payment_enabled: Boolean(settings.onlinePaymentEnabled),
  };
  if (tier === 'omnichannel') return omnichannel;
  return {
    ...omnichannel,
    staff_pin_lock_enabled: Boolean(settings.staffPinLockEnabled),
  };
}

function mapExpenseFromRow(row: Record<string, unknown>): ExpenseRecord {
  const interval = row.recurrence_interval;
  const approval = row.approval_status;
  return {
    id: String(row.id),
    title: String(row.title),
    category: (row.category as ExpenseRecord['category']) || 'Other',
    amount: Number(row.amount ?? 0),
    notes: String(row.notes ?? ''),
    expenseDate: String(row.expense_date ?? '').slice(0, 10),
    branchId: typeof row.branch_id === 'string' && row.branch_id ? row.branch_id : undefined,
    isRecurring: Boolean(row.is_recurring),
    recurrenceInterval:
      interval === 'weekly' || interval === 'monthly' || interval === 'yearly'
        ? interval
        : undefined,
    nextDueDate:
      typeof row.next_due_date === 'string' && row.next_due_date
        ? row.next_due_date.slice(0, 10)
        : undefined,
    approvalStatus:
      approval === 'pending' || approval === 'approved' || approval === 'rejected'
        ? approval
        : undefined,
    approvedBy:
      typeof row.approved_by === 'string' && row.approved_by ? row.approved_by : undefined,
    paidFromDrawer: Boolean(row.paid_from_drawer),
    createdAt: String(row.created_at),
  };
}

function mapExpenseToRow(
  expense: ExpenseRecord,
  userId: string,
  includeExtended = true
) {
  const base = {
    id: expense.id,
    user_id: userId,
    title: expense.title,
    category: expense.category,
    amount: Math.max(0, expense.amount),
    notes: expense.notes ?? '',
    expense_date: expense.expenseDate,
    created_at: expense.createdAt,
  };
  if (!includeExtended) return base;
  return {
    ...base,
    branch_id: expense.branchId ?? null,
    is_recurring: Boolean(expense.isRecurring),
    recurrence_interval: expense.recurrenceInterval ?? null,
    next_due_date: expense.nextDueDate || null,
    approval_status: expense.approvalStatus ?? 'approved',
    approved_by: expense.approvedBy ?? '',
    paid_from_drawer: Boolean(expense.paidFromDrawer),
  };
}

function mapSubscriptionFromRow(row: Record<string, unknown>): SubscriptionRecord {
  const rawStatus =
    typeof row.status === 'string' &&
    ['active', 'suspended', 'blocked'].includes(row.status)
      ? (row.status as ShopSubscriptionStatus)
      : row.is_blocked
      ? 'blocked'
      : 'active';
  return {
    userId: String(row.user_id),
    email: String(row.email ?? ''),
    shopName: row.shop_name ? String(row.shop_name) : undefined,
    planName: String(row.plan_name ?? '30-Day Free Trial'),
    expiresAt: String(row.expires_at),
    isBlocked: rawStatus !== 'active' || Boolean(row.is_blocked),
    status: rawStatus,
    suspendedReason:
      typeof row.suspended_reason === 'string' && row.suspended_reason
        ? row.suspended_reason
        : undefined,
    suspendedAt:
      typeof row.suspended_at === 'string' && row.suspended_at
        ? row.suspended_at
        : undefined,
    trialEndsAt:
      typeof row.trial_ends_at === 'string' && row.trial_ends_at
        ? row.trial_ends_at
        : undefined,
    maxBranches:
      row.max_branches !== undefined && row.max_branches !== null
        ? Number(row.max_branches)
        : 3,
    maxEmployees:
      row.max_employees !== undefined && row.max_employees !== null
        ? Number(row.max_employees)
        : 15,
    employeeCount:
      row.employee_count !== undefined && row.employee_count !== null
        ? Number(row.employee_count)
        : undefined,
    activeEmployeeCount:
      row.active_employee_count !== undefined && row.active_employee_count !== null
        ? Number(row.active_employee_count)
        : undefined,
    adminConfigured:
      typeof row.admin_configured === 'boolean' ? row.admin_configured : undefined,
    lastSignInAt:
      typeof row.last_sign_in_at === 'string' && row.last_sign_in_at
        ? row.last_sign_in_at
        : undefined,
    paymentHistory: Array.isArray(row.payment_history)
      ? (row.payment_history as SubscriptionRecord['paymentHistory'])
      : [],
    featureFlags: parseStoredFeatureFlags(row.feature_flags),
    aiDailyLimit:
      row.ai_daily_limit === null || row.ai_daily_limit === undefined
        ? null
        : Number.isFinite(Number(row.ai_daily_limit))
        ? Number(row.ai_daily_limit)
        : null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
    updatedAt: row.updated_at ? String(row.updated_at) : undefined,
  };
}

function mapSaasAuditLogFromRow(row: Record<string, unknown>): SaasAuditLogEntry {
  return {
    id: String(row.id ?? ''),
    actorUserId: typeof row.actor_user_id === 'string' ? row.actor_user_id : undefined,
    actorEmail: String(row.actor_email ?? ''),
    targetUserId: String(row.target_user_id ?? ''),
    targetEmail: String(row.target_email ?? ''),
    targetShopName:
      typeof row.target_shop_name === 'string' && row.target_shop_name
        ? row.target_shop_name
        : undefined,
    action: String(row.action ?? 'updated'),
    previousStatus:
      typeof row.previous_status === 'string' ? row.previous_status : undefined,
    newStatus: typeof row.new_status === 'string' ? row.new_status : undefined,
    details: String(row.details ?? ''),
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

export async function fetchWorkspaceData(
  userId: string,
  shopName?: string
): Promise<ShopkeeperWorkspaceData> {
  await migrateLegacyLocalPins(userId);
  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;
  const allowDemoFixturePins = userId === 'demo-shopkeeper-1';

  const mergeEmployeeLocalMeta = (
    cloudEmployees: Employee[],
    localEmployees: Employee[]
  ): Employee[] => {
    const localEmpById = new Map(localEmployees.map((e) => [e.id, e]));
    return cloudEmployees.map((mapped) => {
      const cachedEmp = localEmpById.get(mapped.id);
      const cachedHash = cachedEmp?.pinHash ?? '';
      const canCarryHash =
        Boolean(cachedHash) &&
        !mapped.isDemoFixturePin &&
        mapped.hasPin &&
        (allowDemoFixturePins || !isDemoFixturePinHash(cachedHash));
      return {
        ...mapped,
        pinHash: mapped.pinHash || (canCarryHash ? cachedHash : ''),
        branchId: mapped.branchId ?? cachedEmp?.branchId,
        shiftAssignment: mapped.shiftAssignment ?? cachedEmp?.shiftAssignment,
        customPermissions: mapped.customPermissions ?? cachedEmp?.customPermissions,
      };
    });
  };

  const mergePendingQueueIntoWorkspace = (
    base: ShopkeeperWorkspaceData,
    pendingQueue: OfflineQueuedSale[]
  ): ShopkeeperWorkspaceData => {
    if (pendingQueue.length === 0) return base;
    let nextOrders = [...base.orders];
    let nextProducts = [...base.products];
    const nextUdhaarCustomers = [...base.udhaarCustomers];
    let nextUdhaarEntries = [...base.udhaarEntries];
    let nextCustomers = [...base.customers];

    const existingOrderIds = new Set(nextOrders.map((o) => o.id));
    const existingClientRefs = new Set(
      nextOrders.map((o) => o.clientTxRef).filter((r): r is string => Boolean(r))
    );
    const existingEntryIds = new Set(nextUdhaarEntries.map((e) => e.id));

    for (const qItem of pendingQueue) {
      const ref = qItem.order.clientTxRef;
      const alreadyPresent =
        existingOrderIds.has(qItem.order.id) ||
        (Boolean(ref) && existingClientRefs.has(ref!));
      if (!alreadyPresent) {
        nextOrders = [...nextOrders, qItem.order];
        existingOrderIds.add(qItem.order.id);
        if (ref) existingClientRefs.add(ref);
      }
      if (qItem.updatedProducts.length > 0 && !alreadyPresent) {
        const qProdMap = new Map(qItem.updatedProducts.map((p) => [p.id, p]));
        nextProducts = nextProducts.map((p) => qProdMap.get(p.id) ?? p);
      }
      if (
        qItem.newUdhaarCustomer &&
        !nextUdhaarCustomers.some((c) => c.id === qItem.newUdhaarCustomer!.id)
      ) {
        nextUdhaarCustomers.unshift(qItem.newUdhaarCustomer);
      }
      if (qItem.newUdhaarEntry && !existingEntryIds.has(qItem.newUdhaarEntry.id)) {
        nextUdhaarEntries = [...nextUdhaarEntries, qItem.newUdhaarEntry];
        existingEntryIds.add(qItem.newUdhaarEntry.id);
      }
      if (qItem.updatedCustomer) {
        nextCustomers = nextCustomers.map((c) =>
          c.id === qItem.updatedCustomer!.id ? qItem.updatedCustomer! : c
        );
      }
    }

    return {
      ...base,
      orders: nextOrders,
      products: nextProducts,
      udhaarCustomers: nextUdhaarCustomers,
      udhaarEntries: nextUdhaarEntries,
      customers: nextCustomers,
    };
  };

  const logWorkspaceDiagnostic = (
    ws: ShopkeeperWorkspaceData,
    extra?: Record<string, unknown>
  ) => {
    if (typeof console !== 'undefined' && typeof console.info === 'function') {
      console.info('[SmartBitz Workspace]', {
        userId,
        employeesSource: ws.employeesSource ?? 'unknown',
        employeeFallbackReason: ws.employeeFallbackReason ?? null,
        isOffline: Boolean(ws.isOffline),
        hasConfiguredAdmin: hasConfiguredAdmin(ws.employees, { allowDemoFixturePins }),
        employeeCount: ws.employees.length,
        employeesSummary: ws.employees.map((e) => ({
          id: e.id,
          name: e.name,
          role: e.role,
          isActive: e.isActive,
          hasPin: Boolean(e.hasPin),
          pinState: e.pinState ?? (e.isDemoFixturePin ? 'demo_fixture' : 'unknown'),
        })),
        ...extra,
      });
    }
  };

  if (isSupabaseConfigured && supabase && !isDemoContext(userId) && !browserOffline) {
    let resolvedCloudEmployees: Employee[] | null = null;
    let resolvedEmployeesSource:
      | 'supabase_direct'
      | 'server_api'
      | 'local_storage_fallback' = 'local_storage_fallback';
    let employeeFallbackReason: string | null = null;

    try {
      const [
        prodRes,
        ordRes,
        custRes,
        entryRes,
        vendRes,
        purRes,
        purItemsRes,
        adjRes,
        crmCustRes,
        empRes,
        expRes,
        settingsRes,
      ] = await Promise.all([
        supabase
          .from('products')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        supabase
          .from('orders')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }),
        supabase
          .from('udhaar_customers')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        supabase
          .from('udhaar_entries')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }),
        supabase
          .from('vendors')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        supabase
          .from('purchases')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        supabase.from('purchase_items').select('*').eq('user_id', userId),
        supabase
          .from('inventory_adjustments')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        supabase
          .from('customers')
          .select('*')
          .eq('user_id', userId)
          .order('created_at', { ascending: false }),
        fetchEmployeesWithSchemaFallback(supabase, userId),
        supabase
          .from('expenses')
          .select('*')
          .eq('user_id', userId)
          .order('expense_date', { ascending: false }),
        supabase
          .from('store_settings')
          .select('*')
          .eq('user_id', userId)
          .maybeSingle(),
      ]);

      const localCached = await loadLocalWorkspaceAsync(userId, shopName);

      if (!empRes.error && empRes.data) {
        resolvedCloudEmployees = mergeEmployeeLocalMeta(
          empRes.data.map((raw) => mapEmployeeFromRow(raw as Record<string, unknown>)),
          localCached.employees
        );
        resolvedEmployeesSource = 'supabase_direct';
      } else {
        employeeFallbackReason = empRes.error?.message || 'Client employees query returned empty';
        const serverBootstrap = await fetchBootstrapStatusFromServer();
        if (serverBootstrap?.ok && serverBootstrap.employees) {
          resolvedCloudEmployees = mergeEmployeeLocalMeta(
            serverBootstrap.employees,
            localCached.employees
          );
          resolvedEmployeesSource = 'server_api';
        }
      }

      const firstError =
        prodRes.error ||
        ordRes.error ||
        custRes.error ||
        entryRes.error ||
        vendRes.error ||
        purRes.error ||
        purItemsRes.error ||
        adjRes.error ||
        crmCustRes.error ||
        empRes.error ||
        expRes.error ||
        settingsRes.error;

      if (firstError) {
        if (!employeeFallbackReason) {
          employeeFallbackReason = `Partial query error: ${firstError.message}`;
        }
        // If cloud employees failed too, try authoritative server endpoint before using local cache
        if (!resolvedCloudEmployees && !isNetworkLossError(firstError.message)) {
          const serverBootstrap = await fetchBootstrapStatusFromServer();
          if (serverBootstrap?.ok && serverBootstrap.employees) {
            resolvedCloudEmployees = mergeEmployeeLocalMeta(
              serverBootstrap.employees,
              localCached.employees
            );
            resolvedEmployeesSource = 'server_api';
          }
        }
        const safeLocalEmployees = allowDemoFixturePins
          ? localCached.employees
          : localCached.employees.filter((e) => !e.isDemoFixturePin);
        const localFallback: ShopkeeperWorkspaceData = {
          ...localCached,
          employees: resolvedCloudEmployees ?? safeLocalEmployees,
          employeesSource: resolvedCloudEmployees
            ? resolvedEmployeesSource
            : 'local_storage_fallback',
          employeeFallbackReason,
          cloudSyncError: isNetworkLossError(firstError.message)
            ? null
            : firstError.message,
          isOffline: isNetworkLossError(firstError.message),
        };
        logWorkspaceDiagnostic(localFallback, {
          partialErrorTableMessage: firstError.message,
          empQueryHadError: Boolean(empRes.error),
        });
        return localFallback;
      }

      const localProdById = new Map(localCached.products.map((p) => [p.id, p]));

      let products: Product[] = (prodRes.data ?? []).map((raw) => {
        const mapped = mapProductFromRow(raw as Record<string, unknown>);
        const cachedProd = localProdById.get(mapped.id);
        return {
          ...cachedProd,
          ...mapped,
          qrCode: mapped.qrCode ?? cachedProd?.qrCode,
          brand: mapped.brand ?? cachedProd?.brand,
          variant: mapped.variant ?? cachedProd?.variant,
          wholesalePrice: mapped.wholesalePrice ?? cachedProd?.wholesalePrice,
          minStock: mapped.minStock ?? cachedProd?.minStock,
          reorderLevel: mapped.reorderLevel ?? cachedProd?.reorderLevel,
          batchNumber: mapped.batchNumber ?? cachedProd?.batchNumber,
          expiryDate: mapped.expiryDate ?? cachedProd?.expiryDate,
          branchId: mapped.branchId ?? cachedProd?.branchId,
          branchStock: mapped.branchStock ?? cachedProd?.branchStock,
        };
      });
      let orders = (ordRes.data ?? []).map(mapOrderFromRow);
      const udhaarCustomers = (custRes.data ?? []).map(mapUdhaarCustomerFromRow);
      let udhaarEntries = (entryRes.data ?? []).map(mapUdhaarEntryFromRow);
      const vendors = (vendRes.data ?? []).map(mapVendorFromRow);

      const productsById = new Map(products.map((p) => [p.id, p]));
      const vendorsById = new Map(vendors.map((v) => [v.id, v]));

      const itemsByPurchase = new Map<string, PurchaseItem[]>();
      for (const rawItem of purItemsRes.data ?? []) {
        const mapped = mapPurchaseItemFromRow(
          rawItem as Record<string, unknown>,
          productsById
        );
        const list = itemsByPurchase.get(mapped.purchaseId) ?? [];
        list.push(mapped);
        itemsByPurchase.set(mapped.purchaseId, list);
      }
      const purchases = (purRes.data ?? []).map((row) =>
        mapPurchaseFromRow(
          row as Record<string, unknown>,
          itemsByPurchase,
          vendorsById
        )
      );
      const inventoryAdjustments = (adjRes.data ?? []).map((row) =>
        mapAdjustmentFromRow(row as Record<string, unknown>, productsById)
      );
      let customers = (crmCustRes.data ?? []).map(mapCustomerFromRow);
      const employees: Employee[] = resolvedCloudEmployees ?? [];
      const expenses = (expRes.data ?? []).map(mapExpenseFromRow);
      const settingsRow = settingsRes.data as Record<string, unknown> | null;
      const rowHasStaffPinLock =
        settingsRow !== null && typeof settingsRow.staff_pin_lock_enabled === 'boolean';
      let storeSettings: StoreSettings = {
        ...localCached.storeSettings,
        ...mapStoreSettingsFromRow(settingsRow, shopName),
        staffPinLockEnabled: rowHasStaffPinLock
          ? Boolean(settingsRow!.staff_pin_lock_enabled)
          : Boolean(localCached.storeSettings.staffPinLockEnabled),
      };

      let seedError: string | null = null;
      const wasEmployeesBootstrapped = false;

      // Seed starter catalog on first login for a brand-new shopkeeper
      if (products.length === 0 && orders.length === 0) {
        const starter = buildStarterProducts(userId);
        const seedRes = await upsertProductsCompat(userId, starter);
        products = starter;
        if (seedRes.error) {
          seedError = seedRes.error.message;
        }
      }

      // Seed default store settings row if missing
      if (!settingsRes.data) {
        const defaultSettings = createDefaultStoreSettings(shopName || 'Khaas Retail');
        const { error: setSeedErr } = await supabase
          .from('store_settings')
          .upsert(mapStoreSettingsToRow(defaultSettings, userId));
        storeSettings = defaultSettings;
        if (setSeedErr && !seedError) {
          seedError = setSeedErr.message;
        }
      }

      // Merge any pending offline queued sales onto fetched cloud state so nothing disappears before sync
      const pendingQueue = await getOfflineQueueAsync(userId);
      const mergedWithQueue = mergePendingQueueIntoWorkspace(
        {
          products,
          orders,
          udhaarCustomers,
          udhaarEntries,
          vendors,
          purchases,
          inventoryAdjustments,
          customers,
          employees,
          expenses,
          storeSettings,
        },
        pendingQueue
      );
      products = mergedWithQueue.products;
      orders = mergedWithQueue.orders;
      udhaarEntries = mergedWithQueue.udhaarEntries;
      customers = mergedWithQueue.customers;

      const workspace: ShopkeeperWorkspaceData = {
        products,
        orders,
        udhaarCustomers: mergedWithQueue.udhaarCustomers,
        udhaarEntries,
        vendors,
        purchases,
        inventoryAdjustments,
        customers,
        employees,
        expenses,
        storeSettings,
        cloudSyncError: seedError,
        isOffline: false,
        wasEmployeesBootstrapped,
        employeesSource: resolvedEmployeesSource,
        employeeFallbackReason,
      };
      await saveLocalWorkspaceAsync(userId, {
        products,
        orders,
        udhaarCustomers: mergedWithQueue.udhaarCustomers,
        udhaarEntries,
        vendors,
        purchases,
        inventoryAdjustments,
        customers,
        employees,
        expenses,
        storeSettings,
      });
      logWorkspaceDiagnostic(workspace, {
        supportsPinHashColumn: empRes.supportsPinHashColumn,
      });
      return workspace;
    } catch (err) {
      const pendingQueue = await getOfflineQueueAsync(userId);
      const localFallback = mergePendingQueueIntoWorkspace(
        await loadLocalWorkspaceAsync(userId, shopName),
        pendingQueue
      );
      const errMsg =
        err instanceof Error ? err.message : 'Unable to reach Supabase.';
      const offlineErr = isNetworkLossError(errMsg) || browserOffline;
      if (!resolvedCloudEmployees && !offlineErr) {
        const serverBootstrap = await fetchBootstrapStatusFromServer();
        if (serverBootstrap?.ok && serverBootstrap.employees) {
          resolvedCloudEmployees = mergeEmployeeLocalMeta(
            serverBootstrap.employees,
            localFallback.employees
          );
          resolvedEmployeesSource = 'server_api';
        }
      }
      const safeLocalEmployees = allowDemoFixturePins
        ? localFallback.employees
        : localFallback.employees.filter((e) => !e.isDemoFixturePin);
      const wsResult: ShopkeeperWorkspaceData = {
        ...localFallback,
        employees: resolvedCloudEmployees ?? safeLocalEmployees,
        employeesSource: resolvedCloudEmployees
          ? resolvedEmployeesSource
          : 'local_storage_fallback',
        employeeFallbackReason: errMsg,
        cloudSyncError: offlineErr ? null : errMsg,
        isOffline: offlineErr,
      };
      logWorkspaceDiagnostic(wsResult, { caughtException: true });
      return wsResult;
    }
  }

  const pendingQueue = await getOfflineQueueAsync(userId);
  const localOnlyBase = mergePendingQueueIntoWorkspace(
    await loadLocalWorkspaceAsync(userId, shopName),
    pendingQueue
  );
  const localOnlyWs: ShopkeeperWorkspaceData = {
    ...localOnlyBase,
    cloudSyncError: null,
    isOffline: browserOffline,
    employeesSource: isSupabaseConfigured ? 'local_storage_fallback' : 'local_mode',
    employeeFallbackReason: isSupabaseConfigured
      ? browserOffline
        ? 'Browser offline'
        : 'Supabase client unavailable'
      : null,
  };
  logWorkspaceDiagnostic(localOnlyWs);
  return localOnlyWs;
}

export async function upsertProductRecord(
  userId: string,
  product: Product
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  const exists = ws.products.some((p) => p.id === product.id);
  ws.products = exists
    ? ws.products.map((p) => (p.id === product.id ? product : p))
    : [product, ...ws.products];
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const authErr = await authorizeServerAction('inventory.write');
    if (authErr) return authErr;
    const res = await upsertProductsCompat(userId, [product]);
    if (res.error) return res.error.message;
  }
  return null;
}

export async function deleteProductRecord(
  userId: string,
  productId: string
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.products = ws.products.filter((p) => p.id !== productId);
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('products')
      .delete()
      .eq('id', productId)
      .eq('user_id', userId);
    if (error) return error.message;
  }
  return null;
}

export interface SupabaseOrdersClientLike {
  from: (table: string) => {
    upsert: (
      values: Record<string, unknown> | Record<string, unknown>[],
      options?: { onConflict?: string }
    ) => Promise<{ error: { message: string } | null }>;
  };
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ error: { message: string } | null }>;
}

export async function pushOrderBundleToSupabase(
  userId: string,
  order: OrderRecord,
  updatedProducts: Product[],
  newUdhaarEntry?: UdhaarEntry,
  updatedCustomer?: Customer,
  newUdhaarCustomer?: UdhaarCustomer,
  clientOverride?: SupabaseOrdersClientLike
): Promise<{ error: string | null; networkFailure: boolean }> {
  const validationError = validateOrderInsertFields(order, userId);
  if (validationError) {
    return { error: validationError, networkFailure: false };
  }

  if (isDemoContext(userId)) {
    return { error: null, networkFailure: false };
  }
  const client = clientOverride ?? supabase;
  if ((!isSupabaseConfigured && !clientOverride) || !client) {
    return { error: null, networkFailure: false };
  }

  try {
    const extendedRow = mapOrderToRow(order, userId, true);
    const { error: ordErr } = await client
      .from('orders')
      .upsert(extendedRow, { onConflict: 'id' });
    if (ordErr) {
      if (isMissingColumnError(ordErr.message)) {
        const legacyRow = mapOrderToRow(order, userId, false);
        const { error: legacyOrdErr } = await client
          .from('orders')
          .upsert(legacyRow, { onConflict: 'id' });
        if (legacyOrdErr) {
          if (
            /transaction_id|return_status|refunded_amount|returned_at|return_note/i.test(
              legacyOrdErr.message
            )
          ) {
            const { error: coreOrdErr } = await client.from('orders').upsert(
              {
                id: legacyRow.id,
                user_id: legacyRow.user_id,
                receipt_number: legacyRow.receipt_number,
                created_at: legacyRow.created_at,
                customer_id: legacyRow.customer_id,
                customer_name: legacyRow.customer_name,
                udhaar_customer_id: legacyRow.udhaar_customer_id,
                payment_method: legacyRow.payment_method,
                items: legacyRow.items,
                subtotal: legacyRow.subtotal,
                discount_percent: legacyRow.discount_percent,
                discount_amount: legacyRow.discount_amount,
                tax_rate: legacyRow.tax_rate,
                tax_amount: legacyRow.tax_amount,
                total: legacyRow.total,
                amount_tendered: legacyRow.amount_tendered,
                change_due: legacyRow.change_due,
              },
              { onConflict: 'id' }
            );
            if (coreOrdErr) {
              return {
                error: coreOrdErr.message,
                networkFailure: isNetworkLossError(coreOrdErr.message),
              };
            }
          } else {
            return {
              error: legacyOrdErr.message,
              networkFailure: isNetworkLossError(legacyOrdErr.message),
            };
          }
        }
      } else {
        return {
          error: ordErr.message,
          networkFailure: isNetworkLossError(ordErr.message),
        };
      }
    }

    const stockDeltas = Array.from(
      order.items.reduce((acc, item) => {
        const delta = roundQuantity((acc.get(item.productId) ?? 0) - item.quantity);
        acc.set(item.productId, delta);
        return acc;
      }, new Map<string, number>()).entries()
    ).map(([product_id, delta]) => ({ product_id, delta }));

    if (stockDeltas.length > 0) {
      const { error: deltaErr } = await client.rpc('apply_order_stock_delta', {
        p_deltas: stockDeltas,
      });
      if (deltaErr) {
        if (/PGRST202|Could not find the function/i.test(deltaErr.message)) {
          const soldIds = new Set(order.items.map((i) => i.productId));
          const productsToUpdate = updatedProducts.filter((p) => soldIds.has(p.id));
          if (productsToUpdate.length > 0 && !clientOverride) {
            const stockRes = await upsertProductsCompat(userId, productsToUpdate);
            if (stockRes.error) {
              return {
                error: stockRes.error.message,
                networkFailure: isNetworkLossError(stockRes.error.message),
              };
            }
          }
        } else {
          return {
            error: deltaErr.message,
            networkFailure: isNetworkLossError(deltaErr.message),
          };
        }
      }
    }

    if (newUdhaarCustomer) {
      const { error: khataCustErr } = await client
        .from('udhaar_customers')
        .upsert(mapUdhaarCustomerToRow(newUdhaarCustomer, userId), {
          onConflict: 'id',
        });
      if (khataCustErr) {
        return {
          error: khataCustErr.message,
          networkFailure: isNetworkLossError(khataCustErr.message),
        };
      }
    }

    if (newUdhaarEntry) {
      const { error: ueErr } = await client.from('udhaar_entries').upsert(
        {
          id: newUdhaarEntry.id,
          user_id: userId,
          customer_id: newUdhaarEntry.customerId,
          type: newUdhaarEntry.type,
          amount: newUdhaarEntry.amount,
          note: newUdhaarEntry.note,
          receipt_number: newUdhaarEntry.receiptNumber ?? null,
          created_at: newUdhaarEntry.createdAt,
        },
        { onConflict: 'id' }
      );
      if (ueErr) {
        return {
          error: ueErr.message,
          networkFailure: isNetworkLossError(ueErr.message),
        };
      }
    }

    if (updatedCustomer) {
      const { error: custErr } = await client
        .from('customers')
        .upsert(mapCustomerToRow(updatedCustomer, userId));
      if (custErr) {
        return {
          error: custErr.message,
          networkFailure: isNetworkLossError(custErr.message),
        };
      }
    }

    return { error: null, networkFailure: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return { error: msg, networkFailure: true };
  }
}

export interface OrderInsertResult {
  syncError: string | null;
  queuedOffline: boolean;
  persistedLocally: boolean;
  persistenceError?: string;
}

export interface OrderInsertRuntimeOverrides {
  isOffline?: () => boolean;
  isSupabaseConfigured?: boolean;
  pushOrderBundle?: typeof pushOrderBundleToSupabase;
}

export async function insertOrderRecordWithRuntime(
  userId: string,
  order: OrderRecord,
  updatedProducts: Product[],
  newUdhaarEntry?: UdhaarEntry,
  updatedCustomer?: Customer,
  newUdhaarCustomer?: UdhaarCustomer,
  overrides?: OrderInsertRuntimeOverrides
): Promise<OrderInsertResult> {
  const validationError = validateOrderInsertFields(order, userId);
  if (validationError) {
    return {
      syncError: validationError,
      queuedOffline: false,
      persistedLocally: false,
      persistenceError: validationError,
    };
  }

  const ws = await loadLocalWorkspaceAsync(userId);
  const alreadyStored = ws.orders.some(
    (o) =>
      o.id === order.id ||
      (Boolean(order.clientTxRef) && o.clientTxRef === order.clientTxRef)
  );
  if (!alreadyStored) {
    ws.orders = [...ws.orders, order];
    ws.products = updatedProducts;
    if (newUdhaarCustomer) {
      const khataExists = ws.udhaarCustomers.some(
        (c) => c.id === newUdhaarCustomer.id
      );
      ws.udhaarCustomers = khataExists
        ? ws.udhaarCustomers.map((c) =>
            c.id === newUdhaarCustomer.id ? newUdhaarCustomer : c
          )
        : [newUdhaarCustomer, ...ws.udhaarCustomers];
    }
    if (newUdhaarEntry && !ws.udhaarEntries.some((e) => e.id === newUdhaarEntry.id)) {
      ws.udhaarEntries = [...ws.udhaarEntries, newUdhaarEntry];
    }
    if (updatedCustomer) {
      const custExists = ws.customers.some((c) => c.id === updatedCustomer.id);
      ws.customers = custExists
        ? ws.customers.map((c) =>
            c.id === updatedCustomer.id ? updatedCustomer : c
          )
        : [updatedCustomer, ...ws.customers];
    }
  }
  const wsSaveRes = await saveLocalWorkspaceAsync(userId, ws);

  if (isDemoContext(userId)) {
    return {
      syncError: null,
      queuedOffline: false,
      persistedLocally: wsSaveRes.ok,
      persistenceError: wsSaveRes.ok ? undefined : wsSaveRes.error,
    };
  }

  const browserOffline = overrides?.isOffline
    ? overrides.isOffline()
    : typeof navigator !== 'undefined' && navigator.onLine === false;
  const useSupabase =
    overrides?.isSupabaseConfigured !== undefined
      ? overrides.isSupabaseConfigured
      : isSupabaseConfigured;
  const pushFn = overrides?.pushOrderBundle ?? pushOrderBundleToSupabase;

  if (browserOffline) {
    const queueRes = await enqueueOfflineSaleAsync({
      id: order.id,
      userId,
      createdAt: order.createdAt,
      order,
      updatedProducts,
      newUdhaarCustomer,
      newUdhaarEntry,
      updatedCustomer,
    });
    const persistedLocally = wsSaveRes.ok && queueRes.persisted;
    return {
      syncError: null,
      queuedOffline: true,
      persistedLocally,
      persistenceError: persistedLocally
        ? undefined
        : queueRes.error || wsSaveRes.error || 'Failed to persist offline sale locally.',
    };
  }

  if (useSupabase && (overrides?.pushOrderBundle || supabase)) {
    const res = await pushFn(
      userId,
      order,
      updatedProducts,
      newUdhaarEntry,
      updatedCustomer,
      newUdhaarCustomer
    );
    if (res.networkFailure) {
      const queueRes = await enqueueOfflineSaleAsync({
        id: order.id,
        userId,
        createdAt: order.createdAt,
        order,
        updatedProducts,
        newUdhaarCustomer,
        newUdhaarEntry,
        updatedCustomer,
      });
      const persistedLocally = wsSaveRes.ok && queueRes.persisted;
      return {
        syncError: null,
        queuedOffline: true,
        persistedLocally,
        persistenceError: persistedLocally
          ? undefined
          : queueRes.error || wsSaveRes.error || 'Failed to persist offline sale locally.',
      };
    }
    if (res.error) {
      return {
        syncError: res.error,
        queuedOffline: false,
        persistedLocally: wsSaveRes.ok,
        persistenceError: wsSaveRes.ok ? undefined : wsSaveRes.error,
      };
    }
  }

  return {
    syncError: null,
    queuedOffline: false,
    persistedLocally: wsSaveRes.ok,
    persistenceError: wsSaveRes.ok ? undefined : wsSaveRes.error,
  };
}

export async function insertOrderRecord(
  userId: string,
  order: OrderRecord,
  updatedProducts: Product[],
  newUdhaarEntry?: UdhaarEntry,
  updatedCustomer?: Customer,
  newUdhaarCustomer?: UdhaarCustomer
): Promise<OrderInsertResult> {
  return insertOrderRecordWithRuntime(
    userId,
    order,
    updatedProducts,
    newUdhaarEntry,
    updatedCustomer,
    newUdhaarCustomer
  );
}

export interface OrderReturnRuntimeOverrides {
  isSupabaseConfigured?: boolean;
  upsertOrderRow?: (
    row: Record<string, unknown>
  ) => Promise<{ error: { message: string } | null }>;
  applyStockDeltas?: (
    deltas: { product_id: string; delta: number }[],
    restockedProducts: Product[]
  ) => Promise<string | null>;
}

export async function updateOrderReturnRecordWithRuntime(
  userId: string,
  updatedOrder: OrderRecord,
  restockedProducts: Product[],
  restockDeltas?: { productId: string; delta: number }[],
  overrides?: OrderReturnRuntimeOverrides
): Promise<string | null> {
  const validationError = validateOrderInsertFields(updatedOrder, userId);
  if (validationError) {
    return validationError;
  }

  const ws = loadLocalWorkspace(userId);
  ws.orders = ws.orders.map((o) =>
    o.id === updatedOrder.id ? updatedOrder : o
  );
  if (restockedProducts.length > 0) {
    const restockMap = new Map(restockedProducts.map((p) => [p.id, p]));
    ws.products = ws.products.map((p) => restockMap.get(p.id) ?? p);
  }
  saveLocalWorkspace(userId, ws);

  const useSupabase = isDemoContext(userId)
    ? false
    : overrides?.isSupabaseConfigured !== undefined
    ? overrides.isSupabaseConfigured
    : isSupabaseConfigured;

  if (useSupabase && (overrides?.upsertOrderRow || supabase)) {
    const deltasPayload = (restockDeltas ?? [])
      .filter((d) => d.delta !== 0)
      .map((d) => ({ product_id: d.productId, delta: roundQuantity(d.delta) }));

    if (overrides?.applyStockDeltas) {
      const stockErr = await overrides.applyStockDeltas(
        deltasPayload,
        restockedProducts
      );
      if (stockErr) return stockErr;
    } else if (supabase) {
      if (deltasPayload.length > 0) {
        const { error: deltaErr } = await supabase.rpc('apply_order_stock_delta', {
          p_deltas: deltasPayload,
        });
        if (deltaErr) {
          if (/PGRST202|Could not find the function/i.test(deltaErr.message)) {
            if (restockedProducts.length > 0) {
              const prodRes = await upsertProductsCompat(userId, restockedProducts);
              if (prodRes.error) return prodRes.error.message;
            }
          } else {
            return deltaErr.message;
          }
        }
      } else if (restockedProducts.length > 0) {
        const prodRes = await upsertProductsCompat(userId, restockedProducts);
        if (prodRes.error) return prodRes.error.message;
      }
    }

    const upsertRow =
      overrides?.upsertOrderRow ??
      (async (row: Record<string, unknown>) =>
        supabase!.from('orders').upsert(row, { onConflict: 'id' }));

    const extendedRow = mapOrderToRow(updatedOrder, userId, true);
    const { error: ordErr } = await upsertRow(extendedRow);

    if (ordErr) {
      if (isMissingColumnError(ordErr.message)) {
        const legacyRow = mapOrderToRow(updatedOrder, userId, false);
        const { error: legacyErr } = await upsertRow(legacyRow);
        if (!legacyErr) return null;
        if (
          /return_status|refunded_amount|returned_at|return_note/i.test(
            legacyErr.message
          ) &&
          supabase
        ) {
          const { error: fallbackErr } = await supabase
            .from('orders')
            .update({
              items: legacyRow.items,
              subtotal: legacyRow.subtotal,
              discount_amount: legacyRow.discount_amount,
              tax_amount: legacyRow.tax_amount,
              total: legacyRow.total,
            })
            .eq('id', legacyRow.id)
            .eq('user_id', legacyRow.user_id);
          if (fallbackErr) return fallbackErr.message;
          return legacyErr.message;
        }
        return legacyErr.message;
      }
      return ordErr.message;
    }
  }

  return null;
}

export async function updateOrderReturnRecord(
  userId: string,
  updatedOrder: OrderRecord,
  restockedProducts: Product[],
  restockDeltas?: { productId: string; delta: number }[]
): Promise<string | null> {
  return updateOrderReturnRecordWithRuntime(
    userId,
    updatedOrder,
    restockedProducts,
    restockDeltas
  );
}

export interface SyncOfflineQueueResult {
  syncedCount: number;
  remainingCount: number;
  syncError: string | null;
  offlineStill: boolean;
  events: SyncHistoryEntry[];
}

export interface SyncRuntimeOverrides {
  isOffline?: () => boolean;
  isSupabaseConfigured?: boolean;
  checkExistingCloudOrder?: (
    userId: string,
    order: OrderRecord
  ) => Promise<{
    exists: boolean;
    networkFailure: boolean;
    error: string | null;
  }>;
  pushOrderBundle?: typeof pushOrderBundleToSupabase;
}

const activeOfflineSyncByUser = new Map<string, Promise<SyncOfflineQueueResult>>();

async function defaultCheckExistingCloudOrder(
  userId: string,
  order: OrderRecord
): Promise<{
  exists: boolean;
  networkFailure: boolean;
  error: string | null;
}> {
  if (!supabase) {
    return { exists: false, networkFailure: false, error: null };
  }
  try {
    const { data: existingById, error: checkErr } = await supabase
      .from('orders')
      .select('id, created_at')
      .eq('id', order.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (checkErr) {
      return {
        exists: false,
        networkFailure: isNetworkLossError(checkErr.message),
        error: checkErr.message,
      };
    }
    if (existingById?.id) {
      return { exists: true, networkFailure: false, error: null };
    }

    if (order.clientTxRef) {
      const { data: existingByRef, error: refErr } = await supabase
        .from('orders')
        .select('id')
        .eq('client_tx_ref', order.clientTxRef)
        .eq('user_id', userId)
        .maybeSingle();

      if (refErr && !isMissingColumnError(refErr.message)) {
        return {
          exists: false,
          networkFailure: isNetworkLossError(refErr.message),
          error: refErr.message,
        };
      }
      if (existingByRef?.id) {
        return { exists: true, networkFailure: false, error: null };
      }
    }

    return { exists: false, networkFailure: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return {
      exists: false,
      networkFailure: isNetworkLossError(msg) || true,
      error: msg,
    };
  }
}

export async function syncOfflineQueueWithRuntime(
  userId: string,
  overrides?: SyncRuntimeOverrides
): Promise<SyncOfflineQueueResult> {
  const existingInFlight = activeOfflineSyncByUser.get(userId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runSync = async (): Promise<SyncOfflineQueueResult> => {
    const allQueue = await getOfflineQueueAsync();
    const userQueue = allQueue
      .filter((item) => item.userId === userId)
      .sort(
        (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
      );
    const events: SyncHistoryEntry[] = [];

    if (userQueue.length === 0) {
      return {
        syncedCount: 0,
        remainingCount: 0,
        syncError: null,
        offlineStill: false,
        events,
      };
    }

    const browserOffline = overrides?.isOffline
      ? overrides.isOffline()
      : typeof navigator !== 'undefined' && navigator.onLine === false;

    if (browserOffline) {
      return {
        syncedCount: 0,
        remainingCount: userQueue.length,
        syncError: null,
        offlineStill: true,
        events,
      };
    }

    if (isDemoContext(userId)) {
      return {
        syncedCount: 0,
        remainingCount: 0,
        syncError: null,
        offlineStill: false,
        events,
      };
    }

    const useSupabase =
      overrides?.isSupabaseConfigured !== undefined
        ? overrides.isSupabaseConfigured
        : isSupabaseConfigured;

    if (!useSupabase || (!overrides?.pushOrderBundle && !supabase)) {
      const processedIds = new Set(userQueue.map((item) => item.id));
      const latestQueue = await getOfflineQueueAsync();
      const remainingQueue = latestQueue.filter(
        (item) => !processedIds.has(item.id)
      );
      await saveOfflineQueueAsync(remainingQueue);
      events.push({
        id: generateUuid(),
        actionType: 'sale_sync',
        summary: `Synced ${userQueue.length} offline order(s) to IndexedDB/local ledger`,
        status: 'synced',
        detail: 'Local/offline-first workspace committed cleanly.',
        createdAt: new Date().toISOString(),
      });
      return {
        syncedCount: userQueue.length,
        remainingCount: remainingQueue.filter((item) => item.userId === userId).length,
        syncError: null,
        offlineStill: false,
        events,
      };
    }

    const checkCloud =
      overrides?.checkExistingCloudOrder ?? defaultCheckExistingCloudOrder;
    const pushBundle = overrides?.pushOrderBundle ?? pushOrderBundleToSupabase;

    const syncedIds = new Set<string>();
    let lastError: string | null = null;
    let offlineStill = false;

    for (const item of userQueue) {
      const validationError = validateOrderInsertFields(item.order, userId);
      if (validationError) {
        lastError = validationError;
        events.push({
          id: generateUuid(),
          actionType: 'sync_error',
          summary: `Invalid order payload for ${item.order?.receiptNumber || item.id}`,
          status: 'failed',
          detail: validationError,
          createdAt: new Date().toISOString(),
        });
        break;
      }

      // Duplicate transaction check: if order ID or clientTxRef already exists in cloud, skip stock delta to prevent double deduction
      const dupCheck = await checkCloud(userId, item.order);

      if (dupCheck.networkFailure) {
        offlineStill = true;
        break;
      }

      if (dupCheck.error && !dupCheck.exists) {
        lastError = dupCheck.error;
        events.push({
          id: generateUuid(),
          actionType: 'sync_error',
          summary: `Failed to verify ${item.order.receiptNumber}`,
          status: 'failed',
          detail: dupCheck.error,
          createdAt: new Date().toISOString(),
        });
        break;
      }

      if (dupCheck.exists) {
        syncedIds.add(item.id);
        events.push({
          id: generateUuid(),
          actionType: 'conflict_detected',
          summary: `Skipped duplicate order ${item.order.receiptNumber}`,
          status: 'conflict',
          detail: 'Order already exists in cloud; preserved existing cloud record without double stock deduction.',
          createdAt: new Date().toISOString(),
        });
        continue;
      }

      const res = await pushBundle(
        userId,
        item.order,
        item.updatedProducts,
        item.newUdhaarEntry,
        item.updatedCustomer,
        item.newUdhaarCustomer
      );

      if (res.networkFailure) {
        offlineStill = true;
        break;
      }
      if (res.error) {
        lastError = res.error;
        events.push({
          id: generateUuid(),
          actionType: 'sync_error',
          summary: `Failed to sync ${item.order.receiptNumber}`,
          status: 'failed',
          detail: res.error,
          createdAt: new Date().toISOString(),
        });
        break;
      }

      syncedIds.add(item.id);
      events.push({
        id: generateUuid(),
        actionType: 'sale_sync',
        summary: `Synced ${item.order.receiptNumber}`,
        status: 'synced',
        detail: `Order total Rs. ${Math.round(item.order.total)} persisted to cloud.`,
        createdAt: new Date().toISOString(),
      });
    }

    let remainingForUser = userQueue.length;
    if (syncedIds.size > 0) {
      // Re-read queue before filtering so concurrent offline sales created mid-sync are never lost
      const latestQueue = await getOfflineQueueAsync();
      const updatedQueue = latestQueue.filter((item) => !syncedIds.has(item.id));
      await saveOfflineQueueAsync(updatedQueue);
      remainingForUser = updatedQueue.filter((item) => item.userId === userId).length;
    }

    return {
      syncedCount: syncedIds.size,
      remainingCount: remainingForUser,
      syncError: lastError,
      offlineStill,
      events,
    };
  };

  const promise = runSync().finally(() => {
    activeOfflineSyncByUser.delete(userId);
  });
  activeOfflineSyncByUser.set(userId, promise);
  return promise;
}

export async function syncOfflineQueue(
  userId: string
): Promise<SyncOfflineQueueResult> {
  return syncOfflineQueueWithRuntime(userId);
}

export async function insertUdhaarCustomerRecord(
  userId: string,
  customer: UdhaarCustomer,
  openingEntry?: UdhaarEntry
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.udhaarCustomers = [customer, ...ws.udhaarCustomers];
  if (openingEntry) {
    ws.udhaarEntries = [...ws.udhaarEntries, openingEntry];
  }
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const firstCustErr = await supabase
      .from('udhaar_customers')
      .upsert(mapUdhaarCustomerToRow(customer, userId, true));
    if (firstCustErr.error) {
      if (isMissingColumnError(firstCustErr.error.message)) {
        const fallbackErr = await supabase
          .from('udhaar_customers')
          .upsert(mapUdhaarCustomerToRow(customer, userId, false));
        if (fallbackErr.error) return fallbackErr.error.message;
      } else {
        return firstCustErr.error.message;
      }
    }

    if (openingEntry) {
      const { error: ueErr } = await supabase.from('udhaar_entries').insert({
        id: openingEntry.id,
        user_id: userId,
        customer_id: openingEntry.customerId,
        type: openingEntry.type,
        amount: openingEntry.amount,
        note: openingEntry.note,
        receipt_number: openingEntry.receiptNumber ?? null,
        created_at: openingEntry.createdAt,
      });
      if (ueErr) return ueErr.message;
    }
  }
  return null;
}

export async function updateUdhaarCustomerRecord(
  userId: string,
  customer: UdhaarCustomer
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.udhaarCustomers = ws.udhaarCustomers.map((c) =>
    c.id === customer.id ? customer : c
  );
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('udhaar_customers')
      .upsert(mapUdhaarCustomerToRow(customer, userId, true));
    if (error) {
      if (isMissingColumnError(error.message)) {
        const fallback = await supabase
          .from('udhaar_customers')
          .upsert(mapUdhaarCustomerToRow(customer, userId, false));
        if (fallback.error) return fallback.error.message;
        return null;
      }
      return error.message;
    }
  }
  return null;
}

export async function insertUdhaarEntryRecord(
  userId: string,
  entry: UdhaarEntry
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.udhaarEntries = [...ws.udhaarEntries, entry];
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase.from('udhaar_entries').insert({
      id: entry.id,
      user_id: userId,
      customer_id: entry.customerId,
      type: entry.type,
      amount: entry.amount,
      note: entry.note,
      receipt_number: entry.receiptNumber ?? null,
      created_at: entry.createdAt,
    });
    if (error) return error.message;
  }
  return null;
}

// Phase 2: Vendors, Purchases & Inventory Adjustments Persistence

export async function upsertVendorRecord(
  userId: string,
  vendor: Vendor
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  const exists = ws.vendors.some((v) => v.id === vendor.id);
  ws.vendors = exists
    ? ws.vendors.map((v) => (v.id === vendor.id ? vendor : v))
    : [vendor, ...ws.vendors];
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('vendors')
      .upsert(mapVendorToRow(vendor, userId));
    if (error) return error.message;
  }
  return null;
}

let useCorePurchasesSchema = false;
let useCorePurchaseItemsSchema = false;
let useCoreAdjustmentsSchema = false;
let useCoreUdhaarCustomersSchema = false;

function isMissingColumnError(message: string): boolean {
  return /Could not find the|column .* does not exist|PGRST204/i.test(message);
}

async function insertPurchasesCompat(
  userId: string,
  purchases: PurchaseRecord[]
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!supabase || purchases.length === 0) return { error: null };

  const buildCoreRows = () =>
    purchases.map((p) => ({
      id: p.id,
      user_id: userId,
      vendor_id: p.vendorId,
      invoice_number: p.invoiceNumber,
      total_amount: p.totalAmount,
      paid_amount: p.paidAmount,
      status: 'received',
      notes: p.note,
      created_at: p.createdAt,
    }));

  if (useCorePurchasesSchema) {
    const res = await supabase.from('purchases').insert(buildCoreRows());
    return { error: res.error };
  }

  const extendedRows = purchases.map((p) => ({
    id: p.id,
    user_id: userId,
    vendor_id: p.vendorId,
    vendor_name: p.vendorName ?? '',
    invoice_number: p.invoiceNumber ?? '',
    total_amount: p.totalAmount ?? 0,
    paid_amount: p.paidAmount ?? 0,
    balance_due: p.balanceDue ?? 0,
    note: p.note ?? '',
    notes: p.note ?? '',
    status: p.status ?? 'received',
    branch_id: p.branchId ?? null,
    returned_amount: p.returnedAmount ?? 0,
    created_at: p.createdAt,
  }));

  const first = await supabase.from('purchases').insert(extendedRows);
  if (!first.error) return { error: null };

  if (isMissingColumnError(first.error.message)) {
    useCorePurchasesSchema = true;
    const fallback = await supabase.from('purchases').insert(buildCoreRows());
    return { error: fallback.error };
  }

  return { error: first.error };
}

async function insertPurchaseItemsCompat(
  userId: string,
  items: PurchaseItem[]
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!supabase || items.length === 0) return { error: null };

  const buildCoreRows = () =>
    items.map((item) => ({
      id: item.id,
      user_id: userId,
      purchase_id: item.purchaseId,
      product_id: item.productId,
      quantity: item.quantity,
      cost_price: item.unitCost,
    }));

  if (useCorePurchaseItemsSchema) {
    const res = await supabase.from('purchase_items').insert(buildCoreRows());
    return { error: res.error };
  }

  const extendedRows = items.map((item) => ({
    id: item.id,
    user_id: userId,
    purchase_id: item.purchaseId,
    product_id: item.productId,
    product_name: item.productName ?? '',
    sku: item.sku ?? '',
    selling_unit: normalizeSellingUnit(item.sellingUnit),
    quantity: roundQuantity(item.quantity),
    unit_cost: item.unitCost ?? 0,
    cost_price: item.unitCost ?? 0,
    line_total: item.lineTotal ?? 0,
    batch_number: item.batchNumber ?? null,
    expiry_date: item.expiryDate || null,
  }));

  const first = await supabase.from('purchase_items').insert(extendedRows);
  if (!first.error) return { error: null };

  if (isMissingColumnError(first.error.message)) {
    useCorePurchaseItemsSchema = true;
    const fallback = await supabase.from('purchase_items').insert(buildCoreRows());
    return { error: fallback.error };
  }

  return { error: first.error };
}

async function insertAdjustmentsCompat(
  userId: string,
  adjustments: InventoryAdjustment[]
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!supabase || adjustments.length === 0) return { error: null };

  const buildCoreRows = () =>
    adjustments.map((a) => ({
      id: a.id,
      user_id: userId,
      product_id: a.productId,
      adjustment_type: a.adjustmentType,
      quantity_change: roundQuantity(a.quantityChange),
      reason: a.reason ?? '',
      created_at: a.createdAt,
    }));

  if (useCoreAdjustmentsSchema) {
    const res = await supabase
      .from('inventory_adjustments')
      .insert(buildCoreRows());
    return { error: res.error };
  }

  const extendedRows = adjustments.map((a) => ({
    id: a.id,
    user_id: userId,
    product_id: a.productId,
    product_name: a.productName ?? '',
    sku: a.sku ?? '',
    selling_unit: normalizeSellingUnit(a.sellingUnit),
    branch_id: a.branchId ?? null,
    adjustment_type: a.adjustmentType,
    quantity_change: roundQuantity(a.quantityChange),
    previous_stock: roundQuantity(a.previousStock),
    new_stock: roundQuantity(a.newStock),
    reason: a.reason ?? '',
    actor_name: a.actorName ?? '',
    created_at: a.createdAt,
  }));

  const first = await supabase.from('inventory_adjustments').insert(extendedRows);
  if (!first.error) return { error: null };

  if (isMissingColumnError(first.error.message)) {
    useCoreAdjustmentsSchema = true;
    const fallback = await supabase
      .from('inventory_adjustments')
      .insert(buildCoreRows());
    return { error: fallback.error };
  }

  return { error: first.error };
}

async function insertUdhaarCustomersCompat(
  userId: string,
  customers: UdhaarCustomer[]
): Promise<{ error: { code?: string; message: string } | null }> {
  if (!supabase || customers.length === 0) return { error: null };

  const buildCoreRows = () =>
    customers.map((c) => ({
      id: c.id,
      user_id: userId,
      name: c.name,
      phone: c.phone,
      notes: c.notes ?? '',
      created_at: c.createdAt,
    }));

  if (useCoreUdhaarCustomersSchema) {
    const res = await supabase.from('udhaar_customers').insert(buildCoreRows());
    return { error: res.error };
  }

  const first = await supabase
    .from('udhaar_customers')
    .insert(customers.map((c) => mapUdhaarCustomerToRow(c, userId)));
  if (!first.error) return { error: null };

  if (isMissingColumnError(first.error.message)) {
    useCoreUdhaarCustomersSchema = true;
    const fallback = await supabase
      .from('udhaar_customers')
      .insert(buildCoreRows());
    return { error: fallback.error };
  }

  return { error: first.error };
}

export async function insertPurchaseRecord(
  userId: string,
  purchase: PurchaseRecord,
  updatedProducts: Product[],
  updatedVendor: Vendor
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.purchases = [purchase, ...ws.purchases];
  ws.products = updatedProducts;
  ws.vendors = ws.vendors.map((v) =>
    v.id === updatedVendor.id ? updatedVendor : v
  );
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    let purRes = await insertPurchasesCompat(userId, [purchase]);
    if (
      purRes.error &&
      (purRes.error.code === '23503' ||
        /foreign key constraint/i.test(purRes.error.message))
    ) {
      // Ensure parent vendor exists in Supabase if purchase followed vendor creation immediately
      const prePurchaseVendor: Vendor = {
        ...updatedVendor,
        balance: Math.max(0, updatedVendor.balance - purchase.balanceDue),
      };
      const { error: ensureVendErr } = await supabase
        .from('vendors')
        .upsert(mapVendorToRow(prePurchaseVendor, userId));
      if (!ensureVendErr) {
        purRes = await insertPurchasesCompat(userId, [purchase]);
      }
    }
    if (purRes.error) return purRes.error.message;

    if (purchase.items.length > 0) {
      const itemsRes = await insertPurchaseItemsCompat(userId, purchase.items);
      if (itemsRes.error) return itemsRes.error.message;
    }

    const receivedIds = new Set(purchase.items.map((i) => i.productId));
    const productsToUpdate = updatedProducts.filter((p) => receivedIds.has(p.id));
    if (productsToUpdate.length > 0) {
      const prodRes = await upsertProductsCompat(userId, productsToUpdate);
      if (prodRes.error) return prodRes.error.message;
    }

    if (purchase.balanceDue > 0) {
      const { error: vendErr } = await supabase
        .from('vendors')
        .update({ balance: updatedVendor.balance })
        .eq('id', updatedVendor.id)
        .eq('user_id', userId);
      if (vendErr) return vendErr.message;
    }
  }

  return null;
}

export async function insertInventoryAdjustmentRecord(
  userId: string,
  adjustment: InventoryAdjustment,
  updatedProduct: Product
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.inventoryAdjustments = [adjustment, ...ws.inventoryAdjustments];
  ws.products = ws.products.map((p) =>
    p.id === updatedProduct.id ? updatedProduct : p
  );
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const adjRes = await insertAdjustmentsCompat(userId, [adjustment]);
    if (adjRes.error) return adjRes.error.message;

    const prodRes = await upsertProductsCompat(userId, [updatedProduct]);
    if (prodRes.error) return prodRes.error.message;
  }

  return null;
}

// Phase 3: Customers, Employees & Store Settings Persistence

export async function upsertCustomerRecord(
  userId: string,
  customer: Customer
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  const exists = ws.customers.some((c) => c.id === customer.id);
  ws.customers = exists
    ? ws.customers.map((c) => (c.id === customer.id ? customer : c))
    : [customer, ...ws.customers];
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('customers')
      .upsert(mapCustomerToRow(customer, userId, true));
    if (error) {
      if (isMissingColumnError(error.message)) {
        const fallback = await supabase
          .from('customers')
          .upsert(mapCustomerToRow(customer, userId, false));
        if (fallback.error) return fallback.error.message;
        return null;
      }
      return error.message;
    }
  }
  return null;
}

export async function deleteCustomerRecord(
  userId: string,
  customerId: string
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.customers = ws.customers.filter((c) => c.id !== customerId);
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const authErr = await authorizeServerAction('customers.delete');
    if (authErr) return authErr;
    const { error } = await supabase
      .from('customers')
      .delete()
      .eq('id', customerId)
      .eq('user_id', userId);
    if (error) return error.message;
  }
  return null;
}

export interface VerifyStaffPinResult {
  ok: boolean;
  token?: string;
  employeeId?: string;
  role?: Employee['role'];
  expiresAt?: string;
  error?: string;
}

async function cacheVerifiedEmployeePinHash(
  userId: string,
  employeeId: string,
  cleanPin: string
): Promise<void> {
  try {
    const ws = await loadLocalWorkspaceAsync(userId);
    const idx = ws.employees.findIndex((e) => e.id === employeeId);
    if (idx === -1) return;
    const target = ws.employees[idx];
    if (
      target.pinHash &&
      !isDemoFixturePinHash(target.pinHash) &&
      (await verifyPinHashAsync(cleanPin, target.pinHash))
    ) {
      return;
    }
    const nextHash = await hashPinAsync(cleanPin);
    ws.employees = ws.employees.map((e) =>
      e.id === employeeId ? { ...e, pinHash: nextHash, hasPin: true } : e
    );
    await saveLocalWorkspaceAsync(userId, ws);
  } catch {
    // non-fatal local PIN cache failure
  }
}

export async function verifyStaffPinRecord(
  userId: string,
  pin: string,
  targetEmployeeId?: string
): Promise<VerifyStaffPinResult> {
  const cleanPin = pin.trim();
  if (!isValidPinFormat(cleanPin)) {
    return { ok: false, error: 'PIN must be exactly 4 numeric digits.' };
  }

  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isSupabaseConfigured && supabase && !isDemoContext(userId) && !browserOffline) {
    const accessToken = await getSupabaseAccessToken();
    if (accessToken && typeof fetch === 'function') {
      try {
        const resp = await fetch(resolveApiUrl('/api/staff/verify-pin'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            pin: cleanPin,
            employeeId: targetEmployeeId || undefined,
          }),
        });
        if (resp.status !== 404 && resp.status < 500 && isJsonApiResponse(resp)) {
          const data = (await resp.json().catch(() => ({}))) as VerifyStaffPinResult;
          if (resp.ok && data.ok && data.token && data.employeeId && data.role) {
            setStaffSessionHeaderToken(data.token);
            await cacheVerifiedEmployeePinHash(userId, data.employeeId, cleanPin);
            return data;
          }
          return { ok: false, error: data.error || 'Invalid or inactive staff PIN.' };
        }
      } catch {
        // Fallback to direct Postgres SECURITY DEFINER RPC
      }
    }

    let fellBackToOfflineDueToNetwork = false;
    try {
      const { data, error } = await supabase.rpc('verify_staff_pin', {
        p_pin: cleanPin,
        p_employee_id: targetEmployeeId ?? null,
      });
      if (error && /PGRST202|Could not find the function/i.test(error.message)) {
        // Never fall back to reading pin_hash/pin_code directly from client PostgREST.
        return {
          ok: false,
          error:
            'Server-side Staff PIN verification is unavailable. Please deploy /api/staff/verify-pin or apply the verify_staff_pin database migration.',
        };
      } else if (error) {
        if (isNetworkLossError(error.message)) {
          fellBackToOfflineDueToNetwork = true;
        } else {
          return { ok: false, error: error.message };
        }
      } else {
        const result = (data ?? {}) as VerifyStaffPinResult;
        if (!result.ok || !result.token || !result.employeeId || !result.role) {
          return { ok: false, error: result.error || 'Invalid or inactive staff PIN.' };
        }
        setStaffSessionHeaderToken(result.token);
        await cacheVerifiedEmployeePinHash(userId, result.employeeId, cleanPin);
        return result;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (isNetworkLossError(msg) || !msg) {
        fellBackToOfflineDueToNetwork = true;
      } else {
        return { ok: false, error: msg };
      }
    }

    if (!fellBackToOfflineDueToNetwork) {
      return { ok: false, error: 'Invalid or inactive staff PIN.' };
    }
  }

  await migrateLegacyLocalPins(userId);
  const ws = await loadLocalWorkspaceAsync(userId);
  const allowDemoPins = userId === 'demo-shopkeeper-1';
  const candidates = ws.employees.filter(
    (e) =>
      e.isActive &&
      (!targetEmployeeId || e.id === targetEmployeeId) &&
      (allowDemoPins || !e.isDemoFixturePin)
  );
  for (const emp of candidates) {
    if (
      emp.pinHash &&
      (allowDemoPins || !isDemoFixturePinHash(emp.pinHash)) &&
      (await verifyPinHashAsync(cleanPin, emp.pinHash))
    ) {
      const token = `local_${emp.role}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 10)}`;
      const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
      setStaffSessionHeaderToken(token);
      return {
        ok: true,
        token,
        employeeId: emp.id,
        role: emp.role,
        expiresAt,
      };
    }
  }
  return { ok: false, error: 'Invalid or inactive staff PIN.' };
}

export interface SetupInitialAdminResult {
  ok: boolean;
  employee?: Employee;
  session?: StaffSessionInfo;
  error?: string;
}

export async function setupInitialAdminRecord(
  userId: string,
  input: { name: string; phone?: string; pin: string }
): Promise<SetupInitialAdminResult> {
  const cleanName = input.name.trim();
  const cleanPhone = (input.phone ?? '').trim();
  const cleanPin = input.pin.trim();

  if (!cleanName || cleanName.length > 80) {
    return { ok: false, error: 'Please enter a valid Admin name.' };
  }
  if (!isValidPinFormat(cleanPin)) {
    return { ok: false, error: 'PIN must be exactly 4 numeric digits.' };
  }

  const ws = await loadLocalWorkspaceAsync(userId);
  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isSupabaseConfigured && supabase && !isDemoContext(userId) && !browserOffline) {
    const localAdminHash = await hashPinAsync(cleanPin);
    const accessToken = await getSupabaseAccessToken();
    if (accessToken && typeof fetch === 'function') {
      try {
        const resp = await fetch(resolveApiUrl('/api/staff/bootstrap-admin'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            name: cleanName,
            phone: cleanPhone,
            pin: cleanPin,
          }),
        });
        if (resp.status !== 404 && resp.status < 500 && isJsonApiResponse(resp)) {
          const data = (await resp.json().catch(() => ({}))) as {
            ok?: boolean;
            employee?: Employee;
            session?: StaffSessionInfo;
            error?: string;
          };
          if (resp.ok && data.ok && data.employee && data.session) {
            const createdEmp: Employee = {
              ...data.employee,
              pinHash: localAdminHash,
              hasPin: true,
            };
            const existsLocally = ws.employees.some((e) => e.id === createdEmp.id);
            ws.employees = existsLocally
              ? ws.employees.map((e) => (e.id === createdEmp.id ? createdEmp : e))
              : [...ws.employees, createdEmp];
            await saveLocalWorkspaceAsync(userId, ws);
            setStaffSessionHeaderToken(data.session.token);
            return { ok: true, employee: createdEmp, session: data.session };
          }
          return {
            ok: false,
            error: data.error || 'Failed to save initial Admin PIN.',
          };
        }
      } catch {
        // Fallback to direct RPC / Supabase check below
      }
    }

    // Direct Supabase fallback if Express route is unavailable
    const liveLookup = await fetchEmployeesWithSchemaFallback(supabase, userId);
    if (liveLookup.error) {
      return { ok: false, error: liveLookup.error.message };
    }
    const mappedLive = (liveLookup.data ?? []).map((r) =>
      mapEmployeeFromRow(r as Record<string, unknown>)
    );
    if (hasConfiguredAdmin(mappedLive)) {
      return {
        ok: false,
        error: 'An active Store Admin PIN is already configured. Sign in with your Admin PIN.',
      };
    }

    const existingUnpinnedAdmin = mappedLive.find(
      (e) => e.role === 'admin' && e.isActive && !e.hasPin
    );
    const targetId = existingUnpinnedAdmin?.id || `${userId.slice(0, 8)}-emp-admin`;
    const createdAt = existingUnpinnedAdmin?.createdAt || new Date().toISOString();

    const { error: setErr } = await supabase.rpc('set_staff_pin', {
      p_employee_id: targetId,
      p_name: cleanName,
      p_role: 'admin',
      p_phone: cleanPhone,
      p_pin: cleanPin,
      p_is_active: true,
    });
    if (setErr) {
      if (!/PGRST202|Could not find the function/i.test(setErr.message)) {
        if (setErr.code === '42501' || /Only an authenticated Admin/i.test(setErr.message)) {
          return {
            ok: false,
            error:
              'Initial Admin setup for stores with existing staff requires the backend /api/staff/bootstrap-admin endpoint to be active.',
          };
        }
        return { ok: false, error: setErr.message };
      }
      const pbkdf2Hash = localAdminHash;
      let upErr: { code?: string; message: string } | null = null;
      if (liveLookup.supportsPinHashColumn) {
        const resUp = await supabase.from('employees').upsert(
          {
            id: targetId,
            user_id: userId,
            name: cleanName,
            phone: cleanPhone,
            role: 'admin',
            pin_code: REDACTED_PIN_SENTINEL,
            pin_hash: pbkdf2Hash,
            pin_updated_at: new Date().toISOString(),
            is_active: true,
            created_at: createdAt,
          },
          { onConflict: 'id' }
        );
        upErr = resUp.error;
      }
      if (!liveLookup.supportsPinHashColumn || isMissingEmployeeColumnError(upErr)) {
        const legacyUp = await supabase.from('employees').upsert(
          {
            id: targetId,
            user_id: userId,
            name: cleanName,
            phone: cleanPhone,
            role: 'admin',
            pin_code: pbkdf2Hash,
            is_active: true,
            created_at: createdAt,
          },
          { onConflict: 'id' }
        );
        upErr = legacyUp.error;
      }
      if (upErr) return { ok: false, error: upErr.message };
      const empRecord: Employee = {
        id: targetId,
        name: cleanName,
        phone: cleanPhone,
        role: 'admin',
        pinHash: pbkdf2Hash,
        hasPin: true,
        isActive: true,
        createdAt,
      };
      const session: StaffSessionInfo = {
        token: `sbz_local_admin_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        employeeId: targetId,
        role: 'admin',
        expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
      };
      ws.employees = ws.employees.some((e) => e.id === targetId)
        ? ws.employees.map((e) => (e.id === targetId ? empRecord : e))
        : [...ws.employees, empRecord];
      await saveLocalWorkspaceAsync(userId, ws);
      setStaffSessionHeaderToken(session.token);
      return { ok: true, employee: empRecord, session };
    }

    const verified = await verifyStaffPinRecord(userId, cleanPin, targetId);
    if (!verified.ok || !verified.token || !verified.employeeId || !verified.role || !verified.expiresAt) {
      return { ok: false, error: verified.error || 'Admin PIN created, but failed to verify session.' };
    }
    const empRecord: Employee = {
      id: targetId,
      name: cleanName,
      phone: cleanPhone,
      role: 'admin',
      pinHash: localAdminHash,
      hasPin: true,
      isActive: true,
      createdAt,
    };
    const session: StaffSessionInfo = {
      token: verified.token,
      employeeId: verified.employeeId,
      role: verified.role,
      expiresAt: verified.expiresAt,
    };
    ws.employees = ws.employees.some((e) => e.id === targetId)
      ? ws.employees.map((e) => (e.id === targetId ? empRecord : e))
      : [...ws.employees, empRecord];
    await saveLocalWorkspaceAsync(userId, ws);
    setStaffSessionHeaderToken(session.token);
    return { ok: true, employee: empRecord, session };
  }

  // Local / Offline mode: verify no Admin PIN exists, hash PIN with PBKDF2, and store without removing existing employees
  if (hasConfiguredAdmin(ws.employees)) {
    return {
      ok: false,
      error: 'An active Store Admin PIN is already configured. Sign in with your Admin PIN.',
    };
  }
  const existingUnpinnedAdmin = ws.employees.find(
    (e) => e.role === 'admin' && e.isActive && !e.hasPin
  );
  const targetId = existingUnpinnedAdmin?.id || `${userId.slice(0, 8)}-emp-admin`;
  const createdAt = existingUnpinnedAdmin?.createdAt || new Date().toISOString();
  const pinHash = await hashPinAsync(cleanPin);

  const nextAdmin: Employee = {
    id: targetId,
    name: cleanName,
    phone: cleanPhone,
    role: 'admin',
    pinHash,
    hasPin: true,
    isActive: true,
    createdAt,
  };

  ws.employees = existingUnpinnedAdmin
    ? ws.employees.map((e) => (e.id === targetId ? nextAdmin : e))
    : [...ws.employees, nextAdmin];
  await saveLocalWorkspaceAsync(userId, ws);

  const session: StaffSessionInfo = {
    token: `local_admin_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    employeeId: targetId,
    role: 'admin',
    expiresAt: new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
  };
  setStaffSessionHeaderToken(session.token);
  return { ok: true, employee: nextAdmin, session };
}

export interface SaveEmployeeInput {
  id: string;
  name: string;
  phone: string;
  role: Employee['role'];
  pin?: string;
  isActive: boolean;
  branchId?: string;
  shiftAssignment?: string;
  customPermissions?: string[];
  createdAt: string;
}

export async function saveEmployeeRecord(
  userId: string,
  input: SaveEmployeeInput
): Promise<{ employee?: Employee; error: string | null }> {
  const cleanPin = (input.pin ?? '').trim();
  if (cleanPin && !isValidPinFormat(cleanPin)) {
    return { error: 'PIN must be exactly 4 numeric digits.' };
  }

  const ws = await loadLocalWorkspaceAsync(userId);
  const existing = ws.employees.find((e) => e.id === input.id);
  if (!existing && !cleanPin) {
    return { error: 'A 4-digit PIN is required for new staff members.' };
  }

  let nextPinHash = existing?.pinHash ?? '';
  if (cleanPin) {
    const others = ws.employees.filter((e) => e.id !== input.id);
    for (const other of others) {
      if (other.pinHash && (await verifyPinHashAsync(cleanPin, other.pinHash))) {
        return { error: 'This 4-digit PIN is already assigned to another staff member.' };
      }
    }
    nextPinHash = await hashPinAsync(cleanPin);
  }

  const nextEmployee: Employee = {
    id: input.id,
    name: input.name.trim(),
    phone: input.phone.trim(),
    role: input.role,
    pinHash: nextPinHash,
    hasPin: Boolean(existing?.hasPin || cleanPin || nextPinHash),
    isActive: input.isActive,
    branchId: input.branchId,
    shiftAssignment: input.shiftAssignment,
    customPermissions: input.customPermissions,
    createdAt: existing?.createdAt ?? input.createdAt,
  };

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const accessToken = await getSupabaseAccessToken();
    const staffToken = getStaffSessionHeaderToken();
    if (accessToken && typeof fetch === 'function') {
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${accessToken}`,
        };
        if (staffToken) headers['x-staff-session'] = staffToken;
        const resp = await fetch(resolveApiUrl('/api/staff/save-employee'), {
          method: 'POST',
          headers,
          body: JSON.stringify({
            id: nextEmployee.id,
            name: nextEmployee.name,
            phone: nextEmployee.phone,
            role: nextEmployee.role,
            pin: cleanPin || undefined,
            isActive: nextEmployee.isActive,
            branchId: nextEmployee.branchId,
            shiftAssignment: nextEmployee.shiftAssignment,
            customPermissions: nextEmployee.customPermissions,
          }),
        });
        if (resp.status !== 404 && resp.status < 500 && isJsonApiResponse(resp)) {
          const body = (await resp.json().catch(() => ({}))) as { error?: string };
          if (!resp.ok) {
            return { error: body.error || 'Failed to save employee.' };
          }
          ws.employees = existing
            ? ws.employees.map((e) => (e.id === nextEmployee.id ? nextEmployee : e))
            : [...ws.employees, nextEmployee];
          await saveLocalWorkspaceAsync(userId, ws);
          return { employee: nextEmployee, error: null };
        }
      } catch {
        // Fallback to direct RPC
      }
    }

    const { error: rpcErr } = await supabase.rpc('set_staff_pin', {
      p_employee_id: nextEmployee.id,
      p_name: nextEmployee.name,
      p_role: nextEmployee.role,
      p_phone: nextEmployee.phone,
      p_pin: cleanPin || null,
      p_is_active: nextEmployee.isActive,
    });
    if (rpcErr) {
      if (!/PGRST202|Could not find the function/i.test(rpcErr.message)) {
        return { error: rpcErr.message };
      }
      if (!cleanPin && existing) {
        const { error: patchErr } = await supabase
          .from('employees')
          .update({
            name: nextEmployee.name,
            phone: nextEmployee.phone,
            role: nextEmployee.role,
            is_active: nextEmployee.isActive,
          })
          .eq('id', nextEmployee.id)
          .eq('user_id', userId);
        if (patchErr) return { error: patchErr.message };
      } else {
        const resUp = await supabase.from('employees').upsert(
          {
            id: nextEmployee.id,
            user_id: userId,
            name: nextEmployee.name,
            phone: nextEmployee.phone,
            role: nextEmployee.role,
            pin_code: REDACTED_PIN_SENTINEL,
            pin_hash: nextPinHash,
            pin_updated_at: new Date().toISOString(),
            is_active: nextEmployee.isActive,
            created_at: nextEmployee.createdAt,
          },
          { onConflict: 'id' }
        );
        if (resUp.error) {
          if (!isMissingEmployeeColumnError(resUp.error)) {
            return { error: resUp.error.message };
          }
          const legacyUp = await supabase.from('employees').upsert(
            {
              id: nextEmployee.id,
              user_id: userId,
              name: nextEmployee.name,
              phone: nextEmployee.phone,
              role: nextEmployee.role,
              pin_code: nextPinHash,
              is_active: nextEmployee.isActive,
              created_at: nextEmployee.createdAt,
            },
            { onConflict: 'id' }
          );
          if (legacyUp.error) return { error: legacyUp.error.message };
        }
      }
    }
  }

  ws.employees = existing
    ? ws.employees.map((e) => (e.id === nextEmployee.id ? nextEmployee : e))
    : [...ws.employees, nextEmployee];
  await saveLocalWorkspaceAsync(userId, ws);
  return { employee: nextEmployee, error: null };
}

export async function deleteEmployeeRecord(
  userId: string,
  employeeId: string
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  const target = ws.employees.find((e) => e.id === employeeId);
  if (
    target?.role === 'admin' &&
    ws.employees.filter((e) => e.role === 'admin' && e.isActive).length <= 1
  ) {
    return 'Cannot remove the only active store admin.';
  }

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const accessToken = await getSupabaseAccessToken();
    const staffToken = getStaffSessionHeaderToken();
    if (accessToken && typeof fetch === 'function') {
      try {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${accessToken}`,
        };
        if (staffToken) headers['x-staff-session'] = staffToken;
        const resp = await fetch(
          resolveApiUrl(`/api/staff/${encodeURIComponent(employeeId)}`),
          {
            method: 'DELETE',
          headers,
        });
        if (resp.status !== 404 && resp.status < 500 && isJsonApiResponse(resp)) {
          const body = (await resp.json().catch(() => ({}))) as { error?: string };
          if (!resp.ok) {
            return body.error || 'Failed to delete employee.';
          }
          ws.employees = ws.employees.filter((e) => e.id !== employeeId);
          saveLocalWorkspace(userId, ws);
          return null;
        }
      } catch {
        // Fallback to direct RPC
      }
    }

    const { error: rpcErr } = await supabase.rpc('delete_staff_member', {
      p_employee_id: employeeId,
    });
    if (rpcErr) {
      if (!/PGRST202|Could not find the function/i.test(rpcErr.message)) {
        return rpcErr.message;
      }
      const { error: delErr } = await supabase
        .from('employees')
        .delete()
        .eq('id', employeeId)
        .eq('user_id', userId);
      if (delErr) return delErr.message;
    }
  }

  ws.employees = ws.employees.filter((e) => e.id !== employeeId);
  saveLocalWorkspace(userId, ws);
  return null;
}

export async function ensureOwnerStaffRlsSession(): Promise<boolean> {
  if (isDemoModeActive()) return true;
  if (!isSupabaseConfigured || !supabase) return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const accessToken = await getSupabaseAccessToken();
  if (!accessToken || typeof fetch !== 'function') return false;

  try {
    const resp = await fetch(resolveApiUrl('/api/staff/owner-session'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!resp.ok || !isJsonApiResponse(resp)) return false;
    const data = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      session?: { token?: string } | null;
    };
    if (data.ok && data.session?.token) {
      setStaffSessionHeaderToken(data.session.token);
      return true;
    }
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

export async function upsertStoreSettingsRecord(
  userId: string,
  settings: StoreSettings
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.storeSettings = settings;
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const withLock = await supabase
      .from('store_settings')
      .upsert(mapStoreSettingsToRow(settings, userId, 'staff_lock'));
    if (!withLock.error) return null;
    if (!isMissingColumnError(withLock.error.message)) {
      return withLock.error.message;
    }
    const first = await supabase
      .from('store_settings')
      .upsert(mapStoreSettingsToRow(settings, userId, 'omnichannel'));
    if (first.error) {
      if (isMissingColumnError(first.error.message)) {
        const ext = await supabase
          .from('store_settings')
          .upsert(mapStoreSettingsToRow(settings, userId, 'extended'));
        if (!ext.error) return null;
        if (isMissingColumnError(ext.error.message)) {
          const wallets = await supabase
            .from('store_settings')
            .upsert(mapStoreSettingsToRow(settings, userId, 'wallets'));
          if (!wallets.error) return null;
          if (isMissingColumnError(wallets.error.message)) {
            const core = await supabase
              .from('store_settings')
              .upsert(mapStoreSettingsToRow(settings, userId, 'core'));
            if (core.error) return core.error.message;
            return null;
          }
          return wallets.error.message;
        }
        return ext.error.message;
      }
      return first.error.message;
    }
  }
  return null;
}

export async function fetchLatestCustomersForPos(userId: string): Promise<{
  customers: Customer[];
  udhaarCustomers: UdhaarCustomer[];
} | null> {
  if (!isSupabaseConfigured || !supabase || isDemoContext(userId)) return null;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return null;

  try {
    const [crmRes, khataRes] = await Promise.all([
      supabase
        .from('customers')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      supabase
        .from('udhaar_customers')
        .select('*')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
    ]);

    if (crmRes.error || khataRes.error) return null;

    const customers = (crmRes.data ?? []).map((r) =>
      mapCustomerFromRow(r as Record<string, unknown>)
    );
    const udhaarCustomers = (khataRes.data ?? []).map((r) =>
      mapUdhaarCustomerFromRow(r as Record<string, unknown>)
    );

    const ws = loadLocalWorkspace(userId);
    if (customers.length > 0 || ws.customers.length === 0) {
      ws.customers = customers;
    }
    if (udhaarCustomers.length > 0 || ws.udhaarCustomers.length === 0) {
      ws.udhaarCustomers = udhaarCustomers;
    }
    saveLocalWorkspace(userId, ws);

    return { customers: ws.customers, udhaarCustomers: ws.udhaarCustomers };
  } catch {
    return null;
  }
}

export async function resetUserDemoWorkspace(
  userId: string,
  shopName?: string
): Promise<ShopkeeperWorkspaceData> {
  const demoData = buildStarterWorkspace(userId, true, shopName);
  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isDemoContext(userId)) {
    await saveOfflineQueueAsync([], DEMO_USER_ID);
    await saveLocalWorkspaceAsync(DEMO_USER_ID, demoData);
    return demoData;
  }

  if (isSupabaseConfigured && supabase && !browserOffline) {
    const authErr = await authorizeServerAction('workspace.reset');
    if (authErr) {
      const currentCloud = await fetchWorkspaceData(userId, shopName).catch(
        () => loadLocalWorkspace(userId, shopName)
      );
      return {
        ...currentCloud,
        cloudSyncError: authErr,
      };
    }

    const failWithCurrentCloudState = async (message: string) => {
      const currentCloud = await fetchWorkspaceData(userId, shopName).catch(
        () => loadLocalWorkspace(userId, shopName)
      );
      return {
        ...currentCloud,
        cloudSyncError: message,
      };
    };

    // Tier 1: Delete child tables first
    const delResults = await Promise.all([
      supabase.from('purchase_items').delete().eq('user_id', userId),
      supabase.from('inventory_adjustments').delete().eq('user_id', userId),
      supabase.from('udhaar_entries').delete().eq('user_id', userId),
    ]);
    const delErr1 = delResults.find((r) => r.error)?.error;
    if (delErr1) return failWithCurrentCloudState(delErr1.message);

    // Tier 2: Delete intermediate parent tables (employees deleted here triggers cascade delete of old staff_sessions;
    // since employees is now empty, Tier 4-6 inserts pass is_staff_role_in bootstrap rule until Tier 7 re-creates staff)
    const delResults2 = await Promise.all([
      supabase.from('purchases').delete().eq('user_id', userId),
      supabase.from('udhaar_customers').delete().eq('user_id', userId),
      supabase.from('orders').delete().eq('user_id', userId),
      supabase.from('products').delete().eq('user_id', userId),
      supabase.from('customers').delete().eq('user_id', userId),
      supabase.from('employees').delete().eq('user_id', userId),
      supabase.from('expenses').delete().eq('user_id', userId),
    ]);
    const delErr2 = delResults2.find((r) => r.error)?.error;
    if (delErr2) return failWithCurrentCloudState(delErr2.message);
    setStaffSessionHeaderToken(null);

    // Tier 3: Delete vendors (parent of purchases)
    const delVend = await supabase.from('vendors').delete().eq('user_id', userId);
    if (delVend.error) return failWithCurrentCloudState(delVend.error.message);

    // Tier 4: Insert independent root/parent tables in parallel (employees seeded in Tier 7 with hashed PINs)
    const tier4Results = await Promise.all([
      upsertProductsCompat(userId, demoData.products),
      supabase
        .from('orders')
        .insert(demoData.orders.map((o) => mapOrderToRow(o, userId))),
      insertUdhaarCustomersCompat(userId, demoData.udhaarCustomers),
      supabase
        .from('vendors')
        .insert(demoData.vendors.map((v) => mapVendorToRow(v, userId))),
      demoData.customers.length > 0
        ? supabase
            .from('customers')
            .insert(demoData.customers.map((c) => mapCustomerToRow(c, userId)))
        : Promise.resolve({ error: null }),
      supabase
        .from('store_settings')
        .upsert(mapStoreSettingsToRow(demoData.storeSettings, userId)),
      demoData.expenses.length > 0
        ? supabase
            .from('expenses')
            .insert(demoData.expenses.map((e) => mapExpenseToRow(e, userId)))
        : Promise.resolve({ error: null }),
    ]);
    const tier4Err = tier4Results.find((r) => r.error)?.error;
    if (tier4Err) return failWithCurrentCloudState(tier4Err.message);

    // Tier 5: Insert child tables that reference Tier 4 parents
    const tier5Results = await Promise.all([
      demoData.udhaarEntries.length > 0
        ? supabase.from('udhaar_entries').insert(
            demoData.udhaarEntries.map((e) => ({
              id: e.id,
              user_id: userId,
              customer_id: e.customerId,
              type: e.type,
              amount: e.amount,
              note: e.note,
              receipt_number: e.receiptNumber ?? null,
              created_at: e.createdAt,
            }))
          )
        : Promise.resolve({ error: null }),
      insertPurchasesCompat(userId, demoData.purchases),
      demoData.inventoryAdjustments.length > 0
        ? insertAdjustmentsCompat(userId, demoData.inventoryAdjustments)
        : Promise.resolve({ error: null }),
    ]);
    const tier5Err = tier5Results.find((r) => r.error)?.error;
    if (tier5Err) return failWithCurrentCloudState(tier5Err.message);

    // Tier 6: Insert grandchild purchase_items (depends on purchases)
    const allPurchaseItems = demoData.purchases.flatMap((p) => p.items);
    if (allPurchaseItems.length > 0) {
      const insPurItems = await insertPurchaseItemsCompat(
        userId,
        allPurchaseItems
      );
      if (insPurItems.error) {
        return failWithCurrentCloudState(insPurItems.error.message);
      }
    }

    // Tier 7: Seed demo employees via set_staff_pin RPC so Postgres hashes default PINs
    const demoPinBySuffix: Array<{ emp: Employee; pin: string }> = demoData.employees.map(
      (emp) => ({
        emp,
        pin: emp.role === 'admin' ? '1234' : emp.role === 'manager' ? '2222' : '1111',
      })
    );
    for (const item of demoPinBySuffix) {
      const { error: rpcErr } = await supabase.rpc('set_staff_pin', {
        p_employee_id: item.emp.id,
        p_name: item.emp.name,
        p_role: item.emp.role,
        p_phone: item.emp.phone,
        p_pin: item.pin,
        p_is_active: item.emp.isActive,
      });
      if (rpcErr) {
        if (/PGRST202|Could not find the function/i.test(rpcErr.message)) {
          const { error: fallbackErr } = await supabase
            .from('employees')
            .upsert(mapEmployeeToRow(item.emp, userId), { onConflict: 'id' });
          if (fallbackErr) return failWithCurrentCloudState(fallbackErr.message);
        } else {
          return failWithCurrentCloudState(rpcErr.message);
        }
      }
    }

    // Re-authenticate owner session token cleanly after reset
    const adminEmp = demoData.employees.find((e) => e.role === 'admin');
    const verifiedSession = adminEmp
      ? await verifyStaffPinRecord(userId, '1234', adminEmp.id)
      : null;

    saveLocalWorkspace(userId, demoData);
    return {
      ...demoData,
      cloudSyncError: null,
      isOffline: false,
      refreshedStaffSession:
        verifiedSession?.ok &&
        verifiedSession.token &&
        verifiedSession.employeeId &&
        verifiedSession.role &&
        verifiedSession.expiresAt
          ? {
              token: verifiedSession.token,
              employeeId: verifiedSession.employeeId,
              role: verifiedSession.role,
              expiresAt: verifiedSession.expiresAt,
            }
          : null,
    };
  }

  saveLocalWorkspace(userId, demoData);
  return { ...demoData, cloudSyncError: null, isOffline: browserOffline };
}

// Phase 5: Shop Expenses Persistence

export async function upsertExpenseRecord(
  userId: string,
  expense: ExpenseRecord
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  const exists = ws.expenses.some((e) => e.id === expense.id);
  ws.expenses = exists
    ? ws.expenses.map((e) => (e.id === expense.id ? expense : e))
    : [expense, ...ws.expenses];
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('expenses')
      .upsert(mapExpenseToRow(expense, userId, true));
    if (error) {
      if (isMissingColumnError(error.message)) {
        const fallback = await supabase
          .from('expenses')
          .upsert(mapExpenseToRow(expense, userId, false));
        if (fallback.error) return fallback.error.message;
        return null;
      }
      return error.message;
    }
  }
  return null;
}

export async function deleteExpenseRecord(
  userId: string,
  expenseId: string
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.expenses = ws.expenses.filter((e) => e.id !== expenseId);
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error } = await supabase
      .from('expenses')
      .delete()
      .eq('id', expenseId)
      .eq('user_id', userId);
    if (error) return error.message;
  }
  return null;
}

// Phase 5: SaaS Subscriptions & Super Admin Control

function loadLocalSubscriptions(): SubscriptionRecord[] {
  try {
    const raw = globalThis.localStorage?.getItem(LOCAL_SUBSCRIPTIONS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed as SubscriptionRecord[];
    }
  } catch {
    // ignore
  }
  return [];
}

async function loadLocalSubscriptionsAsync(): Promise<SubscriptionRecord[]> {
  const fromIdb = await idbGetItem<SubscriptionRecord[]>(LOCAL_SUBSCRIPTIONS_KEY);
  if (Array.isArray(fromIdb) && fromIdb.length > 0) {
    try {
      globalThis.localStorage?.setItem(
        LOCAL_SUBSCRIPTIONS_KEY,
        JSON.stringify(fromIdb)
      );
    } catch {
      // ignore
    }
    return fromIdb;
  }
  const fromLs = loadLocalSubscriptions();
  if (fromLs.length > 0) {
    await idbSetItemDetailed(LOCAL_SUBSCRIPTIONS_KEY, fromLs);
  }
  return fromLs;
}

function saveLocalSubscriptions(list: SubscriptionRecord[]): void {
  try {
    globalThis.localStorage?.setItem(LOCAL_SUBSCRIPTIONS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
  void idbSetItemDetailed(LOCAL_SUBSCRIPTIONS_KEY, list);
}

async function saveLocalSubscriptionsAsync(list: SubscriptionRecord[]): Promise<void> {
  try {
    globalThis.localStorage?.setItem(LOCAL_SUBSCRIPTIONS_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
  await idbSetItemDetailed(LOCAL_SUBSCRIPTIONS_KEY, list);
}

function createTrialSubscription(
  userId: string,
  email: string,
  shopName?: string
): SubscriptionRecord {
  const now = new Date();
  const expires = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
  return {
    userId,
    email: email.trim().toLowerCase(),
    shopName: shopName || 'Khaas Retail',
    planName: '30-Day Free Trial',
    expiresAt: expires.toISOString(),
    isBlocked: false,
    createdAt: now.toISOString(),
    updatedAt: now.toISOString(),
  };
}

export async function ensureUserSubscription(
  userId: string,
  email: string,
  shopName?: string
): Promise<{ subscription: SubscriptionRecord; syncError: string | null }> {
  if (isDemoContext(userId)) {
    return { subscription: buildDemoSubscription(), syncError: null };
  }
  const localSubs = await loadLocalSubscriptionsAsync();
  const cached = localSubs.find((s) => s.userId === userId);
  const browserOffline =
    typeof navigator !== 'undefined' && navigator.onLine === false;

  if (isSupabaseConfigured && supabase && !browserOffline) {
    try {
      const { data, error } = await supabase
        .from('subscriptions')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (error) {
        const fallback = cached ?? createTrialSubscription(userId, email, shopName);
        if (!cached) await saveLocalSubscriptionsAsync([...localSubs, fallback]);
        return {
          subscription: fallback,
          syncError: isNetworkLossError(error.message) ? null : error.message,
        };
      }

      if (data) {
        const mapped = mapSubscriptionFromRow(data as Record<string, unknown>);
        const nextLocal = localSubs.some((s) => s.userId === mapped.userId)
          ? localSubs.map((s) => (s.userId === mapped.userId ? mapped : s))
          : [...localSubs, mapped];
        await saveLocalSubscriptionsAsync(nextLocal);
        return { subscription: mapped, syncError: null };
      }

      // First-time signup/login: provision initial 30-day Trial strictly via trusted server endpoint or DB RPC.
      // Direct client INSERT into public.subscriptions is forbidden.
      const accessToken = await getSupabaseAccessToken();
      if (accessToken && typeof fetch === 'function') {
        try {
          const resp = await fetch(resolveApiUrl('/api/subscriptions/ensure'), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`,
            },
          });
          if (resp.status !== 404 && resp.status < 500 && isJsonApiResponse(resp)) {
            const body = (await resp.json().catch(() => ({}))) as {
              ok?: boolean;
              subscription?: Record<string, unknown>;
              error?: string;
            };
            if (resp.ok && body.subscription) {
              const mapped = mapSubscriptionFromRow(body.subscription);
              const nextLocal = [...localSubs.filter((s) => s.userId !== mapped.userId), mapped];
              await saveLocalSubscriptionsAsync(nextLocal);
              return { subscription: mapped, syncError: null };
            }
          }
        } catch {
          // Fall through to trusted SECURITY DEFINER RPC below
        }
      }

      const rpcRes = await supabase.rpc('provision_initial_trial_subscription');
      if (!rpcRes.error && rpcRes.data && typeof rpcRes.data === 'object') {
        const mapped = mapSubscriptionFromRow(rpcRes.data as Record<string, unknown>);
        const nextLocal = [...localSubs.filter((s) => s.userId !== mapped.userId), mapped];
        await saveLocalSubscriptionsAsync(nextLocal);
        return { subscription: mapped, syncError: null };
      }

      const initial = cached ?? createTrialSubscription(userId, email, shopName);
      const nextLocal = [...localSubs.filter((s) => s.userId !== initial.userId), initial];
      await saveLocalSubscriptionsAsync(nextLocal);
      return {
        subscription: initial,
        syncError:
          rpcRes.error && !isNetworkLossError(rpcRes.error.message)
            ? rpcRes.error.message
            : null,
      };
    } catch (err) {
      const fallback = cached ?? createTrialSubscription(userId, email, shopName);
      if (!cached) await saveLocalSubscriptionsAsync([...localSubs, fallback]);
      const msg = err instanceof Error ? err.message : '';
      return {
        subscription: fallback,
        syncError: isNetworkLossError(msg) ? null : msg,
      };
    }
  }

  const localRecord = cached ?? createTrialSubscription(userId, email, shopName);
  if (!cached) {
    await saveLocalSubscriptionsAsync([...localSubs, localRecord]);
  }
  return { subscription: localRecord, syncError: null };
}

export async function fetchAllSubscriptions(): Promise<{
  subscriptions: SubscriptionRecord[];
  auditLogs: SaasAuditLogEntry[];
  error: string | null;
}> {
  if (isDemoModeActive()) {
    return {
      subscriptions: [],
      auditLogs: [],
      error: 'SaaS Super Admin is disabled in Demo Mode.',
    };
  }
  if (isSupabaseConfigured && supabase) {
    const accessToken = await getSupabaseAccessToken();
    if (accessToken && typeof fetch === 'function') {
      try {
        const resp = await fetch(resolveApiUrl('/api/admin/subscriptions'), {
          method: 'GET',
          headers: { Authorization: `Bearer ${accessToken}` },
        });
        if (resp.status !== 404 && resp.status < 500) {
          const body = (await resp.json().catch(() => ({}))) as {
            subscriptions?: Record<string, unknown>[];
            auditLogs?: Record<string, unknown>[];
            error?: string;
          };
          if (!resp.ok) {
            return {
              subscriptions: [],
              auditLogs: [],
              error: body.error || 'Forbidden: explicit super_admin role required.',
            };
          }
          const mapped = (body.subscriptions ?? []).map((row) =>
            mapSubscriptionFromRow(row)
          );
          const mappedLogs = (body.auditLogs ?? []).map((row) =>
            mapSaasAuditLogFromRow(row)
          );
          saveLocalSubscriptions(mapped);
          return { subscriptions: mapped, auditLogs: mappedLogs, error: null };
        }
      } catch {
        // Fallback to RLS-protected direct Supabase query
      }
    }

    try {
      const { data, error } = await supabase
        .from('subscriptions')
        .select('*')
        .order('created_at', { ascending: false });

      if (error) {
        return {
          subscriptions: loadLocalSubscriptions(),
          auditLogs: [],
          error: isNetworkLossError(error.message) ? null : error.message,
        };
      }

      const mapped = (data ?? []).map((row) =>
        mapSubscriptionFromRow(row as Record<string, unknown>)
      );
      saveLocalSubscriptions(mapped);
      return { subscriptions: mapped, auditLogs: [], error: null };
    } catch (err) {
      return {
        subscriptions: loadLocalSubscriptions(),
        auditLogs: [],
        error: err instanceof Error ? err.message : 'Unable to load subscriptions.',
      };
    }
  }

  return { subscriptions: loadLocalSubscriptions(), auditLogs: [], error: null };
}

export type AdminSubscriptionAction =
  | 'extend_30_days'
  | 'extend_1_year'
  | 'toggle_block'
  | 'activate'
  | 'suspend'
  | 'block'
  | 'unblock';

export async function adminUpdateSubscription(
  targetUserId: string,
  action: AdminSubscriptionAction,
  currentRecord: SubscriptionRecord,
  options?: { suspendedReason?: string }
): Promise<{
  updated: SubscriptionRecord;
  auditLog?: SaasAuditLogEntry;
  error: string | null;
}> {
  const now = new Date();
  const baseMs = Math.max(now.getTime(), new Date(currentRecord.expiresAt).getTime());

  let nextExpiresAt = currentRecord.expiresAt;
  let nextPlanName = currentRecord.planName;
  let nextStatus: ShopSubscriptionStatus =
    currentRecord.status ?? (currentRecord.isBlocked ? 'blocked' : 'active');
  let nextReason = currentRecord.suspendedReason;

  if (action === 'extend_30_days') {
    nextExpiresAt = new Date(baseMs + 30 * 24 * 60 * 60 * 1000).toISOString();
    nextStatus = 'active';
    nextReason = undefined;
    if (nextPlanName === '30-Day Free Trial') {
      nextPlanName = 'Monthly License';
    }
  } else if (action === 'extend_1_year') {
    nextExpiresAt = new Date(baseMs + 365 * 24 * 60 * 60 * 1000).toISOString();
    nextStatus = 'active';
    nextReason = undefined;
    nextPlanName = 'Annual License';
  } else if (action === 'toggle_block') {
    nextStatus = currentRecord.isBlocked ? 'active' : 'blocked';
    if (nextStatus === 'active') nextReason = undefined;
  } else if (action === 'activate' || action === 'unblock') {
    nextStatus = 'active';
    nextReason = undefined;
  } else if (action === 'suspend') {
    nextStatus = 'suspended';
    nextReason = options?.suspendedReason?.trim() || 'Suspended by SaaS Super Admin';
  } else if (action === 'block') {
    nextStatus = 'blocked';
    nextReason = options?.suspendedReason?.trim() || 'Blocked by SaaS Super Admin';
  }

  const nextBlocked = nextStatus !== 'active';

  const updated: SubscriptionRecord = {
    ...currentRecord,
    planName: nextPlanName,
    expiresAt: nextExpiresAt,
    isBlocked: nextBlocked,
    status: nextStatus,
    suspendedReason: nextReason,
    suspendedAt: nextBlocked ? now.toISOString() : undefined,
    updatedAt: now.toISOString(),
  };

  if (isDemoModeActive()) {
    return {
      updated: currentRecord,
      error: 'Subscription management is disabled in Demo Mode.',
    };
  }
  if (isSupabaseConfigured && supabase) {
    const accessToken = await getSupabaseAccessToken();
    if (!accessToken || typeof fetch !== 'function') {
      return {
        updated: currentRecord,
        error: 'Verified Super Admin server session is required to update subscriptions.',
      };
    }
    try {
      const resp = await fetch(
        resolveApiUrl(`/api/admin/subscriptions/${encodeURIComponent(targetUserId)}`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            planName: updated.planName,
            expiresAt: updated.expiresAt,
            isBlocked: updated.isBlocked,
            status: updated.status,
            suspendedReason: updated.suspendedReason ?? '',
            actionLabel: action,
          }),
        }
      );
      const body = (await resp.json().catch(() => ({}))) as {
        error?: string;
        auditLog?: Record<string, unknown>;
      };
      if (!resp.ok) {
        return {
          updated: currentRecord,
          error:
            body.error ||
            (resp.status >= 500 || resp.status === 404
              ? 'Subscription management API is temporarily unavailable.'
              : 'Forbidden: explicit super_admin role required.'),
        };
      }
      const localSubs = loadLocalSubscriptions();
      const nextLocal = localSubs.some((s) => s.userId === updated.userId)
        ? localSubs.map((s) => (s.userId === updated.userId ? updated : s))
        : [updated, ...localSubs];
      saveLocalSubscriptions(nextLocal);
      return {
        updated,
        auditLog: body.auditLog ? mapSaasAuditLogFromRow(body.auditLog) : undefined,
        error: null,
      };
    } catch {
      return {
        updated: currentRecord,
        error: 'Unable to reach subscription management API. No changes were saved.',
      };
    }
  }

  const localSubs = loadLocalSubscriptions();
  const nextLocal = localSubs.some((s) => s.userId === updated.userId)
    ? localSubs.map((s) => (s.userId === updated.userId ? updated : s))
    : [updated, ...localSubs];
  saveLocalSubscriptions(nextLocal);

  return { updated, error: null };
}

export async function adminUpdateSubscriptionMeta(
  targetUserId: string,
  patch: {
    planName?: string;
    maxBranches?: number;
    maxEmployees?: number;
    status?: ShopSubscriptionStatus;
    suspendedReason?: string;
    paymentEntry?: NonNullable<SubscriptionRecord['paymentHistory']>[number];
    featureFlags?: TenantFeatureFlags;
    aiDailyLimit?: number | null;
  },
  currentRecord: SubscriptionRecord
): Promise<{
  updated: SubscriptionRecord;
  auditLog?: SaasAuditLogEntry;
  error: string | null;
}> {
  const nextHistory = patch.paymentEntry
    ? [patch.paymentEntry, ...(currentRecord.paymentHistory ?? [])]
    : currentRecord.paymentHistory ?? [];

  const nextStatus: ShopSubscriptionStatus =
    patch.status ??
    currentRecord.status ??
    (currentRecord.isBlocked ? 'blocked' : 'active');
  const nextBlocked = nextStatus !== 'active';
  const nextReason =
    nextStatus === 'active'
      ? undefined
      : patch.suspendedReason !== undefined
      ? patch.suspendedReason.trim()
      : currentRecord.suspendedReason;
  const nextFeatureFlags: TenantFeatureFlags =
    patch.featureFlags !== undefined
      ? { ...(currentRecord.featureFlags ?? {}), ...patch.featureFlags }
      : currentRecord.featureFlags ?? {};
  const nextAiDailyLimit: number | null =
    patch.aiDailyLimit !== undefined
      ? patch.aiDailyLimit
      : currentRecord.aiDailyLimit ?? null;

  const updated: SubscriptionRecord = {
    ...currentRecord,
    planName: patch.planName ?? currentRecord.planName,
    maxBranches: patch.maxBranches ?? currentRecord.maxBranches ?? 3,
    maxEmployees: patch.maxEmployees ?? currentRecord.maxEmployees ?? 15,
    status: nextStatus,
    isBlocked: nextBlocked,
    suspendedReason: nextReason,
    paymentHistory: nextHistory,
    featureFlags: nextFeatureFlags,
    aiDailyLimit: nextAiDailyLimit,
    updatedAt: new Date().toISOString(),
  };

  if (isDemoModeActive()) {
    return {
      updated: currentRecord,
      error: 'Subscription management is disabled in Demo Mode.',
    };
  }
  if (isSupabaseConfigured && supabase) {
    const accessToken = await getSupabaseAccessToken();
    if (!accessToken || typeof fetch !== 'function') {
      return {
        updated: currentRecord,
        error: 'Verified Super Admin server session is required to update subscriptions.',
      };
    }
    try {
      const resp = await fetch(
        resolveApiUrl(`/api/admin/subscriptions/${encodeURIComponent(targetUserId)}`),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            planName: updated.planName,
            maxBranches: updated.maxBranches,
            maxEmployees: updated.maxEmployees,
            status: updated.status,
            isBlocked: updated.isBlocked,
            suspendedReason: updated.suspendedReason ?? '',
            paymentHistory: updated.paymentHistory,
            ...(patch.featureFlags !== undefined ? { featureFlags: updated.featureFlags } : {}),
            ...(patch.aiDailyLimit !== undefined ? { aiDailyLimit: updated.aiDailyLimit } : {}),
            actionLabel: patch.paymentEntry
              ? 'payment_recorded'
              : patch.featureFlags !== undefined || patch.aiDailyLimit !== undefined
              ? 'feature_entitlements_updated'
              : 'plan_limits_updated',
          }),
        }
      );
      const body = (await resp.json().catch(() => ({}))) as {
        error?: string;
        auditLog?: Record<string, unknown>;
      };
      if (!resp.ok) {
        return {
          updated: currentRecord,
          error:
            body.error ||
            (resp.status >= 500 || resp.status === 404
              ? 'Subscription management API is temporarily unavailable.'
              : 'Forbidden: explicit super_admin role required.'),
        };
      }
      const localSubs = loadLocalSubscriptions();
      const nextLocal = localSubs.some((s) => s.userId === updated.userId)
        ? localSubs.map((s) => (s.userId === updated.userId ? updated : s))
        : [updated, ...localSubs];
      saveLocalSubscriptions(nextLocal);
      return {
        updated,
        auditLog: body.auditLog ? mapSaasAuditLogFromRow(body.auditLog) : undefined,
        error: null,
      };
    } catch {
      return {
        updated: currentRecord,
        error: 'Unable to reach subscription management API. No changes were saved.',
      };
    }
  }

  const localSubs = loadLocalSubscriptions();
  const nextLocal = localSubs.some((s) => s.userId === updated.userId)
    ? localSubs.map((s) => (s.userId === updated.userId ? updated : s))
    : [updated, ...localSubs];
  saveLocalSubscriptions(nextLocal);
  return { updated, error: null };
}

export async function bulkUpsertProductsRecord(
  userId: string,
  items: Product[]
): Promise<string | null> {
  if (items.length === 0) return null;
  const ws = loadLocalWorkspace(userId);
  const byId = new Map(ws.products.map((p) => [p.id, p]));
  for (const item of items) {
    byId.set(item.id, item);
  }
  ws.products = Array.from(byId.values());
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const authErr = await authorizeServerAction('inventory.write');
    if (authErr) return authErr;
    const res = await upsertProductsCompat(userId, items);
    if (res.error) return res.error.message;
  }
  return null;
}

export async function updatePurchaseRecordCompat(
  userId: string,
  updatedPurchase: PurchaseRecord,
  updatedProducts?: Product[],
  updatedVendor?: Vendor
): Promise<string | null> {
  const ws = loadLocalWorkspace(userId);
  ws.purchases = ws.purchases.map((p) =>
    p.id === updatedPurchase.id ? updatedPurchase : p
  );
  if (updatedProducts) ws.products = updatedProducts;
  if (updatedVendor) {
    ws.vendors = ws.vendors.map((v) =>
      v.id === updatedVendor.id ? updatedVendor : v
    );
  }
  saveLocalWorkspace(userId, ws);

  if (isSupabaseConfigured && supabase && !isDemoContext(userId)) {
    const { error: purErr } = await supabase
      .from('purchases')
      .update({
        status: updatedPurchase.status ?? 'received',
        returned_amount: updatedPurchase.returnedAmount ?? 0,
        balance_due: updatedPurchase.balanceDue,
      })
      .eq('id', updatedPurchase.id)
      .eq('user_id', userId);
    if (purErr && !isMissingColumnError(purErr.message)) {
      return purErr.message;
    }
    if (updatedProducts && updatedProducts.length > 0) {
      const prodRes = await upsertProductsCompat(userId, updatedProducts);
      if (prodRes.error) return prodRes.error.message;
    }
    if (updatedVendor) {
      const { error: vendErr } = await supabase
        .from('vendors')
        .update({ balance: updatedVendor.balance })
        .eq('id', updatedVendor.id)
        .eq('user_id', userId);
      if (vendErr) return vendErr.message;
    }
  }
  return null;
}

export function restoreWorkspaceSnapshotLocally(
  userId: string,
  workspace: Partial<ShopkeeperWorkspaceData>
): ShopkeeperWorkspaceData {
  const current = loadLocalWorkspace(userId);
  const merged: ShopkeeperWorkspaceData = {
    products: Array.isArray(workspace.products) ? workspace.products : current.products,
    orders: Array.isArray(workspace.orders) ? workspace.orders : current.orders,
    udhaarCustomers: Array.isArray(workspace.udhaarCustomers)
      ? workspace.udhaarCustomers
      : current.udhaarCustomers,
    udhaarEntries: Array.isArray(workspace.udhaarEntries)
      ? workspace.udhaarEntries
      : current.udhaarEntries,
    vendors: Array.isArray(workspace.vendors) ? workspace.vendors : current.vendors,
    purchases: Array.isArray(workspace.purchases) ? workspace.purchases : current.purchases,
    inventoryAdjustments: Array.isArray(workspace.inventoryAdjustments)
      ? workspace.inventoryAdjustments
      : current.inventoryAdjustments,
    customers: Array.isArray(workspace.customers) ? workspace.customers : current.customers,
    employees: Array.isArray(workspace.employees)
      ? workspace.employees.map((emp) => normalizeEmployeeRecord(emp, userId))
      : current.employees,
    expenses: Array.isArray(workspace.expenses) ? workspace.expenses : current.expenses,
    storeSettings: workspace.storeSettings
      ? { ...current.storeSettings, ...workspace.storeSettings }
      : current.storeSettings,
  };
  saveLocalWorkspace(userId, merged);
  return merged;
}

export interface AskAiAssistantPayload {
  message: string;
  language: AiAssistantLanguageMode;
  history?: AiAssistantHistoryTurn[];
  attachment?: AiAssistantAttachmentPayload | null;
  activeModule?: string;
  shopName?: string;
  branchName?: string;
}

export interface AskAiAssistantResult {
  ok: boolean;
  reply?: string;
  model?: string;
  cached?: boolean;
  code?: string;
  error?: string;
  usage?: {
    dailyLimit: number;
    usedToday: number;
    remainingToday: number;
  };
}

export interface AskAiAssistantOptions {
  signal?: AbortSignal;
  onChunk?: (delta: string, model?: string) => void;
}

export async function fetchAiAssistantStatus(
  signal?: AbortSignal
): Promise<AiAssistantStatusResponse | null> {
  if (isDemoModeActive()) {
    return {
      available: false,
      configured: false,
      enabled: false,
      model: 'openrouter/free',
      dailyLimit: 0,
      usedToday: 0,
      remainingToday: 0,
      maxImageBytes: 4 * 1024 * 1024,
      reason: 'AI Assistant is disabled in Demo Mode to protect real store quotas.',
    };
  }
  if (!isSupabaseConfigured || !supabase || typeof fetch !== 'function') {
    return {
      available: false,
      configured: false,
      enabled: false,
      model: 'openrouter/free',
      dailyLimit: 0,
      usedToday: 0,
      remainingToday: 0,
      maxImageBytes: 4 * 1024 * 1024,
      reason: 'AI Assistant requires an active cloud store session and server-side AI credentials.',
    };
  }

  let accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    return {
      available: false,
      configured: false,
      enabled: false,
      model: 'openrouter/free',
      dailyLimit: 0,
      usedToday: 0,
      remainingToday: 0,
      maxImageBytes: 4 * 1024 * 1024,
      reason: 'Sign in with your cloud store account to check AI Assistant availability.',
    };
  }

  const staffToken = getStaffSessionHeaderToken();
  const buildHeaders = (token: string): Record<string, string> => {
    const h: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (staffToken) {
      h['x-staff-session'] = staffToken;
    }
    return h;
  };

  try {
    let resp = await fetch(resolveApiUrl('/api/ai/status'), {
      method: 'GET',
      headers: buildHeaders(accessToken),
      signal,
    });

    if (resp.status === 401) {
      const refreshed = await getSupabaseAccessToken(true);
      if (refreshed && refreshed !== accessToken) {
        accessToken = refreshed;
        resp = await fetch(resolveApiUrl('/api/ai/status'), {
          method: 'GET',
          headers: buildHeaders(accessToken),
          signal,
        });
      }
    }

    if (!isJsonApiResponse(resp)) {
      return null;
    }

    const body = (await resp.json().catch(() => ({}))) as Partial<AiAssistantStatusResponse> & {
      error?: string;
    };

    return {
      available: Boolean(body.available),
      configured: Boolean(body.configured),
      enabled: Boolean(body.enabled),
      model: typeof body.model === 'string' && body.model ? body.model : 'openrouter/free',
      dailyLimit: typeof body.dailyLimit === 'number' ? body.dailyLimit : 0,
      usedToday: typeof body.usedToday === 'number' ? body.usedToday : 0,
      remainingToday: typeof body.remainingToday === 'number' ? body.remainingToday : 0,
      maxImageBytes:
        typeof body.maxImageBytes === 'number' && body.maxImageBytes > 0
          ? body.maxImageBytes
          : 4 * 1024 * 1024,
      reason: body.reason || body.error,
    };
  } catch {
    return null;
  }
}

export async function askAiAssistant(
  payload: AskAiAssistantPayload,
  options?: AskAiAssistantOptions
): Promise<AskAiAssistantResult> {
  if (isDemoModeActive()) {
    return {
      ok: false,
      code: 'DEMO_MODE_BLOCKED',
      error: 'AI Assistant is disabled in Demo Mode to protect real store quotas.',
    };
  }
  if (!isSupabaseConfigured || !supabase || typeof fetch !== 'function') {
    return {
      ok: false,
      code: 'AI_NOT_CONFIGURED',
      error: 'AI Assistant requires an active cloud store session and server-side AI configuration.',
    };
  }

  let accessToken = await getSupabaseAccessToken();
  if (!accessToken) {
    return {
      ok: false,
      code: 'AUTH_REQUIRED',
      error: 'Please sign in to your store account to use the AI Assistant.',
    };
  }

  const staffToken = getStaffSessionHeaderToken();
  const wantsStream = typeof options?.onChunk === 'function';
  const buildHeaders = (token: string): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: wantsStream ? 'text/event-stream, application/json' : 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (staffToken) {
      h['x-staff-session'] = staffToken;
    }
    return h;
  };

  try {
    const requestBody = {
      prompt: payload.message,
      languageMode: payload.language,
      history: payload.history,
      attachment: payload.attachment,
      activeModule: payload.activeModule,
      shopName: payload.shopName,
      activeBranchName: payload.branchName,
      stream: wantsStream,
    };

    let resp = await fetch(resolveApiUrl('/api/ai/assist'), {
      method: 'POST',
      headers: buildHeaders(accessToken),
      body: JSON.stringify(requestBody),
      signal: options?.signal,
    });

    if (resp.status === 401) {
      const refreshed = await getSupabaseAccessToken(true);
      if (refreshed && refreshed !== accessToken) {
        accessToken = refreshed;
        resp = await fetch(resolveApiUrl('/api/ai/assist'), {
          method: 'POST',
          headers: buildHeaders(accessToken),
          body: JSON.stringify(requestBody),
          signal: options?.signal,
        });
      }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    if (resp.ok && contentType.includes('text/event-stream') && resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let accumulatedReply = '';
      let resolvedModel: string | undefined;
      let finalUsage: AskAiAssistantResult['usage'];
      let streamCached = false;
      let streamError: AskAiAssistantResult | null = null;

      const processBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        let eventName = currentEvent;
        const dataLines: string[] = [];

        for (const line of lines) {
          if (line.startsWith('event:')) {
            eventName = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            dataLines.push(line.slice(5).trim());
          }
        }
        if (dataLines.length === 0) return;
        const rawData = dataLines.join('\n');
        try {
          const parsed = JSON.parse(rawData) as {
            delta?: string;
            reply?: string;
            model?: string;
            cached?: boolean;
            code?: string;
            error?: string;
            usage?: AskAiAssistantResult['usage'];
          };
          if (eventName === 'chunk') {
            if (typeof parsed.model === 'string' && parsed.model) {
              resolvedModel = parsed.model;
            }
            if (typeof parsed.delta === 'string' && parsed.delta) {
              accumulatedReply += parsed.delta;
              options?.onChunk?.(parsed.delta, resolvedModel);
            }
          } else if (eventName === 'done') {
            if (typeof parsed.reply === 'string' && parsed.reply) {
              accumulatedReply = parsed.reply;
            }
            if (typeof parsed.model === 'string' && parsed.model) {
              resolvedModel = parsed.model;
            }
            if (parsed.usage) finalUsage = parsed.usage;
            if (parsed.cached) streamCached = true;
          } else if (eventName === 'error') {
            streamError = {
              ok: false,
              code: parsed.code || 'AI_UPSTREAM_ERROR',
              error: parsed.error || 'Unable to reach AI Assistant right now.',
              usage: parsed.usage,
            };
          }
        } catch {
          // ignore malformed SSE packet
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split(/\r?\n\r?\n/);
        buffer = blocks.pop() ?? '';
        for (const block of blocks) {
          if (block.trim()) processBlock(block);
        }
      }
      if (buffer.trim()) {
        processBlock(buffer);
      }

      if (streamError) {
        return streamError;
      }

      return {
        ok: true,
        reply: accumulatedReply,
        model: resolvedModel,
        cached: streamCached,
        usage: finalUsage,
      };
    }

    if (!isJsonApiResponse(resp)) {
      return {
        ok: false,
        code: 'API_UNAVAILABLE',
        error: 'AI Assistant server endpoint is not reachable in this environment.',
      };
    }

    const body = (await resp.json().catch(() => ({}))) as AskAiAssistantResult;
    if (!resp.ok || !body.ok) {
      return {
        ok: false,
        code: body.code || `HTTP_${resp.status}`,
        error: body.error || `AI Assistant request failed (HTTP ${resp.status}).`,
        usage: body.usage,
      };
    }

    return {
      ok: true,
      reply: body.reply ?? '',
      model: body.model,
      cached: body.cached,
      usage: body.usage,
    };
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      return {
        ok: false,
        code: 'REQUEST_CANCELLED',
        error: 'Request cancelled.',
      };
    }
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: 'Unable to reach the AI Assistant service. Your POS continues operating normally.',
    };
  }
}

// ============================================================================
// Omnichannel Order Management & Public Storefront Client APIs
// ============================================================================

export async function fetchPublicStorefront(
  slug: string
): Promise<{ ok: true; storefront: PublicStorefrontData } | { ok: false; error: string }> {
  try {
    const resp = await fetch(resolveApiUrl(`/api/storefront/${encodeURIComponent(slug)}`));
    if (!isJsonApiResponse(resp)) {
      return { ok: false, error: 'Storefront service is unavailable in this environment.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      storefront?: PublicStorefrontData;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.storefront) {
      return { ok: false, error: body.error || 'Storefront not found or currently offline.' };
    }
    return { ok: true, storefront: body.storefront };
  } catch {
    return { ok: false, error: 'Unable to connect to the online storefront right now.' };
  }
}

export async function submitPublicStorefrontOrder(
  slug: string,
  payload: {
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
    notes?: string;
    branchId?: string;
    paymentMethod: OmnichannelPaymentMethod;
    idempotencyKey: string;
    items: Array<{ productId: string; quantity: number }>;
  }
): Promise<
  | {
      ok: true;
      deduplicated?: boolean;
      order: {
        id: string;
        orderNumber: string;
        status: OmnichannelOrderStatus;
        total: number;
        paymentMethod: OmnichannelPaymentMethod;
        paymentStatus: OmnichannelPaymentStatus;
        createdAt: string;
      };
    }
  | { ok: false; error: string }
> {
  try {
    const resp = await fetch(
      resolveApiUrl(`/api/storefront/${encodeURIComponent(slug)}/orders`),
      {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-idempotency-key': payload.idempotencyKey,
      },
      body: JSON.stringify(payload),
    });
    if (!isJsonApiResponse(resp)) {
      return { ok: false, error: 'Online order endpoint is unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      deduplicated?: boolean;
      order?: {
        id: string;
        orderNumber: string;
        status: OmnichannelOrderStatus;
        total: number;
        paymentMethod: OmnichannelPaymentMethod;
        paymentStatus: OmnichannelPaymentStatus;
        createdAt: string;
      };
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.order) {
      return { ok: false, error: body.error || 'Could not submit order.' };
    }
    return { ok: true, deduplicated: body.deduplicated, order: body.order };
  } catch {
    return { ok: false, error: 'Network error while submitting your order.' };
  }
}

async function authenticatedOmnichannelFetch(
  url: string,
  init?: RequestInit
): Promise<Response | null> {
  if (isDemoModeActive()) return null;
  let token = await getSupabaseAccessToken();
  if (!token) return null;
  const staffToken = getStaffSessionHeaderToken();
  const makeHeaders = (jwt: string): Record<string, string> => {
    const h: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${jwt}`,
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
    };
    if (staffToken) h['x-staff-session'] = staffToken;
    return h;
  };
  const targetUrl = resolveApiUrl(url);
  let resp = await fetch(targetUrl, { ...init, headers: makeHeaders(token) });
  if (resp.status === 401) {
    const refreshed = await getSupabaseAccessToken(true);
    if (refreshed && refreshed !== token) {
      token = refreshed;
      resp = await fetch(targetUrl, { ...init, headers: makeHeaders(token) });
    }
  }
  return resp;
}

export async function fetchOmnichannelOrdersApi(): Promise<{
  ok: boolean;
  orders: OmnichannelOrder[];
  schemaPending?: boolean;
  error?: string;
}> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/omnichannel/orders');
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, orders: [] };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      orders?: OmnichannelOrder[];
      schemaPending?: boolean;
      error?: string;
    };
    if (!resp.ok || !body.ok) {
      return { ok: false, orders: [], error: body.error };
    }
    return {
      ok: true,
      orders: Array.isArray(body.orders) ? body.orders : [],
      schemaPending: body.schemaPending,
    };
  } catch {
    return { ok: false, orders: [] };
  }
}

export async function createOmnichannelOrderApi(payload: {
  channel: OrderChannel;
  customerId?: string;
  customerName: string;
  customerPhone: string;
  deliveryAddress: string;
  notes?: string;
  branchId?: string;
  discountAmount?: number;
  paymentMethod: OmnichannelPaymentMethod;
  paymentStatus?: OmnichannelPaymentStatus;
  paidAmount?: number;
  idempotencyKey: string;
  items: Array<{ productId: string; quantity: number }>;
}): Promise<{ ok: true; order: OmnichannelOrder } | { ok: false; unavailable?: boolean; error: string }> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/omnichannel/orders', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, unavailable: true, error: 'Server omnichannel endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      order?: OmnichannelOrder;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.order) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return { ok: true, order: body.order };
  } catch {
    return { ok: false, unavailable: true, error: 'Network error.' };
  }
}

export async function transitionOmnichannelOrderStatusApi(
  orderId: string,
  status: OmnichannelOrderStatus,
  reason?: string
): Promise<
  | {
      ok: true;
      order: OmnichannelOrder;
      updatedProducts?: Product[];
      adjustments?: InventoryAdjustment[];
    }
  | { ok: false; unavailable?: boolean; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch(
      `/api/omnichannel/orders/${encodeURIComponent(orderId)}/status`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status, reason }),
      }
    );
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, unavailable: true, error: 'Server omnichannel endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      order?: OmnichannelOrder;
      updatedProducts?: Product[];
      adjustments?: InventoryAdjustment[];
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.order) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return {
      ok: true,
      order: body.order,
      updatedProducts: body.updatedProducts,
      adjustments: body.adjustments,
    };
  } catch {
    return { ok: false, unavailable: true, error: 'Network error.' };
  }
}

export async function updateOmnichannelPaymentApi(
  orderId: string,
  payload: {
    paymentMethod?: OmnichannelPaymentMethod;
    paymentStatus?: OmnichannelPaymentStatus;
    paidAmount?: number;
  }
): Promise<{ ok: true; order: OmnichannelOrder } | { ok: false; unavailable?: boolean; error: string }> {
  try {
    const resp = await authenticatedOmnichannelFetch(
      `/api/omnichannel/orders/${encodeURIComponent(orderId)}/payment`,
      {
        method: 'PATCH',
        body: JSON.stringify(payload),
      }
    );
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, unavailable: true, error: 'Server omnichannel endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      order?: OmnichannelOrder;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.order) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return { ok: true, order: body.order };
  } catch {
    return { ok: false, unavailable: true, error: 'Network error.' };
  }
}

export async function saveStorefrontSettingsApi(payload: {
  storefrontSlug: string;
  storefrontEnabled: boolean;
  storefrontDescription: string;
  codEnabled: boolean;
  whatsappPhoneNumberId?: string;
}): Promise<{ ok: true } | { ok: false; unavailable?: boolean; error: string }> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/omnichannel/storefront-settings', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, unavailable: true, error: 'Server storefront settings endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
    };
    if (!resp.ok || !body.ok) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return { ok: true };
  } catch {
    return { ok: false, unavailable: true, error: 'Network error.' };
  }
}

export interface ExternalIntegrationsOverview {
  integrations: ExternalIntegrationSummary[];
  capabilities: {
    shopifyOAuthAppConfigured: boolean;
    whatsappCloudConfigured: boolean;
    appUrl: string;
    shopifyCallbackUrl: string;
    customWebhookUrl: string;
    wooWebhookUrl: string;
  };
}

export async function fetchExternalIntegrationsApi(): Promise<
  | { ok: true; data: ExternalIntegrationsOverview }
  | { ok: false; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/integrations');
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'Integrations server endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      integrations?: ExternalIntegrationSummary[];
      capabilities?: ExternalIntegrationsOverview['capabilities'];
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.integrations || !body.capabilities) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return {
      ok: true,
      data: {
        integrations: body.integrations,
        capabilities: body.capabilities,
      },
    };
  } catch {
    return { ok: false, error: 'Network error loading integrations.' };
  }
}

export async function fetchIntegrationAuditLogsApi(): Promise<{
  ok: boolean;
  logs: IntegrationAuditLogEntry[];
  error?: string;
}> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/integrations/audit-logs');
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, logs: [] };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      logs?: IntegrationAuditLogEntry[];
      error?: string;
    };
    if (!resp.ok || !body.ok) {
      return { ok: false, logs: [], error: body.error };
    }
    return { ok: true, logs: Array.isArray(body.logs) ? body.logs : [] };
  } catch {
    return { ok: false, logs: [] };
  }
}

export async function requestShopifyOAuthUrlApi(
  shopDomain: string
): Promise<
  | { ok: true; authUrl: string; redirectUri: string; shopDomain: string }
  | { ok: false; code?: string; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch(
      `/api/integrations/shopify/oauth/url?shop=${encodeURIComponent(shopDomain)}`
    );
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'Shopify OAuth server endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      authUrl?: string;
      redirectUri?: string;
      shopDomain?: string;
      code?: string;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.authUrl) {
      return {
        ok: false,
        code: body.code,
        error: body.error || `HTTP ${resp.status}`,
      };
    }
    return {
      ok: true,
      authUrl: body.authUrl,
      redirectUri: body.redirectUri || '',
      shopDomain: body.shopDomain || shopDomain,
    };
  } catch {
    return { ok: false, error: 'Network error starting Shopify OAuth.' };
  }
}

export async function connectWooCommerceApi(payload: {
  storeUrl: string;
  consumerKey: string;
  consumerSecret: string;
  webhookSecret?: string;
}): Promise<
  | { ok: true; integration: ExternalIntegrationSummary }
  | { ok: false; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/integrations/woocommerce/connect', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'WooCommerce integration endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      integration?: ExternalIntegrationSummary;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.integration) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return { ok: true, integration: body.integration };
  } catch {
    return { ok: false, error: 'Network error connecting WooCommerce.' };
  }
}

export async function generateCustomWebsiteCredentialsApi(payload: {
  storeDomain?: string;
  displayName?: string;
}): Promise<
  | { ok: true; result: CustomWebsiteCredentialsResult }
  | { ok: false; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch('/api/integrations/custom/credentials', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'Custom website integration endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      integration?: ExternalIntegrationSummary;
      apiKey?: string;
      webhookSecret?: string;
      webhookUrl?: string;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.integration || !body.apiKey || !body.webhookSecret) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return {
      ok: true,
      result: {
        integration: body.integration,
        apiKey: body.apiKey,
        webhookSecret: body.webhookSecret,
        webhookUrl: body.webhookUrl || '',
      },
    };
  } catch {
    return { ok: false, error: 'Network error generating website credentials.' };
  }
}

export async function disconnectExternalIntegrationApi(
  provider: IntegrationProvider
): Promise<
  | { ok: true; integration: ExternalIntegrationSummary }
  | { ok: false; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch(
      `/api/integrations/${encodeURIComponent(provider)}/disconnect`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'Integration disconnect endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      integration?: ExternalIntegrationSummary;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.integration) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return { ok: true, integration: body.integration };
  } catch {
    return { ok: false, error: 'Network error disconnecting integration.' };
  }
}

export async function syncExternalIntegrationApi(
  provider: 'shopify' | 'woocommerce'
): Promise<
  | {
      ok: true;
      integration: ExternalIntegrationSummary;
      mappedProductsCount: number;
      importedOrders: number;
      skippedOrders: number;
    }
  | { ok: false; error: string }
> {
  try {
    const resp = await authenticatedOmnichannelFetch(
      `/api/integrations/${encodeURIComponent(provider)}/sync`,
      { method: 'POST', body: JSON.stringify({}) }
    );
    if (!resp || !isJsonApiResponse(resp)) {
      return { ok: false, error: 'Integration sync endpoint unavailable.' };
    }
    const body = (await resp.json().catch(() => ({}))) as {
      ok?: boolean;
      integration?: ExternalIntegrationSummary;
      mappedProductsCount?: number;
      importedOrders?: number;
      skippedOrders?: number;
      error?: string;
    };
    if (!resp.ok || !body.ok || !body.integration) {
      return { ok: false, error: body.error || `HTTP ${resp.status}` };
    }
    return {
      ok: true,
      integration: body.integration,
      mappedProductsCount: body.mappedProductsCount ?? 0,
      importedOrders: body.importedOrders ?? 0,
      skippedOrders: body.skippedOrders ?? 0,
    };
  } catch {
    return { ok: false, error: 'Network error running integration sync.' };
  }
}





