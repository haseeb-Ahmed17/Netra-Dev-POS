import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  AiProviderError,
  MemoryAiQuotaStore,
  SupabaseAiQuotaStore,
  AiQuotaUnavailableError,
} from '../serverAiAssistant';
import {
  createPosExpressApp,
  parseEnforceSubscriptionExpiry,
  type CreatePosExpressAppOptions,
} from '../serverApp';
import { buildAppContentSecurityPolicy } from '../serverSecurityCore';
import {
  PROTECTED_CORE_FEATURES,
  isFeatureEnabled,
  normalizeAiDailyLimit,
  sanitizeFeatureFlagsPatch,
  type TenantFeatureFlags,
} from '../src/lib/featureFlags';

async function withServer(
  options: CreatePosExpressAppOptions,
  fn: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = createPosExpressApp(options);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Could not bind test server.');
  }
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function reqJson(
  baseUrl: string,
  method: string,
  path: string,
  body?: unknown,
  headers?: Record<string, string>
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, headers: res.headers, json };
}

test('AI quota store handles reserve, duplicate ID, cross-tenant conflict, commit/refund lock, and UTC rollover', async () => {
  const store = new MemoryAiQuotaStore();
  let fakeNow = Date.parse('2026-12-26T23:59:50.000Z');
  store.clockFn = () => fakeNow;

  // Reserve 1/2
  const r1 = await store.reserve({
    tenantUserId: 'shop-a',
    requestId: 'req-1',
    dailyLimit: 2,
  });
  assert.equal(r1.allowed, true);
  assert.equal(r1.usedToday, 1);
  assert.equal(r1.remainingToday, 1);

  // Duplicate requestId for same tenant is idempotent (no double charge)
  const dup = await store.reserve({
    tenantUserId: 'shop-a',
    requestId: 'req-1',
    dailyLimit: 2,
  });
  assert.equal(dup.allowed, true);
  assert.equal(dup.alreadyReserved, true);
  assert.equal(dup.usedToday, 1);

  // Cross-tenant reuse of same requestId is rejected
  const cross = await store.reserve({
    tenantUserId: 'shop-b',
    requestId: 'req-1',
    dailyLimit: 5,
  });
  assert.equal(cross.allowed, false);
  assert.equal(cross.status, 'cross_tenant_conflict');

  // Cross-tenant refund attempt is blocked
  const crossRefund = await store.refund({
    tenantUserId: 'shop-b',
    requestId: 'req-1',
  });
  assert.equal(crossRefund.ok, false);
  assert.equal(crossRefund.status, 'cross_tenant_conflict');

  // Commit then attempt refund -> blocked
  const c1 = await store.commit({ tenantUserId: 'shop-a', requestId: 'req-1' });
  assert.equal(c1.ok, true);
  assert.equal(c1.status, 'committed');
  const refundAfterCommit = await store.refund({ tenantUserId: 'shop-a', requestId: 'req-1' });
  assert.equal(refundAfterCommit.ok, false);
  assert.equal(refundAfterCommit.status, 'already_committed');
  assert.equal((await store.getUsage({ tenantUserId: 'shop-a', dailyLimit: 2 })).usedToday, 1);

  // Reserve 2/2 then refund twice -> only decrements once
  const r2 = await store.reserve({ tenantUserId: 'shop-a', requestId: 'req-2', dailyLimit: 2 });
  assert.equal(r2.usedToday, 2);
  const [rf1, rf2] = await Promise.all([
    store.refund({ tenantUserId: 'shop-a', requestId: 'req-2' }),
    store.refund({ tenantUserId: 'shop-a', requestId: 'req-2' }),
  ]);
  assert.equal(rf1.ok, true);
  assert.equal(rf2.ok, true);
  assert.equal((await store.getUsage({ tenantUserId: 'shop-a', dailyLimit: 2 })).usedToday, 1);

  // Concurrent reserve at limit boundary (remaining = 1): only one succeeds
  const [concA, concB] = await Promise.all([
    store.reserve({ tenantUserId: 'shop-a', requestId: 'req-conc-a', dailyLimit: 2 }),
    store.reserve({ tenantUserId: 'shop-a', requestId: 'req-conc-b', dailyLimit: 2 }),
  ]);
  assert.equal([concA.allowed, concB.allowed].filter(Boolean).length, 1);

  // Daily limit 0 explicitly disables AI
  const disabledRes = await store.reserve({
    tenantUserId: 'shop-c',
    requestId: 'req-disabled',
    dailyLimit: 0,
  });
  assert.equal(disabledRes.allowed, false);
  assert.equal(disabledRes.status, 'disabled');

  // UTC midnight rollover resets usage counter for the new day
  fakeNow = Date.parse('2026-12-27T00:00:05.000Z');
  const nextDayUsage = await store.getUsage({ tenantUserId: 'shop-a', dailyLimit: 2 });
  assert.equal(nextDayUsage.usageDate, '2026-12-27');
  assert.equal(nextDayUsage.usedToday, 0);
  assert.equal(nextDayUsage.remainingToday, 2);
});

