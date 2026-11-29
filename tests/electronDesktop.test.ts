import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createPosExpressApp } from '../serverApp';
import {
  getConfiguredApiOrigin,
  isElectronRuntime,
  isLoopbackDesktopOrigin,
  resolveApiUrl,
  resolvePublicAppOrigin,
} from '../src/lib/apiOrigin';

const require = createRequire(import.meta.url);
const {
  isAllowedAppNavigation,
  isSafeExternalUrl,
  resolveDistFilePath,
  sanitizeConfiguredApiOrigin,
  startLocalStaticServer,
} = require('../electron/staticServer.cjs') as {
  isAllowedAppNavigation: (targetUrl: string, appOrigin: string) => boolean;
  isSafeExternalUrl: (rawUrl: string) => boolean;
  resolveDistFilePath: (distDir: string, pathname: string) => string | null;
  sanitizeConfiguredApiOrigin: (raw: string) => string;
  startLocalStaticServer: (
    distDir: string,
    options?: { preferredPorts?: number[] }
  ) => Promise<{
    server: http.Server;
    port: number;
    origin: string;
    close: () => Promise<void>;
  }>;
};

async function runTests() {
  const rootDir = process.cwd();
  const mainCjs = fs.readFileSync(path.join(rootDir, 'electron', 'main.cjs'), 'utf8');
  const preloadCjs = fs.readFileSync(path.join(rootDir, 'electron', 'preload.cjs'), 'utf8');
  const builderYml = fs.readFileSync(path.join(rootDir, 'electron-builder.yml'), 'utf8');
  const pkgJson = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8')) as {
    main?: string;
    scripts?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };

  // 1. Electron security & packaging config assertions
  assert.equal(pkgJson.main, 'electron/main.cjs');
  assert.ok(pkgJson.devDependencies?.electron, 'electron devDependency must be installed');
  assert.ok(pkgJson.devDependencies?.['electron-builder'], 'electron-builder devDependency must be installed');
  assert.ok(pkgJson.scripts?.['electron:dist:win'], 'Windows packaging script must exist');

  assert.match(mainCjs, /contextIsolation:\s*true/);
  assert.match(mainCjs, /nodeIntegration:\s*false/);
  assert.match(mainCjs, /sandbox:\s*true/);
  assert.match(mainCjs, /webSecurity:\s*true/);
  assert.match(mainCjs, /allowRunningInsecureContent:\s*false/);
  assert.match(mainCjs, /webviewTag:\s*false/);
  assert.doesNotMatch(mainCjs, /\.loadFile\s*\(/, 'Production must not load via file://');
  assert.match(mainCjs, /requestSingleInstanceLock/);
  assert.match(mainCjs, /setWindowOpenHandler/);
  assert.match(mainCjs, /will-navigate/);
  assert.match(mainCjs, /shell\.openExternal/);
  assert.match(mainCjs, /pos:shutdown-state/);

  assert.match(preloadCjs, /contextBridge\.exposeInMainWorld\s*\(\s*'smartbitzDesktop'/);
  assert.doesNotMatch(preloadCjs, /ipcRenderer\s*,?\s*\n\s*\}\)/, 'Must not expose raw ipcRenderer');
  assert.doesNotMatch(preloadCjs, /require\s*\(\s*'node:fs'/);
  assert.doesNotMatch(preloadCjs, /require\s*\(\s*'node:child_process'/);

  // Ensure no server secrets are referenced in electron/
  const electronFiles = ['main.cjs', 'preload.cjs', 'staticServer.cjs'];
  for (const f of electronFiles) {
    const content = fs.readFileSync(path.join(rootDir, 'electron', f), 'utf8');
    assert.doesNotMatch(
      content,
      /SUPABASE_SERVICE_ROLE_KEY|STAFF_SESSION_SECRET|OPENROUTER_API_KEY|INTEGRATION_ENCRYPTION_KEY|SHOPIFY_API_SECRET|WHATSAPP_ACCESS_TOKEN/,
      `${f} must not reference server secrets`
    );
  }

  assert.match(builderYml, /productName:\s*SmartBitz POS/);
  assert.match(builderYml, /target:\s*nsis/);
  assert.match(builderYml, /target:\s*portable/);
  assert.match(builderYml, /signExecutable:\s*false/);
  assert.match(builderYml, /!node_modules\/\*\*\/\*/);
  assert.match(builderYml, /deleteAppDataOnUninstall:\s*false/);
  assert.match(builderYml, /createDesktopShortcut:\s*true/);
  assert.match(builderYml, /createStartMenuShortcut:\s*true/);
  assert.match(builderYml, /"!\.env\*"/);
  assert.match(builderYml, /"!server\*\.ts"/);

  assert.ok(fs.existsSync(path.join(rootDir, 'electron', 'assets', 'icon.ico')));
  assert.ok(fs.existsSync(path.join(rootDir, 'electron', 'assets', 'icon.png')));

  // 2. URL & path traversal validation
  assert.equal(isSafeExternalUrl('https://wa.me/923001234567'), true);
  assert.equal(isSafeExternalUrl('https://admin.shopify.com/oauth/authorize'), true);
  assert.equal(isSafeExternalUrl('javascript:alert(1)'), false);
  assert.equal(isSafeExternalUrl('file:///C:/Windows/System32/cmd.exe'), false);
  assert.equal(isSafeExternalUrl('data:text/html,<script>alert(1)</script>'), false);

  assert.equal(
    isAllowedAppNavigation('http://127.0.0.1:47832/?display=customer', 'http://127.0.0.1:47832'),
    true
  );
  assert.equal(
    isAllowedAppNavigation('https://evil.example/phish', 'http://127.0.0.1:47832'),
    false
  );

  assert.equal(sanitizeConfiguredApiOrigin('https://smartbitz.vercel.app/'), 'https://smartbitz.vercel.app');
  assert.equal(sanitizeConfiguredApiOrigin('http://evil.example.com'), '');
  assert.equal(sanitizeConfiguredApiOrigin('http://127.0.0.1:3000/'), 'http://127.0.0.1:3000');

  const tempDist = path.join(rootDir, 'dist');
  assert.equal(resolveDistFilePath(tempDist, '/../package.json'), null);
  assert.equal(resolveDistFilePath(tempDist, '/assets/../..'), null);
  assert.equal(resolveDistFilePath(tempDist, '/%00bad'), null);

  // 3. Test local 127.0.0.1 static server against real dist/ (or create temp fixture if missing)
  const createdTempDist = !fs.existsSync(path.join(tempDist, 'index.html'));
  let serveDir = tempDist;
  if (createdTempDist) {
    serveDir = fs.mkdtempSync(path.join(rootDir, '.tmp-electron-dist-'));
    fs.writeFileSync(path.join(serveDir, 'index.html'), '<!doctype html><html><body>SmartBitz</body></html>');
    fs.mkdirSync(path.join(serveDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(serveDir, 'assets', 'app.js'), 'console.log("ok");');
  }

  const handle1 = await startLocalStaticServer(serveDir, { preferredPorts: [47891, 47892, 0] });
  const handle2 = await startLocalStaticServer(serveDir, { preferredPorts: [47891, 47892, 0] });
  try {
    assert.ok(handle1.origin.startsWith('http://127.0.0.1:'));
    assert.equal(handle1.port, 47891, 'Should bind preferred deterministic port first');
    assert.equal(handle2.port, 47892, 'Should fall back cleanly if first preferred port is busy');

    const rootRes = await fetch(`${handle1.origin}/?display=customer`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get('content-type') || '', /text\/html/);
    assert.equal(rootRes.headers.get('x-content-type-options'), 'nosniff');

    const traversalRes = await fetch(`${handle1.origin}/..%2Fpackage.json`);
    assert.equal(traversalRes.status, 403);

    const apiStaticRes = await fetch(`${handle1.origin}/api/health`);
    assert.equal(apiStaticRes.status, 404);

    const postStaticRes = await fetch(`${handle1.origin}/`, { method: 'POST' });
    assert.equal(postStaticRes.status, 405);
  } finally {
    await handle1.close();
    await handle2.close();
    if (createdTempDist) {
      fs.rmSync(serveDir, { recursive: true, force: true });
    }
  }

  // 4. Frontend API origin resolution tests
  const prevWindow = (globalThis as { window?: unknown }).window;
  try {
    (globalThis as { window?: unknown }).window = {
      location: { hostname: 'localhost', origin: 'http://localhost:3000' },
    };
    assert.equal(isElectronRuntime(), false);
    assert.equal(resolveApiUrl('/api/health'), '/api/health');

    (globalThis as { window?: unknown }).window = {
      location: { hostname: '127.0.0.1', origin: 'http://127.0.0.1:47832' },
      smartbitzDesktop: {
        isElectron: true,
        apiOrigin: 'https://pos.smartbitz.pk/',
      },
    };
    assert.equal(isElectronRuntime(), true);
    assert.equal(isLoopbackDesktopOrigin(), true);
    assert.equal(getConfiguredApiOrigin(), 'https://pos.smartbitz.pk');
    assert.equal(resolveApiUrl('/api/staff/verify-pin'), 'https://pos.smartbitz.pk/api/staff/verify-pin');
    assert.equal(resolvePublicAppOrigin(), 'https://pos.smartbitz.pk');
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }

  // 5. Server CORS check for Electron 127.0.0.1 origin
  const app = createPosExpressApp();
  const apiServer = http.createServer(app);
  await new Promise<void>((resolve) => apiServer.listen(0, '127.0.0.1', resolve));
  try {
    const addr = apiServer.address() as { port: number };
    const apiBase = `http://127.0.0.1:${addr.port}`;

    const allowedRes = await fetch(`${apiBase}/api/health`, {
      headers: { Origin: 'http://127.0.0.1:47832' },
    });
    assert.equal(allowedRes.status, 200);
    assert.equal(
      allowedRes.headers.get('access-control-allow-origin'),
      'http://127.0.0.1:47832'
    );

    const preflightRes = await fetch(`${apiBase}/api/staff/verify-pin`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://127.0.0.1:47832' },
    });
    assert.equal(preflightRes.status, 204);

    const blockedRes = await fetch(`${apiBase}/api/health`, {
      headers: { Origin: 'https://untrusted-site.example' },
    });
    assert.equal(blockedRes.headers.get('access-control-allow-origin'), null);
  } finally {
    await new Promise<void>((resolve) => apiServer.close(() => resolve()));
  }

  console.log('ALL_ELECTRON_DESKTOP_TESTS_PASSED');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
