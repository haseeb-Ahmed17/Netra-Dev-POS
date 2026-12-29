import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Request } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createPosExpressApp, signStaffToken } from '../serverApp';
import {
  AttemptLockoutTracker,
  MissingSecuritySecretError,
  SecurityEventMonitor,
  SessionRevocationStore,
  getClientIp,
  resolveStaffSessionSecret,
} from '../serverSecurityCore';
import {
  MissingIntegrationEncryptionKeyError,
  decryptIntegrationSecret,
  encryptIntegrationSecret,
} from '../serverExternalIntegrations';

function startServer(app: ReturnType<typeof createPosExpressApp>): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

function withEnv(patch: Record<string, string | undefined>, fn: () => void | Promise<void>) {
  const prev: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(patch)) {
    prev[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const restore = () => {
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const res = fn();
    if (res && typeof (res as Promise<void>).then === 'function') {
      return (res as Promise<void>).finally(restore);
    }
    restore();
    return undefined;
  } catch (err) {
    restore();
    throw err;
  }
}

interface MockDbState {
  staffSessions: Array<{
    token: string;
    jti?: string | null;
    user_id: string;
    employee_id: string;
    role: string;
    expires_at: string;
    revoked_at?: string | null;
    revoked_reason?: string | null;
  }>;
  employees: Array<{
    id: string;
    user_id: string;
    is_active: boolean;
    custom_permissions?: string[];
  }>;
  securityEvents: Array<Record<string, unknown>>;
}

function createMockAdminSupabase(state: MockDbState): SupabaseClient {
  const makeBuilder = (table: string) => {
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    let pendingUpdate: Record<string, unknown> | null = null;

    const getTableRows = (): Array<Record<string, unknown>> => {
      if (table === 'staff_sessions') return state.staffSessions as unknown as Array<Record<string, unknown>>;
      if (table === 'employees') return state.employees as unknown as Array<Record<string, unknown>>;
      if (table === 'security_events') return state.securityEvents;
      return [];
    };

    const applyFilters = () => getTableRows().filter((r) => filters.every((f) => f(r)));

    const executeUpdate = () => {
      if (!pendingUpdate) return;
      for (const row of applyFilters()) {
        Object.assign(row, pendingUpdate);
      }
    };

    const builder: Record<string, unknown> = {
      select: () => builder,
      order: () => builder,
      limit: () => builder,
      eq: (col: string, val: unknown) => {
        filters.push((r) => r[col] === val);
        return builder;
      },
      insert: async (payload: Record<string, unknown>) => {
        getTableRows().push({ ...payload });
        return { data: [payload], error: null };
      },
      update: (payload: Record<string, unknown>) => {
        pendingUpdate = payload;
        return builder;
      },
      maybeSingle: async () => {
        if (pendingUpdate) {
          executeUpdate();
          return { data: applyFilters()[0] ?? null, error: null };
        }
        return { data: applyFilters()[0] ?? null, error: null };
      },
      then: (resolve: (value: { data: unknown; error: null }) => unknown) => {
        if (pendingUpdate) {
          executeUpdate();
          return Promise.resolve({ data: applyFilters(), error: null }).then(resolve);
        }
        return Promise.resolve({ data: applyFilters(), error: null }).then(resolve);
      },
    };
    return builder;
  };

  return {
    from: (table: string) => makeBuilder(table),
    rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Function not found' } }),
  } as unknown as SupabaseClient;
}

function makeFakeReq(headers: Record<string, string>, ip = '127.0.0.1'): Request {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    ip,
    socket: { remoteAddress: ip },
    header: (name: string) => lower[name.toLowerCase()],
  } as unknown as Request;
}