test('AI quota store fails closed (503) without silent in-memory fallback when DB is unavailable', async () => {
  const brokenQuotaStore = new MemoryAiQuotaStore();
  brokenQuotaStore.failOperation = 'all';

  await withServer(
    {
      aiEnv: {
        OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345',
        AI_ASSISTANT_ENABLED: 'true',
        AI_ASSISTANT_DAILY_LIMIT_PER_TENANT: '5',
      },
      aiQuotaStoreOverride: brokenQuotaStore,
      authenticateOverride: async () => ({ id: 'shop-a', email: 'a@example.com', jwt: 'jwt-a', emailConfirmed: true }),
      tenantAccessOverride: async () => ({ allowed: true, status: 'active' }),
      staffRoleOverride: async () => ({ role: 'admin', employeeId: 'emp-1', customPermissions: [] }),
      aiGenerator: async () => ({ reply: 'Should never run', model: 'openrouter/free' }),
    },
    async (baseUrl) => {
      const statusRes = await reqJson(baseUrl, 'GET', '/api/ai/status');
      assert.equal(statusRes.status, 503);
      assert.equal(statusRes.json.code, 'AI_QUOTA_UNAVAILABLE');

      const assistRes = await reqJson(baseUrl, 'POST', '/api/ai/assist', {
        prompt: 'How do I void a sale?',
      });
      assert.equal(assistRes.status, 503);
      assert.equal(assistRes.json.code, 'AI_QUOTA_UNAVAILABLE');
      assert.equal(assistRes.json.retryable, true);
    }
  );

  // SupabaseAiQuotaStore with null client also throws AiQuotaUnavailableError (503)
  const nullStore = new SupabaseAiQuotaStore(null);
  await assert.rejects(
    () => nullStore.reserve({ tenantUserId: 'shop-a', requestId: 'r1', dailyLimit: 5 }),
    AiQuotaUnavailableError
  );
});

