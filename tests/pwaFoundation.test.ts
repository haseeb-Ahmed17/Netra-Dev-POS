// Phase 1 PWA Foundation Verification Tests
// Run with: npx tsx tests/pwaFoundation.test.ts

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import vm from 'node:vm';
import express from 'express';
import { createPosExpressApp } from '../serverApp';

function assert(condition: unknown, message: string): void {
  if (!condition) {
    throw new Error(`Assertion failed: ${message}`);
  }
}

function assertEqual<T>(actual: T, expected: T, message: string): void {
  if (actual !== expected) {
    throw new Error(`${message} (expected=${String(expected)}, actual=${String(actual)})`);
  }
}

function readPngDimensions(filePath: string): { width: number; height: number } {
  const buf = fs.readFileSync(filePath);
  const sig = buf.subarray(0, 8);
  const expectedSig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  assert(sig.equals(expectedSig), `Invalid PNG signature in ${filePath}`);
  const ihdrType = buf.subarray(12, 16).toString('ascii');
  assertEqual(ihdrType, 'IHDR', `Expected IHDR chunk in ${filePath}`);
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

async function runTests(): Promise<void> {
  const rootDir = process.cwd();
  const distDir = path.join(rootDir, 'dist');
  const publicDir = path.join(rootDir, 'public');

  // 1. Validate build artifacts exist
  const manifestPath = path.join(distDir, 'manifest.webmanifest');
  const distHtmlPath = path.join(distDir, 'index.html');
  const swPath = path.join(distDir, 'sw.js');
  assert(fs.existsSync(manifestPath), 'dist/manifest.webmanifest must exist after build');
  assert(fs.existsSync(distHtmlPath), 'dist/index.html must exist after build');
  assert(fs.existsSync(swPath), 'dist/sw.js must exist after build');

  // 2. Validate manifest.webmanifest schema & required PWA fields
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    id?: string;
    name?: string;
    short_name?: string;
    description?: string;
    display?: string;
    start_url?: string;
    scope?: string;
    theme_color?: string;
    background_color?: string;
    icons?: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  };

  assertEqual(manifest.id, '/', 'Manifest id must be "/"');
  assertEqual(manifest.name, 'SmartBitz POS', 'Manifest name must be "SmartBitz POS"');
  assert(
    typeof manifest.short_name === 'string' &&
      manifest.short_name.length > 0 &&
      manifest.short_name.length <= 12,
    'Manifest short_name must be <= 12 characters'
  );
  assertEqual(manifest.display, 'standalone', 'Manifest display must be standalone');
  assertEqual(manifest.start_url, '/', 'Manifest start_url must be "/"');
  assertEqual(manifest.scope, '/', 'Manifest scope must be "/"');
  assert(Boolean(manifest.theme_color), 'Manifest theme_color must be defined');
  assert(Boolean(manifest.background_color), 'Manifest background_color must be defined');
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 4, 'Manifest must define required any & maskable icons');

  for (const icon of manifest.icons!) {
    assert(
      icon.purpose !== 'any maskable',
      `Icon ${icon.src} must keep "any" and "maskable" purposes separate`
    );
    const rel = icon.src.replace(/^\//, '');
    const distIconPath = path.join(distDir, rel);
    const pubIconPath = path.join(publicDir, rel);
    assert(fs.existsSync(distIconPath), `Manifest icon missing in dist/: ${rel}`);
    assert(fs.existsSync(pubIconPath), `Manifest icon missing in public/: ${rel}`);
    const [ew, eh] = icon.sizes.split('x').map(Number);
    const dims = readPngDimensions(distIconPath);
    assertEqual(dims.width, ew, `PNG width mismatch for ${rel}`);
    assertEqual(dims.height, eh, `PNG height mismatch for ${rel}`);
  }

  assert(
    manifest.icons!.some((i) => i.sizes === '192x192' && i.purpose === 'any') &&
      manifest.icons!.some((i) => i.sizes === '512x512' && i.purpose === 'any') &&
      manifest.icons!.some((i) => i.sizes === '192x192' && i.purpose === 'maskable') &&
      manifest.icons!.some((i) => i.sizes === '512x512' && i.purpose === 'maskable'),
    'Manifest must include 192x192 & 512x512 for both any and maskable purposes'
  );

  // Validate Apple Touch Icon (180x180 PNG) and SVG icon
  const appleDims = readPngDimensions(path.join(distDir, 'apple-touch-icon.png'));
  assertEqual(appleDims.width, 180, 'apple-touch-icon.png width must be 180');
  assertEqual(appleDims.height, 180, 'apple-touch-icon.png height must be 180');
  assert(fs.existsSync(path.join(distDir, 'icon.svg')), 'dist/icon.svg must exist');

  // 3. Validate dist/index.html PWA tags
  const distHtml = fs.readFileSync(distHtmlPath, 'utf8');
  assert(distHtml.includes('rel="manifest"') && distHtml.includes('manifest.webmanifest'), 'index.html must link manifest.webmanifest');
  assert(distHtml.includes('rel="apple-touch-icon"') && distHtml.includes('/apple-touch-icon.png'), 'index.html must link PNG apple-touch-icon');
  assert(distHtml.includes('apple-mobile-web-app-capable') && distHtml.includes('SmartBitz POS'), 'index.html must include iOS standalone metadata');

  // 4. Validate Service Worker static safety & no duplicate precache entries
  const swSource = fs.readFileSync(swPath, 'utf8');
  assert(swSource.includes('precacheAndRoute'), 'Service worker must precache app shell via Workbox');
  assert(swSource.includes('denylist:[/^\\/api\\//]') || swSource.includes('denylist: [/^\\/api\\//]'), 'NavigationRoute must denylist /api/*');
  assert(swSource.includes('NetworkOnly'), 'Service worker must enforce NetworkOnly for API and Supabase');
  assert(!/self\.skipWaiting\(\)[^}]*install/i.test(swSource), 'Service worker must not force skipWaiting during install (safe prompt updates)');

  const precacheListMatch = swSource.match(/precacheAndRoute\((\[[^\]]+\])/);
  assert(precacheListMatch, 'precacheAndRoute manifest array must be present in sw.js');
  const precacheUrls = Array.from(precacheListMatch![1].matchAll(/url:"([^"]+)"/g)).map((m) => m[1]);
  assertEqual(new Set(precacheUrls).size, precacheUrls.length, 'Precache manifest must not contain duplicate entries');
  assert(precacheUrls.includes('index.html'), 'index.html must be precached');
  assert(precacheUrls.includes('manifest.webmanifest'), 'manifest.webmanifest must be precached');
  assert(precacheUrls.some((u) => u.startsWith('assets/') && u.endsWith('.js')), 'Main JS bundle must be precached');
  assert(precacheUrls.some((u) => u.startsWith('assets/') && u.endsWith('.css')), 'Main CSS bundle must be precached');
  assert(!precacheUrls.some((u) => u.startsWith('api/')), 'API routes must never appear in precache list');

  // 5. Boot real Express server serving dist/ + /api/* and test HTTP delivery + live Workbox SW execution
  const app = createPosExpressApp();
  app.use(express.static(distDir));
  app.get('*all', (_req, res) => {
    res.sendFile(distHtmlPath);
  });

  const server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = (server.address() as { port: number }).port;
  const origin = `http://127.0.0.1:${port}`;

  try {
    // HTTP manifest & SW serving checks
    const mfResp = await fetch(`${origin}/manifest.webmanifest`);
    assertEqual(mfResp.status, 200, 'GET /manifest.webmanifest must return 200');
    const mfJson = (await mfResp.json()) as { name?: string };
    assertEqual(mfJson.name, 'SmartBitz POS', 'Served manifest name must be SmartBitz POS');

    const swResp = await fetch(`${origin}/sw.js`);
    assertEqual(swResp.status, 200, 'GET /sw.js must return 200');
    const swCt = swResp.headers.get('content-type') || '';
    assert(/javascript/i.test(swCt), `GET /sw.js must serve JavaScript content-type (got ${swCt})`);

    const apiResp = await fetch(`${origin}/api/health`);
    assertEqual(apiResp.status, 200, 'GET /api/health must return 200 from Express');
    const apiJson = (await apiResp.json()) as { ok?: boolean };
    assertEqual(apiJson.ok, true, '/api/health must return JSON { ok: true }, not SPA index.html');

    // Execute real dist/sw.js + dist/workbox-*.js inside a faithful ServiceWorkerGlobalScope sandbox
    const workboxFile = fs.readdirSync(distDir).find((f) => /^workbox-.*\.js$/.test(f));
    assert(workboxFile, 'Workbox runtime bundle must exist in dist/');

    const cacheStorageMap = new Map<string, Map<string, Response>>();
    let onlineMode = true;
    let skipWaitingCalled = false;
    const listeners = new Map<string, Array<(event: unknown) => void>>();

    const makeCacheObj = (name: string) => {
      if (!cacheStorageMap.has(name)) cacheStorageMap.set(name, new Map());
      const store = cacheStorageMap.get(name)!;
      return {
        async put(req: Request | string, resp: Response) {
          const key = typeof req === 'string' ? req : req.url;
          store.set(key, resp.clone());
        },
        async match(req: Request | string) {
          const key = typeof req === 'string' ? req : req.url;
          const exact = store.get(key);
          if (exact) return exact.clone();
          // Support ignoreSearch fallback used by Workbox
          const base = key.split('?')[0];
          for (const [k, v] of store.entries()) {
            if (k.split('?')[0] === base) return v.clone();
          }
          return undefined;
        },
        async keys() {
          return Array.from(store.keys()).map((u) => new Request(u));
        },
        async delete(req: Request | string) {
          const key = typeof req === 'string' ? req : req.url;
          return store.delete(key);
        },
      };
    };

    const cachesMock = {
      async open(name: string) {
        return makeCacheObj(name);
      },
      async keys() {
        return Array.from(cacheStorageMap.keys());
      },
      async has(name: string) {
        return cacheStorageMap.has(name);
      },
      async delete(name: string) {
        return cacheStorageMap.delete(name);
      },
      async match(req: Request | string, options?: { cacheName?: string }) {
        if (options?.cacheName) {
          return makeCacheObj(options.cacheName).match(req);
        }
        for (const name of cacheStorageMap.keys()) {
          const hit = await makeCacheObj(name).match(req);
          if (hit) return hit;
        }
        return undefined;
      },
    };

    const swFetch: typeof fetch = async (input, init) => {
      const reqUrl = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!onlineMode) {
        throw new TypeError(`Failed to fetch (simulated offline): ${reqUrl}`);
      }
      if (reqUrl.includes('supabase.co') || reqUrl.includes('supabase.in')) {
        return new Response(JSON.stringify({ access_token: 'secret-jwt' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      const resolvedUrl = reqUrl.startsWith('/') ? `${origin}${reqUrl}` : reqUrl;
      return fetch(resolvedUrl, init);
    };

    const swSandbox: Record<string, unknown> = {
      URL,
      Request: class SwRequest extends Request {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(
            typeof input === 'string' && !/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(input)
              ? new URL(input, `${origin}/sw.js`).href
              : input,
            init
          );
        }
      },
      Response,
      Headers,
      FetchEvent: class FetchEvent {
        type: string;
        request: Request;
        private _respondWith?: (p: Promise<Response> | Response) => void;
        private _waitUntil?: (p: Promise<unknown>) => void;
        constructor(
          type: string,
          init: {
            request: Request;
            respondWith?: (p: Promise<Response> | Response) => void;
            waitUntil?: (p: Promise<unknown>) => void;
          }
        ) {
          this.type = type;
          this.request = init.request;
          this._respondWith = init.respondWith;
          this._waitUntil = init.waitUntil;
        }
        respondWith(p: Promise<Response> | Response) {
          this._respondWith?.(p);
        }
        waitUntil(p: Promise<unknown>) {
          this._waitUntil?.(p);
        }
      },
      fetch: swFetch,
      caches: cachesMock,
      location: new URL(`${origin}/sw.js`),
      registration: { scope: `${origin}/` },
      clients: {
        async claim() {},
        async matchAll() {
          return [];
        },
      },
      console,
      setTimeout,
      clearTimeout,
      skipWaiting: () => {
        skipWaitingCalled = true;
        return Promise.resolve();
      },
      addEventListener: (type: string, fn: (event: unknown) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      importScripts: (scriptUrl: string) => {
        const parsed = new URL(scriptUrl, origin);
        const clean = parsed.pathname.replace(/^\//, '').replace(/\.js$/, '') + '.js';
        const target = path.join(distDir, clean);
        const code = fs.readFileSync(target, 'utf8');
        vm.runInContext(code, vmContext, { filename: clean });
      },
    };
    swSandbox.self = swSandbox;

    const vmContext = vm.createContext(swSandbox);
    vm.runInContext(fs.readFileSync(swPath, 'utf8'), vmContext, { filename: 'sw.js' });

    // Wait for Workbox AMD define() callback to register install/activate/fetch listeners
    for (let i = 0; i < 20 && !(listeners.get('fetch')?.length); i++) {
      await new Promise((r) => setTimeout(r, 5));
    }
    assert((listeners.get('install')?.length ?? 0) > 0, 'Workbox SW must register install listener');
    assert((listeners.get('fetch')?.length ?? 0) > 0, 'Workbox SW must register fetch listener');

    // Trigger SW install and wait for precaching to finish
    const installPromises: Promise<unknown>[] = [];
    for (const fn of listeners.get('install') ?? []) {
      fn({ type: 'install', waitUntil: (p: Promise<unknown>) => installPromises.push(p) });
    }
    await Promise.all(installPromises);

    assertEqual(skipWaitingCalled, false, 'Install must NOT auto-call skipWaiting (safe update prompt)');
    const totalPrecachedEntries = Array.from(cacheStorageMap.values()).reduce((sum, m) => sum + m.size, 0);
    assertEqual(
      totalPrecachedEntries,
      precacheUrls.length,
      'SW install must precache every app shell asset cleanly'
    );

    const activatePromises: Promise<unknown>[] = [];
    for (const fn of listeners.get('activate') ?? []) {
      fn({ type: 'activate', waitUntil: (p: Promise<unknown>) => activatePromises.push(p) });
    }
    await Promise.all(activatePromises);

    const dispatchSwFetch = async (request: Request): Promise<Response> => {
      let handled: Promise<Response> | null = null;
      const waitPromises: Promise<unknown>[] = [];
      const FetchEventCtor = vmContext.FetchEvent as new (
        type: string,
        init: {
          request: Request;
          respondWith: (p: Promise<Response> | Response) => void;
          waitUntil: (p: Promise<unknown>) => void;
        }
      ) => unknown;
      const eventObj = new FetchEventCtor('fetch', {
        request,
        respondWith: (p: Promise<Response> | Response) => {
          handled = Promise.resolve(p);
        },
        waitUntil: (p: Promise<unknown>) => {
          waitPromises.push(Promise.resolve(p));
        },
      });
      for (const fn of listeners.get('fetch') ?? []) {
        fn(eventObj);
      }
      if (handled) {
        const result = await handled;
        await Promise.allSettled(waitPromises);
        return result;
      }
      return swFetch(request);
    };

    // Online: hit /api/health, POST /api/staff/verify-pin, and Supabase auth; verify ZERO cache storage!
    const liveHealth = await dispatchSwFetch(new Request(`${origin}/api/health`));
    assertEqual(liveHealth.status, 200, 'Online /api/health via SW must succeed');

    const liveMutation = await dispatchSwFetch(
      new Request(`${origin}/api/staff/verify-pin`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: '1234' }),
      })
    );
    assert(liveMutation.status >= 400 && liveMutation.status < 500, 'Live /api/staff/verify-pin reaches backend');

    const liveSupabase = await dispatchSwFetch(
      new Request('https://demo.supabase.co/auth/v1/token?grant_type=password', {
        method: 'POST',
      })
    );
    assertEqual(liveSupabase.status, 200, 'Live Supabase auth request passes through SW');

    for (const [cacheName, entries] of cacheStorageMap.entries()) {
      for (const cachedUrl of entries.keys()) {
        assert(!cachedUrl.includes('/api/'), `Cache "${cacheName}" must NEVER store /api/* URL (${cachedUrl})`);
        assert(!cachedUrl.includes('supabase.'), `Cache "${cacheName}" must NEVER store Supabase URL (${cachedUrl})`);
      }
    }

    // Switch OFFLINE and verify app shell + assets work while API/auth fail safely
    onlineMode = false;

    const offlineNav = await dispatchSwFetch(
      new Request(`${origin}/`, {
        headers: { Accept: 'text/html' },
      })
    );
    assertEqual(offlineNav.status, 200, 'Offline root "/" must load from Workbox precache');
    // Simulate NavigationRoute by setting mode='navigate' via Object.defineProperty
    const navReq = new Request(`${origin}/pos`);
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    const offlineSpaNav = await dispatchSwFetch(navReq);
    assertEqual(offlineSpaNav.status, 200, 'Offline SPA navigation must serve cached index.html');
    const offlineHtml = await offlineSpaNav.text();
    assert(offlineHtml.includes('<div id="root"></div>'), 'Offline navigation must return SmartBitz POS shell HTML');

    const jsBundleRel = precacheUrls.find((u) => u.startsWith('assets/index-') && u.endsWith('.js'))!;
    const offlineJs = await dispatchSwFetch(new Request(`${origin}/${jsBundleRel}`));
    assertEqual(offlineJs.status, 200, 'Offline precached JS bundle must load from Workbox cache');

    const offlineManifest = await dispatchSwFetch(new Request(`${origin}/manifest.webmanifest`));
    assertEqual(offlineManifest.status, 200, 'Offline manifest.webmanifest must load from Workbox cache');

    const offlineIcon = await dispatchSwFetch(new Request(`${origin}/pwa-192x192.png`));
    assertEqual(offlineIcon.status, 200, 'Offline icon must load from Workbox cache');

    // Verify /api/* navigation is NOT rewritten to cached index.html while offline
    const apiNavReq = new Request(`${origin}/api/integrations/shopify/oauth/callback`);
    Object.defineProperty(apiNavReq, 'mode', { value: 'navigate' });
    let apiNavFailed = false;
    try {
      await dispatchSwFetch(apiNavReq);
    } catch {
      apiNavFailed = true;
    }
    assert(apiNavFailed, 'Offline navigation to /api/* must NOT serve cached index.html');

    // Verify /api/* and Supabase requests fail offline (never served stale cache)
    let apiFetchFailed = false;
    try {
      await dispatchSwFetch(new Request(`${origin}/api/health`));
    } catch {
      apiFetchFailed = true;
    }
    assert(apiFetchFailed, 'Offline GET /api/health must not return cached API response');

    let supaFetchFailed = false;
    try {
      await dispatchSwFetch(new Request('https://demo.supabase.co/rest/v1/orders'));
    } catch {
      supaFetchFailed = true;
    }
    assert(supaFetchFailed, 'Offline Supabase request must not return cached business data');

    // Trigger explicit safe update message -> skipWaiting runs only on user-initiated message
    for (const fn of listeners.get('message') ?? []) {
      fn({ data: { type: 'SKIP_WAITING' } });
    }
    assertEqual(skipWaitingCalled, true, 'Explicit SKIP_WAITING message should activate waiting SW');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // 6. Verify source wiring for registration, install UI, safe update prompt, and RTL/offline safety
  const usePwaSrc = fs.readFileSync(path.join(rootDir, 'src/lib/usePwa.ts'), 'utf8');
  const installBtnSrc = fs.readFileSync(path.join(rootDir, 'src/components/PWAInstallButton.tsx'), 'utf8');
  const updatePromptSrc = fs.readFileSync(path.join(rootDir, 'src/components/PWAUpdatePrompt.tsx'), 'utf8');
  const topBarSrc = fs.readFileSync(path.join(rootDir, 'src/components/TopBar.tsx'), 'utf8');
  const authViewSrc = fs.readFileSync(path.join(rootDir, 'src/components/AuthView.tsx'), 'utf8');
  const appSrc = fs.readFileSync(path.join(rootDir, 'src/App.tsx'), 'utf8');

  assert(usePwaSrc.includes("registerSW") && usePwaSrc.includes("virtual:pwa-register"), 'usePwa.ts must register SW via virtual:pwa-register');
  assert(usePwaSrc.includes('beforeinstallprompt'), 'usePwa.ts must handle beforeinstallprompt');
  assert(installBtnSrc.includes('PWAInstallButton') && installBtnSrc.includes('Add to Home Screen'), 'PWAInstallButton must support Chromium install and iOS guide');
  assert(updatePromptSrc.includes('isSyncingOffline') && updatePromptSrc.includes('pendingSyncCount'), 'PWAUpdatePrompt must guard reload against active sync and warn on pending offline sales');
  assert(topBarSrc.includes('PWAInstallButton') && authViewSrc.includes('PWAInstallButton'), 'PWAInstallButton must be mounted in TopBar and AuthView');
  assert(appSrc.includes('PWAUpdatePrompt'), 'PWAUpdatePrompt must be mounted in App.tsx');

  console.log('All Phase 1 PWA Foundation verification tests passed!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
