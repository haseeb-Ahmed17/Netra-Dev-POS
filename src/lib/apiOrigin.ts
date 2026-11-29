/**
 * Runtime API and public origin resolution for Web/PWA and Windows Desktop (Electron).
 *
 * In standard Web/PWA deployments (Express or Vercel), API requests use same-origin
 * relative `/api/*` paths. In packaged Electron desktop mode, the UI is served from a
 * local 127.0.0.1 loopback server while `/api/*` requests route to the configured
 * production HTTPS API origin when online.
 */

function sanitizeOrigin(raw: string | undefined | null): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === 'MY_APP_URL') return '';
  try {
    const parsed = new URL(trimmed);
    const isHttps = parsed.protocol === 'https:';
    const isLoopbackHttp =
      parsed.protocol === 'http:' &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
    if (!isHttps && !isLoopbackHttp) return '';
    return parsed.origin;
  } catch {
    return '';
  }
}

export function isElectronRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.smartbitzDesktop?.isElectron);
}

export function isLoopbackDesktopOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    isElectronRuntime() &&
    window.location.hostname === '127.0.0.1'
  );
}

export function getConfiguredApiOrigin(): string {
  const desktopOrigin =
    typeof window !== 'undefined'
      ? sanitizeOrigin(window.smartbitzDesktop?.apiOrigin)
      : '';
  if (desktopOrigin) {
    return desktopOrigin;
  }

  const envOrigin = sanitizeOrigin(
    typeof import.meta !== 'undefined'
      ? (import.meta.env?.VITE_API_ORIGIN as string | undefined)
      : undefined
  );
  return envOrigin;
}

export function resolveApiUrl(apiPath: string): string {
  if (/^https?:\/\//i.test(apiPath)) {
    return apiPath;
  }
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const configuredOrigin = getConfiguredApiOrigin();

  if (configuredOrigin) {
    // In Electron dev (localhost:3000) without an explicit override, relative paths hit local Express.
    // In packaged Electron (127.0.0.1:<port>) or when VITE_API_ORIGIN is explicitly configured, use configuredOrigin.
    return `${configuredOrigin}${normalizedPath}`;
  }

  return normalizedPath;
}

export function resolvePublicAppOrigin(): string {
  const configuredOrigin = getConfiguredApiOrigin();
  if (isLoopbackDesktopOrigin() && configuredOrigin) {
    return configuredOrigin;
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return configuredOrigin;
}