test('Streaming AI does not refund quota after emitting any response chunk, and refunds once if zero chunks sent', async () => {
  const quotaStore = new MemoryAiQuotaStore();
  let mode: 'fail_before_chunk' | 'fail_after_chunk' = 'fail_before_chunk';

  await withServer(
    {
      aiEnv: {
        OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345',
        AI_ASSISTANT_ENABLED: 'true',
        AI_ASSISTANT_DAILY_LIMIT_PER_TENANT: '5',
      },
      aiQuotaStoreOverride: quotaStore,
      authenticateOverride: async () => ({ id: 'shop-stream', email: 's@example.com', jwt: 'jwt-s', emailConfirmed: true }),
      tenantAccessOverride: async () => ({ allowed: true, status: 'active' }),
      staffRoleOverride: async () => ({ role: 'admin', employeeId: 'emp-1', customPermissions: [] }),
      aiGenerator: async ({ onChunk }) => {
        if (mode === 'fail_before_chunk') {
          throw new AiProviderError('Upstream timeout', { httpStatus: 504, isTimeout: true });
        }
        onChunk?.('Partial answer chunk', 'openrouter/free');
        throw new AiProviderError('Stream broke mid-way', { httpStatus: 502 });
      },
    },
    async (baseUrl) => {
      // Zero chunks sent -> refunded
      const r1 = await fetch(`${baseUrl}/api/ai/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'First unique streaming prompt', stream: true }),
      });
      assert.equal(r1.status, 504);
      assert.equal((await quotaStore.getUsage({ tenantUserId: 'shop-stream', dailyLimit: 5 })).usedToday, 0);

      // Chunk emitted -> committed, must NOT refund
      mode = 'fail_after_chunk';
      const r2 = await fetch(`${baseUrl}/api/ai/assist`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: 'Second unique streaming prompt', stream: true }),
      });
      assert.equal(r2.status, 200);
      await r2.text();
      assert.equal((await quotaStore.getUsage({ tenantUserId: 'shop-stream', dailyLimit: 5 })).usedToday, 1);
    }
  );
});

test('Staff PIN lock DB error fails closed with HTTP 503', async () => {
  const brokenAdmin = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: null,
            error: { code: '57P03', message: 'database is shutting down' },
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  await withServer(
    {
      adminSupabaseOverride: brokenAdmin,
      aiEnv: { OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345' },
      aiQuotaStoreOverride: new MemoryAiQuotaStore(),
      authenticateOverride: async () => ({ id: 'shop-x', email: 'x@example.com', jwt: 'jwt-x', emailConfirmed: true }),
      tenantAccessOverride: async () => ({ allowed: true, status: 'active' }),
    },
    async (baseUrl) => {
      const res = await reqJson(baseUrl, 'GET', '/api/ai/status');
      assert.equal(res.status, 503);
      assert.equal(res.json.code, 'STAFF_SECURITY_UNAVAILABLE');
    }
  );
});

test('ENFORCE_SUBSCRIPTION_EXPIRY defaults to false and enforces expiry only when true', async () => {
  assert.equal(parseEnforceSubscriptionExpiry(undefined), false);
  assert.equal(parseEnforceSubscriptionExpiry(''), false);
  assert.equal(parseEnforceSubscriptionExpiry('false'), false);
  assert.equal(parseEnforceSubscriptionExpiry('true'), true);

  const expiredAdmin = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (table === 'subscriptions') {
              return {
                data: {
                  is_blocked: false,
                  status: 'active',
                  expires_at: '2020-01-01T00:00:00.000Z',
                },
                error: null,
              };
            }
            return { data: { staff_pin_lock_enabled: false }, error: null };
          },
        }),
      }),
    }),
  } as unknown as SupabaseClient;

  // OFF -> allowed
  await withServer(
    {
      adminSupabaseOverride: expiredAdmin,
      enforceSubscriptionExpiryOverride: false,
      aiQuotaStoreOverride: new MemoryAiQuotaStore(),
      aiEnv: { OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345' },
      authenticateOverride: async () => ({ id: 'shop-exp', email: 'e@example.com', jwt: 'jwt-e', emailConfirmed: true }),
    },
    async (baseUrl) => {
      const res = await reqJson(baseUrl, 'GET', '/api/ai/status');
      assert.equal(res.status, 200);
    }
  );

  // ON -> blocked with SUBSCRIPTION_EXPIRED
  await withServer(
    {
      adminSupabaseOverride: expiredAdmin,
      enforceSubscriptionExpiryOverride: true,
      aiQuotaStoreOverride: new MemoryAiQuotaStore(),
      aiEnv: { OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345' },
      authenticateOverride: async () => ({ id: 'shop-exp', email: 'e@example.com', jwt: 'jwt-e', emailConfirmed: true }),
    },
    async (baseUrl) => {
      const res = await reqJson(baseUrl, 'GET', '/api/ai/status');
      assert.equal(res.status, 403);
      assert.equal(res.json.code, 'SUBSCRIPTION_EXPIRED');
    }
  );
});

test('Feature flags default-allow existing shops, protect core features, enforce backend APIs, and log before/after diffs', async () => {
  // Default-allow
  assert.equal(isFeatureEnabled({}, 'ai_assistant'), true);
  assert.equal(isFeatureEnabled(undefined, 'omnichannel'), true);
  assert.equal(isFeatureEnabled({ auth: false } as unknown as TenantFeatureFlags, 'auth'), true);

  // Reject disabling protected core features
  for (const coreKey of PROTECTED_CORE_FEATURES) {
    const check = sanitizeFeatureFlagsPatch({ [coreKey]: false });
    assert.equal(check.ok, false, `Must reject disabling protected core feature: ${coreKey}`);
  }
  assert.equal(normalizeAiDailyLimit(null).ok, true);
  assert.equal(normalizeAiDailyLimit(0).ok, true);
  assert.equal(normalizeAiDailyLimit(5000).ok, true);
  assert.equal(normalizeAiDailyLimit(5001).ok, false);
  assert.equal(normalizeAiDailyLimit(-1).ok, false);

  // In-memory mock subscription store for Super Admin update + backend enforcement check
  const storedSub = {
    user_id: 'shop-target',
    email: 'target@example.com',
    shop_name: 'Target Mart',
    status: 'active',
    is_blocked: false,
    feature_flags: {} as Record<string, boolean>,
    ai_daily_limit: null as number | null,
  };
  const auditInserts: Array<Record<string, unknown>> = [];

  const mockAdmin = {
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: table === 'subscriptions' ? { ...storedSub } : null,
            error: null,
          }),
        }),
      }),
      update: (patch: Record<string, unknown>) => ({
        eq: async () => {
          if (table === 'subscriptions') Object.assign(storedSub, patch);
          return { error: null };
        },
      }),
      insert: (row: Record<string, unknown>) => {
        if (table === 'saas_audit_logs') {
          auditInserts.push(row);
        }
        return {
          select: () => ({
            maybeSingle: async () => ({ data: { id: 'audit-1', ...row }, error: null }),
          }),
          then: (resolve: (val: { error: null }) => unknown) =>
            Promise.resolve(resolve({ error: null })),
        };
      },
    }),
    auth: {
      admin: {
        getUserById: async () => ({ data: { user: null }, error: null }),
      },
    },
  } as unknown as SupabaseClient;

  await withServer(
    {
      adminSupabaseOverride: mockAdmin,
      aiQuotaStoreOverride: new MemoryAiQuotaStore(),
      aiEnv: { OPENROUTER_API_KEY: 'sk-or-v1-test_server_key_value_12345' },
      authenticateOverride: async (req) => {
        const actor = req.header('x-actor') || 'tenant';
        return actor === 'super'
          ? { id: 'super-admin', email: 'super@example.com', jwt: 'jwt-super', emailConfirmed: true }
          : { id: 'shop-target', email: 'target@example.com', jwt: 'jwt-target', emailConfirmed: true };
      },
      verifySuperAdminOverride: async (u) => u.id === 'super-admin',
      tenantAccessOverride: async () => ({ allowed: true, status: 'active' }),
      staffRoleOverride: async () => ({ role: 'admin', employeeId: 'emp-1', customPermissions: [] }),
    },
    async (baseUrl) => {
      // Reject disabling core feature via API
      const badPatch = await reqJson(
        baseUrl,
        'POST',
        '/api/admin/subscriptions/shop-target',
        { featureFlags: { pos_checkout: false } },
        { 'x-actor': 'super' }
      );
      assert.equal(badPatch.status, 400);

      // Update toggleable features + AI daily limit
      const goodPatch = await reqJson(
        baseUrl,
        'POST',
        '/api/admin/subscriptions/shop-target',
        {
          featureFlags: {
            ai_assistant: false,
            whatsapp: false,
            omnichannel: false,
            external_integrations: false,
          },
          aiDailyLimit: 0,
        },
        { 'x-actor': 'super' }
      );
      assert.equal(goodPatch.status, 200);
      assert.equal(auditInserts.length > 0, true);
      const details = String(auditInserts[0].details || '');
      assert.match(details, /ai_assistant: on -> off/);
      assert.match(details, /ai_daily_limit: default -> 0 \(disabled\)/);

      // Backend enforcement blocks disabled features with 403 FEATURE_DISABLED
      const aiRes = await reqJson(baseUrl, 'POST', '/api/ai/assist', { prompt: 'Hello?' });
      assert.equal(aiRes.status, 403);
      assert.equal(aiRes.json.code, 'FEATURE_DISABLED');

      const waRes = await reqJson(baseUrl, 'POST', '/api/whatsapp/send', {
        phone: '03001234567',
        text: 'Receipt',
      });
      assert.equal(waRes.status, 403);
      assert.equal(waRes.json.code, 'FEATURE_DISABLED');

      const omniRes = await reqJson(baseUrl, 'GET', '/api/omnichannel/orders');
      assert.equal(omniRes.status, 403);
      assert.equal(omniRes.json.code, 'FEATURE_DISABLED');

      const intRes = await reqJson(baseUrl, 'GET', '/api/integrations');
      assert.equal(intRes.status, 403);
      assert.equal(intRes.json.code, 'FEATURE_DISABLED');
    }
  );
});

test('OpenRouter origin is removed from browser CSP in serverSecurityCore and vercel.json', () => {
  const mockReq = {
    header: () => '',
    secure: true,
  } as unknown as Parameters<typeof buildAppContentSecurityPolicy>[0];
  const csp = buildAppContentSecurityPolicy(mockReq);
  assert.equal(csp.includes('openrouter.ai'), false);

  const vercelJson = fs.readFileSync('vercel.json', 'utf8');
  assert.equal(vercelJson.includes('openrouter.ai'), false);
});

test('SupabaseAiQuotaStore RPC calls match SQL migration signatures, return columns, lock order, and non-destructive rules', async () => {
  const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
  const fakeRpcClient = {
    rpc: async (fn: string, args?: Record<string, unknown>) => {
      calls.push({ fn, args });
      if (fn === 'reserve_ai_daily_quota') {
        return {
          data: [
            {
              allowed: true,
              status: 'reserved',
              usage_date: '2026-12-29',
              used_count: 1,
              remaining_count: 49,
              daily_limit: 50,
              already_reserved: false,
            },
          ],
          error: null,
        };
      }
      if (fn === 'commit_ai_daily_quota') {
        return {
          data: [
            {
              ok: true,
              status: 'committed',
              usage_date: '2026-12-29',
              used_count: 1,
              remaining_count: 49,
            },
          ],
          error: null,
        };
      }
      if (fn === 'refund_ai_daily_quota') {
        return {
          data: [
            {
              ok: true,
              status: 'refunded',
              usage_date: '2026-12-29',
              used_count: 0,
              remaining_count: 50,
            },
          ],
          error: null,
        };
      }
      if (fn === 'get_ai_daily_quota_usage') {
        return {
          data: [
            {
              usage_date: '2026-12-29',
              used_count: 0,
              remaining_count: 50,
              daily_limit: 50,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: `Unexpected RPC: ${fn}` } };
    },
  };

  const store = new SupabaseAiQuotaStore(fakeRpcClient);
  const reserveRes = await store.reserve({
    tenantUserId: '00000000-0000-4000-8000-000000000001',
    requestId: '00000000-0000-4000-8000-000000000002',
    dailyLimit: 50,
    usageDate: '2026-12-29',
  });
  assert.deepEqual(reserveRes, {
    allowed: true,
    status: 'reserved',
    usageDate: '2026-12-29',
    usedToday: 1,
    remainingToday: 49,
    dailyLimit: 50,
    alreadyReserved: false,
  });

  const commitRes = await store.commit({
    tenantUserId: '00000000-0000-4000-8000-000000000001',
    requestId: '00000000-0000-4000-8000-000000000002',
  });
  assert.deepEqual(commitRes, {
    ok: true,
    status: 'committed',
    usageDate: '2026-12-29',
    usedToday: 1,
    remainingToday: 49,
  });

  const refundRes = await store.refund({
    tenantUserId: '00000000-0000-4000-8000-000000000001',
    requestId: '00000000-0000-4000-8000-000000000002',
  });
  assert.deepEqual(refundRes, {
    ok: true,
    status: 'refunded',
    usageDate: '2026-12-29',
    usedToday: 0,
    remainingToday: 50,
  });

  const usageRes = await store.getUsage({
    tenantUserId: '00000000-0000-4000-8000-000000000001',
    dailyLimit: 50,
    usageDate: '2026-12-29',
  });
  assert.deepEqual(usageRes, {
    usageDate: '2026-12-29',
    usedToday: 0,
    remainingToday: 50,
    dailyLimit: 50,
  });

  assert.deepEqual(
    calls.map((c) => c.fn),
    [
      'reserve_ai_daily_quota',
      'commit_ai_daily_quota',
      'refund_ai_daily_quota',
      'get_ai_daily_quota_usage',
    ]
  );

  // Static SQL migration checks (never executes SQL)
  const quotaSql = fs.readFileSync('supabase/migrations/20261225_feature_flags_and_ai_quota.sql', 'utf8');
  const phoneSql = fs.readFileSync('supabase/migrations/20261227_orders_customer_phone.sql', 'utf8');

  for (const [name, sql] of [
    ['20261225', quotaSql],
    ['20261227', phoneSql],
  ] as const) {
    assert.equal(/\bDROP\s+(TABLE|FUNCTION|TRIGGER|INDEX|POLICY|COLUMN)\b/i.test(sql), false, `${name} must not DROP objects`);
    assert.equal(/\bTRUNCATE\s+TABLE\b/i.test(sql), false, `${name} must not TRUNCATE tables`);
    assert.equal(/\bDELETE\s+FROM\b/i.test(sql), false, `${name} must not DELETE rows`);
  }

  // Exact REVOKE/GRANT parity on all 4 RPCs
  for (const sig of [
    'public.reserve_ai_daily_quota(uuid, uuid, integer, date)',
    'public.commit_ai_daily_quota(uuid, uuid)',
    'public.refund_ai_daily_quota(uuid, uuid)',
    'public.get_ai_daily_quota_usage(uuid, integer, date)',
  ]) {
    assert.ok(quotaSql.includes(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, anon, authenticated;`));
    assert.ok(quotaSql.includes(`GRANT EXECUTE ON FUNCTION ${sig} TO service_role;`));
  }

  // Ensure canonical lock order: pg_advisory_xact_lock precedes every FOR UPDATE in each mutating RPC
  for (const fnName of ['reserve_ai_daily_quota', 'commit_ai_daily_quota', 'refund_ai_daily_quota']) {
    const start = quotaSql.indexOf(`CREATE OR REPLACE FUNCTION public.${fnName}(`);
    const end = quotaSql.indexOf('\n$$;', start);
    assert.ok(start > -1 && end > start, `Missing body for ${fnName}`);
    const body = quotaSql.slice(start, end);
    const advIdx = body.indexOf('pg_advisory_xact_lock');
    const forUpdateIdx = body.indexOf('FOR UPDATE');
    assert.ok(advIdx > -1 && forUpdateIdx > -1 && advIdx < forUpdateIdx, `${fnName} must acquire advisory lock before FOR UPDATE`);
  }

  // Ensure NULL daily limit never coerces to 0
  assert.equal(/COALESCE\(\s*p_daily_limit\s*,\s*0\s*\)/i.test(quotaSql), false);
  // Ensure qualified UPDATE RHS to prevent PL/pgSQL OUT-parameter ambiguity
  assert.ok(quotaSql.includes('SET used_count = public.ai_usage_daily.used_count + 1'));
  assert.ok(quotaSql.includes('SET used_count = GREATEST(0, public.ai_usage_daily.used_count - 1)'));
  // Ensure existing AI quota tables require exactly 1 validated CHECK constraint
  assert.equal((quotaSql.match(/v_con\.convalidated IS DISTINCT FROM true/g) || []).length, 4);
  assert.equal((quotaSql.match(/IF v_chk_count <> 1 THEN/g) || []).length, 2);
  assert.ok(quotaSql.includes('public.ai_usage_daily must have exactly 1 validated CHECK constraint'));
  assert.ok(quotaSql.includes('public.ai_quota_reservations must have exactly 1 validated CHECK constraint'));
  // Ensure customer phone migration checks default without broken quote escaping and keeps 20261202 intact
  assert.ok(phoneSql.includes("$def$''::text$def$"));
  assert.ok(phoneSql.includes('trg_orders_normalize_optional_defaults'));
  assert.equal(phoneSql.includes("'''''::text"), false);
});

