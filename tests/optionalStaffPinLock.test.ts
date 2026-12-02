import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createDefaultStoreSettings } from '../src/data/initialData';
import { TRANSLATIONS } from '../src/i18n';
import { createPosExpressApp } from '../serverApp';
import {
  fetchWorkspaceData,
  upsertStoreSettingsRecord,
} from '../src/lib/posRepository';
import { AccountSecuritySettingsSection } from '../src/components/AccountSecuritySettingsSection';
import { SidebarNav } from '../src/components/SidebarNav';
import { StaffView } from '../src/components/StaffView';
import { StaffPinModal } from '../src/components/StaffPinModal';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `Assertion failed: ${message}\n  Expected: ${String(expected)}\n  Actual:   ${String(actual)}`
    );
  }
}

function installLocalStorageMock() {
  const store = new Map<string, string>();
  const mockStorage = {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
    removeItem(key: string) {
      store.delete(key);
    },
    clear() {
      store.clear();
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    get length() {
      return store.size;
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'sessionStorage', {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
}

async function requestJson(
  baseUrl: string,
  method: string,
  endpoint: string,
  body?: Record<string, unknown>,
  headers?: Record<string, string>
): Promise<{ status: number; json: Record<string, unknown> }> {
  const resp = await fetch(`${baseUrl}${endpoint}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(headers ?? {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await resp.text();
  return {
    status: resp.status,
    json: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function runTests() {
  installLocalStorageMock();

  // 1. Default StoreSettings disables Staff PIN / Register Lock
  const defaults = createDefaultStoreSettings('Noor Mart');
  assertEqual(
    defaults.staffPinLockEnabled,
    false,
    'staffPinLockEnabled must be false by default'
  );

  const userId = 'optional-pin-owner-1';
  const wsInitial = await fetchWorkspaceData(userId, 'Noor Mart');
  assertEqual(
    Boolean(wsInitial.storeSettings.staffPinLockEnabled),
    false,
    'Initial fetched workspace must keep staffPinLockEnabled=false'
  );

  // Toggling optional setting persists cleanly and does not alter employees
  await upsertStoreSettingsRecord(userId, {
    ...wsInitial.storeSettings,
    staffPinLockEnabled: true,
  });
  const wsEnabled = await fetchWorkspaceData(userId, 'Noor Mart');
  assertEqual(
    wsEnabled.storeSettings.staffPinLockEnabled,
    true,
    'Manually enabling staffPinLockEnabled must persist'
  );

  await upsertStoreSettingsRecord(userId, {
    ...wsEnabled.storeSettings,
    staffPinLockEnabled: false,
  });
  const wsDisabledAgain = await fetchWorkspaceData(userId, 'Noor Mart');
  assertEqual(
    wsDisabledAgain.storeSettings.staffPinLockEnabled,
    false,
    'Disabling staffPinLockEnabled must persist'
  );

  // 2. Server RBAC & owner-session behavior when Staff PIN Lock is disabled vs enabled
  let serverPinLockEnabled = false;
  const ownerUser = {
    id: 'owner-user-100',
    email: 'owner@smartbitz.test',
    shopName: 'Owner Mart',
    emailConfirmed: true,
    jwt: 'valid-owner-jwt',
  };

  const cashierSession = {
    token: 'valid-cashier-token',
    employeeId: 'emp-cashier-1',
    role: 'cashier' as const,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };

  const ownerAdminSession = {
    token: 'valid-owner-rls-token',
    employeeId: 'emp-admin-1',
    role: 'admin' as const,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  };

  const app = createPosExpressApp({
    authenticateOverride: async (req) => {
      if (req.header('authorization') === `Bearer ${ownerUser.jwt}`) {
        return ownerUser;
      }
      return null;
    },
    staffPinLockEnabledOverride: async () => serverPinLockEnabled,
    staffTokenVerifyOverride: async (token) => {
      if (token === cashierSession.token) {
        return { role: cashierSession.role, employeeId: cashierSession.employeeId };
      }
      if (token === ownerAdminSession.token) {
        return { role: ownerAdminSession.role, employeeId: ownerAdminSession.employeeId };
      }
      return { role: null, employeeId: null };
    },
    ownerStaffSessionIssueOverride: async () => ownerAdminSession,
  });

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to start test HTTP server');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Unauthenticated still blocked
    const unauthRbac = await requestJson(baseUrl, 'POST', '/api/rbac/authorize', {
      action: 'pos.checkout',
    });
    assertEqual(unauthRbac.status, 401, 'Unauthenticated /api/rbac/authorize rejected');

    const unauthOwnerSess = await requestJson(baseUrl, 'POST', '/api/staff/owner-session');
    assertEqual(unauthOwnerSess.status, 401, 'Unauthenticated /api/staff/owner-session rejected');

    const authHeaders = { Authorization: `Bearer ${ownerUser.jwt}` };

    // When disabled (default): owner JWT alone has admin RBAC and can mint RLS owner-session
    const ownerRbac = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'settings.write' },
      authHeaders
    );
    assertEqual(ownerRbac.status, 200, 'Owner JWT authorized for settings.write when Staff PIN Lock disabled');
    assertEqual(ownerRbac.json.role, 'admin', 'Owner defaults to admin role when Staff PIN Lock disabled');

    const ownerSessResp = await requestJson(
      baseUrl,
      'POST',
      '/api/staff/owner-session',
      {},
      authHeaders
    );
    assertEqual(ownerSessResp.status, 200, '/api/staff/owner-session succeeds when Staff PIN Lock disabled');

    // Forged x-staff-session MUST STILL FAIL CLOSED even when Staff PIN Lock is disabled
    const forgedRbac = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      { ...authHeaders, 'x-staff-session': 'forged-token-123' }
    );
    assertEqual(forgedRbac.status, 401, 'Forged x-staff-session must fail closed (401)');

    // Valid cashier x-staff-session MUST STILL ENFORCE CASHIER RBAC even when Staff PIN Lock is disabled
    const cashierDenied = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'inventory.write' },
      { ...authHeaders, 'x-staff-session': cashierSession.token }
    );
    assertEqual(cashierDenied.status, 403, 'Cashier token still denied inventory.write (403)');

    const cashierAllowed = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      { ...authHeaders, 'x-staff-session': cashierSession.token }
    );
    assertEqual(cashierAllowed.status, 200, 'Cashier token still allowed pos.checkout (200)');

    // When owner manually enables Staff PIN Lock: owner-session fails closed (403) and missing token fails closed (401)
    serverPinLockEnabled = true;

    const lockedOwnerSess = await requestJson(
      baseUrl,
      'POST',
      '/api/staff/owner-session',
      {},
      authHeaders
    );
    assertEqual(lockedOwnerSess.status, 403, '/api/staff/owner-session fails closed (403) when Staff PIN Lock enabled');

    const lockedNoPinRbac = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'pos.checkout' },
      authHeaders
    );
    assertEqual(lockedNoPinRbac.status, 401, 'Missing x-staff-session fails closed (401) when Staff PIN Lock enabled');

    const unlockedAdminRbac = await requestJson(
      baseUrl,
      'POST',
      '/api/rbac/authorize',
      { action: 'settings.write' },
      { ...authHeaders, 'x-staff-session': ownerAdminSession.token }
    );
    assertEqual(unlockedAdminRbac.status, 200, 'PIN-verified admin token succeeds when Staff PIN Lock enabled');
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }

  // 3. UI SSR checks (Disabled by default vs Manually enabled)
  const secDisabledMarkup = renderToStaticMarkup(
    React.createElement(AccountSecuritySettingsSection, {
      userId: 'ui-owner-1',
      userEmail: 'owner@smartbitz.test',
      isOffline: false,
      staffPinLockEnabled: false,
      onToggleStaffPinLock: () => undefined,
      onLockRegister: () => undefined,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    secDisabledMarkup.includes(TRANSLATIONS.en.secStaffPinSectionTitle) &&
      secDisabledMarkup.includes(TRANSLATIONS.en.secEnableStaffPinBtn) &&
      !secDisabledMarkup.includes(TRANSLATIONS.en.lockScreenBtn),
    'AccountSecuritySettingsSection shows Enable Staff PIN button and hides Lock Register when disabled'
  );

  const secEnabledMarkup = renderToStaticMarkup(
    React.createElement(AccountSecuritySettingsSection, {
      userId: 'ui-owner-1',
      userEmail: 'owner@smartbitz.test',
      isOffline: false,
      staffPinLockEnabled: true,
      onToggleStaffPinLock: () => undefined,
      onLockRegister: () => undefined,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    secEnabledMarkup.includes(TRANSLATIONS.en.secDisableStaffPinBtn) &&
      secEnabledMarkup.includes(TRANSLATIONS.en.lockScreenBtn),
    'AccountSecuritySettingsSection shows Disable Staff PIN and Lock Register buttons when enabled'
  );

  const sidebarDisabledMarkup = renderToStaticMarkup(
    React.createElement(SidebarNav, {
      activeTab: 'pos',
      onSelectTab: () => undefined,
      activeRole: 'admin',
      activeEmployeeName: 'Noor Mart',
      isSuperAdmin: false,
      staffPinLockEnabled: false,
      onOpenStaffSwitcher: () => undefined,
      mobileOpen: false,
      onCloseMobile: () => undefined,
      shopName: 'Noor Mart',
      t: TRANSLATIONS.en,
    })
  );
  assert(
    !sidebarDisabledMarkup.includes(TRANSLATIONS.en.switchStaffBtn),
    'SidebarNav hides Switch Staff / Lock trigger when Staff PIN Lock is disabled'
  );

  const staffViewDisabledMarkup = renderToStaticMarkup(
    React.createElement(StaffView, {
      employees: [
        {
          id: 'emp-1',
          name: 'Ali',
          phone: '0300-1111111',
          role: 'cashier',
          pinHash: 'hash',
          hasPin: true,
          isActive: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      activeEmployeeId: null,
      staffPinLockEnabled: false,
      onSaveEmployee: async () => null,
      onDeleteEmployee: async () => null,
      onRequestSwitchEmployee: () => undefined,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    !staffViewDisabledMarkup.includes(TRANSLATIONS.en.switchStaffBtn),
    'StaffView hides Switch Staff action when Staff PIN Lock is disabled'
  );

  const setupCancelMarkup = renderToStaticMarkup(
    React.createElement(StaffPinModal, {
      isOpen: false,
      isLocked: true,
      needsInitialAdminSetup: true,
      employees: [],
      activeEmployee: null,
      shopName: 'Noor Mart',
      onVerifyPin: async () => ({ ok: true }),
      onSetupInitialAdmin: async () => ({ ok: true }),
      onCancelInitialSetup: () => undefined,
      onLockScreen: () => undefined,
      onClose: () => undefined,
      onLogout: () => undefined,
      t: TRANSLATIONS.en,
    })
  );
  assert(
    setupCancelMarkup.includes(TRANSLATIONS.en.cancelBtn),
    'StaffPinModal exposes Cancel button when cancelling initial Admin PIN opt-in'
  );

  // 4. Static invariants on App.tsx, TopBar.tsx, StoreSettingsView.tsx & additive SQL migration
  const appSource = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  const topBarSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/TopBar.tsx'),
    'utf8'
  );
  const settingsViewSource = fs.readFileSync(
    path.resolve(process.cwd(), 'src/components/StoreSettingsView.tsx'),
    'utf8'
  );
  const migrationSource = fs.readFileSync(
    path.resolve(
      process.cwd(),
      'supabase/migrations/20261203_optional_staff_pin_lock.sql'
    ),
    'utf8'
  );

  assert(
    topBarSource.includes('showLockRegister = false') &&
      topBarSource.includes('{showLockRegister && ('),
    'TopBar defaults showLockRegister to false and hides Lock Register unless enabled'
  );

  assert(
    appSource.includes('const staffPinLockEnabled = Boolean(storeSettings.staffPinLockEnabled);') &&
      appSource.includes('const needsInitialAdminSetup = staffPinLockEnabled && !adminConfigured;') &&
      appSource.includes('(staffPinLockEnabled || showStaffModal)') &&
      appSource.includes('if (staffPinLockEnabled && (isScreenLocked || !staffSession))'),
    'App.tsx disables automatic PIN screen & compulsory register PIN checks by default'
  );
  assert(
    settingsViewSource.includes('...settings') &&
      settingsViewSource.includes('staffPinLockEnabled: Boolean(form.staffPinLockEnabled ?? settings.staffPinLockEnabled)'),
    'StoreSettingsView preserves staffPinLockEnabled when saving store settings'
  );
  const serverAppSource = fs.readFileSync(
    path.resolve(process.cwd(), 'serverApp.ts'),
    'utf8'
  );

  assert(
    migrationSource.includes('staff_pin_lock_enabled boolean not null default false') &&
      !/\bdrop\s+table|\bdrop\s+column|\bdelete\s+from|\btruncate\b/i.test(migrationSource),
    '20261203 migration is strictly additive and defaults staff_pin_lock_enabled to false'
  );

  assert(
    migrationSource.includes('and e.role = s.role') &&
      migrationSource.includes('if v_staff_token is not null then') &&
      migrationSource.includes('if v_effective_role is null then\n      return false;\n    end if;') &&
      migrationSource.includes('from auth.users u') &&
      migrationSource.includes('from auth.sessions s') &&
      migrationSource.includes('v_auth_session_valid boolean := false;') &&
      migrationSource.includes("if v_jwt_session_id_text is null then\n      return false;\n    end if;") &&
      !migrationSource.includes('v_auth_session_valid := true') &&
      migrationSource.includes("v_effective_role := 'admin';\n  return v_effective_role = any(p_allowed);") &&
      !migrationSource.includes('return true;\nend;'),
    '20261203 migration fails closed on invalid x-staff-session and missing/unavailable auth.sessions, verifies owner auth.users/sessions, and never bypasses p_allowed'
  );

  assert(
    serverAppSource.includes("if (!activeAdminRow) {\n      return res.json({ ok: true, session: null });\n    }"),
    'serverApp.ts /api/staff/owner-session never binds an admin session onto a non-admin staff row'
  );

  console.log('ALL_OPTIONAL_STAFF_PIN_LOCK_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
