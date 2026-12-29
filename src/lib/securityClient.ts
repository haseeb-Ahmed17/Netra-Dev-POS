import { resolveApiUrl } from './apiOrigin';
import { idbGetItem, idbRemoveItem, idbSetItemDetailed } from './indexedDbStore';
import {
  hashAppPinAsync,
  isValidAppPinFormat,
  verifyAppPinHashAsync,
} from './pinSecurity';
import {
  DEMO_APP_PIN_STATE_KEY,
  DEMO_APP_PIN_UNLOCKED_KEY,
  isDemoContext,
  isDemoUserId,
} from './demoMode';
import {
  getAuthenticatedRequestHeaders,
  supabase,
} from './supabaseClient';
import type {
  AccountSecuritySettingsSummary,
  AppPinLocalState,
} from '../types';

const APP_PIN_MAX_ATTEMPTS = 5;
const APP_PIN_LOCKOUT_MS = 5 * 60 * 1000;

function appPinStateStorageKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return DEMO_APP_PIN_STATE_KEY;
  }
  return `smartbitz_app_pin_state_${userId}_v1`;
}

function appPinUnlockedSessionKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return DEMO_APP_PIN_UNLOCKED_KEY;
  }
  return `smartbitz_app_pin_unlocked_${userId}_v1`;
}

export function getAppPinStateStorageKey(userId: string): string {
  return appPinStateStorageKey(userId);
}

export function getAppPinUnlockedSessionKey(userId: string): string {
  return appPinUnlockedSessionKey(userId);
}

function readLocalStorageJson<T>(key: string): T | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function writeLocalStorageJson(key: string, value: unknown): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // ignore storage quota errors; IndexedDB holds primary record
  }
}

export function readAppPinStateSync(userId: string): AppPinLocalState | null {
  const parsed = readLocalStorageJson<AppPinLocalState>(appPinStateStorageKey(userId));
  if (!parsed || parsed.userId !== userId) return null;
  return parsed;
}

export async function loadAppPinState(userId: string): Promise<AppPinLocalState | null> {
  const key = appPinStateStorageKey(userId);
  const fromIdb = await idbGetItem<AppPinLocalState>(key);
  if (fromIdb && fromIdb.userId === userId) {
    writeLocalStorageJson(key, fromIdb);
    return fromIdb;
  }
  const fromLs = readAppPinStateSync(userId);
  if (fromLs) {
    await idbSetItemDetailed(key, fromLs);
    return fromLs;
  }
  return null;
}

export async function saveAppPinState(state: AppPinLocalState): Promise<void> {
  const key = appPinStateStorageKey(state.userId);
  writeLocalStorageJson(key, state);
  await idbSetItemDetailed(key, state);
}

export async function clearAppPinState(userId: string): Promise<void> {
  const key = appPinStateStorageKey(userId);
  try {
    globalThis.localStorage?.removeItem(key);
  } catch {
    // ignore
  }
  await idbRemoveItem(key);
  clearAppPinUnlockedForSession(userId);
}

export function isAppPinUnlockedForSession(
  userId: string,
  expectedPinVersion: number
): boolean {
  try {
    const raw = globalThis.sessionStorage?.getItem(appPinUnlockedSessionKey(userId));
    if (!raw) return false;
    const parsed = JSON.parse(raw) as {
      userId?: string;
      appPinVersion?: number;
    };
    return (
      parsed?.userId === userId &&
      Number(parsed?.appPinVersion) === Number(expectedPinVersion)
    );
  } catch {
    return false;
  }
}

export function markAppPinUnlockedForSession(
  userId: string,
  appPinVersion: number
): void {
  try {
    globalThis.sessionStorage?.setItem(
      appPinUnlockedSessionKey(userId),
      JSON.stringify({
        userId,
        appPinVersion,
        unlockedAt: new Date().toISOString(),
      })
    );
  } catch {
    // ignore sessionStorage restrictions
  }
}

export function clearAppPinUnlockedForSession(userId: string): void {
  try {
    globalThis.sessionStorage?.removeItem(appPinUnlockedSessionKey(userId));
  } catch {
    // ignore
  }
}

export async function syncLocalAppPinStateFromServerSummary(
  userId: string,
  summary: AccountSecuritySettingsSummary
): Promise<AppPinLocalState> {
  const existing = await loadAppPinState(userId);
  const versionChanged =
    existing !== null && Number(existing.appPinVersion) !== Number(summary.appPinVersion);

  if (versionChanged || !summary.appPinEnabled) {
    clearAppPinUnlockedForSession(userId);
  }

  const next: AppPinLocalState = {
    userId,
    appPinEnabled: Boolean(summary.appPinEnabled),
    appPinVersion: Number(summary.appPinVersion) || 1,
    // Invalidate old offline PIN verifier hash immediately if server version bumped or disabled
    localVerifierHash:
      summary.appPinEnabled && !versionChanged ? existing?.localVerifierHash : undefined,
    failedAttempts: summary.failedPinAttempts ?? 0,
    lockedUntilMs: summary.pinLockedUntil
      ? new Date(summary.pinLockedUntil).getTime()
      : null,
    lastSecurityVerifiedAt: summary.lastSecurityVerifiedAt ?? null,
    updatedAt: new Date().toISOString(),
  };

  await saveAppPinState(next);
  return next;
}

