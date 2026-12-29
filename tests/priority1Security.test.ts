import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import {
  createPosExpressApp,
  signStaffToken,
  verifySignedStaffToken,
} from '../serverApp';
import {
  AttemptLockoutTracker,
  RATE_LIMIT_RULES,
  SecurityEventMonitor,
  SessionRevocationStore,
  SharedRateLimiter,
  sanitizeSecurityMetadata,
} from '../serverSecurityCore';
import {
  decryptIntegrationSecret,
  encryptIntegrationSecret,
  getActiveEncryptionKeyId,
  needsEncryptionRotation,
  reencryptIntegrationSecret,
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

function createLegacyV1Envelope(plaintext: string, rawKey: string): string {
  const key = crypto.createHash('sha256').update(rawKey, 'utf8').digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

async function runTests() {
  const originalStaffSecret = process.env.STAFF_SESSION_SECRET;
  const originalLoginMax = process.env.LOGIN_MAX_ATTEMPTS;
  const originalLoginLockSec = process.env.LOGIN_LOCKOUT_SECONDS;
  const originalAppUrl = process.env.APP_URL;

  process.env.STAFF_SESSION_SECRET = 'test-staff-session-secret-0123456789abcdef';
  process.env.LOGIN_MAX_ATTEMPTS = '3';
  process.env.LOGIN_LOCKOUT_SECONDS = '120';
  process.env.APP_URL = 'https://pos.smartbitz.example';

  try {
    // -----------------------------------------------------------------------
    // 1. Session Security: v2 token binding, expiration, tampering & revocation
    // -----------------------------------------------------------------------
    const revocationStore = new SessionRevocationStore();
    const monitor = new SecurityEventMonitor({ disableConsoleLog: true });
    const nowMs = Date.now();

    const shopAToken = signStaffToken({
      uid: 'shop-a',
      empId: 'emp-cashier-1',
      role: 'cashier',
      exp: nowMs + 3600_000,
    });
    assert(shopAToken.startsWith('sbz_'), 'Token must keep sbz_ prefix');

    const verifiedA = verifySignedStaffToken(shopAToken, 'shop-a', revocationStore, nowMs);
    assert(verifiedA, 'Valid token must verify for owning shop');
    assert.equal(verifiedA?.ver, 2, 'Token version must be 2');
    assert.equal(verifiedA?.shop, 'shop-a', 'Token must bind to shop');
    assert(typeof verifiedA?.jti === 'string' && verifiedA.jti.length === 32, 'Token must include cryptographic jti');

    assert.equal(
      verifySignedStaffToken(shopAToken, 'shop-b', revocationStore, nowMs),
      null,
      'Cross-shop token replay must be rejected'
    );
    assert.equal(
      verifySignedStaffToken(shopAToken, 'shop-a', revocationStore, nowMs + 7200_000),
      null,
      'Expired token must be rejected'
    );
    const tampered = shopAToken.slice(0, -3) + (shopAToken.endsWith('AAA') ? 'BBB' : 'AAA');
    assert.equal(
      verifySignedStaffToken(tampered, 'shop-a', revocationStore, nowMs),
      null,
      'Tampered token signature must be rejected'
    );

    revocationStore.revokeToken(shopAToken, verifiedA?.jti, verifiedA!.exp, nowMs);
    assert.equal(
      verifySignedStaffToken(shopAToken, 'shop-a', revocationStore, nowMs + 1000),
      null,
      'Revoked token must be rejected immediately'
    );

    // -----------------------------------------------------------------------
    // 2. Encryption & Safe Key Rotation (v2 + legacy v1)
    // -----------------------------------------------------------------------
    const oldKey = 'old-integration-secret-key-9876543210';
    const newKey = 'new-integration-secret-key-0123456789';
    const secretPayload = JSON.stringify({ accessToken: 'shpat_live_secret_token_xyz' });

    const ctOld1 = encryptIntegrationSecret(secretPayload, { encryptionKey: oldKey });
    const ctOld2 = encryptIntegrationSecret(secretPayload, { encryptionKey: oldKey });
    assert(ctOld1.startsWith(`v2:${getActiveEncryptionKeyId({ encryptionKey: oldKey })}:`));
    assert.notEqual(ctOld1, ctOld2, 'AES-GCM IVs must be unique per encryption');

    const rotatedEnv = { encryptionKey: newKey, previousEncryptionKeys: [oldKey] };
    assert.equal(
      decryptIntegrationSecret(ctOld1, rotatedEnv),
      secretPayload,
      'Must decrypt previous key during rotation'
    );
    assert.equal(
      needsEncryptionRotation(ctOld1, rotatedEnv),
      true,
      'Old keyId ciphertext must be flagged for rotation'
    );
    const reencrypted = reencryptIntegrationSecret(ctOld1, rotatedEnv);
    assert.equal(reencrypted.rotated, true);
    assert.equal(reencrypted.keyId, getActiveEncryptionKeyId({ encryptionKey: newKey }));
    assert.equal(
      decryptIntegrationSecret(reencrypted.ciphertext, { encryptionKey: newKey }),
      secretPayload,
      'Re-encrypted ciphertext must decrypt strictly with new active key'
    );
    assert.equal(needsEncryptionRotation(reencrypted.ciphertext, rotatedEnv), false);

    // Legacy v1 compatibility
    const legacyV1 = createLegacyV1Envelope(secretPayload, oldKey);
    assert.equal(needsEncryptionRotation(legacyV1, rotatedEnv), true);
    assert.equal(
      decryptIntegrationSecret(legacyV1, rotatedEnv),
      secretPayload,
      'Legacy v1 envelope must decrypt safely during migration'
    );
    assert.throws(
      () => decryptIntegrationSecret(ctOld1, { encryptionKey: newKey }),
      /Unable to decrypt/,
      'Ciphertext must fail to decrypt without matching key'
    );

    // -----------------------------------------------------------------------
    // 3. Security Event Sanitizer (never logs secrets, PINs, passwords, tokens)
    // -----------------------------------------------------------------------
    const sanitized = sanitizeSecurityMetadata({
      password: 'super-secret-password',
      pin: '1234',
      pin_hash: 'pbkdf2_sha256$100$salt$hash',
      token: 'sbz_secret_tok',
      apiKey: 'sk_live_123456',
      authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.aaa.bbb',
      safeReason: 'Bad header Bearer abc.def.ghi and sbz_xyz.sig and sk_test_99999999',
      attempts: 4,
    });
    assert(!('password' in sanitized));
    assert(!('pin' in sanitized));
    assert(!('pin_hash' in sanitized));
    assert(!('token' in sanitized));
    assert(!('apiKey' in sanitized));
    assert(!('authorization' in sanitized));
    assert.equal(sanitized.attempts, 4);
    const safeReason = String(sanitized.safeReason);
    assert(!safeReason.includes('abc.def.ghi'), 'Bearer JWT must be redacted');
    assert(!safeReason.includes('sbz_xyz'), 'sbz_ token must be redacted');
    assert(!safeReason.includes('sk_test_99999999'), 'API key pattern must be redacted');

    // -----------------------------------------------------------------------
    // 4. Shared Rate Limiter (Supabase RPC contract + bounded memory fallback)
    // -----------------------------------------------------------------------
    const rpcCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const mockSupabaseLimiter = new SharedRateLimiter({
      adminSupabase: {
        rpc: async (fn: string, args: Record<string, unknown>) => {
          rpcCalls.push({ fn, args });
          return {
            data: {
              allowed: rpcCalls.length <= 2,
              remaining: Math.max(0, 2 - rpcCalls.length),
              reset_at: new Date(Date.now() + 30_000).toISOString(),
              retry_after_seconds: rpcCalls.length <= 2 ? 0 : 30,
            },
            error: null,
          };
        },
      } as never,
    });
    const r1 = await mockSupabaseLimiter.consume(RATE_LIMIT_RULES.AUTH_LOGIN_IP, '1.2.3.4');
    const r2 = await mockSupabaseLimiter.consume(RATE_LIMIT_RULES.AUTH_LOGIN_IP, '1.2.3.4');
    const r3 = await mockSupabaseLimiter.consume(RATE_LIMIT_RULES.AUTH_LOGIN_IP, '1.2.3.4');
    assert.equal(r1.source, 'supabase');
    assert.equal(r1.allowed, true);
    assert.equal(r2.allowed, true);
    assert.equal(r3.allowed, false);
    assert.equal(rpcCalls[0].fn, 'consume_rate_limit');

    // -----------------------------------------------------------------------
    // 5. End-to-End HTTP Security, Auth Lockout, Non-Enumeration, Logout & Events
    // -----------------------------------------------------------------------
    const httpRevocations = new SessionRevocationStore();
    const httpMonitor = new SecurityEventMonitor({ disableConsoleLog: true });
    const httpRateLimiter = new SharedRateLimiter();
    const httpLoginLockout = new AttemptLockoutTracker({ scope: 'auth_login' });
    const passwordResetCalls: Array<{ email: string; redirectTo?: string }> = [];

    const app = createPosExpressApp({
      securityMonitorOverride: httpMonitor,
      rateLimiterOverride: httpRateLimiter,
      sessionRevocationStoreOverride: httpRevocations,
      loginLockoutTrackerOverride: httpLoginLockout,
      authenticateOverride: async (req) => {
        const auth = req.header('authorization') || '';
        if (auth === 'Bearer admin-jwt') {
          return { id: 'tenant-1', email: 'admin@test.local', emailConfirmed: true, jwt: 'admin-jwt' };
        }
        if (auth === 'Bearer cashier-jwt') {
          return { id: 'tenant-1', email: 'cashier@test.local', emailConfirmed: true, jwt: 'cashier-jwt' };
        }
        return null;
      },
      staffRoleOverride: async (req) => {
        const auth = req.header('authorization') || '';
        if (auth === 'Bearer admin-jwt') return { role: 'admin', employeeId: 'emp-admin' };
        if (auth === 'Bearer cashier-jwt') return { role: 'cashier', employeeId: 'emp-cashier' };
        return { role: null, employeeId: null };
      },
      securityPasswordVerifierOverride: async (email, password) => {
        if (email === 'owner@test.local' && password === 'CorrectPass#1') {
          return {
            ok: true,
            user: { id: 'tenant-1', email, shopName: 'Test Shop', emailConfirmed: true },
            session: { access_token: 'tok-ok', refresh_token: 'ref-ok', expires_at: Math.floor(Date.now() / 1000) + 3600 },
          };
        }
        return {
          ok: false,
          status: 401,
          error: email === 'unknown@test.local' ? 'User not found in auth table' : 'Wrong password detail',
        };
      },
      passwordRecoveryOverride: async (email, redirectTo) => {
        passwordResetCalls.push({ email, redirectTo });
        return { ok: true };
      },
      whatsappEnvOverride: {
        verifyToken: 'wa-verify-ok',
        appSecret: 'wa-secret-ok',
      },
    });

    const { baseUrl, close } = await startServer(app);
    try {
      // 5a. Security headers on /api/health
      const healthRes = await fetch(`${baseUrl}/api/health`, {
        headers: { 'x-forwarded-proto': 'https' },
      });
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(healthRes.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
      assert.match(healthRes.headers.get('permissions-policy') || '', /camera=\(self\)/);
      assert.match(healthRes.headers.get('strict-transport-security') || '', /max-age=31536000/);
      assert.match(healthRes.headers.get('content-security-policy') || '', /default-src 'none'/);
      assert.equal(healthRes.headers.get('x-powered-by'), null);

      // 5b. No HSTS on plain HTTP loopback (Electron compatibility)
      const localRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(localRes.headers.get('strict-transport-security'), null);

      // 5c. Strict CORS & CSRF blocking disallowed origin
      const evilCorsRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil-attacker.example',
        },
        body: JSON.stringify({ email: 'owner@test.local', password: 'wrong' }),
      });
      assert.equal(evilCorsRes.status, 403, 'Disallowed cross-origin POST must be blocked');
      assert.equal(evilCorsRes.headers.get('access-control-allow-origin'), null);

      // Cookie-bearing state-changing request without Origin or custom header -> CSRF 403
      const csrfRes = await fetch(`${baseUrl}/api/staff/logout`, {
        method: 'POST',
        headers: { Cookie: 'sbz_staff_session=abc' },
      });
      assert.equal(csrfRes.status, 403, 'Cookie-bearing POST without Origin or custom header must fail CSRF');

      // Allowed loopback origin CORS succeeds without wildcard '*'
      const allowedCorsRes = await fetch(`${baseUrl}/api/health`, {
        headers: { Origin: 'http://127.0.0.1:47832' },
      });
      assert.equal(allowedCorsRes.headers.get('access-control-allow-origin'), 'http://127.0.0.1:47832');

      // 5d. Cache-Control: no-store on /api/auth/* & non-enumerating errors + lockout
      const unknownUserRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.10' },
        body: JSON.stringify({ email: 'unknown@test.local', password: 'bad' }),
      });
      assert.equal(unknownUserRes.status, 401);
      assert.match(unknownUserRes.headers.get('cache-control') || '', /no-store/);
      const unknownBody = (await unknownUserRes.json()) as { error: string };

      const badPassRes1 = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ email: 'owner@test.local', password: 'bad1' }),
      });
      const badPassBody = (await badPassRes1.json()) as { error: string };
      assert.equal(
        unknownBody.error,
        badPassBody.error,
        'Unknown email and wrong password must return identical non-enumerating error'
      );

      // Exhaust remaining attempts (max=3) -> 3rd failure locks account temporarily with 429
      await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ email: 'owner@test.local', password: 'bad2' }),
      });
      const lockRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.11' },
        body: JSON.stringify({ email: 'owner@test.local', password: 'bad3' }),
      });
      assert.equal(lockRes.status, 429, 'Repeated failed logins must trigger temporary lockout');
      assert(lockRes.headers.get('retry-after'), 'Lockout must include Retry-After header');

      // Rotating X-Forwarded-For must NOT bypass email-level temporary lockout
      const spoofedIpLockRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.20' },
        body: JSON.stringify({ email: 'owner@test.local', password: 'CorrectPass#1' }),
      });
      assert.equal(
        spoofedIpLockRes.status,
        429,
        'Locked-out email must stay locked even when X-Forwarded-For changes'
      );

      // 5e. Non-enumerating password recovery & open-redirect rejection
      const rec1 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.30' },
        body: JSON.stringify({
          email: 'owner@test.local',
          redirectTo: 'https://evil-phishing.example/steal',
        }),
      });
      const rec2 = await fetch(`${baseUrl}/api/auth/forgot-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '203.0.113.31' },
        body: JSON.stringify({ email: 'nonexistent@test.local' }),
      });
      assert.equal(rec1.status, 200);
      assert.equal(rec2.status, 200);
      assert.equal(
        ((await rec1.json()) as { message: string }).message,
        ((await rec2.json()) as { message: string }).message,
        'Password recovery must return identical message regardless of account existence'
      );
      assert.equal(
        passwordResetCalls[0]?.redirectTo,
        undefined,
        'Untrusted open-redirect URL must be rejected on password recovery'
      );

      // 5f. Server-side staff logout revokes session token
      const liveStaffToken = signStaffToken({
        uid: 'tenant-1',
        empId: 'emp-cashier',
        role: 'cashier',
        exp: Date.now() + 3600_000,
      });
      const logoutRes = await fetch(`${baseUrl}/api/staff/logout`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer cashier-jwt',
          'x-staff-session': liveStaffToken,
        },
      });
      assert.equal(logoutRes.status, 200);
      assert.equal(
        verifySignedStaffToken(liveStaffToken, 'tenant-1', httpRevocations),
        null,
        'Logged-out staff token must be revoked server-side'
      );

      // 5g. Admin-only revoke-all rejects cashier (403) and succeeds for admin (200)
      const revokeCashierRes = await fetch(`${baseUrl}/api/staff/sessions/revoke-all`, {
        method: 'POST',
        headers: { Authorization: 'Bearer cashier-jwt' },
      });
      assert.equal(revokeCashierRes.status, 403);
      const revokeAdminRes = await fetch(`${baseUrl}/api/staff/sessions/revoke-all`, {
        method: 'POST',
        headers: { Authorization: 'Bearer admin-jwt' },
      });
      assert.equal(revokeAdminRes.status, 200);

      // 5h. Security events endpoint requires admin & contains zero passwords/tokens
      const evUnauth = await fetch(`${baseUrl}/api/security/events`);
      assert.equal(evUnauth.status, 401);
      const evCashier = await fetch(`${baseUrl}/api/security/events`, {
        headers: { Authorization: 'Bearer cashier-jwt' },
      });
      assert.equal(evCashier.status, 403);
      const evAdmin = await fetch(`${baseUrl}/api/security/events`, {
        headers: { Authorization: 'Bearer admin-jwt' },
      });
      assert.equal(evAdmin.status, 200);
      const evJson = await evAdmin.text();
      assert(!evJson.includes('CorrectPass#1'), 'Security events must never contain passwords');
      assert(!evJson.includes(liveStaffToken), 'Security events must never contain staff tokens');
      assert(!evJson.includes('bad1'), 'Security events must never contain attempted passwords');

      // 5i. WhatsApp webhook is exempt from CSRF & logs invalid signature
      const waBadRes = await fetch(`${baseUrl}/api/webhooks/whatsapp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-hub-signature-256': 'sha256=bad' },
        body: JSON.stringify({ entry: [] }),
      });
      assert.equal(waBadRes.status, 401);
    } finally {
      await close();
    }

    // -----------------------------------------------------------------------
    // 6. Migration & Config Structural Checks
    // -----------------------------------------------------------------------
    const mig = readRepoFile('supabase/migrations/20261206_priority1_security_hardening.sql');
    assert(mig.includes('create table if not exists public.security_rate_limits'));
    assert(mig.includes('create or replace function public.consume_rate_limit('));
    assert(mig.includes('create table if not exists public.login_attempt_guard'));
    assert(mig.includes('create or replace function public.record_failed_login_attempt('));
    assert(mig.includes('add column if not exists revoked_at timestamptz'));
    assert(mig.includes('create table if not exists public.security_events'));
    assert(mig.includes('trg_security_events_immutable'));
    const migCode = mig.replace(/--.*$/gm, '');
    assert(!/\bDROP TABLE\b/i.test(migCode), 'Migration must be strictly additive');
    assert(!/(?:^|;)\s*truncate\b/im.test(migCode), 'Migration must not truncate any table');

    const vercel = readRepoFile('vercel.json');
    assert(vercel.includes('Strict-Transport-Security'));
    assert(vercel.includes('Content-Security-Policy'));
    assert(vercel.includes('X-Content-Type-Options'));
    assert(vercel.includes('Permissions-Policy'));
    assert(vercel.includes('sw.js'));

    console.log('ALL_PRIORITY1_SECURITY_TESTS_PASSED');
  } finally {
    if (originalStaffSecret === undefined) delete process.env.STAFF_SESSION_SECRET;
    else process.env.STAFF_SESSION_SECRET = originalStaffSecret;
    if (originalLoginMax === undefined) delete process.env.LOGIN_MAX_ATTEMPTS;
    else process.env.LOGIN_MAX_ATTEMPTS = originalLoginMax;
    if (originalLoginLockSec === undefined) delete process.env.LOGIN_LOCKOUT_SECONDS;
    else process.env.LOGIN_LOCKOUT_SECONDS = originalLoginLockSec;
    if (originalAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = originalAppUrl;
  }
}

runTests().catch((err) => {
  console.error('FAILED:', err);
  process.exit(1);
});
