// Verification tests for Optional App PIN (4-6 digits), normal password login,
// security isolation, and confirmed removal of unfinished Email/WhatsApp OTP recovery.
// Run with: npx tsx tests/security2faAppPin.test.ts

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createPosExpressApp } from '../serverApp';
import {
  SecurityAuthMemoryStore,
  resolveSecurityAuthConfig,
} from '../serverSecurityAuth';
import {
  hashAppPinAsync,
  hashPinAsync,
  isValidAppPinFormat,
  isValidPinFormat,
  verifyAppPinHashAsync,
  verifyPinHashAsync,
} from '../src/lib/pinSecurity';
import {
  clearAppPinState,
  clearAppPinUnlockedForSession,
  fetchAccountSecuritySettings,
  isAppPinUnlockedForSession,
  loadAppPinState,
  saveAppPinState,
  syncLocalAppPinStateFromServerSummary,
  verifyAppPinUnlock,
} from '../src/lib/securityClient';
import { AccountSecuritySettingsSection } from '../src/components/AccountSecuritySettingsSection';
import { AppPinLockModal } from '../src/components/AppPinLockModal';
import {
  OFFLINE_AUTH_GRACE_MS,
  buildStarterWorkspace,
  resolveActiveShopkeeper,
  saveLocalWorkspaceAsync,
  saveOfflineAuthContext,
  verifyStaffPinRecord,
  type SupabaseAuthLike,
} from '../src/lib/posRepository';
import { resolveApiUrl } from '../src/lib/apiOrigin';
import { canAccessTab, hasRolePermission } from '../src/lib/rbac';
import { TRANSLATIONS } from '../src/i18n';
import type { Employee } from '../src/types';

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

async function requestJson(
  baseUrl: string,
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    json = {};
  }
  return { status: res.status, json };
}