async function fetchAuthenticatedSecurityApi(
  path: string,
  init: Omit<RequestInit, 'headers'>
): Promise<Response> {
  if (isDemoContext()) {
    throw new Error('Account security changes are disabled in Demo Mode.');
  }
  const headers = await getAuthenticatedRequestHeaders(false);
  const url = resolveApiUrl(path);
  let res = await fetch(url, { ...init, headers });
  if (
    res.status === 401 &&
    supabase &&
    (typeof navigator === 'undefined' || navigator.onLine !== false)
  ) {
    const refreshedHeaders = await getAuthenticatedRequestHeaders(true);
    if (refreshedHeaders.Authorization && refreshedHeaders.Authorization !== headers.Authorization) {
      res = await fetch(url, { ...init, headers: refreshedHeaders });
    }
  }
  return res;
}

export async function fetchAccountSecuritySettings(
  userId: string
): Promise<{
  ok: boolean;
  summary?: AccountSecuritySettingsSummary;
  localState?: AppPinLocalState | null;
  offline?: boolean;
  error?: string;
}> {
  const localState = await loadAppPinState(userId);
  if (isDemoContext(userId)) {
    return {
      ok: false,
      offline: true,
      localState,
      error: 'Account security settings are disabled in Demo Mode.',
    };
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return {
      ok: false,
      offline: true,
      localState,
    };
  }

  try {
    const res = await fetchAuthenticatedSecurityApi('/api/security/settings', {
      method: 'GET',
    });
    const json = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      settings?: AccountSecuritySettingsSummary;
      error?: string;
    };
    if (!res.ok || !json.ok || !json.settings) {
      return {
        ok: false,
        offline: false,
        localState,
        error:
          json.error ||
          (res.status === 401
            ? 'Your session expired. Please sign in again to manage Account Security.'
            : 'Unable to load account security settings.'),
      };
    }
    const synced = await syncLocalAppPinStateFromServerSummary(userId, json.settings);
    return {
      ok: true,
      summary: json.settings,
      localState: synced,
    };
  } catch {
    return {
      ok: false,
      offline: true,
      localState,
    };
  }
}