async function runTests() {
  let passed = 0;

  // 1. Production / Vercel missing, weak, placeholder, or reused STAFF_SESSION_SECRET must fail closed
  await withEnv(
    { NODE_ENV: 'production', VERCEL: undefined, STAFF_SESSION_SECRET: undefined },
    () => {
      assert.throws(
        () => resolveStaffSessionSecret(),
        (err: unknown) => err instanceof MissingSecuritySecretError
      );
      passed += 1;
    }
  );
  await withEnv(
    { NODE_ENV: 'development', VERCEL: '1', STAFF_SESSION_SECRET: 'short' },
    () => {
      assert.throws(
        () => resolveStaffSessionSecret(),
        (err: unknown) => err instanceof MissingSecuritySecretError
      );
      passed += 1;
    }
  );
  await withEnv(
    {
      NODE_ENV: 'production',
      STAFF_SESSION_SECRET: 'same_secret_value_for_both_123456',
      SUPABASE_SERVICE_ROLE_KEY: 'same_secret_value_for_both_123456',
    },
    () => {
      assert.throws(
        () => resolveStaffSessionSecret(),
        (err: unknown) =>
          err instanceof MissingSecuritySecretError && /SUPABASE_SERVICE_ROLE_KEY/.test(err.message)
      );
      passed += 1;
    }
  );

  // 2. Production createPosExpressApp does not crash on missing STAFF_SESSION_SECRET and returns 503 on signed-token checks
  await withEnv(
    { NODE_ENV: 'production', VERCEL: '1', STAFF_SESSION_SECRET: undefined },
    async () => {
      const app = createPosExpressApp({
        authenticateOverride: async () => ({
          id: 'owner-prod-1',
          email: 'owner@shop.test',
          jwt: 'jwt',
          emailConfirmed: true,
        }),
        staffPinLockEnabledOverride: async () => true,
      });
      const srv = await startServer(app);
      try {
        const healthResp = await fetch(`${srv.baseUrl}/api/health`);
        assert.equal(healthResp.status, 200, 'health check must still respond cleanly');

        const rbacResp = await fetch(`${srv.baseUrl}/api/rbac/authorize`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-staff-session': 'sbz_fakebody.fakesig',
          },
          body: JSON.stringify({ action: 'pos.checkout' }),
        });
        assert.equal(rbacResp.status, 503, 'missing prod STAFF_SESSION_SECRET must fail closed with 503');
        const body = (await rbacResp.json()) as { code?: string; stack?: string };
        assert.equal(body.code, 'SECURITY_CONFIG_MISSING');
        assert.equal(body.stack, undefined, 'must never leak stack traces');
        passed += 1;
      } finally {
        await srv.close();
      }
    }
  );

  // 3. Production / Vercel missing or weak INTEGRATION_ENCRYPTION_KEY must fail closed
  await withEnv(
    { NODE_ENV: 'production', VERCEL: '1', INTEGRATION_ENCRYPTION_KEY: undefined },
    () => {
      assert.throws(
        () => encryptIntegrationSecret('top-secret-token'),
        (err: unknown) => err instanceof MissingIntegrationEncryptionKeyError
      );
      assert.throws(
        () => decryptIntegrationSecret('v2:deadbeef:AAAA:BBBB:CCCC'),
        (err: unknown) => err instanceof MissingIntegrationEncryptionKeyError
      );
      passed += 1;
    }
  );
  await withEnv(
    { NODE_ENV: 'production', INTEGRATION_ENCRYPTION_KEY: 'CHANGE_ME_PLACEHOLDER_KEY' },
    () => {
      assert.throws(
        () => encryptIntegrationSecret('top-secret-token'),
        (err: unknown) => err instanceof MissingIntegrationEncryptionKeyError
      );
      passed += 1;
    }
  );

  // 4. getClientIp must ignore spoofable leftmost X-Forwarded-For and prefer trusted edge headers
  assert.equal(
    getClientIp(
      makeFakeReq(
        {
          'x-forwarded-for': '1.2.3.4, 198.51.100.42',
          'x-vercel-forwarded-for': '203.0.113.9',
        },
        '127.0.0.1'
      )
    ),
    '203.0.113.9',
    'x-vercel-forwarded-for must win over spoofed x-forwarded-for'
  );
  assert.equal(
    getClientIp(
      makeFakeReq(
        {
          'x-forwarded-for': '1.2.3.4, 198.51.100.42',
        },
        '127.0.0.1'
      )
    ),
    '198.51.100.42',
    'must pick rightmost proxy hop instead of attacker-supplied leftmost x-forwarded-for'
  );
  passed += 1;

  // 5. Rotating X-Forwarded-For headers must NOT bypass /api/auth/login lockout
  {
    const lockout = new AttemptLockoutTracker({ scope: 'auth_login' });
    const app = createPosExpressApp({
      loginLockoutTrackerOverride: lockout,
      securityPasswordVerifierOverride: async () => ({ ok: false, status: 401 }),
    });
    const srv = await startServer(app);
    try {
      let locked = false;
      for (let i = 1; i <= 6; i++) {
        const resp = await fetch(`${srv.baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-vercel-forwarded-for': `203.0.113.${i}`,
            'x-forwarded-for': `198.51.100.${i}`,
          },
          body: JSON.stringify({ email: 'target@shop.test', password: 'wrong-password' }),
        });
        if (resp.status === 429) {
          locked = true;
          break;
        }
      }
      assert.equal(locked, true, 'email-level lockout must trigger even when rotating client IP headers');
      passed += 1;
    } finally {
      await srv.close();
    }
  }

  // 6. Cross-instance sbz_ revocation via staff_sessions.jti + logout revokes by jti + deactivated employee rejected
  await withEnv(
    { NODE_ENV: 'test', STAFF_SESSION_SECRET: 'test-staff-session-secret-0123456789abcdef' },
    async () => {
      const jti = crypto.randomBytes(16).toString('hex');
      const now = Date.now();
      const dbState: MockDbState = {
        staffSessions: [
          {
            token: 'db-opaque-token-1',
            jti,
            user_id: 'shop-A',
            employee_id: 'emp-cashier-1',
            role: 'admin',
            expires_at: new Date(now + 3600_000).toISOString(),
            revoked_at: null,
          },
        ],
        employees: [
          { id: 'emp-cashier-1', user_id: 'shop-A', is_active: true, custom_permissions: [] },
        ],
        securityEvents: [],
      };
      const mockAdmin = createMockAdminSupabase(dbState);
      const signed = signStaffToken({
        uid: 'shop-A',
        shop: 'shop-A',
        empId: 'emp-cashier-1',
        role: 'admin',
        iat: now,
        exp: now + 3600_000,
        jti,
      });

      // Instance A handles logout (revokes both token and jti in shared Postgres)
      const instanceA = createPosExpressApp({
        adminSupabaseOverride: mockAdmin,
        sessionRevocationStoreOverride: new SessionRevocationStore(),
        authenticateOverride: async () => ({ id: 'shop-A', email: 'a@shop.test', jwt: 'jwt-a', emailConfirmed: true }),
        staffPinLockEnabledOverride: async () => true,
      });
      // Instance B has a completely fresh empty in-memory revocation store
      const instanceB = createPosExpressApp({
        adminSupabaseOverride: mockAdmin,
        sessionRevocationStoreOverride: new SessionRevocationStore(),
        authenticateOverride: async () => ({ id: 'shop-A', email: 'a@shop.test', jwt: 'jwt-a', emailConfirmed: true }),
        staffPinLockEnabledOverride: async () => true,
      });

      const srvA = await startServer(instanceA);
      const srvB = await startServer(instanceB);
      try {
        // Before logout, Instance B accepts the valid signed token
        const okBefore = await fetch(`${srvB.baseUrl}/api/rbac/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': signed },
          body: JSON.stringify({ action: 'pos.checkout' }),
        });
        assert.equal(okBefore.status, 200, 'valid signed token should authorize before revocation');

        // Logout on Instance A using signed token -> must mark DB row revoked via jti
        const logoutResp = await fetch(`${srvA.baseUrl}/api/staff/logout`, {
          method: 'POST',
          headers: { 'x-staff-session': signed },
        });
        assert.equal(logoutResp.status, 200);
        assert.ok(dbState.staffSessions[0].revoked_at, 'logout must mark staff_sessions.revoked_at via jti');

        // Replay on Instance B (separate memory!) must be rejected
        const deniedAfter = await fetch(`${srvB.baseUrl}/api/rbac/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': signed },
          body: JSON.stringify({ action: 'pos.checkout' }),
        });
        assert.equal(deniedAfter.status, 401, 'Instance B must reject cross-instance revoked sbz_ token');

        // Active jti for deactivated employee must also be rejected
        const jti2 = crypto.randomBytes(16).toString('hex');
        const signed2 = signStaffToken({
          uid: 'shop-A',
          shop: 'shop-A',
          empId: 'emp-cashier-1',
          role: 'admin',
          iat: now,
          exp: now + 3600_000,
          jti: jti2,
        });
        dbState.staffSessions.push({
          token: 'db-opaque-token-2',
          jti: jti2,
          user_id: 'shop-A',
          employee_id: 'emp-cashier-1',
          role: 'admin',
          expires_at: new Date(now + 3600_000).toISOString(),
          revoked_at: null,
        });
        dbState.employees[0].is_active = false;

        const deniedDeactivated = await fetch(`${srvB.baseUrl}/api/rbac/authorize`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-staff-session': signed2 },
          body: JSON.stringify({ action: 'pos.checkout' }),
        });
        assert.equal(deniedDeactivated.status, 401, 'deactivated employee session must be denied immediately');
        passed += 1;
      } finally {
        await srvA.close();
        await srvB.close();
      }
    }
  );

  // 7. Tenant isolation on SecurityEventMonitor: Shop A cannot read Shop B or global (user_id: null) events
  {
    const monitor = new SecurityEventMonitor({ disableConsoleLog: true });
    await monitor.log({ eventType: 'login_failed', userId: 'shop-A', route: '/api/auth/login' });
    await monitor.log({ eventType: 'login_failed', userId: 'shop-B', route: '/api/auth/login' });
    await monitor.log({ eventType: 'csrf_violation', userId: null, route: '/api/rbac/authorize' });

    const shopAEvents = monitor.getRecent({ userId: 'shop-A' });
    assert.equal(shopAEvents.length, 1);
    assert.equal(shopAEvents[0].user_id, 'shop-A');
    const allEvents = monitor.getRecent({});
    assert.equal(allEvents.length, 3, 'Super Admin view includes global + tenant events');
    passed += 1;
  }

  // 8. Static checks on posRepository.ts & 20261206_priority1_security_hardening.sql
  {
    const repo = readRepoFile('src/lib/posRepository.ts');
    assert.ok(
      !repo.includes(".from('subscriptions')\n      .update(") &&
        !repo.includes(".from('subscriptions').update("),
      'posRepository.ts must not contain direct client subscriptions.update() bypasses'
    );
    assert.ok(
      repo.includes('allowDesktopDirectFallback'),
      'signInShopkeeperWithRuntime must restrict direct auth fallback strictly to unconfigured Electron desktop loopback'
    );
    assert.ok(
      repo.includes("loginResp.status === 404 && allowDesktopDirectFallback"),
      'signInShopkeeperWithRuntime must treat 400/401/403/429/5xx from /api/auth/login as authoritative'
    );

    const mig = readRepoFile('supabase/migrations/20261206_priority1_security_hardening.sql');
    assert.match(mig, /^begin;/m, '20261206 must start an explicit transaction');
    assert.match(mig, /^commit;/m, '20261206 must commit the explicit transaction');
    assert.match(
      mig,
      /enforce_security_events_append_only\(\)[\s\S]*?set search_path = public[\s\S]*?if tg_op = 'DELETE' then\s+return old;/i,
      'enforce_security_events_append_only() must set search_path = public and return OLD on DELETE'
    );
    assert.match(
      mig,
      /revoke all on function public\.enforce_security_events_append_only\(\) from public, anon;/i,
      'enforce_security_events_append_only() must revoke execute from public, anon'
    );
    passed += 1;
  }

  console.log(`All ${passed} final pre-deployment security review checks passed!`);
}

runTests().catch((err) => {
  console.error('Final security review test FAILED:', err);
  process.exit(1);
});