async function runTests(): Promise<void> {
  const ls = createMemoryStorage();
  const ss = createMemoryStorage();
  Object.defineProperty(globalThis, 'localStorage', {
    value: ls,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: ss,
    configurable: true,
    writable: true,
  });

  // -------------------------------------------------------------------------
  // 1. App PIN (4-6 digits) vs Staff PIN (4 digits) Validation & PBKDF2
  // -------------------------------------------------------------------------
  assert(isValidPinFormat('1234'), 'Existing 4-digit staff PIN format must stay valid');
  assert(!isValidPinFormat('12345'), 'Existing 4-digit staff PIN must still reject 5 digits');

  assert(isValidAppPinFormat('1234'), 'App PIN accepts 4 digits');
  assert(isValidAppPinFormat('12345'), 'App PIN accepts 5 digits');
  assert(isValidAppPinFormat('908172'), 'App PIN accepts 6 digits');
  assert(!isValidAppPinFormat('123'), 'App PIN rejects 3 digits');
  assert(!isValidAppPinFormat('1234567'), 'App PIN rejects 7 digits');
  assert(!isValidAppPinFormat('12ab'), 'App PIN rejects non-numeric input');

  const appPinHash = await hashAppPinAsync('567890');
  assert(appPinHash.startsWith('pbkdf2_sha256$100000$'), 'App PIN hash uses salted PBKDF2-SHA256');
  assert(!appPinHash.includes('567890'), 'App PIN hash must never store plaintext');
  assert(await verifyAppPinHashAsync('567890', appPinHash), 'App PIN hash verifies matching PIN');
  assert(!(await verifyAppPinHashAsync('567891', appPinHash)), 'App PIN hash rejects wrong PIN');

  const staffPinHash = await hashPinAsync('4321');
  assert(await verifyPinHashAsync('4321', staffPinHash), 'Staff 4-digit PIN still works');

  // -------------------------------------------------------------------------
  // 2. Server Express Integration: App PIN, Removed OTP Routes, Intact Webhooks
  // -------------------------------------------------------------------------
  const securityStore = new SecurityAuthMemoryStore();
  let fakeNowMs = Date.parse('2026-12-01T10:00:00.000Z');

  const testUser = {
    id: 'user-sec-tenant-1',
    email: 'owner@smartbitzstore.pk',
    shopName: 'SmartBitz Flagship',
    emailConfirmed: true,
    jwt: 'test-jwt-user-1',
  };

  // Seed legacy DB record that previously had email_2fa_enabled: true to prove
  // existing accounts continue working without destructive migrations or errors.
  securityStore.settings.set(testUser.id, {
    user_id: testUser.id,
    email_2fa_enabled: true,
    email_2fa_enabled_at: '2026-11-15T10:00:00.000Z',
    app_pin_enabled: false,
    app_pin_hash: null,
    app_pin_version: 1,
    app_pin_updated_at: null,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    last_security_verified_at: null,
    created_at: '2026-11-01T10:00:00.000Z',
    updated_at: '2026-11-15T10:00:00.000Z',
  });

  const currentPassword = 'StrongPassword#2026';

  const app = createPosExpressApp({
    securityStoreOverride: securityStore,
    securityEnvOverride: {
      appPinMaxAttempts: 5,
      appPinLockoutSeconds: 180,
    },
    whatsappEnvOverride: {
      verifyToken: 'wh-verify-token-intact',
    },
    securityNowMsOverride: () => fakeNowMs,
    securityPasswordVerifierOverride: async (email, password) => {
      if (email === testUser.email && password === currentPassword) {
        return {
          ok: true,
          user: {
            id: testUser.id,
            email: testUser.email,
            shopName: testUser.shopName,
            emailConfirmed: true,
          },
          session: {
            access_token: 'issued-access-token-123',
            refresh_token: 'issued-refresh-token-456',
            expires_at: Math.floor(fakeNowMs / 1000) + 3600,
          },
        };
      }
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    },
    authenticateOverride: async (req) => {
      const auth = req.header('authorization') || '';
      if (auth === `Bearer ${testUser.jwt}`) return testUser;
      return null;
    },
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to start test server');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;

  try {
    const authHeaders = { Authorization: `Bearer ${testUser.jwt}` };

    // A) Initial security settings load cleanly even for legacy records, never expose pin hash
    const initialRes = await requestJson(baseUrl, 'GET', '/api/security/settings', undefined, authHeaders);
    assertEqual(initialRes.status, 200, 'Initial settings HTTP 200');
    const initialSettings = initialRes.json.settings as Record<string, unknown>;
    assertEqual(initialSettings.appPinEnabled, false, 'App PIN initially disabled');
    assert(!('app_pin_hash' in initialSettings), 'Never expose app_pin_hash to frontend');
    assert(!('email2faEnabled' in initialSettings), 'Email 2FA field removed from API summary');

    // B) Removed Email 2FA & OTP Recovery routes must return 404
    const removedOtpRoutes = [
      '/api/auth/2fa/login-start',
      '/api/auth/2fa/login-verify',
      '/api/auth/2fa/login-resend',
      '/api/security/2fa/challenge',
      '/api/security/2fa/challenge-resend',
      '/api/security/2fa/toggle',
      '/api/auth/pin-recovery/start',
      '/api/auth/pin-recovery/resend',
      '/api/auth/pin-recovery/verify',
      '/api/auth/pin-recovery/complete',
    ];
    for (const route of removedOtpRoutes) {
      const res = await requestJson(baseUrl, 'POST', route, {}, authHeaders);
      assertEqual(res.status, 404, `Removed OTP route ${route} returns 404`);
    }

    // C) Unrelated WhatsApp order webhook remains active and unaffected
    const waChallenge = await fetch(
      `${baseUrl}/api/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wh-verify-token-intact&hub.challenge=987654`
    );
    assertEqual(waChallenge.status, 200, 'WhatsApp order webhook GET challenge still returns 200');
    assertEqual(await waChallenge.text(), '987654', 'WhatsApp order webhook echoes hub.challenge');

    // D) Enable App PIN (4-6 digits) + reject invalid formats
    const badPinSet = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '12' },
      authHeaders
    );
    assertEqual(badPinSet.status, 400, 'Short 2-digit App PIN rejected');

    const enablePinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '741852' },
      authHeaders
    );
    assertEqual(enablePinRes.status, 200, 'App PIN enabled cleanly');
    const pinSettings = enablePinRes.json.settings as Record<string, unknown>;
    assertEqual(pinSettings.appPinEnabled, true, 'App PIN enabled flag persisted');
    assertEqual(pinSettings.appPinVersion, 1, 'Initial App PIN version is 1');
    const savedPinRecord = securityStore.settings.get(testUser.id);
    assert(
      savedPinRecord?.app_pin_hash && !savedPinRecord.app_pin_hash.includes('741852'),
      'App PIN hashed on server, never plaintext'
    );

    // E) Change App PIN requires current PIN or account password
    const changeNoAuth = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '112233' },
      authHeaders
    );
    assertEqual(changeNoAuth.status, 400, 'Changing existing App PIN requires current PIN or password');

    const changeWrongPw = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '112233', currentPassword: 'WrongPassword!' },
      authHeaders
    );
    assertEqual(changeWrongPw.status, 401, 'Changing App PIN with wrong password rejected');

    const changeValidPw = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '918273', currentPassword },
      authHeaders
    );
    assertEqual(changeValidPw.status, 200, 'Changing App PIN with valid password succeeds');
    assertEqual(
      (changeValidPw.json.settings as Record<string, unknown>).appPinVersion,
      2,
      'Changing App PIN increments appPinVersion to invalidate stale local caches'
    );

    // F) Brute-force App PIN protection locks after 5 wrong tries -> resets on expiry & valid PIN
    for (let i = 1; i <= 4; i++) {
      const wrongPin = await requestJson(
        baseUrl,
        'POST',
        '/api/security/app-pin/verify',
        { pin: '000000' },
        authHeaders
      );
      assertEqual(wrongPin.status, 401, `Wrong App PIN attempt #${i} returns 401`);
    }
    const lockPinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '000000' },
      authHeaders
    );
    assertEqual(lockPinRes.status, 429, '5th wrong App PIN triggers lockout (429)');

    // Even valid PIN is blocked while locked
    const validWhileLocked = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '918273' },
      authHeaders
    );
    assertEqual(validWhileLocked.status, 429, 'Valid App PIN blocked during active lockout');

    // Advance clock past 180s lockout -> valid PIN succeeds and clears counter
    fakeNowMs += 181_000;
    const validAfterLock = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '918273' },
      authHeaders
    );
    assertEqual(validAfterLock.status, 200, 'Valid App PIN succeeds after lockout expires');
    assertEqual(
      (validAfterLock.json.settings as Record<string, unknown>).failedPinAttempts,
      0,
      'Failed attempts counter reset on valid PIN'
    );

    // G) Disable App PIN with current PIN
    const disablePinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/disable',
      { currentPin: '918273' },
      authHeaders
    );
    assertEqual(disablePinRes.status, 200, 'App PIN disabled with current PIN');
    assertEqual(
      (disablePinRes.json.settings as Record<string, unknown>).appPinEnabled,
      false,
      'App PIN now disabled'
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // -------------------------------------------------------------------------
  // 3. Offline Launch (7-day grace) + Offline App PIN Lock + Cache Invalidation
  // -------------------------------------------------------------------------
  const offlineUser = {
    id: 'offline-pin-user-1',
    email: 'offline@smartbitz.pk',
    shopName: 'Offline Test Store',
  };
  const nowOfflineMs = Date.parse('2026-12-01T12:00:00.000Z');
  await saveOfflineAuthContext(
    offlineUser,
    {
      access_token: 'expired-jwt',
      refresh_token: 'refresh-tok',
      expires_at: Math.floor((nowOfflineMs - 3600_000) / 1000),
    },
    nowOfflineMs
  );

  const offlineAuthClient: SupabaseAuthLike = {
    async getSession() {
      return { data: { session: null }, error: { message: 'Failed to fetch' } };
    },
    async getUser() {
      return { data: { user: null }, error: { message: 'Failed to fetch' } };
    },
    async signInWithPassword() {
      return { data: { user: null, session: null }, error: null };
    },
    async signUp() {
      return { data: { user: null, session: null }, error: null };
    },
    async signOut() {
      return { error: null };
    },
  };

  const restoredOffline = await resolveActiveShopkeeper({
    isSupabaseConfigured: true,
    supabaseAuth: offlineAuthClient,
    isOffline: () => true,
    nowMs: () => nowOfflineMs + OFFLINE_AUTH_GRACE_MS - 60_000,
  });
  assertEqual(restoredOffline?.id, offlineUser.id, 'Offline 7-day cached session restores cleanly');

  await clearAppPinState(offlineUser.id);
  const offlineVerifierHash = await hashAppPinAsync('45678');
  await saveAppPinState({
    userId: offlineUser.id,
    appPinEnabled: true,
    appPinVersion: 1,
    localVerifierHash: offlineVerifierHash,
    failedAttempts: 0,
    lockedUntilMs: null,
    updatedAt: new Date(nowOfflineMs).toISOString(),
  });

  const offlineWrong = await verifyAppPinUnlock({
    userId: offlineUser.id,
    pin: '99999',
    isOffline: true,
    nowMs: nowOfflineMs,
  });
  assertEqual(offlineWrong.ok, false, 'Offline wrong App PIN rejected');

  const offlineRight = await verifyAppPinUnlock({
    userId: offlineUser.id,
    pin: '45678',
    isOffline: true,
    nowMs: nowOfflineMs,
  });
  assertEqual(offlineRight.ok, true, 'Offline valid App PIN unlocks');
  assert(isAppPinUnlockedForSession(offlineUser.id, 1), 'Session unlocked for version 1');

  await syncLocalAppPinStateFromServerSummary(offlineUser.id, {
    appPinEnabled: true,
    appPinVersion: 2,
    failedPinAttempts: 0,
  });
  assert(!isAppPinUnlockedForSession(offlineUser.id, 2), 'Version bump invalidates old session unlock');
  const postBumpLocal = await loadAppPinState(offlineUser.id);
  assert(!postBumpLocal?.localVerifierHash, 'Version bump clears stale offline PIN verifier');
  clearAppPinUnlockedForSession(offlineUser.id);

  // -------------------------------------------------------------------------
  // 4. Existing Staff Authentication, RBAC, Bilingual EN/UR, PWA & Electron Checks
  // -------------------------------------------------------------------------
  const demoEmployees: Employee[] = [
    {
      id: 'emp-admin',
      name: 'Owner Admin',
      phone: '03001234567',
      role: 'admin',
      pinHash: await hashPinAsync('1234'),
      hasPin: true,
      pinState: 'hashed',
      isActive: true,
      createdAt: new Date().toISOString(),
    },
    {
      id: 'emp-cashier',
      name: 'Counter Cashier',
      phone: '03007654321',
      role: 'cashier',
      pinHash: await hashPinAsync('2222'),
      hasPin: true,
      pinState: 'hashed',
      isActive: true,
      createdAt: new Date().toISOString(),
    },
  ];
  const staffWorkspace = buildStarterWorkspace('demo-shopkeeper-1', true, 'Demo Store');
  staffWorkspace.employees = demoEmployees;
  await saveLocalWorkspaceAsync('demo-shopkeeper-1', staffWorkspace);

  const staffRes = await verifyStaffPinRecord('demo-shopkeeper-1', '1234', 'emp-admin');
  assertEqual(staffRes.ok, true, 'Existing 4-digit staff PIN login intact');
  assertEqual(staffRes.role, 'admin', 'Staff role preserved');
  assert(canAccessTab('admin', 'settings', false), 'Admin can access settings');
  assert(!canAccessTab('cashier', 'settings', false), 'Cashier cannot access settings');
  assert(hasRolePermission('cashier', 'pos.checkout'), 'Cashier keeps POS billing access');

  assertEqual(resolveApiUrl('/api/security/settings'), '/api/security/settings', 'Web resolves relative security API route cleanly');

  // Bilingual checks (EN + Urdu RTL translations populated)
  assert(TRANSLATIONS.en.secAppPinLockTitle.length > 0 && TRANSLATIONS.ur.secAppPinLockTitle.length > 0, 'EN/UR App PIN title present');
  assert(TRANSLATIONS.en.secOfflineUnavailableNote.length > 0 && TRANSLATIONS.ur.secOfflineUnavailableNote.length > 0, 'EN/UR offline note present');

  const viteConfigSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  assert(
    viteConfigSrc.includes("navigateFallbackDenylist: [/^\\/api\\//]") &&
      viteConfigSrc.includes("handler: 'NetworkOnly'"),
    'PWA workbox must never cache /api/auth/* or /api/security/* routes'
  );
  const electronMainSrc = fs.readFileSync(path.resolve(process.cwd(), 'electron/main.cjs'), 'utf8');
  assert(
    electronMainSrc.includes('contextIsolation: true') &&
      electronMainSrc.includes('nodeIntegration: false'),
    'Electron security posture (contextIsolation, no nodeIntegration) remains intact'
  );

  // Verify zero secret leakage & zero unfinished OTP references in UI
  const authViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthView.tsx'), 'utf8');
  const appPinModalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AppPinLockModal.tsx'), 'utf8');
  const secSettingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AccountSecuritySettingsSection.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const supabaseClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabaseClient.ts'), 'utf8');
  const serverSecSrc = fs.readFileSync(path.resolve(process.cwd(), 'serverSecurityAuth.ts'), 'utf8');

  for (const [name, src] of [
    ['AuthView.tsx', authViewSrc],
    ['AppPinLockModal.tsx', appPinModalSrc],
    ['AccountSecuritySettingsSection.tsx', secSettingsSrc],
  ] as const) {
    assert(!src.includes('SUPABASE_SERVICE_ROLE_KEY'), `${name} must never reference service role key`);
    assert(!src.includes('RESEND_API_KEY'), `${name} must never reference email provider secret`);
    assert(!src.includes('GMAIL_SMTP_APP_PASSWORD'), `${name} must never reference Gmail SMTP app password`);
    assert(!src.includes('GMAIL_SMTP_USER'), `${name} must never reference Gmail SMTP user`);
  }
  assert(!serverSecSrc.includes('nodemailer'), 'serverSecurityAuth.ts does not import nodemailer');
  assert(!serverSecSrc.includes('RESEND_API_KEY'), 'serverSecurityAuth.ts does not reference RESEND_API_KEY');
  assert(!serverSecSrc.includes('GMAIL_SMTP_'), 'serverSecurityAuth.ts does not reference GMAIL_SMTP_*');

  // -------------------------------------------------------------------------
  // 5. Account Security UI Regression: No Infinite Loading, Super Admin App PIN,
  //    Normal Login & App PIN SSR Checks, Client Error Distinction & Server 500
  // -------------------------------------------------------------------------
  assert(
    secSettingsSrc.includes('onSecurityUpdatedRef') &&
      /useCallback\(async \(\) => \{[\s\S]*finally\s*\{[\s\S]*setLoading\(false\)[\s\S]*\}\s*\}, \[userId\]\)/.test(
        secSettingsSrc
      ),
    'AccountSecuritySettingsSection loadSettings depends only on [userId] via onSecurityUpdatedRef and clears loading in finally'
  );
  assert(
    secSettingsSrc.includes('if (!res.offline && res.error)'),
    'AccountSecuritySettingsSection surfaces non-offline HTTP/auth errors cleanly'
  );
  assert(
    appSrc.includes('const handleSecurityUpdated = useCallback(') &&
      appSrc.includes('setNetworkReachable(true);') &&
      appSrc.includes('onSecurityUpdated={handleSecurityUpdated}'),
    'App.tsx memoizes handleSecurityUpdated and restores networkReachable on security fetch'
  );
  assert(
    appSrc.includes('const signedIn = await signInShopkeeper(email, password);') &&
      !appSrc.includes('startLoginWith2Fa'),
    'App.tsx uses direct signInShopkeeper without 2FA OTP challenge'
  );
  assert(
    supabaseClientSrc.includes('refreshSession') &&
      supabaseClientSrc.includes('forceRefresh'),
    'getAuthenticatedRequestHeaders supports proactive & forced session token refresh'
  );

  // SSR smoke tests: AccountSecuritySettingsSection, AuthView, AppPinLockModal
  const onlineMarkup = renderToStaticMarkup(
    React.createElement(AccountSecuritySettingsSection, {
      userId: 'super-admin-ui-1',
      userEmail: 'bc260436573mha@vu.edu.pk',
      isOffline: false,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    onlineMarkup.includes(TRANSLATIONS.en.secEnableAppPinBtn) &&
      !onlineMarkup.includes('Email Two-Factor') &&
      !onlineMarkup.includes(TRANSLATIONS.en.secOfflineUnavailableNote),
    'Online AccountSecuritySettingsSection renders App PIN control cleanly without Email 2FA or offline banner'
  );

  const offlineMarkup = renderToStaticMarkup(
    React.createElement(AccountSecuritySettingsSection, {
      userId: 'super-admin-ui-1',
      userEmail: 'bc260436573mha@vu.edu.pk',
      isOffline: true,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    offlineMarkup.includes(TRANSLATIONS.en.secOfflineUnavailableNote),
    'Offline AccountSecuritySettingsSection shows offline restriction banner'
  );

  assert(
    authViewSrc.includes('t.signInBtn') &&
      authViewSrc.includes('onSignIn(email, password)') &&
      !authViewSrc.includes('TwoFactorRequiredError') &&
      !authViewSrc.includes('pending2fa') &&
      !authViewSrc.includes('sec2faOtpTitle'),
    'AuthView renders normal email/password login cleanly without 2FA OTP prompt'
  );

  const pinModalMarkup = renderToStaticMarkup(
    React.createElement(AppPinLockModal, {
      isOpen: true,
      userId: 'super-admin-ui-1',
      userEmail: 'bc260436573mha@vu.edu.pk',
      shopName: 'SmartBitz HQ',
      isOffline: false,
      lang: 'en',
      onUnlocked: () => undefined,
      onLogout: () => undefined,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    pinModalMarkup.includes(TRANSLATIONS.en.secUnlockAppBtn) &&
      pinModalMarkup.includes(TRANSLATIONS.en.logoutBtn) &&
      !pinModalMarkup.includes('Forgot PIN') &&
      !pinModalMarkup.includes('Recovery'),
    'AppPinLockModal renders normal PIN unlock + Sign Out without unfinished OTP recovery flow'
  );

  // Client fetchAccountSecuritySettings distinguishes HTTP 401/500 errors from offline failures
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: false, error: 'Authentication required.' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      })) as typeof fetch;
    const unauthSettingsRes = await fetchAccountSecuritySettings('client-test-user-1');
    assertEqual(unauthSettingsRes.ok, false, '401 settings returns ok=false');
    assertEqual(unauthSettingsRes.offline, false, '401 settings must not misclassify as offline');
    assertEqual(unauthSettingsRes.error, 'Authentication required.', '401 error message surfaced cleanly');

    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const netFailSettingsRes = await fetchAccountSecuritySettings('client-test-user-1');
    assertEqual(netFailSettingsRes.ok, false, 'Network failure returns ok=false');
    assertEqual(netFailSettingsRes.offline, true, 'Network exception classified as offline=true');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // Super Admin App PIN management + structured JSON 500 on unexpected DB error
  const superAdminStore = new SecurityAuthMemoryStore();
  const superAdminUser = {
    id: 'super-admin-tenant-1',
    email: 'bc260436573mha@vu.edu.pk',
    shopName: 'SmartBitz HQ',
    emailConfirmed: true,
    appMetadataRole: 'super_admin',
    jwt: 'test-jwt-super-admin',
  };
  const superAdminApp = createPosExpressApp({
    securityStoreOverride: superAdminStore,
    authenticateOverride: async (req) => {
      if (req.header('authorization') === `Bearer ${superAdminUser.jwt}`) {
        return superAdminUser;
      }
      return null;
    },
  });

  const saServer = http.createServer(superAdminApp);
  await new Promise<void>((resolve) => saServer.listen(0, '127.0.0.1', resolve));
  const saAddr = saServer.address();
  if (!saAddr || typeof saAddr === 'string') {
    throw new Error('Failed to start Super Admin test server');
  }
  const saBaseUrl = `http://127.0.0.1:${saAddr.port}`;
  try {
    const saHeaders = { Authorization: `Bearer ${superAdminUser.jwt}` };

    const saNoAuth = await requestJson(saBaseUrl, 'GET', '/api/security/settings');
    assertEqual(saNoAuth.status, 401, 'Unauthenticated request blocked for security settings');

    const saGet = await requestJson(saBaseUrl, 'GET', '/api/security/settings', undefined, saHeaders);
    assertEqual(saGet.status, 200, 'Super Admin loads security settings cleanly');

    const saBadPin = await requestJson(
      saBaseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '12' },
      saHeaders
    );
    assertEqual(saBadPin.status, 400, 'Invalid App PIN format rejected for Super Admin');

    const saSetPin = await requestJson(
      saBaseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '654321' },
      saHeaders
    );
    assertEqual(saSetPin.status, 200, 'Super Admin sets App PIN');
    assertEqual(
      (saSetPin.json.settings as Record<string, unknown>).appPinEnabled,
      true,
      'Super Admin App PIN enabled'
    );

    const throwingStore = new SecurityAuthMemoryStore();
    throwingStore.settings.get = () => {
      throw new Error('Simulated database failure');
    };
    const throwingApp = createPosExpressApp({
      securityStoreOverride: throwingStore,
      authenticateOverride: async () => superAdminUser,
    });
    const errServer = http.createServer(throwingApp);
    await new Promise<void>((resolve) => errServer.listen(0, '127.0.0.1', resolve));
    const errAddr = errServer.address();
    if (!errAddr || typeof errAddr === 'string') {
      throw new Error('Failed to start error-handling test server');
    }
    try {
      const errRes = await requestJson(
        `http://127.0.0.1:${errAddr.port}`,
        'GET',
        '/api/security/settings',
        undefined,
        saHeaders
      );
      assertEqual(errRes.status, 500, 'Unexpected backend exception returns HTTP 500');
      assertEqual(errRes.json.error, 'Simulated database failure', 'Error response preserves safe message');
    } finally {
      await new Promise<void>((resolve) => errServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => saServer.close(() => resolve()));
  }

  // Config defaults preserved cleanly
  const cfg = resolveSecurityAuthConfig({ appPinMaxAttempts: 6, appPinLockoutSeconds: 240 });
  assertEqual(cfg.appPinMaxAttempts, 6, 'resolveSecurityAuthConfig preserves appPinMaxAttempts');
  assertEqual(cfg.appPinLockoutSeconds, 240, 'resolveSecurityAuthConfig preserves appPinLockoutSeconds');

  console.log('All App PIN security, normal auth, and OTP removal verification checks PASSED.');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
