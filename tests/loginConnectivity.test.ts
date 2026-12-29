// Login connectivity & auth error classification tests.
// Run with: npx tsx tests/loginConnectivity.test.ts

import {
  formatAuthRequestError,
  isAuthNetworkError,
  loadOfflineAuthContext,
  signInShopkeeperWithRuntime,
  signUpShopkeeperWithRuntime,
  type SupabaseAuthLike,
} from '../src/lib/posRepository';
import {
  setStaffSessionHeaderToken,
  staffSessionAwareFetch,
} from '../src/lib/supabaseClient';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message} (expected=${String(expected)}, actual=${String(actual)})`
    );
  }
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function createAuthStub(
  overrides: Partial<SupabaseAuthLike>
): SupabaseAuthLike {
  return {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: null }),
    signInWithPassword: async () => ({
      data: { user: null, session: null },
      error: null,
    }),
    signUp: async () => ({
      data: { user: null, session: null },
      error: null,
    }),
    signOut: async () => ({ error: null }),
    ...overrides,
  };
}

async function expectErrorMessage(
  fn: () => Promise<unknown>,
  label: string
): Promise<string> {
  try {
    await fn();
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
  throw new Error(`Expected error for: ${label}`);
}

async function run(): Promise<void> {
  Object.defineProperty(globalThis, 'localStorage', {
    value: createMemoryStorage(),
    configurable: true,
    writable: true,
  });

  // -------------------------------------------------------------------------
  // 1. staffSessionAwareFetch must NOT send x-staff-session to /auth/v1/*
  // -------------------------------------------------------------------------
  const originalFetch = globalThis.fetch;
  const capturedCalls: Array<{ url: string; staffHeader: string | null }> = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init?.headers);
    capturedCalls.push({
      url,
      staffHeader: headers.get('x-staff-session'),
    });
    return new Response('{}', { status: 200 });
  }) as typeof fetch;

  try {
    setStaffSessionHeaderToken('staff-token-abc');

    await staffSessionAwareFetch(
      'https://example-project.supabase.co/auth/v1/token?grant_type=password',
      { method: 'POST', headers: { apikey: 'pub-key' } }
    );
    await staffSessionAwareFetch(
      new URL('https://example-project.supabase.co/auth/v1/user'),
      { method: 'GET' }
    );
    await staffSessionAwareFetch(
      new Request('https://example-project.supabase.co/auth/v1/logout'),
      { method: 'POST' }
    );
    await staffSessionAwareFetch(
      'https://example-project.supabase.co/rest/v1/products?select=*',
      { method: 'GET' }
    );
    await staffSessionAwareFetch(
      'https://example-project.supabase.co/rest/v1/orders',
      { method: 'POST', headers: { 'x-staff-session': 'explicit-token' } }
    );
  } finally {
    setStaffSessionHeaderToken(null);
    globalThis.fetch = originalFetch;
  }

  assertEqual(
    capturedCalls[0]?.staffHeader,
    null,
    'Auth token URL must not receive x-staff-session header'
  );
  assertEqual(
    capturedCalls[1]?.staffHeader,
    null,
    'Auth URL object must not receive x-staff-session header'
  );
  assertEqual(
    capturedCalls[2]?.staffHeader,
    null,
    'Auth Request object must not receive x-staff-session header'
  );
  assertEqual(
    capturedCalls[3]?.staffHeader,
    'staff-token-abc',
    'REST endpoint must still receive x-staff-session header'
  );
  assertEqual(
    capturedCalls[4]?.staffHeader,
    'explicit-token',
    'Existing explicit x-staff-session header must be preserved'
  );

  // -------------------------------------------------------------------------
  // 2. Online browser with unreachable auth server (status 0 / DNS / CORS)
  // -------------------------------------------------------------------------
  const dnsFailureMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => ({
            data: { user: null, session: null },
            error: {
              name: 'AuthRetryableFetchError',
              message: 'Failed to fetch',
              status: 0,
            },
          }),
        }),
      }),
    'AuthRetryableFetchError status 0'
  );
  assert(
    dnsFailureMsg.toLowerCase().includes('cannot reach the authentication server'),
    `Expected unreachable auth server message, got: ${dnsFailureMsg}`
  );
  assert(
    !dnsFailureMsg.toLowerCase().includes('internet connection is required'),
    `Must not blame missing internet when browser is online: ${dnsFailureMsg}`
  );

  const thrownFetchMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => {
            throw new TypeError('Failed to fetch');
          },
        }),
      }),
    'Thrown TypeError Failed to fetch'
  );
  assert(
    thrownFetchMsg.toLowerCase().includes('cannot reach the authentication server'),
    `Thrown fetch error should report unreachable auth server, got: ${thrownFetchMsg}`
  );

  // -------------------------------------------------------------------------
  // 3. HTTP 5xx server errors (including Cloudflare 522 from auth-js)
  // -------------------------------------------------------------------------
  for (const status of [500, 503, 522]) {
    const serverMsg = await expectErrorMessage(
      () =>
        signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
          isSupabaseConfigured: true,
          isOffline: () => false,
          supabaseAuth: createAuthStub({
            signInWithPassword: async () => ({
              data: { user: null, session: null },
              error: {
                name: 'AuthRetryableFetchError',
                message: 'Upstream error',
                status,
              },
            }),
          }),
        }),
      `HTTP ${status} error`
    );
    assert(
      serverMsg.includes(`HTTP ${status}`),
      `Server error should include HTTP ${status}, got: ${serverMsg}`
    );
    assert(
      !serverMsg.toLowerCase().includes('internet connection is required'),
      `HTTP ${status} must not blame user internet: ${serverMsg}`
    );
  }

  // -------------------------------------------------------------------------
  // 4. Timeout / AbortError
  // -------------------------------------------------------------------------
  const timeoutMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => {
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            throw err;
          },
        }),
      }),
    'AbortError timeout'
  );
  assert(
    timeoutMsg.toLowerCase().includes('timed out'),
    `Timeout error should report timeout, got: ${timeoutMsg}`
  );

  // -------------------------------------------------------------------------
  // 5. Rate limit & invalid credentials (4xx)
  // -------------------------------------------------------------------------
  const rateLimitMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => ({
            data: { user: null, session: null },
            error: {
              name: 'AuthApiError',
              message: '',
              status: 429,
            },
          }),
        }),
      }),
    'HTTP 429 rate limit'
  );
  assert(
    rateLimitMsg.toLowerCase().includes('too many attempts'),
    `429 should report rate limit, got: ${rateLimitMsg}`
  );

  const invalidCredsMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'wrongpass', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => ({
            data: { user: null, session: null },
            error: {
              name: 'AuthApiError',
              message: 'Invalid login credentials',
              status: 400,
            },
          }),
        }),
      }),
    'Invalid credentials'
  );
  assertEqual(
    invalidCredsMsg,
    'Invalid login credentials',
    '400 invalid credentials message must be preserved'
  );

  // -------------------------------------------------------------------------
  // 6. Truly offline browser still rejects before hitting network
  // -------------------------------------------------------------------------
  let hitNetwork = false;
  const offlineMsg = await expectErrorMessage(
    () =>
      signInShopkeeperWithRuntime('owner@store.pk', 'secret123', {
        isSupabaseConfigured: true,
        isOffline: () => true,
        supabaseAuth: createAuthStub({
          signInWithPassword: async () => {
            hitNetwork = true;
            return { data: { user: null, session: null }, error: null };
          },
        }),
      }),
    'Offline sign-in'
  );
  assertEqual(hitNetwork, false, 'Offline sign-in must not call network');
  assert(
    offlineMsg.toLowerCase().includes('internet connection is required'),
    `Offline sign-in should report internet required, got: ${offlineMsg}`
  );

  // -------------------------------------------------------------------------
  // 7. Sign-up classifies thrown/returned connectivity and 5xx errors cleanly
  // -------------------------------------------------------------------------
  const signUpServerMsg = await expectErrorMessage(
    () =>
      signUpShopkeeperWithRuntime('new@store.pk', 'secret123', 'Test Shop', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signUp: async () => ({
            data: { user: null, session: null },
            error: {
              name: 'AuthRetryableFetchError',
              message: 'Service Unavailable',
              status: 503,
            },
          }),
        }),
      }),
    'Sign-up HTTP 503'
  );
  assert(
    signUpServerMsg.includes('HTTP 503'),
    `Sign-up 503 should report HTTP 503, got: ${signUpServerMsg}`
  );

  const signUpUnreachableMsg = await expectErrorMessage(
    () =>
      signUpShopkeeperWithRuntime('new@store.pk', 'secret123', 'Test Shop', {
        isSupabaseConfigured: true,
        isOffline: () => false,
        supabaseAuth: createAuthStub({
          signUp: async () => {
            throw new TypeError('Failed to fetch');
          },
        }),
      }),
    'Sign-up unreachable'
  );
  assert(
    signUpUnreachableMsg.toLowerCase().includes('cannot reach the authentication server'),
    `Sign-up fetch failure should report unreachable server, got: ${signUpUnreachableMsg}`
  );

  // -------------------------------------------------------------------------
  // 8. Successful sign-in caches offline context and returns user
  // -------------------------------------------------------------------------
  const nowMs = Date.UTC(2026, 11, 23, 10, 0, 0);
  const authUser = {
    id: 'owner-uuid-123',
    email: 'owner@store.pk',
    user_metadata: { shop_name: 'Khaas Mart' },
  };
  const signedIn = await signInShopkeeperWithRuntime(
    '  OWNER@store.pk  ',
    'correct-password',
    {
      isSupabaseConfigured: true,
      isOffline: () => false,
      nowMs: () => nowMs,
      supabaseAuth: createAuthStub({
        signInWithPassword: async () => ({
          data: {
            user: authUser,
            session: {
              access_token: 'access-123',
              refresh_token: 'refresh-123',
              expires_at: Math.floor((nowMs + 3600_000) / 1000),
              user: authUser,
            },
          },
          error: null,
        }),
      }),
    }
  );
  assertEqual(signedIn.id, 'owner-uuid-123', 'Successful sign-in returns user id');
  assertEqual(signedIn.email, 'owner@store.pk', 'Successful sign-in returns email');
  assertEqual(signedIn.shopName, 'Khaas Mart', 'Successful sign-in returns shop name');
  const cachedCtx = await loadOfflineAuthContext();
  assertEqual(cachedCtx?.user.id, 'owner-uuid-123', 'Successful sign-in caches auth context');

  // -------------------------------------------------------------------------
  // 9. isAuthNetworkError retains existing offline-grace classification
  // -------------------------------------------------------------------------
  assertEqual(
    isAuthNetworkError({ name: 'AuthRetryableFetchError', status: 503, message: 'err' }),
    true,
    'isAuthNetworkError stays true for AuthRetryableFetchError'
  );
  assertEqual(
    isAuthNetworkError({ name: 'AuthApiError', status: 400, message: 'Invalid login credentials' }),
    false,
    'isAuthNetworkError stays false for 400 invalid credentials'
  );
  assert(
    formatAuthRequestError('502 Bad Gateway', 'Fallback').includes('server error'),
    'Plain 502 string maps to server error'
  );

  console.log('PASS: loginConnectivity tests succeeded');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
