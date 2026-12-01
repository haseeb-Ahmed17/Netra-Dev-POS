// Comprehensive verification tests for Email Two-Factor Authentication (2FA),
// Optional App PIN (4-6 digits), and Forgot PIN Email Recovery System.
// Run with: npx tsx tests/security2faAppPin.test.ts

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createPosExpressApp } from '../serverApp';
import {
  SecurityAuthMemoryStore,
  parseSenderEmailHeader,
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
  markAppPinUnlockedForSession,
  request2FaSettingsChallenge,
  saveAppPinState,
  syncLocalAppPinStateFromServerSummary,
  verifyAppPinUnlock,
} from '../src/lib/securityClient';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AccountSecuritySettingsSection } from '../src/components/AccountSecuritySettingsSection';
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
  const json = (await res.json()) as Record<string, unknown>;
  return { status: res.status, json };
}

async function runTests(): Promise<void> {
  // Set up clean browser-like storage globals for client security tests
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

  // Ensure existing staff PIN hashing remains intact
  const staffPinHash = await hashPinAsync('4321');
  assert(await verifyPinHashAsync('4321', staffPinHash), 'Staff 4-digit PIN still works');

  // -------------------------------------------------------------------------
  // 2. Server Express Integration: Email 2FA, App PIN & Forgot PIN Recovery
  // -------------------------------------------------------------------------
  const securityStore = new SecurityAuthMemoryStore();
  let fakeNowMs = Date.parse('2026-12-01T10:00:00.000Z');
  const sentEmails: Array<{ to: string; purpose: string; code: string }> = [];

  const testUser = {
    id: 'user-sec-tenant-1',
    email: 'owner@smartbitzstore.pk',
    shopName: 'SmartBitz Flagship',
    emailConfirmed: true,
    jwt: 'test-jwt-user-1',
  };

  const otherUser = {
    id: 'user-sec-tenant-2',
    email: 'other@smartbitzstore.pk',
    shopName: 'Other Store',
    emailConfirmed: true,
    jwt: 'test-jwt-user-2',
  };

  let currentPassword = 'StrongPassword#2026';

  const app = createPosExpressApp({
    securityStoreOverride: securityStore,
    securityEnvOverride: {
      otpTtlSeconds: 120,
      resendCooldownSeconds: 30,
      otpMaxAttempts: 5,
      appPinMaxAttempts: 5,
      appPinLockoutSeconds: 180,
      rateLimitMaxPerWindow: 20,
    },
    securityNowMsOverride: () => fakeNowMs,
    securityEmailSenderOverride: async (payload) => {
      sentEmails.push({ to: payload.to, purpose: payload.purpose, code: payload.code });
      return { ok: true, provider: 'test-capture' };
    },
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
      if (auth === `Bearer ${otherUser.jwt}`) return otherUser;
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

    // A) Initial security settings: 2FA disabled, App PIN disabled, never exposes pin hash
    const initialRes = await requestJson(baseUrl, 'GET', '/api/security/settings', undefined, authHeaders);
    assertEqual(initialRes.status, 200, 'Initial settings HTTP 200');
    const initialSettings = initialRes.json.settings as Record<string, unknown>;
    assertEqual(initialSettings.email2faEnabled, false, '2FA initially disabled');
    assertEqual(initialSettings.appPinEnabled, false, 'App PIN initially disabled');
    assert(!('app_pin_hash' in initialSettings), 'Never expose app_pin_hash to frontend');

    // B) Login with 2FA disabled returns session immediately
    const no2faLogin = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-start', {
      email: testUser.email,
      password: currentPassword,
    });
    assertEqual(no2faLogin.status, 200, 'Login without 2FA returns 200');
    assertEqual(no2faLogin.json.requires2fa, false, '2FA not required when disabled');
    assert(Boolean((no2faLogin.json.session as Record<string, unknown>)?.access_token), 'Session issued directly when 2FA off');

    // C) Enable Email 2FA requires password re-auth + OTP verification
    const badPwChallenge = await requestJson(
      baseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: 'WrongPassword!' },
      authHeaders
    );
    assertEqual(badPwChallenge.status, 401, 'Wrong password rejected before enabling 2FA');

    const enableChallengeRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword },
      authHeaders
    );
    assertEqual(enableChallengeRes.status, 200, 'Enable 2FA challenge sent');
    const enableChallenge = enableChallengeRes.json.challenge as Record<string, unknown>;
    const enableOtp = sentEmails[sentEmails.length - 1]!.code;
    assert(/^\d{6}$/.test(enableOtp), 'Sent OTP is 6 digits');

    const challengeRecord = securityStore.challenges.get(String(enableChallenge.challengeId));
    assert(challengeRecord && !challengeRecord.code_hash.includes(enableOtp), 'OTP must never be stored in plaintext');

    const enableConfirmRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/2fa/toggle',
      {
        action: 'enable',
        challengeId: enableChallenge.challengeId,
        code: enableOtp,
      },
      authHeaders
    );
    assertEqual(enableConfirmRes.status, 200, 'Enable 2FA succeeds with valid OTP');
    assertEqual(
      (enableConfirmRes.json.settings as Record<string, unknown>).email2faEnabled,
      true,
      '2FA is now enabled'
    );

    // D) Login with 2FA enabled: password returns challengeId WITHOUT session tokens
    const login2faStart = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-start', {
      email: testUser.email,
      password: currentPassword,
    });
    assertEqual(login2faStart.status, 200, 'Login 2FA start succeeds');
    assertEqual(login2faStart.json.requires2fa, true, 'Requires 2FA step');
    assert(!('session' in login2faStart.json), 'Session MUST NOT be leaked before OTP verification');
    const loginChallenge = login2faStart.json.challenge as Record<string, unknown>;
    const loginChallengeId = String(loginChallenge.challengeId);
    const firstLoginOtp = sentEmails[sentEmails.length - 1]!.code;

    // E) Resend cooldown enforced -> then succeeds after 30s & invalidates old OTP
    const earlyResend = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-resend', {
      challengeId: loginChallengeId,
    });
    assertEqual(earlyResend.status, 429, 'Resend before cooldown is blocked');
    assertEqual(earlyResend.json.code, 'RESEND_COOLDOWN_ACTIVE', 'Cooldown error code returned');

    fakeNowMs += 31_000;
    const validResend = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-resend', {
      challengeId: loginChallengeId,
    });
    assertEqual(validResend.status, 200, 'Resend after cooldown succeeds');
    const secondLoginOtp = sentEmails[sentEmails.length - 1]!.code;

    // Verify incorrect OTP rejects cleanly and does not leak session
    const wrongOtpRes = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
      challengeId: loginChallengeId,
      code: '000000' === secondLoginOtp ? '999999' : '000000',
    });
    assertEqual(wrongOtpRes.status, 400, 'Incorrect OTP rejected');
    assert(!('session' in wrongOtpRes.json), 'No session on wrong OTP');

    // Old OTP before resend also fails if distinct
    if (firstLoginOtp !== secondLoginOtp) {
      const staleOtpRes = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
        challengeId: loginChallengeId,
        code: firstLoginOtp,
      });
      assertEqual(staleOtpRes.status, 400, 'Old OTP invalidated after resend');
    }

    // Complete login with valid resent OTP
    const validVerifyRes = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
      challengeId: loginChallengeId,
      code: secondLoginOtp,
    });
    assertEqual(validVerifyRes.status, 200, 'Valid OTP completes 2FA login');
    assertEqual(
      (validVerifyRes.json.session as Record<string, unknown>).access_token,
      'issued-access-token-123',
      'Session issued only after OTP verification'
    );

    // F) OTP single-use prevention (reuse must fail)
    const reuseRes = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
      challengeId: loginChallengeId,
      code: secondLoginOtp,
    });
    assertEqual(reuseRes.status, 400, 'Reusing consumed OTP is rejected');
    assertEqual(reuseRes.json.code, 'OTP_ALREADY_USED', 'OTP reuse returns OTP_ALREADY_USED');

    // G) Expired OTP rejection
    const expLoginStart = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-start', {
      email: testUser.email,
      password: currentPassword,
    });
    const expChallengeId = String((expLoginStart.json.challenge as Record<string, unknown>).challengeId);
    const expOtp = sentEmails[sentEmails.length - 1]!.code;
    fakeNowMs += 130_000; // past 120s TTL
    const expVerifyRes = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
      challengeId: expChallengeId,
      code: expOtp,
    });
    assertEqual(expVerifyRes.status, 400, 'Expired OTP rejected');
    assertEqual(expVerifyRes.json.code, 'OTP_EXPIRED', 'Expired OTP returns OTP_EXPIRED');

    // H) Brute-force attempt lockout on OTP
    const bfLoginStart = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-start', {
      email: testUser.email,
      password: currentPassword,
    });
    const bfChallengeId = String((bfLoginStart.json.challenge as Record<string, unknown>).challengeId);
    const bfValidOtp = sentEmails[sentEmails.length - 1]!.code;
    const bfWrongCode = bfValidOtp === '111111' ? '222222' : '111111';
    for (let i = 0; i < 5; i++) {
      await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
        challengeId: bfChallengeId,
        code: bfWrongCode,
      });
    }
    const afterMaxAttempts = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-verify', {
      challengeId: bfChallengeId,
      code: bfValidOtp,
    });
    assertEqual(afterMaxAttempts.status, 429, 'Locked after 5 wrong OTP attempts even with valid code');
    assertEqual(afterMaxAttempts.json.code, 'OTP_MAX_ATTEMPTS', 'Max attempts code returned');

    // I) Disable 2FA via password re-auth + OTP
    const disableChallengeRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'disable', currentPassword },
      authHeaders
    );
    assertEqual(disableChallengeRes.status, 200, 'Disable 2FA challenge issued');
    const disableOtp = sentEmails[sentEmails.length - 1]!.code;
    const disableConfirmRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/2fa/toggle',
      {
        action: 'disable',
        challengeId: (disableChallengeRes.json.challenge as Record<string, unknown>).challengeId,
        code: disableOtp,
      },
      authHeaders
    );
    assertEqual(disableConfirmRes.status, 200, '2FA disabled with OTP');
    assertEqual(
      (disableConfirmRes.json.settings as Record<string, unknown>).email2faEnabled,
      false,
      '2FA status updated to disabled'
    );

    // J) Optional App PIN Enable, Verify, Attempt Lockout & Forgot PIN Email Recovery
    const setPinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/set',
      { newPin: '246810' },
      authHeaders
    );
    assertEqual(setPinRes.status, 200, 'Enable 6-digit App PIN succeeds');
    assertEqual((setPinRes.json.settings as Record<string, unknown>).appPinEnabled, true, 'App PIN enabled');

    const storedRecord = securityStore.settings.get(testUser.id);
    assert(storedRecord?.app_pin_hash?.startsWith('pbkdf2_sha256$'), 'Server stores PBKDF2 App PIN hash');
    assert(!storedRecord?.app_pin_hash?.includes('246810'), 'Server never stores plaintext App PIN');

    // Correct App PIN verifies
    const okPinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '246810' },
      authHeaders
    );
    assertEqual(okPinRes.status, 200, 'Correct App PIN unlocks');

    // 5 wrong App PIN attempts trigger lockout
    for (let i = 0; i < 4; i++) {
      const wrongPin = await requestJson(
        baseUrl,
        'POST',
        '/api/security/app-pin/verify',
        { pin: '1111' },
        authHeaders
      );
      assertEqual(wrongPin.status, 401, `Wrong PIN attempt ${i + 1} returns 401`);
    }
    const fifthWrong = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '1111' },
      authHeaders
    );
    assertEqual(fifthWrong.status, 429, '5th wrong App PIN triggers temporary lockout');
    assertEqual(fifthWrong.json.code, 'APP_PIN_LOCKED', 'APP_PIN_LOCKED returned');

    // Even valid PIN is blocked while locked out
    const lockedOutValid = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '246810' },
      authHeaders
    );
    assertEqual(lockedOutValid.status, 429, 'Valid App PIN blocked during active lockout');

    // K) Forgot PIN Email Recovery: anti-enumeration unauthenticated, expired code rejected, reset invalidates old PIN
    const unauthRecovery = await requestJson(baseUrl, 'POST', '/api/auth/pin-recovery/start', {
      email: 'nonexistent@example.com',
    });
    assertEqual(unauthRecovery.status, 200, 'Unauthenticated lookup never reveals account existence');
    assert(!('challenge' in unauthRecovery.json), 'Unauthenticated lookup issues no challenge');

    // Expired recovery code test
    const recStart1 = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/start',
      {},
      authHeaders
    );
    assertEqual(recStart1.status, 200, 'Authenticated PIN recovery sends email code');
    const recChallengeId1 = String((recStart1.json.challenge as Record<string, unknown>).challengeId);
    const recCode1 = sentEmails[sentEmails.length - 1]!.code;
    fakeNowMs += 130_000;
    const recVerifyExpired = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/verify',
      { challengeId: recChallengeId1, code: recCode1 },
      authHeaders
    );
    assertEqual(recVerifyExpired.status, 400, 'Expired recovery code rejected');
    assertEqual(recVerifyExpired.json.code, 'OTP_EXPIRED', 'Expired recovery code error');

    // Valid recovery flow resets PIN, clears lockout, bumps version, invalidates old PIN, keeps password unchanged
    const recStart2 = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/start',
      {},
      authHeaders
    );
    const recChallengeId2 = String((recStart2.json.challenge as Record<string, unknown>).challengeId);
    const recCode2 = sentEmails[sentEmails.length - 1]!.code;
    const recVerifyOk = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/verify',
      { challengeId: recChallengeId2, code: recCode2 },
      authHeaders
    );
    assertEqual(recVerifyOk.status, 200, 'Valid recovery code returns recoveryToken');
    const recoveryToken = String(recVerifyOk.json.recoveryToken);

    const recComplete = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/complete',
      { recoveryToken, newPin: '918273', confirmPin: '918273' },
      authHeaders
    );
    assertEqual(recComplete.status, 200, 'Recovery complete resets App PIN');
    const recSettings = recComplete.json.settings as Record<string, unknown>;
    assertEqual(recSettings.appPinVersion, 2, 'App PIN version incremented after reset');
    assertEqual(recSettings.failedPinAttempts, 0, 'Failed attempts cleared after recovery');
    assertEqual(recSettings.pinLockedUntil, null, 'Lockout cleared after recovery');

    // Old PIN is immediately invalid
    const oldPinRejected = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '246810' },
      authHeaders
    );
    assertEqual(oldPinRejected.status, 401, 'Old App PIN fails immediately after recovery');

    // New PIN works immediately
    const newPinOk = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/verify',
      { pin: '918273' },
      authHeaders
    );
    assertEqual(newPinOk.status, 200, 'New App PIN works immediately after recovery');

    // Recovery token cannot be reused
    const reuseRecToken = await requestJson(
      baseUrl,
      'POST',
      '/api/auth/pin-recovery/complete',
      { recoveryToken, newPin: '5555', confirmPin: '5555' },
      authHeaders
    );
    assertEqual(reuseRecToken.status, 400, 'Recovery token cannot be reused');

    // Account password remains intact after PIN recovery
    const pwStillWorks = await requestJson(baseUrl, 'POST', '/api/auth/2fa/login-start', {
      email: testUser.email,
      password: currentPassword,
    });
    assertEqual(pwStillWorks.status, 200, 'Account password is never changed by PIN recovery');

    // Disable App PIN with current PIN
    const disablePinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/security/app-pin/disable',
      { currentPin: '918273' },
      authHeaders
    );
    assertEqual(disablePinRes.status, 200, 'App PIN disabled with current PIN');
    assertEqual((disablePinRes.json.settings as Record<string, unknown>).appPinEnabled, false, 'App PIN now disabled');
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

  // Save offline App PIN verifier hash (never plaintext) & test offline unlock + lockout + version bump invalidation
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

  // Wrong PIN offline rejected
  const offlineWrong = await verifyAppPinUnlock({
    userId: offlineUser.id,
    pin: '99999',
    isOffline: true,
    nowMs: nowOfflineMs,
  });
  assertEqual(offlineWrong.ok, false, 'Offline wrong App PIN rejected');

  // Correct PIN offline unlocks & marks session unlocked for version 1
  const offlineRight = await verifyAppPinUnlock({
    userId: offlineUser.id,
    pin: '45678',
    isOffline: true,
    nowMs: nowOfflineMs,
  });
  assertEqual(offlineRight.ok, true, 'Offline valid App PIN unlocks');
  assert(isAppPinUnlockedForSession(offlineUser.id, 1), 'Session unlocked for version 1');

  // Server summary version bump (e.g. Forgot PIN recovery completed elsewhere) immediately invalidates cached session & verifier
  await syncLocalAppPinStateFromServerSummary(offlineUser.id, {
    email2faEnabled: false,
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

  // Offline App PIN recovery restriction & non-bypass checks
  const appPinModalSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AppPinLockModal.tsx'), 'utf8');
  assert(
    appPinModalSrc.includes('if (isOffline)') &&
      appPinModalSrc.includes('secRecoveryOfflineError') &&
      appPinModalSrc.includes('disabled={recoveryBusy || isOffline}'),
    'AppPinLockModal blocks Forgot PIN recovery cleanly when offline without bypassing PIN lock'
  );
  assertEqual(resolveApiUrl('/api/auth/2fa/login-start'), '/api/auth/2fa/login-start', 'Web resolves relative API route cleanly');

  // Bilingual checks (EN + Urdu RTL translations populated)
  assert(TRANSLATIONS.en.sec2faOtpTitle.length > 0 && TRANSLATIONS.ur.sec2faOtpTitle.length > 0, 'EN/UR 2FA title present');
  assert(TRANSLATIONS.en.secRecoveryOfflineError.length > 0 && TRANSLATIONS.ur.secRecoveryOfflineError.length > 0, 'EN/UR offline recovery message present');

  // PWA & Electron safety invariants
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

  // Verify zero plaintext secret storage references in UI components
  const authViewSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AuthView.tsx'), 'utf8');
  const secSettingsSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/components/AccountSecuritySettingsSection.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const supabaseClientSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/lib/supabaseClient.ts'), 'utf8');
  for (const [name, src] of [
    ['AuthView.tsx', authViewSrc],
    ['AppPinLockModal.tsx', appPinModalSrc],
    ['AccountSecuritySettingsSection.tsx', secSettingsSrc],
  ] as const) {
    assert(!src.includes('SUPABASE_SERVICE_ROLE_KEY'), `${name} must never reference service role key`);
    assert(!src.includes('RESEND_API_KEY'), `${name} must never reference email provider secret`);
  }

  // -------------------------------------------------------------------------
  // 5. Account Security UI Regression: No Infinite Loading Loop, Super Admin,
  //    Client Error vs Offline Distinction, & Server 500 Error Handling
  // -------------------------------------------------------------------------
  // A) Verify React callback stability & networkReachable recovery invariants
  assert(
    secSettingsSrc.includes('onSecurityUpdatedRef') &&
      /useCallback\(async \(\) => \{[\s\S]*finally\s*\{[\s\S]*setLoading\(false\)[\s\S]*\}\s*\}, \[userId\]\)/.test(
        secSettingsSrc
      ),
    'AccountSecuritySettingsSection loadSettings must depend only on [userId] via onSecurityUpdatedRef and always clear loading in finally'
  );
  assert(
    secSettingsSrc.includes('if (!res.offline && res.error)'),
    'AccountSecuritySettingsSection surfaces non-offline HTTP/auth errors instead of silently locking'
  );
  assert(
    appSrc.includes('const handleSecurityUpdated = useCallback(') &&
      appSrc.includes('setNetworkReachable(true);') &&
      appSrc.includes('onSecurityUpdated={handleSecurityUpdated}'),
    'App.tsx memoizes handleSecurityUpdated with shallow bailout and restores networkReachable on successful security fetch'
  );
  assert(
    supabaseClientSrc.includes('refreshSession') &&
      supabaseClientSrc.includes('forceRefresh'),
    'getAuthenticatedRequestHeaders supports proactive & forced session token refresh'
  );

  // SSR smoke test: AccountSecuritySettingsSection renders Enable Email 2FA & Enable App PIN buttons cleanly
  const onlineMarkup = renderToStaticMarkup(
    React.createElement(AccountSecuritySettingsSection, {
      userId: 'super-admin-ui-1',
      userEmail: 'bc260436573mha@vu.edu.pk',
      isOffline: false,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    onlineMarkup.includes(TRANSLATIONS.en.secEnable2faBtn) &&
      onlineMarkup.includes(TRANSLATIONS.en.secEnableAppPinBtn) &&
      !onlineMarkup.includes(TRANSLATIONS.en.secOfflineUnavailableNote),
    'Online AccountSecuritySettingsSection renders both controls without offline banner'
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

  // B) Client fetchAccountSecuritySettings distinguishes HTTP 401/500 errors from offline network failures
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
    assertEqual(
      unauthSettingsRes.error,
      'Authentication required.',
      '401 error message surfaced cleanly'
    );

    globalThis.fetch = (async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    const netFailSettingsRes = await fetchAccountSecuritySettings('client-test-user-1');
    assertEqual(netFailSettingsRes.ok, false, 'Network failure returns ok=false');
    assertEqual(netFailSettingsRes.offline, true, 'Network exception classified as offline=true');
  } finally {
    globalThis.fetch = originalFetch;
  }

  // C) Super Admin can enable Email 2FA & App PIN while security checks remain enforced,
  //    and unexpected store errors return JSON 500 safely
  const superAdminStore = new SecurityAuthMemoryStore();
  const superAdminEmails: Array<{ to: string; purpose: string; code: string }> = [];
  const superAdminUser = {
    id: 'super-admin-tenant-1',
    email: 'bc260436573mha@vu.edu.pk',
    shopName: 'SmartBitz HQ',
    emailConfirmed: true,
    appMetadataRole: 'super_admin',
    jwt: 'test-jwt-super-admin',
  };
  const superAdminPw = 'FounderStrong#2026';

  const superAdminApp = createPosExpressApp({
    securityStoreOverride: superAdminStore,
    securityEmailSenderOverride: async (payload) => {
      superAdminEmails.push({ to: payload.to, purpose: payload.purpose, code: payload.code });
      return { ok: true, provider: 'test-capture' };
    },
    securityPasswordVerifierOverride: async (email, password) => {
      if (email === superAdminUser.email && password === superAdminPw) {
        return {
          ok: true,
          user: {
            id: superAdminUser.id,
            email: superAdminUser.email,
            shopName: superAdminUser.shopName,
            emailConfirmed: true,
          },
          session: {
            access_token: 'super-admin-access-token',
            refresh_token: 'super-admin-refresh-token',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
          },
        };
      }
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    },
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

    // Unauthenticated still blocked
    const saNoAuth = await requestJson(saBaseUrl, 'GET', '/api/security/settings');
    assertEqual(saNoAuth.status, 401, 'Unauthenticated request blocked for security settings');

    // Super Admin loads security settings
    const saGet = await requestJson(saBaseUrl, 'GET', '/api/security/settings', undefined, saHeaders);
    assertEqual(saGet.status, 200, 'Super Admin loads security settings cleanly');

    // Wrong password still rejected for Super Admin 2FA toggle (no bypass)
    const saBadPw = await requestJson(
      saBaseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: 'wrong' },
      saHeaders
    );
    assertEqual(saBadPw.status, 401, 'Super Admin must still pass password re-verification');

    // Valid password + OTP enables Email 2FA for Super Admin
    const saChallenge = await requestJson(
      saBaseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: superAdminPw },
      saHeaders
    );
    assertEqual(saChallenge.status, 200, 'Super Admin receives 2FA challenge');
    const saOtp = superAdminEmails[superAdminEmails.length - 1]!.code;
    const saEnable2fa = await requestJson(
      saBaseUrl,
      'POST',
      '/api/security/2fa/toggle',
      {
        action: 'enable',
        challengeId: (saChallenge.json.challenge as Record<string, unknown>).challengeId,
        code: saOtp,
      },
      saHeaders
    );
    assertEqual(saEnable2fa.status, 200, 'Super Admin enables Email 2FA with valid OTP');
    assertEqual(
      (saEnable2fa.json.settings as Record<string, unknown>).email2faEnabled,
      true,
      'Super Admin Email 2FA enabled'
    );

    // Super Admin enables App PIN while format & re-auth rules remain enforced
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

    // Unexpected backend exception returns structured JSON 500 instead of hanging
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
      assertEqual(errRes.status, 500, 'Unhandled store error returns clean 500 JSON');
      assertEqual(errRes.json.ok, false, 'Error JSON includes ok=false');
      assertEqual(errRes.json.error, 'Simulated database failure', 'Error JSON surfaces reason');
    } finally {
      await new Promise<void>((resolve) => errServer.close(() => resolve()));
    }
  } finally {
    await new Promise<void>((resolve) => saServer.close(() => resolve()));
  }

  // -------------------------------------------------------------------------
  // 6. Resend Email Delivery Request, Response Parsing, Env Sanitization &
  //    Safe Server-Side Logging (Never Exposing API Keys, Passwords or OTPs)
  // -------------------------------------------------------------------------
  const sanitizedCfg = resolveSecurityAuthConfig({
    resendApiKey: '  "Bearer re_secret_test_key_999"  ',
    emailFrom: ' "SmartBitz POS <security@smartbitz.pk>" ',
  });
  assertEqual(
    sanitizedCfg.resendApiKey,
    're_secret_test_key_999',
    'resolveSecurityAuthConfig strips accidental outer quotes and Bearer prefix from RESEND_API_KEY'
  );
  assertEqual(
    sanitizedCfg.emailFrom,
    'SmartBitz POS <security@smartbitz.pk>',
    'resolveSecurityAuthConfig strips accidental outer quotes from AUTH_EMAIL_FROM'
  );

  const quotedDisplaySender = parseSenderEmailHeader('"SmartBitz POS" <security@smartbitz.pk>');
  assert(quotedDisplaySender.valid, 'Preserves RFC 5322 quoted display name format');
  assertEqual(quotedDisplaySender.address, 'security@smartbitz.pk', 'Extracts sender address cleanly');

  const placeholderSender = parseSenderEmailHeader('SmartBitz POS <security@yourdomain.com>');
  assert(placeholderSender.isPlaceholderDomain, 'Detects unedited .env.example placeholder domain');

  const resendRequests: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  let resendBehavior: 'ok' | 'forbidden_json' | 'network_error' = 'ok';
  const capturedLogs: string[] = [];
  const origConsoleError = console.error;
  const origConsoleInfo = console.info;

  const resendApp = createPosExpressApp({
    securityStoreOverride: new SecurityAuthMemoryStore(),
    securityEnvOverride: {
      resendApiKey: '"re_live_mock_secret_key_12345"',
      emailFrom: '"SmartBitz POS <security@smartbitz.pk>"',
      rateLimitMaxPerWindow: 20,
    },
    securityPasswordVerifierOverride: async (email, password) => {
      if (email === superAdminUser.email && password === superAdminPw) {
        return {
          ok: true,
          user: {
            id: superAdminUser.id,
            email: superAdminUser.email,
            shopName: superAdminUser.shopName,
            emailConfirmed: true,
          },
          session: {
            access_token: 'sa-tok',
            refresh_token: 'sa-ref',
          },
        };
      }
      return { ok: false, status: 401, error: 'Invalid email or password.' };
    },
    authenticateOverride: async (req) =>
      req.header('authorization') === `Bearer ${superAdminUser.jwt}` ? superAdminUser : null,
    securityEmailFetchOverride: (async (url, init) => {
      const headers = new Headers(init?.headers);
      const parsedPayload = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
      resendRequests.push({
        url: String(url),
        auth: headers.get('Authorization'),
        body: parsedPayload,
      });
      if (resendBehavior === 'network_error') {
        throw new Error('connect ETIMEDOUT api.resend.com Bearer re_live_mock_secret_key_12345');
      }
      if (resendBehavior === 'forbidden_json') {
        return new Response(
          JSON.stringify({
            statusCode: 403,
            name: 'validation_error',
            message:
              'You can only send testing emails to your own email address. Please verify a domain at resend.com/domains.',
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ id: 'resend-msg-abc-123' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as typeof fetch,
  });

  const resendServer = http.createServer(resendApp);
  await new Promise<void>((resolve) => resendServer.listen(0, '127.0.0.1', resolve));
  const resendAddr = resendServer.address();
  if (!resendAddr || typeof resendAddr === 'string') {
    throw new Error('Failed to start Resend delivery test server');
  }
  const resendBaseUrl = `http://127.0.0.1:${resendAddr.port}`;

  try {
    console.error = (...args: unknown[]) => {
      capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };
    console.info = (...args: unknown[]) => {
      capturedLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    };

    const saHeaders = { Authorization: `Bearer ${superAdminUser.jwt}` };

    // 1) Successful Resend delivery with sanitized key & from header
    resendBehavior = 'ok';
    const resendOk = await requestJson(
      resendBaseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: superAdminPw },
      saHeaders
    );
    assertEqual(resendOk.status, 200, 'Resend 200 OK succeeds');
    assertEqual(resendRequests.length, 1, 'Called Resend once');
    assertEqual(resendRequests[0]!.url, 'https://api.resend.com/emails', 'Targets Resend /emails endpoint');
    assertEqual(
      resendRequests[0]!.auth,
      'Bearer re_live_mock_secret_key_12345',
      'Stripped surrounding quotes from Authorization Bearer token'
    );
    assertEqual(
      resendRequests[0]!.body.from,
      'SmartBitz POS <security@smartbitz.pk>',
      'Stripped surrounding quotes from from header'
    );
    const sentHtml = String(resendRequests[0]!.body.html || '');
    const sentOtpMatch = />\s*(\d{6})\s*</.exec(sentHtml);
    assert(Boolean(sentOtpMatch?.[1]), 'Resend email HTML includes 6-digit OTP');
    const sentOtp = sentOtpMatch![1];

    // 2) Resend 403 JSON validation_error surfaces full Resend message cleanly (no truncated JSON)
    resendBehavior = 'forbidden_json';
    const resendForbidden = await requestJson(
      resendBaseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: superAdminPw },
      saHeaders
    );
    assertEqual(resendForbidden.status, 502, 'Resend 403 maps to 502 delivery failure');
    assertEqual(resendForbidden.json.code, 'EMAIL_DELIVERY_FAILED', 'Returns EMAIL_DELIVERY_FAILED');
    assert(
      String(resendForbidden.json.error).includes('Please verify a domain at resend.com/domains') &&
        !String(resendForbidden.json.error).includes('{"statusCode"'),
      'Parses Resend JSON error message cleanly without raw JSON truncation'
    );

    // 3) Network error redacts any accidental API key token in logs & error output
    resendBehavior = 'network_error';
    const resendNetErr = await requestJson(
      resendBaseUrl,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: superAdminPw },
      saHeaders
    );
    assertEqual(resendNetErr.status, 502, 'Resend network failure returns 502 JSON');
    assert(
      !String(resendNetErr.json.error).includes('re_live_mock_secret_key_12345'),
      'Returned error never leaks Resend API key'
    );

    // Verify safe logging: errors logged, zero secrets/passwords/OTPs in logs
    const combinedLogs = capturedLogs.join('\n');
    assert(combinedLogs.includes('resend_api_rejected'), 'Server logs Resend rejection stage');
    assert(combinedLogs.includes('resend_network_error'), 'Server logs Resend network error stage');
    assert(!combinedLogs.includes('re_live_mock_secret_key_12345'), 'Logs NEVER expose RESEND_API_KEY');
    assert(!combinedLogs.includes(superAdminPw), 'Logs NEVER expose account password');
    assert(!combinedLogs.includes(sentOtp), 'Logs NEVER expose 6-digit OTP');
  } finally {
    console.error = origConsoleError;
    console.info = origConsoleInfo;
    await new Promise<void>((resolve) => resendServer.close(() => resolve()));
  }

  // 4) Placeholder/invalid AUTH_EMAIL_FROM is rejected cleanly before external fetch
  let placeholderFetchCalled = false;
  const badFromApp = createPosExpressApp({
    securityStoreOverride: new SecurityAuthMemoryStore(),
    securityEnvOverride: {
      resendApiKey: 're_valid_test_key',
      emailFrom: 'SmartBitz POS <security@yourdomain.com>',
    },
    securityPasswordVerifierOverride: async () => ({
      ok: true,
      user: {
        id: superAdminUser.id,
        email: superAdminUser.email,
        shopName: superAdminUser.shopName,
        emailConfirmed: true,
      },
      session: { access_token: 'tok', refresh_token: 'ref' },
    }),
    authenticateOverride: async () => superAdminUser,
    securityEmailFetchOverride: (async () => {
      placeholderFetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch,
  });
  const badFromServer = http.createServer(badFromApp);
  await new Promise<void>((resolve) => badFromServer.listen(0, '127.0.0.1', resolve));
  const badFromAddr = badFromServer.address();
  if (!badFromAddr || typeof badFromAddr === 'string') {
    throw new Error('Failed to start invalid-sender test server');
  }
  const origErr2 = console.error;
  try {
    console.error = () => {};
    const badFromRes = await requestJson(
      `http://127.0.0.1:${badFromAddr.port}`,
      'POST',
      '/api/security/2fa/challenge',
      { action: 'enable', currentPassword: superAdminPw },
      { Authorization: `Bearer ${superAdminUser.jwt}` }
    );
    assertEqual(badFromRes.status, 502, 'Invalid placeholder sender returns 502');
    assertEqual(badFromRes.json.code, 'INVALID_EMAIL_SENDER', 'Returns INVALID_EMAIL_SENDER');
    assert(!placeholderFetchCalled, 'Invalid sender must not call Resend API');
  } finally {
    console.error = origErr2;
    await new Promise<void>((resolve) => badFromServer.close(() => resolve()));
  }

  // 5) Client request2FaSettingsChallenge surfaces HTTP status on non-JSON gateway responses
  const origFetch2 = globalThis.fetch;
  try {
    globalThis.fetch = (async () =>
      new Response('<html>Bad Gateway</html>', {
        status: 502,
        headers: { 'Content-Type': 'text/html' },
      })) as typeof fetch;
    let caughtMsg = '';
    try {
      await request2FaSettingsChallenge('enable', superAdminPw);
    } catch (e) {
      caughtMsg = e instanceof Error ? e.message : String(e);
    }
    assert(
      caughtMsg.includes('HTTP 502'),
      'Client surfaces HTTP status hint when proxy/server returns non-JSON error page'
    );
  } finally {
    globalThis.fetch = origFetch2;
  }

  console.log('ALL SECURITY 2FA + APP PIN + FORGOT PIN TESTS PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