export async function setOrChangeAppPin(params: {
  userId: string;
  newPin: string;
  currentPin?: string;
  currentPassword?: string;
}): Promise<{ summary: AccountSecuritySettingsSummary; localState: AppPinLocalState }> {
  if (isDemoContext(params.userId)) {
    throw new Error('App PIN changes are disabled in Demo Mode.');
  }
  const cleanPin = params.newPin.trim();
  if (!isValidAppPinFormat(cleanPin)) {
    throw new Error('App PIN must be 4 to 6 numeric digits.');
  }

  const res = await fetchAuthenticatedSecurityApi('/api/security/app-pin/set', {
    method: 'POST',
    body: JSON.stringify({
      newPin: cleanPin,
      currentPin: params.currentPin?.trim() || undefined,
      currentPassword: params.currentPassword || undefined,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    settings?: AccountSecuritySettingsSummary;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.settings) {
    throw new Error(json.error || 'Unable to save App PIN.');
  }

  const localVerifierHash = await hashAppPinAsync(cleanPin);
  const localState: AppPinLocalState = {
    userId: params.userId,
    appPinEnabled: true,
    appPinVersion: json.settings.appPinVersion,
    localVerifierHash,
    failedAttempts: 0,
    lockedUntilMs: null,
    lastSecurityVerifiedAt: json.settings.lastSecurityVerifiedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  await saveAppPinState(localState);
  markAppPinUnlockedForSession(params.userId, json.settings.appPinVersion);
  return { summary: json.settings, localState };
}

export async function disableAppPin(params: {
  userId: string;
  currentPin?: string;
  currentPassword?: string;
}): Promise<AccountSecuritySettingsSummary> {
  if (isDemoContext(params.userId)) {
    throw new Error('App PIN changes are disabled in Demo Mode.');
  }
  const res = await fetchAuthenticatedSecurityApi('/api/security/app-pin/disable', {
    method: 'POST',
    body: JSON.stringify({
      currentPin: params.currentPin?.trim() || undefined,
      currentPassword: params.currentPassword || undefined,
    }),
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    settings?: AccountSecuritySettingsSummary;
    error?: string;
  };
  if (!res.ok || !json.ok || !json.settings) {
    throw new Error(json.error || 'Unable to disable App PIN.');
  }

  await saveAppPinState({
    userId: params.userId,
    appPinEnabled: false,
    appPinVersion: json.settings.appPinVersion,
    localVerifierHash: undefined,
    failedAttempts: 0,
    lockedUntilMs: null,
    lastSecurityVerifiedAt: json.settings.lastSecurityVerifiedAt ?? new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  clearAppPinUnlockedForSession(params.userId);
  return json.settings;
}

export async function verifyAppPinUnlock(params: {
  userId: string;
  pin: string;
  isOffline: boolean;
  nowMs?: number;
}): Promise<{
  ok: boolean;
  lockedUntilMs?: number;
  attemptsRemaining?: number;
  error?: string;
  appPinVersion?: number;
}> {
  const cleanPin = params.pin.trim();
  if (!isValidAppPinFormat(cleanPin)) {
    return { ok: false, error: 'App PIN must be 4 to 6 numeric digits.' };
  }
  const now = params.nowMs ?? Date.now();
  const local = await loadAppPinState(params.userId);

  if (local?.lockedUntilMs && now < local.lockedUntilMs) {
    const secs = Math.max(1, Math.ceil((local.lockedUntilMs - now) / 1000));
    return {
      ok: false,
      lockedUntilMs: local.lockedUntilMs,
      attemptsRemaining: 0,
      error: `Too many incorrect PIN attempts. Try again in ${secs}s or sign out and sign back in.`,
    };
  }

  if (!params.isOffline && !isDemoContext(params.userId)) {
    try {
      const headers = await getAuthenticatedRequestHeaders();
      const res = await fetch(resolveApiUrl('/api/security/app-pin/verify'), {
        method: 'POST',
        headers,
        body: JSON.stringify({ pin: cleanPin }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        settings?: AccountSecuritySettingsSummary;
        attemptsRemaining?: number;
        lockedUntil?: string;
        error?: string;
      };

      if (res.ok && json.ok && json.settings) {
        const localVerifierHash = await hashAppPinAsync(cleanPin);
        const ver = Number(json.settings.appPinVersion) || 1;
        await saveAppPinState({
          userId: params.userId,
          appPinEnabled: Boolean(json.settings.appPinEnabled),
          appPinVersion: ver,
          localVerifierHash,
          failedAttempts: 0,
          lockedUntilMs: null,
          lastSecurityVerifiedAt: json.settings.lastSecurityVerifiedAt ?? new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
        });
        markAppPinUnlockedForSession(params.userId, ver);
        return { ok: true, appPinVersion: ver };
      }

      if (res.status !== 404 && res.status < 500) {
        const lockMs = json.lockedUntil ? new Date(json.lockedUntil).getTime() : null;
        if (local) {
          await saveAppPinState({
            ...local,
            failedAttempts:
              typeof json.attemptsRemaining === 'number'
                ? Math.max(0, APP_PIN_MAX_ATTEMPTS - json.attemptsRemaining)
                : local.failedAttempts + 1,
            lockedUntilMs: lockMs,
            updatedAt: new Date(now).toISOString(),
          });
        }
        return {
          ok: false,
          lockedUntilMs: lockMs ?? undefined,
          attemptsRemaining: json.attemptsRemaining,
          error: json.error || 'Incorrect App PIN.',
        };
      }
    } catch {
      // Network error during verification falls through to strict local salted verifier check
    }
  }

  if (!local?.localVerifierHash) {
    return {
      ok: false,
      error:
        'Internet connection is required to verify your App PIN on this device for the first time.',
    };
  }

  const matches = await verifyAppPinHashAsync(cleanPin, local.localVerifierHash);
  if (!matches) {
    const nextFailed = (local.failedAttempts || 0) + 1;
    const lockedUntilMs =
      nextFailed >= APP_PIN_MAX_ATTEMPTS ? now + APP_PIN_LOCKOUT_MS : null;
    await saveAppPinState({
      ...local,
      failedAttempts: nextFailed,
      lockedUntilMs,
      updatedAt: new Date(now).toISOString(),
    });
    const remaining = Math.max(0, APP_PIN_MAX_ATTEMPTS - nextFailed);
    return {
      ok: false,
      lockedUntilMs: lockedUntilMs ?? undefined,
      attemptsRemaining: remaining,
      error: lockedUntilMs
        ? 'Too many incorrect App PIN attempts. Locked for 5 minutes.'
        : `Incorrect App PIN. ${remaining} attempt(s) remaining.`,
    };
  }

  await saveAppPinState({
    ...local,
    failedAttempts: 0,
    lockedUntilMs: null,
    lastSecurityVerifiedAt: new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  });
  markAppPinUnlockedForSession(params.userId, local.appPinVersion);
  return { ok: true, appPinVersion: local.appPinVersion };
}
