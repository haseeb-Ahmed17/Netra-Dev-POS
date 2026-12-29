import type { ShopkeeperUser, SubscriptionRecord } from '../types';

export const DEMO_USER_ID = 'demo-shopkeeper-1';
export const DEMO_USER_EMAIL = 'demo@khaasretail.pk';
export const DEMO_SHOP_NAME = 'Khaas Retail (Demo)';

export const DEMO_STORAGE_PREFIX = 'smartbitz_demo_';
export const DEMO_SESSION_KEY = `${DEMO_STORAGE_PREFIX}session_v1`;
export const DEMO_WORKSPACE_KEY = `${DEMO_STORAGE_PREFIX}workspace_v1`;
export const DEMO_EXTENDED_KEY = `${DEMO_STORAGE_PREFIX}extended_v1`;
export const DEMO_PRODUCTS_CACHE_KEY = `${DEMO_STORAGE_PREFIX}offline_products_v1`;
export const DEMO_OFFLINE_QUEUE_KEY = `${DEMO_STORAGE_PREFIX}offline_queue_v1`;
export const DEMO_SUBSCRIPTIONS_KEY = `${DEMO_STORAGE_PREFIX}subscriptions_v1`;
export const DEMO_STAFF_SESSION_KEY = `${DEMO_STORAGE_PREFIX}staff_session_v1`;
export const DEMO_APP_PIN_STATE_KEY = `${DEMO_STORAGE_PREFIX}app_pin_state_v1`;
export const DEMO_APP_PIN_UNLOCKED_KEY = `${DEMO_STORAGE_PREFIX}app_pin_unlocked_v1`;

let demoModeActive = false;

export function isDemoUserId(userId?: string | null): boolean {
  return typeof userId === 'string' && userId === DEMO_USER_ID;
}

export function isDemoModeActive(): boolean {
  return demoModeActive;
}

export function setDemoModeActive(active: boolean): void {
  demoModeActive = Boolean(active);
}

export function isDemoContext(userId?: string | null): boolean {
  return demoModeActive || isDemoUserId(userId);
}

export function isDemoStorageKey(key?: string | null): boolean {
  return typeof key === 'string' && key.startsWith(DEMO_STORAGE_PREFIX);
}

export function isCloudAllowed(
  configured: boolean,
  hasClient: boolean,
  userId?: string | null
): boolean {
  if (isDemoContext(userId)) return false;
  return Boolean(configured && hasClient);
}

export function buildDemoUser(shopName: string = DEMO_SHOP_NAME): ShopkeeperUser {
  return {
    id: DEMO_USER_ID,
    email: DEMO_USER_EMAIL,
    shopName,
  };
}

export function buildDemoSubscription(): SubscriptionRecord {
  const nowIso = new Date().toISOString();
  const farFuture = new Date();
  farFuture.setFullYear(farFuture.getFullYear() + 10);
  return {
    userId: DEMO_USER_ID,
    email: DEMO_USER_EMAIL,
    shopName: DEMO_SHOP_NAME,
    planName: 'Demo Sandbox',
    expiresAt: farFuture.toISOString(),
    isBlocked: false,
    status: 'active',
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

export function hasPersistedDemoSession(): boolean {
  try {
    const raw = globalThis.localStorage?.getItem(DEMO_SESSION_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { active?: boolean; userId?: string };
    return Boolean(parsed?.active && parsed.userId === DEMO_USER_ID);
  } catch {
    return false;
  }
}

export function persistDemoSession(user: ShopkeeperUser = buildDemoUser()): void {
  try {
    globalThis.localStorage?.setItem(
      DEMO_SESSION_KEY,
      JSON.stringify({
        active: true,
        userId: DEMO_USER_ID,
        shopName: user.shopName || DEMO_SHOP_NAME,
        enteredAt: new Date().toISOString(),
      })
    );
  } catch {
    // Ignore storage quota errors in restricted browsers.
  }
}

export function readPersistedDemoUser(): ShopkeeperUser | null {
  try {
    const raw = globalThis.localStorage?.getItem(DEMO_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as {
      active?: boolean;
      userId?: string;
      shopName?: string;
    };
    if (!parsed?.active || parsed.userId !== DEMO_USER_ID) return null;
    return buildDemoUser(parsed.shopName || DEMO_SHOP_NAME);
  } catch {
    return null;
  }
}

export function clearPersistedDemoSession(): void {
  try {
    globalThis.localStorage?.removeItem(DEMO_SESSION_KEY);
  } catch {
    // Ignore storage restrictions.
  }
}
