import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {
  DEFAULT_INITIAL_FOUNDER_EMAIL,
  createPosExpressApp,
  resolveFounderEmailConfig,
  verifyIsExplicitSuperAdminWithDiagnostics,
  type VerifiedSupabaseUser,
} from '../serverApp';
import { MemoryAiQuotaStore } from '../serverAiAssistant';
import {
  ADMIN_ONLY_ACTIONS,
  hasRolePermission,
  sanitizeCustomPermissions,
} from '../src/lib/rbac';
import {
  fetchEmployeesWithSchemaFallback,
  mapEmployeeFromRow,
} from '../src/lib/posRepository';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

async function startServer(app: ReturnType<typeof createPosExpressApp>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Failed to bind ephemeral HTTP server');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

async function postJson(
  baseUrl: string,
  route: string,
  body: Record<string, unknown>,
  headers: Record<string, string> = {}
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${route}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, json };
}

async function runTests() {
  // -------------------------------------------------------------------------
  // 1. RBAC customPermissions Privilege Escalation Tests
  // -------------------------------------------------------------------------
  assert.deepEqual(
    sanitizeCustomPermissions(['inventory.write', 'staff.manage', 'settings.write', 'bogus.action', 42]),
    ['inventory.write'],
    'sanitizeCustomPermissions strips admin-only, unknown, and non-string entries'
  );
  for (const adminAction of ADMIN_ONLY_ACTIONS) {
    assert.equal(
      hasRolePermission('cashier', adminAction, [adminAction]),
      false,
      `Cashier must never escalate to admin-only action ${adminAction}`
    );
  }

  const users = new Map<string, VerifiedSupabaseUser>([
    ['tenant-a', { id: 'tenant-a', email: 'owner-a@example.test', emailConfirmed: true, jwt: 'jwt-a' }],
    ['tenant-b', { id: 'tenant-b', email: 'owner-b@example.test', emailConfirmed: true, jwt: 'jwt-b' }],
  ]);

  const app = createPosExpressApp({
    aiQuotaStoreOverride: new MemoryAiQuotaStore(),
    authenticateOverride: async (req) => {
      const uid = req.header('x-test-user') || '';
      return users.get(uid) ?? null;
    },
    tenantAccessOverride: async () => ({ allowed: true, status: 'active' }),
    staffPinLockEnabledOverride: async () => true,
    staffRoleOverride: async (req) => {
      const tok = req.header('x-staff-session') || '';
      if (tok === 'cashier-basic') {
        return { role: 'cashier', employeeId: 'emp-c1', customPermissions: [] };
      }
      if (tok === 'cashier-with-db-inventory') {
        return { role: 'cashier', employeeId: 'emp-c2', customPermissions: ['inventory.write'] };
      }
      if (tok === 'cashier-with-db-spoofed-admin') {
        return { role: 'cashier', employeeId: 'emp-c3', customPermissions: ['staff.manage', 'settings.write'] };
      }
      if (tok === 'manager-tok') {
        return { role: 'manager', employeeId: 'emp-m1', customPermissions: [] };
      }
      if (tok === 'admin-tok') {
        return { role: 'admin', employeeId: 'emp-a1', customPermissions: [] };
      }
      return { role: null, employeeId: null, customPermissions: [] };
    },
    aiEnv: {
      AI_ASSISTANT_ENABLED: 'true',
      OPENROUTER_API_KEY: 'test-placeholder-key',
    },
    aiGenerator: async () => ({ reply: 'OK', model: 'test-model' }),
  });

  const { baseUrl, close } = await startServer(app);
  try {
    // Cashier trying to spoof manager permissions via request body MUST BE DENIED (403)
    const spoofedActions = [
      'orders.cancel',
      'shifts.close',
      'inventory.write',
      'purchases.write',
      'vendors.write',
      'expenses.write',
      'expenses.approve',
      'transfers.approve',
      'audit.view',
      'dashboard.view',
      'reports.view',
      'omnichannel.payment',
      'staff.manage',
      'settings.write',
    ];
    for (const action of spoofedActions) {
      const res = await postJson(
        baseUrl,
        '/api/rbac/authorize',
        { action, customPermissions: spoofedActions },
        { 'x-test-user': 'tenant-a', 'x-staff-session': 'cashier-basic' }
      );
      assert.equal(
        res.status,
        403,
        `Cashier must be blocked (403) when spoofing customPermissions for ${action}`
      );
    }

    // DB-granted operational permission IS honored for that employee
    const dbGranted = await postJson(
      baseUrl,
      '/api/rbac/authorize',
      { action: 'inventory.write', customPermissions: [] },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'cashier-with-db-inventory' }
    );
    assert.equal(dbGranted.status, 200, 'DB-backed inventory.write custom permission succeeds');

    // Even if DB row contained an admin-only string, sanitizer blocks escalation
    const dbAdminBlocked = await postJson(
      baseUrl,
      '/api/rbac/authorize',
      { action: 'staff.manage' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'cashier-with-db-spoofed-admin' }
    );
    assert.equal(dbAdminBlocked.status, 403, 'Sanitizer blocks admin-only action even from DB array');

    // Unauthenticated call to /api/subscriptions/ensure returns 401
    const unauthSub = await postJson(
      baseUrl,
      '/api/subscriptions/ensure',
      { plan_name: 'Enterprise', expires_at: '2099-01-01', max_branches: 999 }
    );
    assert.equal(unauthSub.status, 401, 'Unauthenticated /api/subscriptions/ensure must return 401');

    // /api/ai/assist rejects missing staff session and ignores spoofed customPermissions
    const aiNoStaff = await postJson(
      baseUrl,
      '/api/ai/assist',
      { prompt: 'Hello', customPermissions: ['staff.manage', 'ai.assist'] },
      { 'x-test-user': 'tenant-a' }
    );
    assert.equal(aiNoStaff.status, 401, '/api/ai/assist requires verified staff session when PIN lock enabled');

    const aiCashierOk = await postJson(
      baseUrl,
      '/api/ai/assist',
      { prompt: 'How do I print a receipt?', customPermissions: ['settings.write'] },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'cashier-basic' }
    );
    assert.equal(aiCashierOk.status, 200, 'Authorized cashier can still use AI Assistant');

    // Manager allowed operational actions, denied admin-only
    const mgrCloseOk = await postJson(
      baseUrl,
      '/api/rbac/authorize',
      { action: 'shifts.close' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'manager-tok' }
    );
    assert.equal(mgrCloseOk.status, 200, 'Manager authorized for shifts.close');

    const mgrStaffDenied = await postJson(
      baseUrl,
      '/api/rbac/authorize',
      { action: 'staff.manage', customPermissions: ['staff.manage'] },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'manager-tok' }
    );
    assert.equal(mgrStaffDenied.status, 403, 'Manager denied staff.manage even with spoofed body');

    // Admin allowed staff.manage
    const adminOk = await postJson(
      baseUrl,
      '/api/rbac/authorize',
      { action: 'staff.manage' },
      { 'x-test-user': 'tenant-a', 'x-staff-session': 'admin-tok' }
    );
    assert.equal(adminOk.status, 200, 'Admin authorized for staff.manage');
  } finally {
    await close();
  }

  // -------------------------------------------------------------------------
  // 2. Staff PIN Privacy Tests (client never selects pin_hash/pin_code)
  // -------------------------------------------------------------------------
  const selectedCols: string[] = [];
  const fakeEmployeeClient = {
    from() {
      return {
        select(cols: string) {
          selectedCols.push(cols);
          const chain = {
            eq() {
              return chain;
            },
            order: async () => ({
              data: [
                {
                  id: 'emp-1',
                  user_id: 'tenant-a',
                  name: 'Store Admin',
                  phone: '03001234567',
                  role: 'admin',
                  is_active: true,
                  has_pin: true,
                  pin_state: 'hashed',
                  created_at: '2026-12-01T00:00:00Z',
                },
              ],
              error: null,
            }),
          };
          return chain;
        },
      };
    },
  } as unknown as Parameters<typeof fetchEmployeesWithSchemaFallback>[0];

  const empRes = await fetchEmployeesWithSchemaFallback(fakeEmployeeClient, 'tenant-a');
  assert.equal(empRes.error, null, 'Safe employee query succeeds');
  assert(
    selectedCols.every((c) => !c.includes('pin_hash') && !c.includes('pin_code')),
    'fetchEmployeesWithSchemaFallback must NEVER select pin_hash or pin_code'
  );
  const mappedEmp = mapEmployeeFromRow((empRes.data ?? [])[0]);
  assert.equal(mappedEmp.hasPin, true, 'has_pin boolean maps correctly without pin_hash');
  assert.equal(mappedEmp.pinState, 'hashed', 'pin_state maps correctly without pin_hash');
  assert.equal(mappedEmp.pinHash, '', 'mapped employee never exposes pinHash');

  const repoSrc = readRepoFile('src/lib/posRepository.ts');
  assert(
    !repoSrc.includes("supabase.from('subscriptions').insert("),
    'posRepository.ts must never perform direct client INSERT into public.subscriptions'
  );
  assert(
    repoSrc.includes('/api/subscriptions/ensure') &&
      repoSrc.includes("rpc('provision_initial_trial_subscription')"),
    'posRepository.ts uses trusted /api/subscriptions/ensure or provision_initial_trial_subscription RPC'
  );

  // -------------------------------------------------------------------------
  // 3. Hardcoded Founder Email Removal & No Raw schema.sql in Frontend
  // -------------------------------------------------------------------------
  assert.equal(DEFAULT_INITIAL_FOUNDER_EMAIL, '', 'DEFAULT_INITIAL_FOUNDER_EMAIL must be empty');
  assert.equal(resolveFounderEmailConfig(undefined).founderEmailSource, 'unconfigured');
  assert.equal(resolveFounderEmailConfig('').founderEmailSource, 'unconfigured');

  const schemaSql = readRepoFile('supabase/schema.sql');
  assert(
    !schemaSql.includes('@vu.edu.pk'),
    'supabase/schema.sql must not contain any hardcoded founder email'
  );
  assert(
    !schemaSql.includes('create policy "Users create initial trial subscription"'),
    'supabase/schema.sql must not include self-insertable subscription policy'
  );

  const serverSrc = readRepoFile('serverApp.ts');
  assert(
    !serverSrc.includes('bc260436573@vu.edu.pk'),
    'serverApp.ts must not contain hardcoded founder email'
  );

  const bannerSrc = readRepoFile('src/components/CloudSyncBanner.tsx');
  assert(
    !bannerSrc.includes('supabase/schema.sql?raw'),
    'CloudSyncBanner.tsx must not bundle raw supabase/schema.sql into frontend JS'
  );

  // Existing super_admins DB record MUST still be honored even with INITIAL_FOUNDER_EMAIL unset
  const existingSaAdminClient = {
    auth: {
      admin: {
        getUserById: async () => ({
          data: {
            user: {
              id: 'existing-sa-id',
              email: 'existing-sa@example.test',
              email_confirmed_at: '2026-11-01T00:00:00Z',
              app_metadata: {},
            },
          },
          error: null,
        }),
        updateUserById: async () => ({ data: { user: {} }, error: null }),
      },
    },
    from: (table: string) => {
      if (table === 'super_admins') {
        return {
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: { user_id: 'existing-sa-id' }, error: null }),
            }),
          }),
        };
      }
      return { insert: async () => ({ data: null, error: null }) };
    },
  };
  const existingSaCheck = await verifyIsExplicitSuperAdminWithDiagnostics(
    {
      id: 'existing-sa-id',
      email: 'existing-sa@example.test',
      emailConfirmed: true,
      jwt: 'jwt-sa',
    },
    {
      adminClient: existingSaAdminClient as unknown as Parameters<typeof verifyIsExplicitSuperAdminWithDiagnostics>[1] extends infer T ? T extends { adminClient?: infer A } ? A : never : never,
      userClient: null,
      rawFounderEnv: undefined,
      rawAllowlistEnv: '',
    }
  );
  assert.equal(existingSaCheck.isSuperAdmin, true, 'Existing public.super_admins accounts remain authorized');

  // -------------------------------------------------------------------------
  // 4. Migration 20261205 Structural Security Guarantees
  // -------------------------------------------------------------------------
  const mig = readRepoFile('supabase/migrations/20261205_priority0_security_hardening.sql');
  assert(
    mig.includes('revoke select, insert, update, delete, truncate on table public.employees from authenticated;') &&
      mig.includes('grant select (') &&
      mig.includes('has_pin,') &&
      mig.includes('pin_state,') &&
      mig.includes('create or replace function public.get_staff_directory()'),
    '20261205 locks employees column grants excluding pin_hash/pin_code and exposes safe metadata + RPC'
  );
  assert(
    mig.includes('revoke insert, update, delete, truncate on table public.subscriptions from authenticated;') &&
      mig.includes('create or replace function public.provision_initial_trial_subscription()') &&
      mig.includes('with check (public.is_super_admin());'),
    '20261205 blocks tenant self-insert/upgrade on subscriptions and adds trusted trial RPC'
  );
  assert(
    mig.includes('trg_audit_logs_integrity') &&
      mig.includes('audit_logs is append-only') &&
      mig.includes('trg_employee_activity_integrity') &&
      mig.includes('employee_activity_logs is append-only'),
    '20261205 enforces append-only triggers & actor role integrity on audit_logs and employee_activity_logs'
  );
  assert(
    mig.includes('trg_cash_shifts_protect_totals') &&
      mig.includes('Closed cash shifts are immutable') &&
      mig.includes("revoke delete, truncate on table public.cash_shifts from authenticated;"),
    '20261205 protects cash_shifts financial totals and blocks cashier closing/tampering'
  );
  assert(
    mig.includes('RBAC read whatsapp logs') &&
      mig.includes('RBAC update whatsapp logs') &&
      mig.includes('RBAC delete whatsapp logs'),
    '20261205 enforces RBAC isolation on whatsapp_logs'
  );
  assert(
    mig.includes('for update;') &&
      mig.includes('v_new_stock < 0') &&
      mig.includes('insert into public.inventory_adjustments') &&
      mig.includes('order by btrim(elem ->> \'product_id\')'),
    '20261205 hardens apply_order_stock_delta with deterministic locking, bounds, negative-stock rejection, and audit logging'
  );
  assert(
    !mig.includes('@vu.edu.pk') && !/delete\s+from\s+public\.super_admins/i.test(mig),
    '20261205 has zero hardcoded founder emails and never deletes super_admins rows'
  );

  // Confirm column grant block itself does NOT list pin_hash or pin_code
  const grantSelectBlock = mig.slice(
    mig.indexOf('grant select ('),
    mig.indexOf(') on table public.employees to authenticated;')
  );
  assert(
    !grantSelectBlock.includes('pin_hash') && !grantSelectBlock.includes('pin_code'),
    'Column-level GRANT SELECT on employees strictly excludes pin_hash and pin_code'
  );

  console.log('ALL_PRIORITY0_SECURITY_TESTS_PASSED');
}

void runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
