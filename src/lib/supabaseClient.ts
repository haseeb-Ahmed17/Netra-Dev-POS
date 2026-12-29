import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env?.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined;

const hasValidUrl =
  typeof supabaseUrl === 'string' &&
  supabaseUrl.startsWith('https://') &&
  !supabaseUrl.includes('YOUR_PROJECT_REF');

const hasValidKey =
  typeof supabaseAnonKey === 'string' &&
  supabaseAnonKey.length > 20 &&
  !supabaseAnonKey.includes('YOUR_SUPABASE_ANON_KEY');

export const isSupabaseConfigured = Boolean(hasValidUrl && hasValidKey);

let activeStaffSessionToken: string | null = null;

export function setStaffSessionHeaderToken(token: string | null): void {
  activeStaffSessionToken = token && token.trim() ? token.trim() : null;
}

export function getStaffSessionHeaderToken(): string | null {
  return activeStaffSessionToken;
}

function isSupabaseAuthUrl(input: RequestInfo | URL): boolean {
  const rawUrl =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
  try {
    const base =
      typeof window !== 'undefined' ? window.location.origin : 'https://localhost';
    const parsed = new URL(rawUrl, base);
    return /\/auth\/v1(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return /\/auth\/v1(?:\/|\?|$)/i.test(rawUrl);
  }
}

export const staffSessionAwareFetch: typeof fetch = (input, init) => {
  if (!activeStaffSessionToken || isSupabaseAuthUrl(input)) {
    return fetch(input, init);
  }
  const headers = new Headers(init?.headers);
  if (!headers.has('x-staff-session')) {
    headers.set('x-staff-session', activeStaffSessionToken);
  }
  return fetch(input, { ...init, headers });
};

export const supabase: SupabaseClient | null = isSupabaseConfigured
  ? createClient(supabaseUrl!, supabaseAnonKey!, {
      global: {
        fetch: staffSessionAwareFetch,
      },
    })
  : null;

export async function getAuthenticatedRequestHeaders(
  forceRefresh = false
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (activeStaffSessionToken) {
    headers['x-staff-session'] = activeStaffSessionToken;
  }
  if (supabase) {
    const canAttemptRefresh =
      typeof navigator === 'undefined' || navigator.onLine !== false;
    try {
      if (forceRefresh && canAttemptRefresh) {
        const { data: refreshed } = await supabase.auth.refreshSession();
        if (refreshed.session?.access_token) {
          headers.Authorization = `Bearer ${refreshed.session.access_token}`;
          return headers;
        }
      }
      const { data } = await supabase.auth.getSession();
      const session = data.session;
      if (session?.access_token) {
        const expiresAtMs = (session.expires_at ?? 0) * 1000;
        if (
          canAttemptRefresh &&
          expiresAtMs > 0 &&
          expiresAtMs <= Date.now() + 60_000
        ) {
          const { data: refreshed } = await supabase.auth.refreshSession();
          headers.Authorization = `Bearer ${
            refreshed.session?.access_token ?? session.access_token
          }`;
        } else {
          headers.Authorization = `Bearer ${session.access_token}`;
        }
      }
    } catch {
      // ignore session lookup failure when offline
    }
  }
  return headers;
}

