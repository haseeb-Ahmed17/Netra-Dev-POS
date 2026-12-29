import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, WifiOff, X } from 'lucide-react';
import { AuditBackupView } from './components/AuditBackupView';
import { AppPinLockModal } from './components/AppPinLockModal';
import { AuthView } from './components/AuthView';
import { BranchesView } from './components/BranchesView';
import { CashDrawerView } from './components/CashDrawerView';
import { CloudSyncBanner } from './components/CloudSyncBanner';
import { CustomerDisplayView } from './components/CustomerDisplayView';
import { CustomersView } from './components/CustomersView';
import { ExecutiveDashboardView } from './components/ExecutiveDashboardView';
import { ExpensesView } from './components/ExpensesView';
import { InventoryReportView } from './components/InventoryReportView';
import { InventoryView } from './components/InventoryView';
import {
  PosBillingView,
  type InlineUdhaarCustomerPayload,
  type PosCheckoutPayload,
} from './components/PosBillingView';
import {
  PurchasesView,
  type DraftPurchaseLine,
} from './components/PurchasesView';
import { ReceiptModal } from './components/ReceiptModal';
import { SaasAdminView } from './components/SaasAdminView';
import { SidebarNav } from './components/SidebarNav';

const AiAssistantView = lazy(() =>
  import('./components/AiAssistantView').then((m) => ({ default: m.AiAssistantView }))
);
const OrderManagementView = lazy(() =>
  import('./components/OrderManagementView').then((m) => ({ default: m.OrderManagementView }))
);
const PublicStorefrontView = lazy(() =>
  import('./components/PublicStorefrontView').then((m) => ({ default: m.PublicStorefrontView }))
);
import { StaffPinModal } from './components/StaffPinModal';
import { StaffView } from './components/StaffView';
import { StoreSettingsView } from './components/StoreSettingsView';
import { SubscriptionLockModal } from './components/SubscriptionLockModal';
import { TopBar } from './components/TopBar';
import { PWAUpdatePrompt } from './components/PWAUpdatePrompt';
import {
  TransactionsView,
  type ReturnRequestPayload,
} from './components/TransactionsView';
import { UdhaarView } from './components/UdhaarView';
import { VendorsView } from './components/VendorsView';
import { createDefaultStoreSettings } from './data/initialData';
import { TRANSLATIONS } from './i18n';
import { resolveApiUrl } from './lib/apiOrigin';
import type { ImportedProductDraft } from './lib/csvUtils';
import {
  broadcastCustomerDisplay,
  triggerCashDrawerKick,
} from './lib/hardwareBridge';
import {
  buildWorkspaceBackupJson,
  createDefaultExtendedModules,
  loadExtendedModulesAsync,
  loadExtendedModulesSync,
  parseWorkspaceBackupJson,
  resetDemoExtendedModules,
  saveExtendedModules,
  saveExtendedModulesAsync,
  type ExtendedWorkspaceModules,
} from './lib/posExtendedStore';
import {
  DEMO_STAFF_SESSION_KEY,
  DEMO_STORAGE_PREFIX,
  hasPersistedDemoSession,
  isDemoUserId,
  readPersistedDemoUser,
  setDemoModeActive,
} from './lib/demoMode';
import {
  adminUpdateSubscription,
  adminUpdateSubscriptionMeta,
  authorizeServerAction,
  bulkUpsertProductsRecord,
  checkIsSuperAdmin,
  clearOfflineAuthContext,
  createOmnichannelOrderApi,
  deleteCustomerRecord,
  deleteEmployeeRecord,
  deleteExpenseRecord,
  deleteProductRecord,
  ensureOwnerStaffRlsSession,
  ensureUserSubscription,
  enterDemoSession,
  exitDemoSession,
  fetchAllSubscriptions,
  fetchLatestCustomersForPos,
  fetchOmnichannelOrdersApi,
  fetchWorkspaceData,
  getActiveShopkeeper,
  getOfflineQueue,
  getOfflineQueueAsync,
  insertInventoryAdjustmentRecord,
  insertOrderRecord,
  insertPurchaseRecord,
  insertUdhaarCustomerRecord,
  insertUdhaarEntryRecord,
  requestPasswordReset,
  resetUserDemoWorkspace,
  restoreWorkspaceSnapshotLocally,
  revokeStaffSessionOnServer,
  saveEmployeeRecord,
  saveOfflineAuthContext,
  saveStorefrontSettingsApi,
  setupInitialAdminRecord,
  signInShopkeeper,
  signOutShopkeeper,
  signUpShopkeeper,
  syncOfflineQueue,
  transitionOmnichannelOrderStatusApi,
  updateOmnichannelPaymentApi,
  updateOrderReturnRecord,
  updatePurchaseRecordCompat,
  updateUdhaarCustomerRecord,
  upsertCustomerRecord,
  upsertExpenseRecord,
  upsertProductRecord,
  upsertStoreSettingsRecord,
  upsertVendorRecord,
  verifyStaffPinRecord,
  type AdminSubscriptionAction,
} from './lib/posRepository';
import {
  buildManualWhatsAppFallbackUrl,
  buildOmnichannelNotificationMessage,
  calculateOmnichannelOrderTotals,
  generateOmnichannelOrderNumber,
  normalizeOmnichannelPaymentDefaults,
  slugifyStoreName,
  transitionOmnichannelOrderStatus,
} from './lib/omnichannelOrders';
import { hasConfiguredAdmin } from './lib/pinSecurity';
import {
  clearAppPinUnlockedForSession,
  fetchAccountSecuritySettings,
  isAppPinUnlockedForSession,
  loadAppPinState,
  markAppPinUnlockedForSession,
  readAppPinStateSync,
} from './lib/securityClient';
import { generateUuid } from './lib/idUtils';
import { canAccessTab, hasRolePermission, type RoleAction } from './lib/rbac';
import {
  isSupabaseConfigured,
  setStaffSessionHeaderToken,
  supabase,
} from './lib/supabaseClient';
import {
  addProductToDualCart,
  applyProductStockDelta,
  buildOrderLineItemsFromCart,
  computeReturnAllocationForOrder,
  removeDualCartItem,
  setDualCartItemDiscount,
  setDualCartQuantity,
  switchDualCartItemMode,
  toggleDualCartItemReturn,
  updateDualCartQuantity,
} from './lib/dualUnitCart';
import { evaluateCashReceived } from './lib/cashPayment';
import {
  formatLineItemDisplayQuantity,
  formatQuantityWithUnit,
  isValidSellingType,
  normalizeSellingUnit,
  resolveSellingType,
  roundCurrency,
  roundQuantity,
} from './lib/unitUtils';
import {
  dispatchWhatsAppMessage,
  formatWhatsAppReceiptMessage,
  formatWhatsAppReminderMessage,
  formatWhatsAppStatementMessage,
} from './lib/whatsappService';
import type {
  AccountSecuritySettingsSummary,
  AdjustmentType,
  AuditCategory,
  AuditLogEntry,
  Branch,
  CartItem,
  CashDrawerMovement,
  CashShift,
  Customer,
  Employee,
  EmployeeActivityLog,
  EmployeeRole,
  ExpenseRecord,
  HeldBill,
  InventoryAdjustment,
  Language,
  NavTab,
  OrderLineItem,
  OrderRecord,
  PaymentMethod,
  Product,
  PurchaseItem,
  PurchaseOrderStatus,
  PurchaseRecord,
  PurchaseReturnRecord,
  ReminderSchedule,
  SaasAuditLogEntry,
  SellingMode,
  SellingUnit,
  ShopSubscriptionStatus,
  ShopkeeperUser,
  StaffSessionInfo,
  StockTransfer,
  StoreSettings,
  SubscriptionPaymentEntry,
  SubscriptionRecord,
  SupplierPayment,
  UdhaarCustomer,
  UdhaarEntry,
  UdhaarEntryType,
  Vendor,
} from './types';

const LANG_STORAGE_KEY = 'khaas_pos_lang_v1';

function activeStaffStorageKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return `${DEMO_STORAGE_PREFIX}active_staff_v1`;
  }
  return `khaas_pos_active_staff_${userId}_v1`;
}

function staffSessionStorageKey(userId: string): string {
  if (isDemoUserId(userId)) {
    return DEMO_STAFF_SESSION_KEY;
  }
  return `khaas_pos_staff_session_${userId}_v1`;
}

function loadStoredStaffSession(userId: string): StaffSessionInfo | null {
  try {
    const raw = sessionStorage.getItem(staffSessionStorageKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StaffSessionInfo;
    if (!parsed?.token || !parsed?.employeeId || !parsed?.expiresAt) return null;
    if (new Date(parsed.expiresAt).getTime() <= Date.now()) return null;
    return parsed;
  } catch {
    return null;
  }
}

function saveStoredStaffSession(
  userId: string,
  session: StaffSessionInfo | null
): void {
  try {
    if (session) {
      sessionStorage.setItem(staffSessionStorageKey(userId), JSON.stringify(session));
      setStaffSessionHeaderToken(session.token);
    } else {
      sessionStorage.removeItem(staffSessionStorageKey(userId));
      setStaffSessionHeaderToken(null);
    }
  } catch {
    setStaffSessionHeaderToken(session?.token ?? null);
  }
}

function loadStoredLang(): Language {
  try {
    const raw = localStorage.getItem(LANG_STORAGE_KEY);
    if (raw === 'ur' || raw === 'en') return raw;
  } catch {
    // ignore
  }
  return 'en';
}

export default function App() {
  const [lang, setLang] = useState<Language>(loadStoredLang);
  const [user, setUser] = useState<ShopkeeperUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [loadingData, setLoadingData] = useState(false);
  const [workspaceLoadedUserId, setWorkspaceLoadedUserId] = useState<string | null>(null);
  const [cloudSyncError, setCloudSyncError] = useState<string | null>(null);
  const [retryingSync, setRetryingSync] = useState(false);

  const [activeTab, setActiveTab] = useState<NavTab>('pos');
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [udhaarCustomers, setUdhaarCustomers] = useState<UdhaarCustomer[]>([]);
  const [udhaarEntries, setUdhaarEntries] = useState<UdhaarEntry[]>([]);
  const [vendors, setVendors] = useState<Vendor[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRecord[]>([]);
  const [inventoryAdjustments, setInventoryAdjustments] = useState<InventoryAdjustment[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [expenses, setExpenses] = useState<ExpenseRecord[]>([]);
  const [storeSettings, setStoreSettings] = useState<StoreSettings>(() =>
    createDefaultStoreSettings()
  );

  const isDemoModeRef = useRef(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [authSessionRefreshTick, setAuthSessionRefreshTick] = useState(0);
  const [subscription, setSubscription] = useState<SubscriptionRecord | null>(null);
  const [checkingSubscription, setCheckingSubscription] = useState(false);
  const [allSubscriptions, setAllSubscriptions] = useState<SubscriptionRecord[]>([]);
  const [saasAuditLogs, setSaasAuditLogs] = useState<SaasAuditLogEntry[]>([]);
  const [loadingAllSubs, setLoadingAllSubs] = useState(false);
  const [updatingSubUserId, setUpdatingSubUserId] = useState<string | null>(null);

  const [staffSession, setStaffSession] = useState<StaffSessionInfo | null>(null);
  const [activeEmployeeId, setActiveEmployeeId] = useState<string | null>(null);
  const [pendingSwitchEmployeeId, setPendingSwitchEmployeeId] = useState<string | null>(
    null
  );
  const [showStaffModal, setShowStaffModal] = useState(false);
  const [isScreenLocked, setIsScreenLocked] = useState(false);
  const [appPinState, setAppPinState] = useState<{
    checkedUserId: string | null;
    enabled: boolean;
    version: number;
    unlocked: boolean;
  }>({
    checkedUserId: null,
    enabled: false,
    version: 1,
    unlocked: true,
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [cart, setCart] = useState<CartItem[]>([]);
  const [activeReceiptOrder, setActiveReceiptOrder] = useState<OrderRecord | null>(null);
  const [activeReceiptIsReprint, setActiveReceiptIsReprint] = useState<boolean>(false);
  const [latestNewOrderId, setLatestNewOrderId] = useState<string | null>(null);

  const [extendedModules, setExtendedModules] = useState<ExtendedWorkspaceModules>(() =>
    createDefaultExtendedModules()
  );
  const [showCustomerDisplayPreview, setShowCustomerDisplayPreview] = useState(false);

  const [browserOnline, setBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );
  const [networkReachable, setNetworkReachable] = useState<boolean>(true);
  const [pendingSyncCount, setPendingSyncCount] = useState<number>(0);
  const [isSyncingOffline, setIsSyncingOffline] = useState<boolean>(false);
  const [syncToastMessage, setSyncToastMessage] = useState<string | null>(null);
  const [offlineSaleNotice, setOfflineSaleNotice] = useState<boolean>(false);
  const [rbacNotice, setRbacNotice] = useState<string | null>(null);
  const syncInFlightRef = useRef<boolean>(false);

  const isStandaloneCustomerDisplay =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('display') === 'customer';

  const publicStorefrontSlug = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams(window.location.search);
    const qSlug = (params.get('store') || params.get('shop') || '').trim();
    if (qSlug) return qSlug;
    const pathMatch = /^\/store\/([^/]+)/i.exec(window.location.pathname || '');
    return pathMatch ? decodeURIComponent(pathMatch[1]).trim() : '';
  }, []);

  const [whatsappServerConfigured, setWhatsappServerConfigured] = useState(false);

  const t = TRANSLATIONS[lang];
  const staffPinLockEnabled = Boolean(storeSettings.staffPinLockEnabled);
  const isWorkspaceBootstrapReady = Boolean(
    user && workspaceLoadedUserId === user.id && !loadingData
  );
  const adminConfigured = hasConfiguredAdmin(employees, {
    allowDemoFixturePins: user?.id === 'demo-shopkeeper-1',
  });
  const needsInitialAdminSetup = staffPinLockEnabled && !adminConfigured;
  const isEffectiveOnline = browserOnline && networkReachable;
  const isSubscriptionLocked = Boolean(
    user &&
      !isSuperAdmin &&
      subscription &&
      (subscription.isBlocked ||
        subscription.status === 'suspended' ||
        subscription.status === 'blocked' ||
        new Date(subscription.expiresAt).getTime() <= Date.now())
  );
  const isAppPinLocked = Boolean(
    user &&
      appPinState.checkedUserId === user.id &&
      appPinState.enabled &&
      !appPinState.unlocked
  );

  useEffect(() => {
    if (!user || typeof console === 'undefined' || typeof console.info !== 'function') {
      return;
    }
    console.info('[SmartBitz Auth/Bootstrap]', {
      userId: user.id,
      shopName: user.shopName,
      loadingData,
      workspaceLoadedUserIdMatchesUser: workspaceLoadedUserId === user.id,
      isWorkspaceBootstrapReady,
      staffPinLockEnabled,
      hasConfiguredAdmin: adminConfigured,
      needsInitialAdminSetup,
      isScreenLocked,
      showStaffModal,
      isSuperAdmin,
      isSubscriptionLocked,
      employeesSummary: employees.map((e) => ({
        id: e.id,
        name: e.name,
        role: e.role,
        isActive: e.isActive,
        hasPin: Boolean(e.hasPin),
        pinState: e.pinState ?? (e.isDemoFixturePin ? 'demo_fixture' : 'unknown'),
      })),
    });
  }, [
    user,
    loadingData,
    workspaceLoadedUserId,
    isWorkspaceBootstrapReady,
    staffPinLockEnabled,
    adminConfigured,
    needsInitialAdminSetup,
    isScreenLocked,
    showStaffModal,
    isSubscriptionLocked,
    employees,
  ]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ur' ? 'rtl' : 'ltr';
    try {
      localStorage.setItem(LANG_STORAGE_KEY, lang);
    } catch {
      // ignore storage errors
    }
  }, [lang]);

  // Restore active shopkeeper session & subscribe to Supabase auth changes if configured
  useEffect(() => {
    let mounted = true;

    async function initAuth() {
      try {
        if (hasPersistedDemoSession()) {
          const demoUser = readPersistedDemoUser();
          if (demoUser) {
            isDemoModeRef.current = true;
            setDemoModeActive(true);
            if (mounted) {
              setUser(demoUser);
            }
            return;
          }
        }
        isDemoModeRef.current = false;
        setDemoModeActive(false);
        const activeUser = await getActiveShopkeeper();
        if (mounted && !isDemoModeRef.current) {
          setUser(activeUser);
        }
      } finally {
        if (mounted) {
          setAuthReady(true);
        }
      }
    }

    initAuth();

    if (isSupabaseConfigured && supabase) {
      const {
        data: { subscription },
      } = supabase.auth.onAuthStateChange((event, session) => {
        if (!mounted) return;
        // Protect an active Demo Mode session from background Supabase auth events
        // so real auth state is never disturbed and demo mode is never overwritten unintentionally.
        if (isDemoModeRef.current) {
          if (event !== 'SIGNED_IN' || !session?.user) {
            return;
          }
          isDemoModeRef.current = false;
          exitDemoSession();
        }
        if (session?.user) {
          const nextId = session.user.id;
          const nextEmail = session.user.email ?? '';
          const nextShop =
            (session.user.user_metadata?.shop_name as string) || 'Khaas Retail';
          const nextUser: ShopkeeperUser = {
            id: nextId,
            email: nextEmail,
            shopName: nextShop,
          };
          setUser((prev) =>
            prev &&
            prev.id === nextId &&
            prev.email === nextEmail &&
            prev.shopName === nextShop
              ? prev
              : nextUser
          );
          void saveOfflineAuthContext(nextUser, session);
          if (
            event === 'TOKEN_REFRESHED' ||
            event === 'USER_UPDATED' ||
            event === 'SIGNED_IN'
          ) {
            setAuthSessionRefreshTick((prev) => prev + 1);
          }
        } else if (event === 'SIGNED_OUT') {
          void clearOfflineAuthContext();
          setUser(null);
        }
      });
      return () => {
        mounted = false;
        subscription.unsubscribe();
      };
    }

    return () => {
      mounted = false;
    };
  }, []);

  const applyWorkspaceData = useCallback(
    (
      userId: string,
      ws: Awaited<ReturnType<typeof fetchWorkspaceData>>
    ) => {
      setProducts(ws.products);
      setOrders(ws.orders);
      setUdhaarCustomers(ws.udhaarCustomers);
      setUdhaarEntries(ws.udhaarEntries);
      setVendors(ws.vendors);
      setPurchases(ws.purchases);
      setInventoryAdjustments(ws.inventoryAdjustments);
      setCustomers(ws.customers);
      setEmployees(ws.employees);
      setExpenses(ws.expenses);
      setStoreSettings(ws.storeSettings);
      setCloudSyncError(ws.cloudSyncError ?? null);
      setNetworkReachable(!ws.isOffline);
      setPendingSyncCount(getOfflineQueue(userId).length);

      const activeList = ws.employees.filter((e) => e.isActive);
      const lockEnabled = Boolean(ws.storeSettings?.staffPinLockEnabled);

      if (!lockEnabled) {
        setPendingSwitchEmployeeId(null);
        setShowStaffModal(false);
        setIsScreenLocked(false);

        const candidateSession =
          ws.refreshedStaffSession ?? loadStoredStaffSession(userId);
        const sessionEmployee = candidateSession
          ? activeList.find(
              (e) => e.id === candidateSession.employeeId && e.hasPin !== false
            )
          : undefined;

        if (candidateSession && sessionEmployee) {
          const syncedSession: StaffSessionInfo = {
            ...candidateSession,
            role: sessionEmployee.role,
          };
          saveStoredStaffSession(userId, syncedSession);
          setStaffSession(syncedSession);
          setActiveEmployeeId(sessionEmployee.id);
          return;
        }

        saveStoredStaffSession(userId, null);
        setStaffSession(null);
        setActiveEmployeeId(null);
        if (!ws.isOffline && !isDemoUserId(userId) && activeList.length > 0) {
          void ensureOwnerStaffRlsSession();
        }
        return;
      }

      const adminConfigured = hasConfiguredAdmin(ws.employees, {
        allowDemoFixturePins: userId === 'demo-shopkeeper-1',
      });

      if (!adminConfigured) {
        saveStoredStaffSession(userId, null);
        setStaffSession(null);
        setActiveEmployeeId(null);
        setPendingSwitchEmployeeId(null);
        setIsScreenLocked(true);
        return;
      }

      const candidateSession =
        ws.refreshedStaffSession ?? loadStoredStaffSession(userId);
      const sessionEmployee = candidateSession
        ? activeList.find(
            (e) => e.id === candidateSession.employeeId && e.hasPin !== false
          )
        : undefined;

      if (candidateSession && sessionEmployee) {
        const syncedSession: StaffSessionInfo = {
          ...candidateSession,
          role: sessionEmployee.role,
        };
        saveStoredStaffSession(userId, syncedSession);
        setStaffSession(syncedSession);
        setActiveEmployeeId(sessionEmployee.id);
        setIsScreenLocked(false);
        return;
      }

      saveStoredStaffSession(userId, null);
      setStaffSession(null);
      setActiveEmployeeId(null);
      setIsScreenLocked(true);
    },
    []
  );

  const loadWorkspace = useCallback(
    async (userId: string, shopName?: string) => {
      const ws = await fetchWorkspaceData(userId, shopName);
      applyWorkspaceData(userId, ws);
    },
    [applyWorkspaceData]
  );

  const updateExtended = useCallback(
    (updater: (prev: ExtendedWorkspaceModules) => ExtendedWorkspaceModules) => {
      setExtendedModules((prev) => {
        const next = updater(prev);
        if (user) {
          saveExtendedModules(user.id, next);
        }
        return next;
      });
    },
    [user]
  );

  const runOfflineSync = useCallback(
    async (targetUserId: string, targetShopName?: string) => {
      if (isDemoUserId(targetUserId) || isDemoModeRef.current) {
        setPendingSyncCount(0);
        return;
      }
      if (syncInFlightRef.current) return;
      const queuedForUser = await getOfflineQueueAsync(targetUserId);
      if (queuedForUser.length === 0) {
        setPendingSyncCount(0);
        return;
      }

      syncInFlightRef.current = true;
      setIsSyncingOffline(true);
      try {
        const res = await syncOfflineQueue(targetUserId);
        setPendingSyncCount(res.remainingCount);
        setNetworkReachable(!res.offlineStill);

        if (res.events && res.events.length > 0) {
          setExtendedModules((prev) => {
            const next: ExtendedWorkspaceModules = {
              ...prev,
              syncHistory: [...res.events, ...prev.syncHistory].slice(0, 150),
            };
            void saveExtendedModulesAsync(targetUserId, next);
            return next;
          });
        }

        if (res.syncError) {
          setCloudSyncError(res.syncError);
        }

        if (res.syncedCount > 0) {
          setOfflineSaleNotice(false);
          setSyncToastMessage(
            `${res.syncedCount} ${TRANSLATIONS[lang].offlineSyncedToast}`
          );
          await loadWorkspace(targetUserId, targetShopName);
        }
      } finally {
        syncInFlightRef.current = false;
        setIsSyncingOffline(false);
      }
    },
    [lang, loadWorkspace]
  );

  // Auto-dismiss sync confirmation toast
  useEffect(() => {
    if (!syncToastMessage) return;
    const timer = window.setTimeout(() => {
      setSyncToastMessage(null);
    }, 6500);
    return () => window.clearTimeout(timer);
  }, [syncToastMessage]);

  useEffect(() => {
    window.smartbitzDesktop?.updateShutdownState?.({
      pendingSyncCount,
      isSyncing: isSyncingOffline,
      lang,
    });
  }, [pendingSyncCount, isSyncingOffline, lang]);

  // Listen for browser online/offline, tab focus, and periodic retry to sync queued offline sales safely
  useEffect(() => {
    const handleOnline = () => {
      setBrowserOnline(true);
      setNetworkReachable(true);
      if (user) {
        void runOfflineSync(user.id, user.shopName);
      }
    };
    const handleOffline = () => {
      setBrowserOnline(false);
    };
    const handleVisibilityOrFocus = () => {
      const online = typeof navigator === 'undefined' ? true : navigator.onLine !== false;
      setBrowserOnline(online);
      if (online && user && document.visibilityState !== 'hidden') {
        void runOfflineSync(user.id, user.shopName);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleVisibilityOrFocus);
    document.addEventListener('visibilitychange', handleVisibilityOrFocus);

    const retryTimer =
      user && pendingSyncCount > 0 && browserOnline
        ? window.setInterval(() => {
            if (typeof navigator === 'undefined' || navigator.onLine !== false) {
              void runOfflineSync(user.id, user.shopName);
            }
          }, 30000)
        : null;

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleVisibilityOrFocus);
      document.removeEventListener('visibilitychange', handleVisibilityOrFocus);
      if (retryTimer !== null) window.clearInterval(retryTimer);
    };
  }, [user, pendingSyncCount, browserOnline, runOfflineSync]);

  // Load private shopkeeper workspace data whenever user changes
  useEffect(() => {
    let active = true;

    if (!user) {
      setWorkspaceLoadedUserId(null);
      setProducts([]);
      setOrders([]);
      setUdhaarCustomers([]);
      setUdhaarEntries([]);
      setVendors([]);
      setPurchases([]);
      setInventoryAdjustments([]);
      setCustomers([]);
      setEmployees([]);
      setExpenses([]);
      setStoreSettings(createDefaultStoreSettings());
      setIsSuperAdmin(false);
      setSubscription(null);
      setCheckingSubscription(false);
      setAllSubscriptions([]);
      setSaasAuditLogs([]);
      setLoadingAllSubs(false);
      setUpdatingSubUserId(null);
      setStaffSession(null);
      setStaffSessionHeaderToken(null);
      setActiveEmployeeId(null);
      setPendingSwitchEmployeeId(null);
      setShowStaffModal(false);
      setIsScreenLocked(false);
      setCart([]);
      setActiveReceiptOrder(null);
      setActiveReceiptIsReprint(false);
      setLatestNewOrderId(null);
      setExtendedModules(createDefaultExtendedModules());
      setCloudSyncError(null);
      setPendingSyncCount(0);
      setOfflineSaleNotice(false);
      setSyncToastMessage(null);
      setRbacNotice(null);
      return;
    }

    setWorkspaceLoadedUserId((prev) => (prev === user.id ? prev : null));
    setEmployees([]);
    setStaffSession(null);
    setActiveEmployeeId(null);
    setPendingSwitchEmployeeId(null);
    setShowStaffModal(false);
    setIsScreenLocked(false);

    setExtendedModules(loadExtendedModulesSync(user.id, user.shopName));
    void loadExtendedModulesAsync(user.id, user.shopName).then((ext) => {
      if (active) setExtendedModules(ext);
    });

    const storedSession = loadStoredStaffSession(user.id);
    setStaffSessionHeaderToken(storedSession?.token ?? null);

    setLoadingData(true);
    setCheckingSubscription(true);

    ensureUserSubscription(user.id, user.email, user.shopName)
      .then((subRes) => {
        if (!active) return;
        setSubscription(subRes.subscription);
        if (subRes.syncError) {
          setCloudSyncError((prev) => prev ?? subRes.syncError);
        }
      })
      .finally(() => {
        if (active) setCheckingSubscription(false);
      });

    fetchWorkspaceData(user.id, user.shopName)
      .then(async (ws) => {
        if (!active) return;
        applyWorkspaceData(user.id, ws);
        setWorkspaceLoadedUserId(user.id);
        const queued = await getOfflineQueueAsync(user.id);
        if (!active) return;
        setPendingSyncCount(queued.length);
        if (
          !ws.isOffline &&
          (typeof navigator === 'undefined' || navigator.onLine !== false) &&
          queued.length > 0
        ) {
          void runOfflineSync(user.id, user.shopName);
        }
      })
      .finally(() => {
        if (active) setLoadingData(false);
      });

    if (!isDemoUserId(user.id)) {
      void fetch(resolveApiUrl('/api/health'))
        .then((r) => (r.ok ? r.json() : null))
        .then((h: { whatsappConfigured?: boolean } | null) => {
          if (active && h && typeof h.whatsappConfigured === 'boolean') {
            setWhatsappServerConfigured(h.whatsappConfigured);
          }
        })
        .catch(() => {
          // ignore health check errors offline
        });
    }

    return () => {
      active = false;
    };
  }, [user, applyWorkspaceData, runOfflineSync]);

  // Resolve Optional App PIN lock state on user change (supports offline 7-day cached launches)
  useEffect(() => {
    let active = true;
    if (!user) {
      setAppPinState({
        checkedUserId: null,
        enabled: false,
        version: 1,
        unlocked: true,
      });
      return;
    }

    const syncCached = readAppPinStateSync(user.id);
    if (syncCached) {
      const unlockedSync =
        !syncCached.appPinEnabled ||
        isAppPinUnlockedForSession(user.id, syncCached.appPinVersion);
      setAppPinState({
        checkedUserId: user.id,
        enabled: Boolean(syncCached.appPinEnabled),
        version: syncCached.appPinVersion,
        unlocked: unlockedSync,
      });
    } else {
      setAppPinState({
        checkedUserId: user.id,
        enabled: false,
        version: 1,
        unlocked: true,
      });
    }

    void loadAppPinState(user.id).then((idbCached) => {
      if (!active || !idbCached) return;
      const unlockedIdb =
        !idbCached.appPinEnabled ||
        isAppPinUnlockedForSession(user.id, idbCached.appPinVersion);
      setAppPinState({
        checkedUserId: user.id,
        enabled: Boolean(idbCached.appPinEnabled),
        version: idbCached.appPinVersion,
        unlocked: unlockedIdb,
      });
    });

    if (isDemoUserId(user.id)) {
      setAppPinState({
        checkedUserId: user.id,
        enabled: false,
        version: 1,
        unlocked: true,
      });
      return () => {
        active = false;
      };
    }

    void fetchAccountSecuritySettings(user.id).then((res) => {
      if (!active) return;
      if (res.ok && res.summary) {
        setNetworkReachable(true);
        const enabled = Boolean(res.summary.appPinEnabled);
        const ver = Number(res.summary.appPinVersion) || 1;
        const unlocked = !enabled || isAppPinUnlockedForSession(user.id, ver);
        setAppPinState({
          checkedUserId: user.id,
          enabled,
          version: ver,
          unlocked,
        });
      }
    });

    return () => {
      active = false;
    };
  }, [user]);

  // Verify explicit Super Admin role from server / DB on sign-in and whenever JWT refreshes
  useEffect(() => {
    let active = true;
    const targetUserId = user?.id;
    if (!targetUserId || isDemoUserId(targetUserId)) {
      setIsSuperAdmin(false);
      setAllSubscriptions([]);
      setSaasAuditLogs([]);
      return;
    }

    checkIsSuperAdmin(targetUserId).then((adminOk) => {
      if (!active) return;
      setIsSuperAdmin(adminOk);
      if (adminOk) {
        setLoadingAllSubs(true);
        fetchAllSubscriptions()
          .then((res) => {
            if (!active) return;
            setAllSubscriptions(res.subscriptions);
            setSaasAuditLogs(res.auditLogs ?? []);
            if (res.error) {
              setCloudSyncError((prev) => prev ?? res.error);
            }
          })
          .finally(() => {
            if (active) setLoadingAllSubs(false);
          });
      } else {
        setAllSubscriptions([]);
        setSaasAuditLogs([]);
      }
    });

    return () => {
      active = false;
    };
  }, [user?.id, authSessionRefreshTick]);

  const activeEmployee = useMemo(() => {
    const activeList = employees.filter((e) => e.isActive);
    if (staffPinLockEnabled) {
      if (!staffSession || isScreenLocked) return null;
      return activeList.find((e) => e.id === (activeEmployeeId ?? staffSession.employeeId)) ?? null;
    }
    if (staffSession && !isScreenLocked) {
      return activeList.find((e) => e.id === (activeEmployeeId ?? staffSession.employeeId)) ?? null;
    }
    return activeList.find((e) => e.role === 'admin') ?? null;
  }, [employees, activeEmployeeId, staffSession, isScreenLocked, staffPinLockEnabled]);

  const activeRole: EmployeeRole = staffPinLockEnabled
    ? activeEmployee?.role ?? staffSession?.role ?? 'cashier'
    : activeEmployee?.role ?? staffSession?.role ?? 'admin';

  const activeBranch = useMemo(
    () =>
      extendedModules.branches.find((b) => b.id === extendedModules.activeBranchId) ??
      extendedModules.branches[0] ??
      null,
    [extendedModules.branches, extendedModules.activeBranchId]
  );

  const activeShift = useMemo(
    () =>
      extendedModules.cashShifts.find(
        (s) =>
          s.status === 'open' &&
          (!activeBranch || !s.branchId || s.branchId === activeBranch.id)
      ) ??
      extendedModules.cashShifts.find((s) => s.status === 'open') ??
      null,
    [extendedModules.cashShifts, activeBranch]
  );

  // Persist selected active employee per shopkeeper user
  useEffect(() => {
    if (!user || !activeEmployee) return;
    try {
      localStorage.setItem(activeStaffStorageKey(user.id), activeEmployee.id);
    } catch {
      // ignore
    }
  }, [user, activeEmployee]);

  // Enforce role permissions on activeTab using central rbac.canAccessTab
  useEffect(() => {
    if (!canAccessTab(activeRole, activeTab, isSuperAdmin)) {
      setActiveTab('pos');
    }
  }, [activeRole, activeTab, isSuperAdmin]);

  const recordAudit = useCallback(
    (
      category: AuditCategory,
      action: string,
      details: string,
      extra?: {
        targetId?: string;
        targetName?: string;
        previousValue?: string;
        newValue?: string;
      }
    ) => {
      if (!user) return;
      const entry: AuditLogEntry = {
        id: generateUuid(),
        category,
        actorId: activeEmployee?.id || user.id,
        actorName: activeEmployee?.name || user.shopName || 'Store Admin',
        actorRole: activeRole,
        action,
        details,
        targetId: extra?.targetId,
        targetName: extra?.targetName,
        previousValue: extra?.previousValue,
        newValue: extra?.newValue,
        branchId: activeBranch?.id,
        createdAt: new Date().toISOString(),
      };
      updateExtended((prev) => ({
        ...prev,
        auditLogs: [entry, ...prev.auditLogs].slice(0, 400),
      }));
    },
    [user, activeEmployee, activeRole, activeBranch, updateExtended]
  );

  const handleSecurityUpdated = useCallback(
    (sec: AccountSecuritySettingsSummary) => {
      if (!user) return;
      setNetworkReachable(true);
      const enabled = Boolean(sec.appPinEnabled);
      const ver = Number(sec.appPinVersion) || 1;
      const unlocked = !enabled || isAppPinUnlockedForSession(user.id, ver);
      setAppPinState((prev) =>
        prev.checkedUserId === user.id &&
        prev.enabled === enabled &&
        prev.version === ver &&
        prev.unlocked === unlocked
          ? prev
          : {
              checkedUserId: user.id,
              enabled,
              version: ver,
              unlocked,
            }
      );
    },
    [user]
  );

  const handleLockAppNow = useCallback(() => {
    if (!user) return;
    clearAppPinUnlockedForSession(user.id);
    setAppPinState((prev) => ({
      ...prev,
      checkedUserId: user.id,
      enabled: true,
      unlocked: false,
    }));
  }, [user]);

  const recordEmployeeActivity = useCallback(
    (
      employeeId: string,
      employeeName: string,
      role: EmployeeRole,
      eventType: EmployeeActivityLog['eventType']
    ) => {
      if (!user) return;
      const entry: EmployeeActivityLog = {
        id: generateUuid(),
        employeeId,
        employeeName,
        role,
        eventType,
        branchId: activeBranch?.id,
        createdAt: new Date().toISOString(),
      };
      updateExtended((prev) => ({
        ...prev,
        employeeActivityLogs: [entry, ...prev.employeeActivityLogs].slice(0, 300),
      }));
    },
    [user, activeBranch, updateExtended]
  );

  const handleRetrySync = async () => {
    if (!user) return;
    setRetryingSync(true);
    try {
      await loadWorkspace(user.id, user.shopName);
      const queued = await getOfflineQueueAsync(user.id);
      if (queued.length > 0) {
        await runOfflineSync(user.id, user.shopName);
      }
    } finally {
      setRetryingSync(false);
    }
  };

  const handleToggleLanguage = () => {
    setLang((prev) => (prev === 'en' ? 'ur' : 'en'));
  };

  const handleTryDemo = () => {
    const demoUser = enterDemoSession();
    isDemoModeRef.current = true;
    setIsSuperAdmin(false);
    setAllSubscriptions([]);
    setSaasAuditLogs([]);
    setCloudSyncError(null);
    setRbacNotice(null);
    setStaffSession(null);
    setActiveEmployeeId(null);
    setPendingSwitchEmployeeId(null);
    setIsScreenLocked(false);
    setShowStaffModal(false);
    setCart([]);
    setActiveReceiptOrder(null);
    setActiveReceiptIsReprint(false);
    setLatestNewOrderId(null);
    setMobileMenuOpen(false);
    setWorkspaceLoadedUserId(null);
    setUser(demoUser);
    setActiveTab('pos');
  };

  const handleExitDemo = () => {
    const prevUserId = user?.id;
    isDemoModeRef.current = false;
    exitDemoSession();
    if (prevUserId && isDemoUserId(prevUserId)) {
      saveStoredStaffSession(prevUserId, null);
      clearAppPinUnlockedForSession(prevUserId);
    }
    setUser(null);
    setWorkspaceLoadedUserId(null);
    setIsSuperAdmin(false);
    setAllSubscriptions([]);
    setSaasAuditLogs([]);
    setSubscription(null);
    setCloudSyncError(null);
    setPendingSyncCount(0);
    setStaffSession(null);
    setActiveEmployeeId(null);
    setPendingSwitchEmployeeId(null);
    setIsScreenLocked(false);
    setShowStaffModal(false);
    setAppPinState({
      checkedUserId: null,
      enabled: false,
      version: 1,
      unlocked: true,
    });
    setMobileMenuOpen(false);
    setCart([]);
    setActiveReceiptOrder(null);
    setActiveReceiptIsReprint(false);
    setLatestNewOrderId(null);
    setRbacNotice(null);
  };

  const handleSignIn = async (email: string, password: string) => {
    if (isSupabaseConfigured && typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error(
        'Internet connection is required for sign-in. Offline mode only works for an already signed-in store.'
      );
    }
    if (isDemoModeRef.current) {
      isDemoModeRef.current = false;
      exitDemoSession();
    }
    const signedIn = await signInShopkeeper(email, password);
    setUser(signedIn);
    setActiveTab('pos');
  };

  const handleSignUp = async (
    email: string,
    password: string,
    shopName: string
  ) => {
    if (isDemoModeRef.current) {
      isDemoModeRef.current = false;
      exitDemoSession();
    }
    const created = await signUpShopkeeper(email, password, shopName);
    setUser(created);
    setActiveTab('pos');
  };

  const handleLogout = async () => {
    if (user && isDemoUserId(user.id)) {
      handleExitDemo();
      return;
    }
    const prevUserId = user?.id;
    if (activeEmployee) {
      recordEmployeeActivity(activeEmployee.id, activeEmployee.name, activeRole, 'logout');
    }
    await revokeStaffSessionOnServer(staffSession?.token);
    await signOutShopkeeper();
    if (prevUserId) {
      saveStoredStaffSession(prevUserId, null);
      clearAppPinUnlockedForSession(prevUserId);
    }
    setUser(null);
    setWorkspaceLoadedUserId(null);
    setIsSuperAdmin(false);
    setStaffSession(null);
    setActiveEmployeeId(null);
    setPendingSwitchEmployeeId(null);
    setIsScreenLocked(false);
    setShowStaffModal(false);
    setAppPinState({
      checkedUserId: null,
      enabled: false,
      version: 1,
      unlocked: true,
    });
    setMobileMenuOpen(false);
    setCart([]);
    setActiveReceiptOrder(null);
    setActiveReceiptIsReprint(false);
    setLatestNewOrderId(null);
    setRbacNotice(null);
  };

  const guardAction = (action: RoleAction): boolean => {
    if (isSubscriptionLocked) {
      setRbacNotice(t.subLockSuspendedDesc);
      return false;
    }
    if (!hasRolePermission(activeRole, action, activeEmployee?.customPermissions)) {
      setRbacNotice(t.rbacUnauthorizedError);
      return false;
    }
    setRbacNotice(null);
    void authorizeServerAction(action, activeEmployee?.customPermissions).then((err) => {
      if (err) {
        setCloudSyncError(err);
      }
    });
    return true;
  };

  const handleAddToCart = (productId: string, sellingMode?: SellingMode) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    setCart((prev) => addProductToDualCart(prev, product, { sellingMode }));
  };

  const handleUpdateQuantity = (
    productId: string,
    delta: number,
    isReturn = false,
    sellingMode?: SellingMode
  ) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    setCart((prev) =>
      updateDualCartQuantity(prev, product, delta, isReturn, sellingMode)
    );
  };

  const handleSetCartQuantity = (
    productId: string,
    quantity: number,
    isReturn = false,
    enteredUnit?: SellingUnit,
    sellingMode?: SellingMode
  ) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    setCart((prev) =>
      setDualCartQuantity(
        prev,
        product,
        quantity,
        isReturn,
        enteredUnit,
        sellingMode
      )
    );
  };

  const handleSetCartItemDiscount = (
    productId: string,
    isReturn: boolean,
    discountPercent: number,
    sellingMode?: SellingMode
  ) => {
    setCart((prev) =>
      setDualCartItemDiscount(
        prev,
        productId,
        isReturn,
        discountPercent,
        sellingMode
      )
    );
  };

  const handleSwitchCartItemMode = (
    productId: string,
    isReturn: boolean,
    currentMode: SellingMode,
    nextMode: SellingMode
  ) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;
    setCart((prev) =>
      switchDualCartItemMode(prev, product, isReturn, currentMode, nextMode)
    );
  };

  const handleToggleCartItemReturn = (
    productId: string,
    currentIsReturn: boolean,
    sellingMode?: SellingMode
  ) => {
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    setCart((prev) =>
      toggleDualCartItemReturn(prev, product, currentIsReturn, sellingMode)
    );
  };

  const handleRemoveFromCart = (
    productId: string,
    isReturn = false,
    sellingMode?: SellingMode
  ) => {
    setCart((prev) => removeDualCartItem(prev, productId, isReturn, sellingMode));
  };

  const handleClearCart = () => {
    setCart([]);
  };

  const handleHoldCurrentBill = (payload: {
    customerId?: string;
    customerName: string;
    customerPhone?: string;
    discountPercent: number;
    discountMode: 'percent' | 'fixed';
    fixedDiscountAmount: number;
    label?: string;
  }) => {
    if (!user || cart.length === 0) return;
    const cleanPhone = payload.customerPhone?.trim() || undefined;
    const held: HeldBill = {
      id: generateUuid(),
      label:
        payload.label?.trim() ||
        payload.customerName.trim() ||
        cleanPhone ||
        `Hold #${extendedModules.heldBills.length + 1}`,
      createdAt: new Date().toISOString(),
      cashierName: activeEmployee?.name || user.shopName || 'Cashier',
      branchId: activeBranch?.id,
      cart: [...cart],
      customerId: payload.customerId,
      customerName: payload.customerName,
      customerPhone: cleanPhone,
      discountPercent: payload.discountPercent,
      discountMode: payload.discountMode,
      fixedDiscountAmount: payload.fixedDiscountAmount,
    };
    updateExtended((prev) => ({
      ...prev,
      heldBills: [held, ...prev.heldBills],
    }));
    setCart([]);
  };

  const handleResumeHeldBill = (bill: HeldBill) => {
    setCart(bill.cart);
    updateExtended((prev) => ({
      ...prev,
      heldBills: prev.heldBills.filter((b) => b.id !== bill.id),
    }));
  };

  const handleDiscardHeldBill = (billId: string) => {
    updateExtended((prev) => ({
      ...prev,
      heldBills: prev.heldBills.filter((b) => b.id !== billId),
    }));
  };

  const handleSendWhatsAppForCustomer = async (
    customer: Customer,
    type: 'reminder' | 'statement'
  ): Promise<{ manualUrl?: string; statusText?: string }> => {
    const entriesForCust = udhaarEntries.filter((e) => {
      const kh = udhaarCustomers.find(
        (k) =>
          k.id === e.customerId &&
          (k.id === customer.id ||
            (customer.phone && k.phone && k.phone === customer.phone) ||
            k.name.trim().toLowerCase() === customer.name.trim().toLowerCase())
      );
      return Boolean(kh);
    });

    const content =
      type === 'statement'
        ? formatWhatsAppStatementMessage({
            shopSettings: storeSettings,
            customer,
            entries: entriesForCust,
          })
        : formatWhatsAppReminderMessage({
            shopSettings: storeSettings,
            customer,
            templateOverride: storeSettings.whatsappTemplateReminder,
          });

    const res = await dispatchWhatsAppMessage({
      customerId: customer.id,
      customerName: customer.name,
      phone: customer.phone,
      messageType: type,
      content,
      whatsappOptIn: customer.whatsappOptIn !== false,
    });

    updateExtended((prev) => ({
      ...prev,
      whatsappLogs: [res.logEntry, ...prev.whatsappLogs].slice(0, 300),
    }));

    return {
      manualUrl: res.manualFallbackUrl,
      statusText:
        res.logEntry.status === 'sent_api'
          ? 'Sent via WhatsApp Cloud API'
          : res.logEntry.errorMessage,
    };
  };

  const handleSendWhatsAppUdhaarReminder = async (
    customer: UdhaarCustomer,
    balance: number
  ): Promise<{ manualUrl?: string; statusText?: string }> => {
    const content = formatWhatsAppReminderMessage({
      shopSettings: storeSettings,
      customer: {
        name: customer.name,
        balance,
        dueDate: customer.dueDate,
      },
      templateOverride: storeSettings.whatsappTemplateReminder,
    });

    const res = await dispatchWhatsAppMessage({
      customerId: customer.id,
      customerName: customer.name,
      phone: customer.phone,
      messageType: 'reminder',
      content,
      whatsappOptIn: customer.whatsappOptIn !== false,
    });

    updateExtended((prev) => ({
      ...prev,
      whatsappLogs: [res.logEntry, ...prev.whatsappLogs].slice(0, 300),
    }));

    return {
      manualUrl: res.manualFallbackUrl,
      statusText:
        res.logEntry.status === 'sent_api'
          ? 'Sent via WhatsApp Cloud API'
          : res.logEntry.errorMessage,
    };
  };

  const handleSendWhatsAppForOrder = async (
    order: OrderRecord
  ): Promise<{ manualUrl?: string; statusText?: string }> => {
    const crmCust = order.customerId
      ? customers.find((c) => c.id === order.customerId)
      : undefined;
    const khCust = order.udhaarCustomerId
      ? udhaarCustomers.find((k) => k.id === order.udhaarCustomerId)
      : undefined;
    const phone = crmCust?.phone || khCust?.phone || '';
    const optIn = (crmCust?.whatsappOptIn ?? khCust?.whatsappOptIn ?? true) !== false;
    const outstanding = crmCust?.balance ?? 0;

    const content = formatWhatsAppReceiptMessage({
      shopSettings: storeSettings,
      order,
      customerName: order.customerName || 'Walk-in Customer',
      outstandingBalance: outstanding,
      templateOverride: storeSettings.whatsappTemplateReceipt,
    });

    const res = await dispatchWhatsAppMessage({
      customerId: crmCust?.id || khCust?.id,
      customerName: order.customerName || 'Walk-in Customer',
      phone,
      messageType: order.paymentMethod === 'udhaar' ? 'udhaar_receipt' : 'receipt',
      content,
      whatsappOptIn: optIn,
    });

    updateExtended((prev) => ({
      ...prev,
      whatsappLogs: [res.logEntry, ...prev.whatsappLogs].slice(0, 300),
    }));

    return {
      manualUrl: res.manualFallbackUrl,
      statusText:
        res.logEntry.status === 'sent_api'
          ? 'Receipt sent via WhatsApp Cloud API'
          : res.logEntry.errorMessage,
    };
  };

  const handleCompleteSale = async ({
    customerId,
    customerName,
    customerPhone,
    udhaarCustomerId,
    discountPercent,
    discountMode = 'percent',
    fixedDiscountAmount = 0,
    overrideTaxRate,
    paymentMethod,
    paymentSplits,
    amountTendered,
    transactionId,
    clientTxRef,
    inlineNewUdhaarCustomer,
  }: PosCheckoutPayload): Promise<OrderRecord | null> => {
    if (!user || cart.length === 0 || isSubscriptionLocked) return null;
    if (staffPinLockEnabled && (isScreenLocked || !staffSession)) {
      setRbacNotice(t.lockScreenSubtitle);
      return null;
    }
    if (!hasRolePermission(activeRole, 'pos.checkout', activeEmployee?.customPermissions)) {
      setRbacNotice(t.rbacUnauthorizedError);
      return null;
    }

    if (clientTxRef) {
      const existingByRef = orders.find((o) => o.clientTxRef === clientTxRef);
      if (existingByRef) {
        setActiveReceiptIsReprint(false);
        setActiveReceiptOrder(existingByRef);
        return existingByRef;
      }
    }

    const lineItems: OrderLineItem[] = buildOrderLineItemsFromCart(
      cart,
      products,
      {
        overrideTaxRate,
        defaultTaxRate: storeSettings.defaultTaxRate ?? 0,
      }
    );

    if (lineItems.length === 0) return null;

    const subtotal = roundCurrency(
      lineItems.reduce((sum, item) => sum + item.lineTotal, 0)
    );
    const discountAmount =
      subtotal <= 0
        ? 0
        : discountMode === 'fixed'
        ? Math.min(subtotal, Math.max(0, Math.round(fixedDiscountAmount)))
        : Math.round(subtotal * (discountPercent / 100));
    const effectiveDiscountPct =
      subtotal > 0 ? (discountAmount / subtotal) * 100 : 0;
    const discountFactor = subtotal > 0 ? 1 - effectiveDiscountPct / 100 : 1;
    const taxAmount = Math.round(
      lineItems.reduce((sum, item) => {
        const discountedLine = item.lineTotal * discountFactor;
        return sum + discountedLine * ((item.taxRate ?? 0) / 100);
      }, 0)
    );
    const taxable = roundCurrency(subtotal - discountAmount);
    const effectiveTaxRate = taxable !== 0 ? taxAmount / taxable : 0;
    const total = roundCurrency(taxable + taxAmount);

    const activeSplits =
      Array.isArray(paymentSplits) && paymentSplits.length > 0
        ? paymentSplits.filter((sp) => sp.amount > 0)
        : undefined;

    const udhaarPortion = activeSplits
      ? roundCurrency(
          activeSplits
            .filter((sp) => sp.method === 'udhaar')
            .reduce((s, sp) => s + sp.amount, 0)
        )
      : paymentMethod === 'udhaar'
      ? Math.max(0, total)
      : 0;

    const cashPortion = activeSplits
      ? roundCurrency(
          activeSplits
            .filter((sp) => sp.method === 'cash')
            .reduce((s, sp) => s + sp.amount, 0)
        )
      : paymentMethod === 'cash'
      ? total
      : 0;

    // Enforce Customer Credit Limit before posting Udhaar debt
    if (udhaarPortion > 0 && !inlineNewUdhaarCustomer) {
      const targetCrm = customerId ? customers.find((c) => c.id === customerId) : undefined;
      const targetKh = udhaarCustomerId
        ? udhaarCustomers.find((k) => k.id === udhaarCustomerId)
        : undefined;
      const limit = targetCrm?.creditLimit ?? targetKh?.creditLimit ?? 0;
      const currentBal = targetCrm?.balance ?? 0;
      if (limit > 0 && currentBal + udhaarPortion > limit) {
        setRbacNotice(t.creditLimitExceededMsg);
        return null;
      }
    }

    const paidAmount = activeSplits
      ? roundCurrency(Math.max(0, total - udhaarPortion))
      : paymentMethod === 'udhaar'
      ? 0
      : Math.max(0, total);
    const balanceDue = roundCurrency(Math.max(0, udhaarPortion));

    let effectiveTendered: number;
    let changeDue = 0;

    if (activeSplits) {
      effectiveTendered = roundCurrency(activeSplits.reduce((s, sp) => s + sp.amount, 0));
    } else if (paymentMethod === 'cash') {
      const cashCheck = evaluateCashReceived(amountTendered, total);
      if (!cashCheck.valid) {
        setRbacNotice(
          cashCheck.status === 'invalid' ? t.invalidCashAmount : t.insufficientCash
        );
        return null;
      }
      effectiveTendered = cashCheck.amountTendered;
      changeDue = cashCheck.changeDue;
    } else if (paymentMethod === 'udhaar') {
      effectiveTendered = 0;
    } else {
      effectiveTendered = total;
    }

    const nowTs = Date.now();
    const nowIso = new Date(nowTs).toISOString();
    const prefix = user.id.slice(0, 8);
    const normalizePhone = (p: string) => p.replace(/\D/g, '');

    let newUdhaarCustomer: UdhaarCustomer | undefined;
    let updatedCustomer: Customer | undefined;
    let effectiveCustomerId = customerId;
    let effectiveUdhaarCustomerId = udhaarCustomerId;
    let effectiveCustomerName = customerName;
    let effectiveCustomerPhone = (customerPhone ?? '').trim();

    if (udhaarPortion > 0) {
      if (inlineNewUdhaarCustomer && inlineNewUdhaarCustomer.name.trim()) {
        const inlineName = inlineNewUdhaarCustomer.name.trim();
        const inlinePhone = inlineNewUdhaarCustomer.phone.trim();
        const inlineDigits = normalizePhone(inlinePhone);

        const createdKhata: UdhaarCustomer = {
          id: `${prefix}-khata-${nowTs}`,
          name: inlineName,
          phone: inlinePhone,
          notes: '',
          reminderSchedule: inlineNewUdhaarCustomer.reminderSchedule,
          dueDate: inlineNewUdhaarCustomer.dueDate,
          whatsappOptIn: true,
          createdAt: nowIso,
        };
        newUdhaarCustomer = createdKhata;
        effectiveUdhaarCustomerId = createdKhata.id;
        effectiveCustomerName = createdKhata.name;

        const existingCrm = customers.find((c) => {
          const cDigits = normalizePhone(c.phone);
          if (inlineDigits && cDigits && inlineDigits === cDigits) return true;
          return c.name.trim().toLowerCase() === inlineName.toLowerCase();
        });

        if (existingCrm) {
          updatedCustomer = {
            ...existingCrm,
            balance: roundCurrency(existingCrm.balance + udhaarPortion),
          };
          effectiveCustomerId = updatedCustomer.id;
        } else {
          const createdCrm: Customer = {
            id: generateUuid(),
            name: inlineName,
            phone: inlinePhone,
            address: '',
            balance: Math.max(0, udhaarPortion),
            whatsappOptIn: true,
            createdAt: nowIso,
          };
          updatedCustomer = createdCrm;
          effectiveCustomerId = createdCrm.id;
        }
      } else {
        let resolvedKhata = effectiveUdhaarCustomerId
          ? udhaarCustomers.find((c) => c.id === effectiveUdhaarCustomerId)
          : undefined;

        let resolvedCrm = effectiveCustomerId
          ? customers.find((c) => c.id === effectiveCustomerId)
          : undefined;

        if (!resolvedCrm && resolvedKhata) {
          const khDigits = normalizePhone(resolvedKhata.phone);
          const khName = resolvedKhata.name.trim().toLowerCase();
          resolvedCrm = customers.find((c) => {
            if (c.id === resolvedKhata!.id) return true;
            const cDigits = normalizePhone(c.phone);
            if (khDigits && cDigits && khDigits === cDigits) return true;
            return c.name.trim().toLowerCase() === khName;
          });
        }

        if (!resolvedKhata && resolvedCrm) {
          const cDigits = normalizePhone(resolvedCrm.phone);
          const cName = resolvedCrm.name.trim().toLowerCase();
          resolvedKhata = udhaarCustomers.find((kh) => {
            if (kh.id === resolvedCrm!.id) return true;
            const khDigits = normalizePhone(kh.phone);
            if (cDigits && khDigits && cDigits === khDigits) return true;
            return kh.name.trim().toLowerCase() === cName;
          });
        }

        if (!resolvedKhata) {
          const fallbackName =
            resolvedCrm?.name || effectiveCustomerName.trim() || 'Khata Customer';
          const createdKhata: UdhaarCustomer = {
            id: `${prefix}-khata-${nowTs}`,
            name: fallbackName,
            phone: resolvedCrm?.phone ?? '',
            notes: '',
            reminderSchedule: 'none',
            whatsappOptIn: true,
            createdAt: nowIso,
          };
          newUdhaarCustomer = createdKhata;
          resolvedKhata = createdKhata;
        }

        effectiveUdhaarCustomerId = resolvedKhata.id;
        effectiveCustomerName = effectiveCustomerName || resolvedKhata.name;
        effectiveCustomerPhone = effectiveCustomerPhone || resolvedKhata.phone || '';

        if (resolvedCrm) {
          updatedCustomer = {
            ...resolvedCrm,
            balance: roundCurrency(resolvedCrm.balance + udhaarPortion),
          };
          effectiveCustomerId = updatedCustomer.id;
        } else {
          const createdCrm: Customer = {
            id: generateUuid(),
            name: resolvedKhata.name,
            phone: resolvedKhata.phone,
            address: '',
            balance: Math.max(0, udhaarPortion),
            whatsappOptIn: true,
            createdAt: nowIso,
          };
          updatedCustomer = createdCrm;
          effectiveCustomerId = createdCrm.id;
        }
      }
    } else {
      let resolvedCustomer = effectiveCustomerId
        ? customers.find((c) => c.id === effectiveCustomerId)
        : undefined;
      if (!resolvedCustomer && effectiveCustomerName) {
        const lowerName = effectiveCustomerName.trim().toLowerCase();
        resolvedCustomer = customers.find(
          (c) => c.name.trim().toLowerCase() === lowerName
        );
      }
      if (resolvedCustomer) {
        effectiveCustomerId = resolvedCustomer.id;
      }
    }

    const hasReturnItems = lineItems.some((li) => Boolean(li.isReturn));
    const hasSaleItems = lineItems.some((li) => !li.isReturn);
    const returnStatus: OrderRecord['returnStatus'] =
      hasReturnItems && !hasSaleItems
        ? 'refunded'
        : hasReturnItems && hasSaleItems
        ? 'exchanged'
        : 'completed';
    const refundedAmount = hasReturnItems && total < 0 ? Math.abs(total) : 0;

    const nextSeq = 1001 + orders.length;
    const primaryMethod: PaymentMethod = activeSplits
      ? activeSplits[0].method
      : paymentMethod;

    const newOrder: OrderRecord = {
      id: `ord-${nowTs}`,
      receiptNumber: `KR-2026-${nextSeq}`,
      createdAt: nowIso,
      branchId: activeBranch?.id,
      branchName: activeBranch?.name,
      cashierId: activeEmployee?.id,
      cashierName: activeEmployee?.name || user.shopName || 'Cashier',
      shiftId: activeShift?.id,
      customerId: effectiveCustomerId,
      customerName: effectiveCustomerName,
      customerPhone: effectiveCustomerPhone || undefined,
      udhaarCustomerId: effectiveUdhaarCustomerId,
      paymentMethod: primaryMethod,
      paymentSplits: activeSplits,
      transactionId: transactionId?.trim() || undefined,
      clientTxRef: clientTxRef || generateUuid(),
      items: lineItems,
      subtotal,
      discountPercent: Math.round(effectiveDiscountPct * 100) / 100,
      discountMode,
      discountAmount,
      taxRate: effectiveTaxRate,
      taxAmount,
      total,
      paidAmount,
      balanceDue,
      amountTendered: effectiveTendered,
      changeDue,
      returnStatus,
      refundedAmount,
    };

    // Net stock delta per productId (deduct positive purchases, add back returns)
    const netDeltaByProduct = new Map<string, number>();
    for (const li of lineItems) {
      const delta = li.isReturn ? Math.abs(li.quantity) : -li.quantity;
      netDeltaByProduct.set(
        li.productId,
        roundQuantity((netDeltaByProduct.get(li.productId) ?? 0) + delta)
      );
    }

    const updatedProducts = products.map((prod) => {
      const delta = netDeltaByProduct.get(prod.id);
      if (!delta) return prod;
      return applyProductStockDelta(prod, delta, activeBranch?.id);
    });

    let newUdhaarEntry: UdhaarEntry | undefined;
    if (udhaarPortion > 0 && effectiveUdhaarCustomerId) {
      const summaryLabel = lineItems
        .map((li) => `${li.quantity}x ${lang === 'ur' ? li.nameUr : li.nameEn}`)
        .join(', ');
      newUdhaarEntry = {
        id: `ue-${nowTs}`,
        customerId: effectiveUdhaarCustomerId,
        type: 'credit',
        amount: udhaarPortion,
        note: `POS Bill ${newOrder.receiptNumber} (${summaryLabel})`,
        receiptNumber: newOrder.receiptNumber,
        createdAt: newOrder.createdAt,
      };
    }

    // Persist locally (IndexedDB + localStorage fallback) and queue/push BEFORE confirming receipt or clearing cart
    const persistResult = await insertOrderRecord(
      user.id,
      newOrder,
      updatedProducts,
      newUdhaarEntry,
      updatedCustomer,
      newUdhaarCustomer
    );

    if (!persistResult.persistedLocally) {
      setCloudSyncError(
        persistResult.persistenceError ||
          'Unable to persist sale locally. Please check device storage and try again.'
      );
      return null;
    }

    if (newUdhaarCustomer) {
      setUdhaarCustomers((prev) =>
        prev.some((c) => c.id === newUdhaarCustomer!.id)
          ? prev
          : [newUdhaarCustomer!, ...prev]
      );
    }
    if (updatedCustomer) {
      setCustomers((prev) =>
        prev.some((c) => c.id === updatedCustomer!.id)
          ? prev.map((c) => (c.id === updatedCustomer!.id ? updatedCustomer! : c))
          : [updatedCustomer!, ...prev]
      );
    }
    if (newUdhaarEntry) {
      setUdhaarEntries((prev) => [...prev, newUdhaarEntry!]);
    }

    // Update open cash shift if cash moved
    if (activeShift && cashPortion !== 0) {
      const movement: CashDrawerMovement = {
        id: generateUuid(),
        shiftId: activeShift.id,
        branchId: activeBranch?.id,
        type: cashPortion > 0 ? 'cash_sale' : 'cash_refund',
        amount: Math.abs(cashPortion),
        note: `Receipt ${newOrder.receiptNumber}`,
        employeeId: activeEmployee?.id || user.id,
        employeeName: activeEmployee?.name || 'Cashier',
        createdAt: nowIso,
      };
      updateExtended((prev) => ({
        ...prev,
        cashShifts: prev.cashShifts.map((s) =>
          s.id !== activeShift.id
            ? s
            : {
                ...s,
                cashSalesTotal:
                  s.cashSalesTotal + (cashPortion > 0 ? cashPortion : 0),
                cashRefundsTotal:
                  s.cashRefundsTotal + (cashPortion < 0 ? Math.abs(cashPortion) : 0),
                expectedCash: roundCurrency(s.expectedCash + cashPortion),
                movements: [movement, ...s.movements],
              }
        ),
      }));
    }

    if (storeSettings.autoKickDrawer && cashPortion > 0) {
      void triggerCashDrawerKick();
    }

    if (storeSettings.showCustomerDisplay !== false) {
      broadcastCustomerDisplay({
        storeName: storeSettings.storeName || user.shopName || t.brandName,
        lang,
        items: lineItems.map((li) => ({
          name: lang === 'ur' ? li.nameUr : li.nameEn,
          qtyLabel: formatLineItemDisplayQuantity(li, lang),
          lineTotal: li.lineTotal,
        })),
        subtotal,
        discountAmount,
        taxAmount,
        grandTotal: total,
        status: 'completed',
        lastReceiptNumber: newOrder.receiptNumber,
        updatedAt: nowIso,
      });
    }

    if (storeSettings.whatsappAutoReceipts && (updatedCustomer?.phone || newUdhaarCustomer?.phone)) {
      void handleSendWhatsAppForOrder(newOrder);
    }

    setProducts(updatedProducts);
    setOrders((prev) => [...prev, newOrder]);
    setCart([]);
    setLatestNewOrderId(newOrder.id);
    setActiveReceiptIsReprint(false);
    setActiveReceiptOrder(newOrder);

    const refreshedQueue = await getOfflineQueueAsync(user.id);
    setPendingSyncCount(refreshedQueue.length);
    if (persistResult.queuedOffline) {
      setNetworkReachable(false);
      setOfflineSaleNotice(true);
    } else {
      setNetworkReachable(true);
      if (persistResult.syncError) setCloudSyncError(persistResult.syncError);
    }

    return newOrder;
  };

  const handleProcessOrderReturn = ({
    orderId,
    mode,
    items,
    reason,
  }: ReturnRequestPayload) => {
    if (!user || !guardAction('orders.return')) return;
    const targetOrder = orders.find((o) => o.id === orderId);
    if (!targetOrder) return;

    const {
      updatedItems,
      restockByProduct: appliedQtyMap,
      totalRemainingBefore,
      totalReturnedNow,
      returnedSubtotal,
      returnedTax,
    } = computeReturnAllocationForOrder(targetOrder, mode, items);

    if (totalReturnedNow === 0) return;

    const returnedAllRemaining = totalReturnedNow >= totalRemainingBefore;

    let nextSubtotal = targetOrder.subtotal;
    let nextDiscountAmount = targetOrder.discountAmount;
    let nextTaxAmount = targetOrder.taxAmount;
    let nextTotal = targetOrder.total;
    let addedRefundAmount = 0;

    if (mode === 'refund') {
      if (returnedAllRemaining) {
        addedRefundAmount = targetOrder.total;
        nextSubtotal = 0;
        nextDiscountAmount = 0;
        nextTaxAmount = 0;
        nextTotal = 0;
      } else {
        const returnedDiscount = Math.round(
          returnedSubtotal * (targetOrder.discountPercent / 100)
        );
        const roundedTax = Math.round(returnedTax);
        const computedRefund = Math.max(
          0,
          roundCurrency(returnedSubtotal - returnedDiscount + roundedTax)
        );
        addedRefundAmount = Math.min(targetOrder.total, computedRefund);
        nextTotal = Math.max(0, roundCurrency(targetOrder.total - addedRefundAmount));
        nextSubtotal = Math.max(
          0,
          roundCurrency(targetOrder.subtotal - returnedSubtotal)
        );
        nextDiscountAmount = Math.max(
          0,
          roundCurrency(targetOrder.discountAmount - returnedDiscount)
        );
        nextTaxAmount = Math.max(0, roundCurrency(targetOrder.taxAmount - roundedTax));
      }
    }

    let nextReturnStatus: OrderRecord['returnStatus'] =
      targetOrder.returnStatus ?? 'completed';
    if (mode === 'refund') {
      const allUnitsRefunded = updatedItems.every(
        (li) => roundQuantity(li.refundedQty ?? 0) >= roundQuantity(li.quantity)
      );
      nextReturnStatus = allUnitsRefunded ? 'refunded' : 'partially_refunded';
    } else if (nextReturnStatus !== 'partially_refunded') {
      nextReturnStatus = 'exchanged';
    }

    const updatedOrder: OrderRecord = {
      ...targetOrder,
      items: updatedItems,
      subtotal: nextSubtotal,
      discountAmount: nextDiscountAmount,
      taxAmount: nextTaxAmount,
      total: nextTotal,
      returnStatus: nextReturnStatus,
      refundedAmount: roundCurrency(
        (targetOrder.refundedAmount ?? 0) + addedRefundAmount
      ),
      returnedAt: new Date().toISOString(),
      returnNote: reason || targetOrder.returnNote,
    };

    const restockedProducts: Product[] = [];
    const restockDeltas: { productId: string; delta: number }[] = [];
    const targetBranchId = targetOrder.branchId ?? activeBranch?.id;
    const updatedProducts = products.map((prod) => {
      const addBackQty = appliedQtyMap.get(prod.id) ?? 0;
      if (addBackQty <= 0) return prod;
      restockDeltas.push({ productId: prod.id, delta: addBackQty });
      const nextProd = applyProductStockDelta(prod, addBackQty, targetBranchId);
      restockedProducts.push(nextProd);
      return nextProd;
    });

    setOrders((prev) =>
      prev.map((o) => (o.id === updatedOrder.id ? updatedOrder : o))
    );
    setProducts(updatedProducts);

    if (mode === 'refund' && addedRefundAmount > 0 && activeShift && targetOrder.paymentMethod === 'cash') {
      const movement: CashDrawerMovement = {
        id: generateUuid(),
        shiftId: activeShift.id,
        branchId: activeBranch?.id,
        type: 'cash_refund',
        amount: addedRefundAmount,
        note: `Refund for ${targetOrder.receiptNumber}`,
        employeeId: activeEmployee?.id || user.id,
        employeeName: activeEmployee?.name || 'Staff',
        createdAt: new Date().toISOString(),
      };
      updateExtended((prev) => ({
        ...prev,
        cashShifts: prev.cashShifts.map((s) =>
          s.id !== activeShift.id
            ? s
            : {
                ...s,
                cashRefundsTotal: s.cashRefundsTotal + addedRefundAmount,
                expectedCash: Math.max(0, roundCurrency(s.expectedCash - addedRefundAmount)),
                movements: [movement, ...s.movements],
              }
        ),
      }));
    }

    recordAudit(
      'refund',
      `Processed ${mode} on ${targetOrder.receiptNumber}`,
      reason || `${totalReturnedNow} unit(s) returned`,
      {
        targetId: targetOrder.id,
        targetName: targetOrder.receiptNumber,
        previousValue: String(targetOrder.total),
        newValue: String(updatedOrder.total),
      }
    );

    updateOrderReturnRecord(
      user.id,
      updatedOrder,
      restockedProducts,
      restockDeltas
    ).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleCancelOrder = (orderId: string, reason: string) => {
    if (!user || !guardAction('orders.cancel')) return;
    const targetOrder = orders.find((o) => o.id === orderId);
    if (!targetOrder || targetOrder.returnStatus === 'cancelled') return;

    const restockMap = new Map<string, number>();
    for (const li of targetOrder.items) {
      if (li.quantity > 0) {
        const notYetReturned = Math.max(
          0,
          roundQuantity(li.quantity - (li.returnedQty ?? 0))
        );
        if (notYetReturned > 0) {
          restockMap.set(
            li.productId,
            roundQuantity((restockMap.get(li.productId) ?? 0) + notYetReturned)
          );
        }
      }
    }

    const restockedProducts: Product[] = [];
    const cancelBranchId = targetOrder.branchId ?? activeBranch?.id;
    const updatedProducts = products.map((p) => {
      const addBack = restockMap.get(p.id) ?? 0;
      if (addBack <= 0) return p;
      const next = applyProductStockDelta(p, addBack, cancelBranchId);
      restockedProducts.push(next);
      return next;
    });

    const cancelledOrder: OrderRecord = {
      ...targetOrder,
      returnStatus: 'cancelled',
      cancellationReason: reason || 'Cancelled by authorized staff',
      cancelledBy: activeEmployee?.name || 'Admin',
      cancelledAt: new Date().toISOString(),
    };

    setOrders((prev) =>
      prev.map((o) => (o.id === cancelledOrder.id ? cancelledOrder : o))
    );
    setProducts(updatedProducts);

    if (activeShift && targetOrder.paymentMethod === 'cash' && targetOrder.total > 0) {
      const reversal = Math.max(0, targetOrder.total - (targetOrder.refundedAmount ?? 0));
      if (reversal > 0) {
        const movement: CashDrawerMovement = {
          id: generateUuid(),
          shiftId: activeShift.id,
          branchId: activeBranch?.id,
          type: 'cash_refund',
          amount: reversal,
          note: `Voided bill ${targetOrder.receiptNumber}`,
          employeeId: activeEmployee?.id || user.id,
          employeeName: activeEmployee?.name || 'Admin',
          createdAt: new Date().toISOString(),
        };
        updateExtended((prev) => ({
          ...prev,
          cashShifts: prev.cashShifts.map((s) =>
            s.id !== activeShift.id
              ? s
              : {
                  ...s,
                  cashRefundsTotal: s.cashRefundsTotal + reversal,
                  expectedCash: Math.max(0, roundCurrency(s.expectedCash - reversal)),
                  movements: [movement, ...s.movements],
                }
          ),
        }));
      }
    }

    recordAudit(
      'sale_cancel',
      `Cancelled receipt ${targetOrder.receiptNumber}`,
      reason || 'Order voided',
      {
        targetId: targetOrder.id,
        targetName: targetOrder.receiptNumber,
        previousValue: String(targetOrder.total),
        newValue: 'cancelled',
      }
    );

    const cancelRestockDeltas = Array.from(restockMap.entries()).map(
      ([productId, delta]) => ({ productId, delta })
    );

    updateOrderReturnRecord(
      user.id,
      cancelledOrder,
      restockedProducts,
      cancelRestockDeltas
    ).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  // Stock Management Handlers
  const handleAdjustStock = (productId: string, delta: number) => {
    if (!user || !guardAction('inventory.write')) return;
    const target = products.find((prod) => prod.id === productId);
    if (!target) return;
    const updatedTarget = applyProductStockDelta(target, delta, activeBranch?.id);
    setProducts((prev) =>
      prev.map((prod) => (prod.id === productId ? updatedTarget : prod))
    );
    upsertProductRecord(user.id, updatedTarget).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleAddProduct = (newProd: Omit<Product, 'id'>) => {
    if (!user || !guardAction('inventory.write')) return;
    const normalizedUnit = normalizeSellingUnit(newProd.sellingUnit);
    const sellingType = isValidSellingType(newProd.sellingType)
      ? newProd.sellingType
      : resolveSellingType({ ...newProd, sellingUnit: normalizedUnit });
    const created: Product = {
      ...newProd,
      sellingUnit: normalizedUnit,
      sellingType,
      piecePrice:
        newProd.piecePrice !== undefined
          ? roundCurrency(Math.max(0, newProd.piecePrice))
          : sellingType === 'piece' || sellingType === 'both'
          ? roundCurrency(Math.max(0, newProd.price))
          : undefined,
      weightPrice:
        newProd.weightPrice !== undefined
          ? roundCurrency(Math.max(0, newProd.weightPrice))
          : sellingType === 'weight' || sellingType === 'both'
          ? roundCurrency(Math.max(0, newProd.price))
          : undefined,
      packageSizeKg:
        newProd.packageSizeKg !== undefined && newProd.packageSizeKg > 0
          ? roundQuantity(newProd.packageSizeKg)
          : undefined,
      packageDescription: newProd.packageDescription?.trim() || undefined,
      stock: Math.max(0, roundQuantity(newProd.stock)),
      branchId: newProd.branchId ?? activeBranch?.id,
      id: `${user.id.slice(0, 8)}-prod-${Date.now()}`,
    };
    setProducts((prev) => [created, ...prev]);
    upsertProductRecord(user.id, created).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleUpdateProduct = (updated: Product) => {
    if (!user || !guardAction('inventory.write')) return;
    const prevProd = products.find((p) => p.id === updated.id);
    const normalizedUnit = normalizeSellingUnit(updated.sellingUnit);
    const sellingType = isValidSellingType(updated.sellingType)
      ? updated.sellingType
      : resolveSellingType({ ...updated, sellingUnit: normalizedUnit });
    const normalized: Product = {
      ...updated,
      sellingUnit: normalizedUnit,
      sellingType,
      piecePrice:
        updated.piecePrice !== undefined
          ? roundCurrency(Math.max(0, updated.piecePrice))
          : undefined,
      weightPrice:
        updated.weightPrice !== undefined
          ? roundCurrency(Math.max(0, updated.weightPrice))
          : undefined,
      packageSizeKg:
        updated.packageSizeKg !== undefined && updated.packageSizeKg > 0
          ? roundQuantity(updated.packageSizeKg)
          : undefined,
      packageDescription: updated.packageDescription?.trim() || undefined,
      stock: Math.max(0, roundQuantity(updated.stock)),
    };
    if (prevProd && prevProd.price !== normalized.price) {
      recordAudit(
        'price_change',
        `Updated retail price for ${normalized.nameEn}`,
        `SKU ${normalized.sku}`,
        {
          targetId: normalized.id,
          targetName: normalized.nameEn,
          previousValue: String(prevProd.price),
          newValue: String(normalized.price),
        }
      );
    }
    setProducts((prev) =>
      prev.map((prod) => (prod.id === normalized.id ? normalized : prod))
    );
    upsertProductRecord(user.id, normalized).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleDeleteProduct = (productId: string) => {
    if (!user || !guardAction('inventory.write')) return;
    setProducts((prev) => prev.filter((prod) => prod.id !== productId));
    setCart((prev) => prev.filter((item) => item.productId !== productId));
    deleteProductRecord(user.id, productId).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleBulkImportProducts = (drafts: ImportedProductDraft[]) => {
    if (!user || drafts.length === 0 || !guardAction('inventory.write')) return;
    const prefix = user.id.slice(0, 8);
    const nowTs = Date.now();
    const existingBySku = new Map(
      products.map((p) => [p.sku.trim().toLowerCase(), p])
    );

    const toUpsert: Product[] = drafts.map((d, idx) => {
      const existing = existingBySku.get(d.sku.trim().toLowerCase());
      const unit = normalizeSellingUnit(d.sellingUnit);
      return {
        id: existing?.id ?? `${prefix}-imp-${nowTs}-${idx}`,
        sku: d.sku,
        barcode: d.barcode,
        qrCode: d.qrCode,
        nameEn: d.nameEn,
        nameUr: d.nameUr,
        category: d.category,
        brand: d.brand,
        variant: d.variant,
        sellingUnit: unit,
        sellingType: d.sellingType ?? existing?.sellingType,
        piecePrice: d.piecePrice ?? existing?.piecePrice,
        weightPrice: d.weightPrice ?? existing?.weightPrice,
        packageSizeKg: d.packageSizeKg ?? existing?.packageSizeKg,
        packageDescription: d.packageDescription ?? existing?.packageDescription,
        cost: d.cost,
        price: d.price,
        wholesalePrice: d.wholesalePrice,
        taxRate: d.taxRate,
        stock: roundQuantity(d.stock),
        minStock: d.minStock ?? existing?.minStock ?? 5,
        reorderLevel: d.reorderLevel ?? existing?.reorderLevel ?? 10,
        batchNumber: d.batchNumber,
        expiryDate: d.expiryDate,
        branchId: existing?.branchId ?? activeBranch?.id,
        image: existing?.image || '',
      };
    });

    setProducts((prev) => {
      const mergedMap = new Map(prev.map((p) => [p.id, p]));
      for (const item of toUpsert) {
        mergedMap.set(item.id, item);
      }
      return Array.from(mergedMap.values());
    });

    recordAudit(
      'stock_adjustment',
      `CSV bulk imported ${toUpsert.length} product(s)`,
      'Inventory CSV import'
    );

    bulkUpsertProductsRecord(user.id, toUpsert).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleBulkUpdateProducts = (ids: string[], patch: Partial<Product>) => {
    if (!user || ids.length === 0 || !guardAction('inventory.write')) return;
    const idSet = new Set(ids);
    const modified: Product[] = [];
    for (const p of products) {
      if (!idSet.has(p.id)) continue;
      modified.push({
        ...p,
        ...patch,
        stock: patch.stock !== undefined ? Math.max(0, roundQuantity(patch.stock)) : p.stock,
      });
    }
    if (modified.length === 0) return;
    const modifiedById = new Map(modified.map((m) => [m.id, m]));
    setProducts((prev) => prev.map((p) => modifiedById.get(p.id) ?? p));
    recordAudit(
      'price_change',
      `Bulk updated ${modified.length} product(s)`,
      Object.keys(patch).join(', ')
    );
    bulkUpsertProductsRecord(user.id, modified).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  // Udhaar / Khata Handlers
  const handleAddUdhaarCustomer = ({
    name,
    phone,
    notes,
    openingBalance,
    reminderSchedule,
    dueDate,
    creditLimit,
    discountPercent,
    whatsappOptIn,
  }: {
    name: string;
    phone: string;
    notes: string;
    openingBalance: number;
    reminderSchedule?: ReminderSchedule;
    dueDate?: string;
    creditLimit?: number;
    discountPercent?: number;
    whatsappOptIn?: boolean;
  }): UdhaarCustomer => {
    const nowIso = new Date().toISOString();
    const prefix = user?.id.slice(0, 8) ?? 'shop';
    const customer: UdhaarCustomer = {
      id: `${prefix}-khata-${Date.now()}`,
      name,
      phone,
      notes,
      creditLimit,
      discountPercent,
      reminderSchedule: reminderSchedule ?? 'none',
      dueDate: dueDate || undefined,
      whatsappOptIn: whatsappOptIn !== false,
      createdAt: nowIso,
    };
    setUdhaarCustomers((prev) => [customer, ...prev]);

    let openingEntry: UdhaarEntry | undefined;
    if (openingBalance > 0) {
      openingEntry = {
        id: `${prefix}-ue-${Date.now()}-open`,
        customerId: customer.id,
        type: 'credit',
        amount: openingBalance,
        note: lang === 'ur' ? 'ابتدائی کھاتہ بیلنس' : 'Opening Udhaar balance',
        createdAt: nowIso,
      };
      setUdhaarEntries((prev) => [...prev, openingEntry!]);
    }

    if (user) {
      insertUdhaarCustomerRecord(user.id, customer, openingEntry).then(
        (syncErr) => {
          if (syncErr) setCloudSyncError(syncErr);
        }
      );
    }

    return customer;
  };

  const handleUpdateUdhaarCustomer = (updated: UdhaarCustomer) => {
    setUdhaarCustomers((prev) =>
      prev.map((c) => (c.id === updated.id ? updated : c))
    );
    if (user) {
      updateUdhaarCustomerRecord(user.id, updated).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  const handleAddUdhaarEntry = ({
    customerId,
    type,
    amount,
    note,
  }: {
    customerId: string;
    type: UdhaarEntryType;
    amount: number;
    note: string;
  }) => {
    const prefix = user?.id.slice(0, 8) ?? 'shop';
    const entry: UdhaarEntry = {
      id: `${prefix}-ue-${Date.now()}`,
      customerId,
      type,
      amount,
      note,
      createdAt: new Date().toISOString(),
    };
    setUdhaarEntries((prev) => [...prev, entry]);
    if (user) {
      insertUdhaarEntryRecord(user.id, entry).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  // Phase 2: Vendors, Purchases & Inventory Adjustment Handlers
  const handleAddVendor = ({
    name,
    company,
    phone,
    address,
    balance,
  }: {
    name: string;
    company: string;
    phone: string;
    address: string;
    balance: number;
  }): Vendor => {
    const created: Vendor = {
      id: generateUuid(),
      name,
      company,
      phone,
      address,
      balance: Math.max(0, balance),
      createdAt: new Date().toISOString(),
    };
    if (!guardAction('vendors.write')) return created;
    setVendors((prev) => [created, ...prev]);
    if (user) {
      upsertVendorRecord(user.id, created).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
    return created;
  };

  const handleUpdateVendor = (updated: Vendor) => {
    if (!guardAction('vendors.write')) return;
    setVendors((prev) =>
      prev.map((v) => (v.id === updated.id ? updated : v))
    );
    if (user) {
      upsertVendorRecord(user.id, updated).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  const handleRecordVendorPayment = (
    vendorId: string,
    amount: number,
    paymentMethod: SupplierPayment['paymentMethod'] = 'cash',
    note = '',
    purchaseId?: string
  ) => {
    if (!guardAction('vendors.write')) return;
    const target = vendors.find((v) => v.id === vendorId);
    if (!target || amount <= 0) return;

    const updated: Vendor = {
      ...target,
      balance: Math.max(0, roundCurrency(target.balance - amount)),
    };
    setVendors((prev) =>
      prev.map((v) => (v.id === vendorId ? updated : v))
    );

    const paymentEntry: SupplierPayment = {
      id: generateUuid(),
      vendorId,
      purchaseId,
      amount: roundCurrency(amount),
      paymentMethod,
      note: note.trim() || `Payment to ${target.name}`,
      employeeName: activeEmployee?.name || 'Admin',
      createdAt: new Date().toISOString(),
    };
    updateExtended((prev) => ({
      ...prev,
      supplierPayments: [paymentEntry, ...prev.supplierPayments],
    }));

    if (user) {
      upsertVendorRecord(user.id, updated).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  const handleReceiveInventory = ({
    vendorId,
    invoiceNumber,
    paidAmount,
    note,
    status = 'received',
    lines,
  }: {
    vendorId: string;
    invoiceNumber: string;
    paidAmount: number;
    note: string;
    status?: PurchaseOrderStatus;
    lines: DraftPurchaseLine[];
  }): PurchaseRecord | null => {
    if (!user || lines.length === 0 || !guardAction('purchases.write')) return null;
    const vendor = vendors.find((v) => v.id === vendorId);
    if (!vendor) return null;

    const nowIso = new Date().toISOString();
    const purchaseId = generateUuid();

    const items: PurchaseItem[] = lines.map((line) => {
      const prod = products.find((p) => p.id === line.productId);
      const qty = roundQuantity(line.quantity);
      return {
        id: generateUuid(),
        purchaseId,
        productId: line.productId,
        productName: line.productName,
        sku: line.sku,
        sellingUnit: normalizeSellingUnit(line.sellingUnit ?? prod?.sellingUnit),
        quantity: qty,
        unitCost: line.unitCost,
        lineTotal: roundCurrency(qty * line.unitCost),
        batchNumber: line.batchNumber,
        expiryDate: line.expiryDate,
      };
    });

    const totalAmount = roundCurrency(
      items.reduce((sum, item) => sum + item.lineTotal, 0)
    );
    const cleanPaid = Math.max(0, paidAmount);
    const balanceDue = Math.max(0, roundCurrency(totalAmount - cleanPaid));

    const purchase: PurchaseRecord = {
      id: purchaseId,
      vendorId: vendor.id,
      vendorName: vendor.company
        ? `${vendor.name} (${vendor.company})`
        : vendor.name,
      invoiceNumber,
      status,
      branchId: activeBranch?.id,
      totalAmount,
      paidAmount: cleanPaid,
      balanceDue,
      note,
      items,
      createdAt: nowIso,
    };

    const shouldReceiveStockNow = status === 'received' || status === 'partial';
    const qtyByProd = new Map<string, number>();
    const costByProd = new Map<string, number>();
    const batchByProd = new Map<string, string | undefined>();
    const expiryByProd = new Map<string, string | undefined>();
    for (const item of items) {
      qtyByProd.set(
        item.productId,
        roundQuantity((qtyByProd.get(item.productId) ?? 0) + item.quantity)
      );
      costByProd.set(item.productId, item.unitCost);
      if (item.batchNumber) batchByProd.set(item.productId, item.batchNumber);
      if (item.expiryDate) expiryByProd.set(item.productId, item.expiryDate);
    }

    const updatedProducts = products.map((prod) => {
      const addedQty = qtyByProd.get(prod.id);
      if (!addedQty) return prod;
      const latestCost = costByProd.get(prod.id) ?? prod.cost;
      const nextWithStock = shouldReceiveStockNow
        ? applyProductStockDelta(prod, addedQty, activeBranch?.id)
        : prod;
      return {
        ...nextWithStock,
        cost: latestCost,
        batchNumber: batchByProd.get(prod.id) ?? prod.batchNumber,
        expiryDate: expiryByProd.get(prod.id) ?? prod.expiryDate,
      };
    });

    const updatedVendor: Vendor = {
      ...vendor,
      balance: roundCurrency(vendor.balance + balanceDue),
    };

    setPurchases((prev) => [purchase, ...prev]);
    setProducts(updatedProducts);
    setVendors((prev) =>
      prev.map((v) => (v.id === updatedVendor.id ? updatedVendor : v))
    );

    if (cleanPaid > 0) {
      const paymentEntry: SupplierPayment = {
        id: generateUuid(),
        vendorId: vendor.id,
        purchaseId: purchase.id,
        amount: cleanPaid,
        paymentMethod: 'cash',
        note: `Advance/payment on ${invoiceNumber}`,
        employeeName: activeEmployee?.name || 'Admin',
        createdAt: nowIso,
      };
      updateExtended((prev) => ({
        ...prev,
        supplierPayments: [paymentEntry, ...prev.supplierPayments],
      }));
    }

    insertPurchaseRecord(user.id, purchase, updatedProducts, updatedVendor).then(
      (syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      }
    );

    return purchase;
  };

  const handleUpdatePurchaseStatus = (
    purchaseId: string,
    nextStatus: PurchaseOrderStatus
  ) => {
    if (!user || !guardAction('purchases.write')) return;
    const target = purchases.find((p) => p.id === purchaseId);
    if (!target) return;

    const wasOrdered = target.status === 'ordered';
    const becomesReceived = nextStatus === 'received';
    let modifiedProducts: Product[] | undefined;

    if (wasOrdered && becomesReceived) {
      const qtyMap = new Map<string, number>();
      for (const item of target.items) {
        qtyMap.set(
          item.productId,
          roundQuantity((qtyMap.get(item.productId) ?? 0) + item.quantity)
        );
      }
      modifiedProducts = products.map((p) => {
        const added = qtyMap.get(p.id);
        if (!added) return p;
        return applyProductStockDelta(p, added, target.branchId ?? activeBranch?.id);
      });
      setProducts(modifiedProducts);
    }

    const updatedPurchase: PurchaseRecord = {
      ...target,
      status: nextStatus,
    };
    setPurchases((prev) =>
      prev.map((p) => (p.id === purchaseId ? updatedPurchase : p))
    );
    updatePurchaseRecordCompat(
      user.id,
      updatedPurchase,
      modifiedProducts?.filter((p) =>
        target.items.some((it) => it.productId === p.id)
      )
    ).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handlePurchaseReturn = ({
    purchaseId,
    items,
    reason,
  }: {
    purchaseId: string;
    items: { productId: string; quantity: number }[];
    reason: string;
  }) => {
    if (!user || !guardAction('purchases.write')) return;
    const target = purchases.find((p) => p.id === purchaseId);
    if (!target) return;

    const reqMap = new Map(
      items.filter((i) => i.quantity > 0).map((i) => [i.productId, i.quantity])
    );
    if (reqMap.size === 0) return;

    const returnedItems: PurchaseItem[] = [];
    let returnValue = 0;

    for (const pi of target.items) {
      const reqQty = roundQuantity(reqMap.get(pi.productId) ?? 0);
      const qtyToReturn = Math.min(pi.quantity, reqQty);
      if (qtyToReturn <= 0) continue;
      const lineAmt = roundCurrency(qtyToReturn * pi.unitCost);
      returnValue = roundCurrency(returnValue + lineAmt);
      returnedItems.push({
        ...pi,
        quantity: qtyToReturn,
        lineTotal: lineAmt,
      });
    }
    if (returnedItems.length === 0) return;

    const deductMap = new Map(
      returnedItems.map((it) => [it.productId, it.quantity])
    );
    const updatedProducts = products.map((p) => {
      const sub = deductMap.get(p.id) ?? 0;
      if (sub <= 0) return p;
      return applyProductStockDelta(p, -sub, target.branchId ?? activeBranch?.id);
    });

    const targetVendor = vendors.find((v) => v.id === target.vendorId);
    const updatedVendor = targetVendor
      ? {
          ...targetVendor,
          balance: Math.max(0, roundCurrency(targetVendor.balance - returnValue)),
        }
      : undefined;

    const updatedPurchase: PurchaseRecord = {
      ...target,
      status: 'returned',
      returnedAmount: roundCurrency((target.returnedAmount ?? 0) + returnValue),
      balanceDue: Math.max(0, roundCurrency(target.balanceDue - returnValue)),
    };

    const returnRecord: PurchaseReturnRecord = {
      id: generateUuid(),
      purchaseId: target.id,
      vendorId: target.vendorId,
      vendorName: target.vendorName,
      invoiceNumber: target.invoiceNumber,
      branchId: activeBranch?.id,
      items: returnedItems,
      totalAmount: returnValue,
      reason: reason || 'Supplier return',
      employeeName: activeEmployee?.name || 'Admin',
      createdAt: new Date().toISOString(),
    };

    setPurchases((prev) =>
      prev.map((p) => (p.id === purchaseId ? updatedPurchase : p))
    );
    setProducts(updatedProducts);
    if (updatedVendor) {
      setVendors((prev) =>
        prev.map((v) => (v.id === updatedVendor.id ? updatedVendor : v))
      );
    }
    updateExtended((prev) => ({
      ...prev,
      purchaseReturns: [returnRecord, ...prev.purchaseReturns],
    }));

    recordAudit(
      'stock_adjustment',
      `Returned supplier items on PO ${target.invoiceNumber}`,
      reason || `Value Rs. ${returnValue}`,
      {
        targetId: target.id,
        targetName: target.invoiceNumber,
      }
    );

    updatePurchaseRecordCompat(
      user.id,
      updatedPurchase,
      updatedProducts.filter((p) => deductMap.has(p.id)),
      updatedVendor
    ).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleRecordInventoryAdjustment = ({
    productId,
    adjustmentType,
    quantityChange,
    reason,
  }: {
    productId: string;
    adjustmentType: AdjustmentType;
    quantityChange: number;
    reason: string;
  }) => {
    if (!user || quantityChange === 0 || !guardAction('inventory.write')) return;
    const product = products.find((p) => p.id === productId);
    if (!product) return;

    const previousStock = roundQuantity(product.stock);
    const newStock = Math.max(0, roundQuantity(previousStock + quantityChange));
    const actualDelta = roundQuantity(newStock - previousStock);

    const updatedProduct = applyProductStockDelta(
      product,
      actualDelta,
      activeBranch?.id
    );

    const adjustment: InventoryAdjustment = {
      id: generateUuid(),
      productId: product.id,
      productName: lang === 'ur' ? product.nameUr : product.nameEn,
      sku: product.sku,
      sellingUnit: normalizeSellingUnit(product.sellingUnit),
      branchId: activeBranch?.id,
      adjustmentType,
      quantityChange: actualDelta,
      previousStock,
      newStock,
      reason,
      actorName: activeEmployee?.name || 'Admin',
      createdAt: new Date().toISOString(),
    };

    setProducts((prev) =>
      prev.map((p) => (p.id === updatedProduct.id ? updatedProduct : p))
    );
    setInventoryAdjustments((prev) => [adjustment, ...prev]);

    recordAudit(
      'stock_adjustment',
      `${adjustmentType}: ${product.nameEn}`,
      `${previousStock} → ${newStock} (${reason})`,
      {
        targetId: product.id,
        targetName: product.nameEn,
        previousValue: String(previousStock),
        newValue: String(newStock),
      }
    );

    insertInventoryAdjustmentRecord(user.id, adjustment, updatedProduct).then(
      (syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      }
    );
  };

  // Phase 3: Customers, Staff & Permissions, Store Settings Handlers
  const handleAddCustomer = ({
    name,
    phone,
    address,
    balance,
    creditLimit,
    discountPercent,
    whatsappOptIn,
  }: {
    name: string;
    phone: string;
    address: string;
    balance: number;
    creditLimit?: number;
    discountPercent?: number;
    whatsappOptIn?: boolean;
  }): Customer => {
    const created: Customer = {
      id: generateUuid(),
      name,
      phone,
      address,
      balance: Math.max(0, balance),
      creditLimit,
      discountPercent,
      whatsappOptIn: whatsappOptIn !== false,
      createdAt: new Date().toISOString(),
    };
    setCustomers((prev) => [created, ...prev]);
    if (user) {
      upsertCustomerRecord(user.id, created).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
    return created;
  };

  const handleUpdateCustomer = (updated: Customer) => {
    setCustomers((prev) =>
      prev.map((c) => (c.id === updated.id ? updated : c))
    );
    if (user) {
      upsertCustomerRecord(user.id, updated).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  const handleDeleteCustomer = (customerId: string) => {
    if (!user || !guardAction('customers.delete')) return;
    setCustomers((prev) => prev.filter((c) => c.id !== customerId));
    deleteCustomerRecord(user.id, customerId).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleRecordCustomerPayment = (customerId: string, amount: number) => {
    const target = customers.find((c) => c.id === customerId);
    if (!target || amount <= 0) return;

    const updated: Customer = {
      ...target,
      balance: Math.max(0, roundCurrency(target.balance - amount)),
    };
    setCustomers((prev) =>
      prev.map((c) => (c.id === customerId ? updated : c))
    );
    if (user) {
      upsertCustomerRecord(user.id, updated).then((syncErr) => {
        if (syncErr) setCloudSyncError(syncErr);
      });
    }
  };

  const handleSaveEmployee = async ({
    id,
    name,
    phone,
    role,
    pin,
    isActive,
    branchId,
    shiftAssignment,
    customPermissions,
  }: {
    id?: string;
    name: string;
    phone: string;
    role: EmployeeRole;
    pin?: string;
    isActive: boolean;
    branchId?: string;
    shiftAssignment?: string;
    customPermissions?: string[];
  }): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    if (!guardAction('staff.manage')) return t.rbacUnauthorizedError;

    const maxEmployeesLimit = subscription?.maxEmployees ?? 15;
    if (!id && employees.length >= maxEmployeesLimit) {
      return t.employeeLimitReachedMsg;
    }

    const prefix = user.id.slice(0, 8);
    const existing = id ? employees.find((e) => e.id === id) : undefined;
    const empId = existing?.id ?? `${prefix}-emp-${Date.now()}`;
    const createdAt = existing?.createdAt ?? new Date().toISOString();

    const { employee, error } = await saveEmployeeRecord(user.id, {
      id: empId,
      name,
      phone,
      role,
      pin,
      isActive,
      branchId,
      shiftAssignment,
      customPermissions,
      createdAt,
    });

    if (error || !employee) {
      return error || 'Failed to save staff member.';
    }

    if (
      existing &&
      JSON.stringify(existing.customPermissions ?? []) !==
        JSON.stringify(customPermissions ?? [])
    ) {
      recordAudit(
        'permission_change',
        `Updated custom permissions for ${employee.name}`,
        (customPermissions ?? []).join(', ') || 'Default role permissions',
        { targetId: employee.id, targetName: employee.name }
      );
    }

    setEmployees((prev) =>
      existing
        ? prev.map((e) => (e.id === employee.id ? employee : e))
        : [...prev, employee]
    );
    if (!staffPinLockEnabled && !staffSession && employee.isActive && isEffectiveOnline) {
      void ensureOwnerStaffRlsSession();
    }
    return null;
  };

  const handleDeleteEmployee = async (employeeId: string): Promise<string | null> => {
    if (!user) return 'Not signed in.';
    if (!guardAction('staff.manage')) return t.rbacUnauthorizedError;

    const err = await deleteEmployeeRecord(user.id, employeeId);
    if (err) return err;

    setEmployees((prev) => prev.filter((e) => e.id !== employeeId));
    return null;
  };

  const handleSaveStoreSettings = (nextSettings: StoreSettings) => {
    if (!user || !guardAction('settings.write')) return;
    setStoreSettings(nextSettings);
    upsertStoreSettingsRecord(user.id, nextSettings).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleToggleStaffPinLock = async (enabled: boolean) => {
    if (!user || !guardAction('settings.write')) return;
    const nextSettings: StoreSettings = {
      ...storeSettings,
      staffPinLockEnabled: enabled,
    };
    setStoreSettings(nextSettings);
    const syncErr = await upsertStoreSettingsRecord(user.id, nextSettings);
    if (syncErr) {
      setCloudSyncError(syncErr);
    }

    if (enabled) {
      saveStoredStaffSession(user.id, null);
      setStaffSession(null);
      setActiveEmployeeId(null);
      setPendingSwitchEmployeeId(null);
      setIsScreenLocked(true);
      recordAudit(
        'permission_change',
        'Enabled Staff PIN / Register Lock',
        adminConfigured ? 'PIN lock activated for register' : 'Initial Admin PIN setup required'
      );
      return;
    }

    setIsScreenLocked(false);
    setShowStaffModal(false);
    setPendingSwitchEmployeeId(null);
    setRbacNotice(null);
    recordAudit(
      'permission_change',
      'Disabled Staff PIN / Register Lock',
      'Direct POS access restored without PIN prompt'
    );
    if (isEffectiveOnline && employees.some((e) => e.isActive)) {
      await ensureOwnerStaffRlsSession();
    }
  };

  // Phase 5: Daily Shop Expenses & SaaS Subscription Handlers
  const handleAddExpense = (payload: Omit<ExpenseRecord, 'id' | 'createdAt'>) => {
    if (!user || !guardAction('expenses.write')) return;
    const created: ExpenseRecord = {
      ...payload,
      branchId: payload.branchId ?? activeBranch?.id,
      approvalStatus:
        payload.approvalStatus ?? (activeRole === 'admin' ? 'approved' : 'pending'),
      approvedBy:
        payload.approvalStatus === 'approved' || activeRole === 'admin'
          ? activeEmployee?.name || 'Admin'
          : undefined,
      id: generateUuid(),
      createdAt: new Date().toISOString(),
    };
    setExpenses((prev) => [created, ...prev]);

    if (created.paidFromDrawer && activeShift && created.amount > 0) {
      const movement: CashDrawerMovement = {
        id: generateUuid(),
        shiftId: activeShift.id,
        branchId: activeBranch?.id,
        type: 'expense',
        amount: created.amount,
        note: created.title,
        employeeId: activeEmployee?.id || user.id,
        employeeName: activeEmployee?.name || 'Staff',
        createdAt: new Date().toISOString(),
      };
      updateExtended((prev) => ({
        ...prev,
        cashShifts: prev.cashShifts.map((s) =>
          s.id !== activeShift.id
            ? s
            : {
                ...s,
                expenseTotal: roundCurrency(s.expenseTotal + created.amount),
                expectedCash: Math.max(0, roundCurrency(s.expectedCash - created.amount)),
                movements: [movement, ...s.movements],
              }
        ),
      }));
    }

    upsertExpenseRecord(user.id, created).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleUpdateExpense = (updated: ExpenseRecord) => {
    if (!user) return;
    const prevExp = expenses.find((e) => e.id === updated.id);
    const isApprovalAction =
      prevExp && prevExp.approvalStatus !== updated.approvalStatus;
    if (isApprovalAction) {
      if (!guardAction('expenses.approve')) return;
    } else if (!guardAction('expenses.write')) {
      return;
    }
    const finalUpdated: ExpenseRecord = isApprovalAction
      ? {
          ...updated,
          approvedBy: activeEmployee?.name || 'Manager',
        }
      : updated;
    setExpenses((prev) =>
      prev.map((e) => (e.id === finalUpdated.id ? finalUpdated : e))
    );
    upsertExpenseRecord(user.id, finalUpdated).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  const handleDeleteExpense = (expenseId: string) => {
    if (!user || !guardAction('expenses.write')) return;
    setExpenses((prev) => prev.filter((e) => e.id !== expenseId));
    deleteExpenseRecord(user.id, expenseId).then((syncErr) => {
      if (syncErr) setCloudSyncError(syncErr);
    });
  };

  // Phase 2 & 10 & 15: Cash Drawer Shifts, Multi-Branch Transfers & Backup/Restore
  const handleOpenShift = (openingCash: number, branchId?: string) => {
    if (!user || !guardAction('shifts.manage')) return;
    if (activeShift) return;
    const nowIso = new Date().toISOString();
    const shiftId = generateUuid();
    const cleanOpening = Math.max(0, roundCurrency(openingCash));
    const openingMovement: CashDrawerMovement = {
      id: generateUuid(),
      shiftId,
      branchId: branchId || activeBranch?.id,
      type: 'opening',
      amount: cleanOpening,
      note: 'Shift opening float',
      employeeId: activeEmployee?.id || user.id,
      employeeName: activeEmployee?.name || 'Cashier',
      createdAt: nowIso,
    };
    const newShift: CashShift = {
      id: shiftId,
      branchId: branchId || activeBranch?.id,
      cashierId: activeEmployee?.id || user.id,
      cashierName: activeEmployee?.name || user.shopName || 'Cashier',
      startedAt: nowIso,
      status: 'open',
      openingCash: cleanOpening,
      expectedCash: cleanOpening,
      cashSalesTotal: 0,
      cashRefundsTotal: 0,
      cashInTotal: 0,
      cashOutTotal: 0,
      expenseTotal: 0,
      movements: [openingMovement],
    };
    updateExtended((prev) => ({
      ...prev,
      cashShifts: [newShift, ...prev.cashShifts],
    }));
    recordAudit(
      'shift',
      `Opened cash shift with float Rs. ${cleanOpening}`,
      newShift.cashierName
    );
  };

  const handleDrawerMovement = (
    type: 'cash_in' | 'cash_out',
    amount: number,
    note: string
  ) => {
    if (!user || !activeShift || amount <= 0 || !guardAction('shifts.manage')) return;
    const cleanAmount = roundCurrency(amount);
    const movement: CashDrawerMovement = {
      id: generateUuid(),
      shiftId: activeShift.id,
      branchId: activeShift.branchId,
      type,
      amount: cleanAmount,
      note: note.trim() || (type === 'cash_in' ? 'Cash added' : 'Cash removed'),
      employeeId: activeEmployee?.id || user.id,
      employeeName: activeEmployee?.name || 'Cashier',
      createdAt: new Date().toISOString(),
    };
    updateExtended((prev) => ({
      ...prev,
      cashShifts: prev.cashShifts.map((s) =>
        s.id !== activeShift.id
          ? s
          : {
              ...s,
              cashInTotal:
                type === 'cash_in' ? roundCurrency(s.cashInTotal + cleanAmount) : s.cashInTotal,
              cashOutTotal:
                type === 'cash_out' ? roundCurrency(s.cashOutTotal + cleanAmount) : s.cashOutTotal,
              expectedCash: Math.max(
                0,
                roundCurrency(
                  type === 'cash_in' ? s.expectedCash + cleanAmount : s.expectedCash - cleanAmount
                )
              ),
              movements: [movement, ...s.movements],
            }
      ),
    }));
    recordAudit(
      'drawer_movement',
      `${type === 'cash_in' ? 'Cash In' : 'Cash Out'}: Rs. ${cleanAmount}`,
      movement.note
    );
  };

  const handleCloseShift = (actualCash: number, note: string) => {
    if (!user || !activeShift || !guardAction('shifts.close')) return;
    const cleanActual = Math.max(0, roundCurrency(actualCash));
    const diff = roundCurrency(cleanActual - activeShift.expectedCash);
    const nowIso = new Date().toISOString();
    const closingMove: CashDrawerMovement = {
      id: generateUuid(),
      shiftId: activeShift.id,
      branchId: activeShift.branchId,
      type: 'closing',
      amount: cleanActual,
      note: note.trim() || `Shift closed (diff Rs. ${diff})`,
      employeeId: activeEmployee?.id || user.id,
      employeeName: activeEmployee?.name || 'Manager',
      createdAt: nowIso,
    };
    updateExtended((prev) => ({
      ...prev,
      cashShifts: prev.cashShifts.map((s) =>
        s.id !== activeShift.id
          ? s
          : {
              ...s,
              status: 'closed',
              closedAt: nowIso,
              actualCash: cleanActual,
              cashDifference: diff,
              closedById: activeEmployee?.id || user.id,
              closedByName: activeEmployee?.name || 'Manager',
              closingNote: note.trim(),
              movements: [closingMove, ...s.movements],
            }
      ),
    }));
    recordAudit(
      'shift',
      `Closed shift (${activeShift.cashierName})`,
      `Expected Rs. ${activeShift.expectedCash}, Counted Rs. ${cleanActual}, Diff Rs. ${diff}`
    );
  };

  const handleSelectBranch = (branchId: string) => {
    updateExtended((prev) => ({ ...prev, activeBranchId: branchId }));
  };

  const handleSaveBranch = (
    payload: Omit<Branch, 'id' | 'createdAt'> & { id?: string }
  ) => {
    if (!user || !guardAction('branches.manage')) return;
    const limit = subscription?.maxBranches ?? 3;
    if (!payload.id && extendedModules.branches.length >= limit) {
      setRbacNotice(t.branchLimitReachedMsg);
      return;
    }
    if (payload.id) {
      updateExtended((prev) => ({
        ...prev,
        branches: prev.branches.map((b) =>
          b.id === payload.id ? { ...b, ...payload } : b
        ),
      }));
    } else {
      const created: Branch = {
        ...payload,
        id: generateUuid(),
        createdAt: new Date().toISOString(),
      };
      updateExtended((prev) => ({
        ...prev,
        branches: [...prev.branches, created],
      }));
    }
  };

  const handleCreateTransfer = (payload: {
    fromBranchId: string;
    toBranchId: string;
    productId: string;
    quantity: number;
    note: string;
  }) => {
    if (!user) return;
    const prod = products.find((p) => p.id === payload.productId);
    const fromBr = extendedModules.branches.find((b) => b.id === payload.fromBranchId);
    const toBr = extendedModules.branches.find((b) => b.id === payload.toBranchId);
    if (!prod || !fromBr || !toBr || payload.quantity <= 0) return;

    const transfer: StockTransfer = {
      id: generateUuid(),
      fromBranchId: fromBr.id,
      fromBranchName: fromBr.name,
      toBranchId: toBr.id,
      toBranchName: toBr.name,
      status: 'pending',
      items: [
        {
          productId: prod.id,
          sku: prod.sku,
          nameEn: prod.nameEn,
          nameUr: prod.nameUr,
          quantity: roundQuantity(payload.quantity),
          sellingUnit: normalizeSellingUnit(prod.sellingUnit),
        },
      ],
      requestedBy: activeEmployee?.name || 'Staff',
      note: payload.note,
      createdAt: new Date().toISOString(),
    };
    updateExtended((prev) => ({
      ...prev,
      stockTransfers: [transfer, ...prev.stockTransfers],
    }));
    recordAudit(
      'transfer',
      `Requested stock transfer ${fromBr.name} → ${toBr.name}`,
      `${payload.quantity} ${prod.sellingUnit} ${prod.nameEn}`
    );
  };

  const handleUpdateTransferStatus = (
    transferId: string,
    status: 'completed' | 'rejected'
  ) => {
    if (!user || !guardAction('transfers.approve')) return;
    const target = extendedModules.stockTransfers.find((tr) => tr.id === transferId);
    if (!target || target.status !== 'pending') return;

    const nowIso = new Date().toISOString();
    if (status === 'completed') {
      const updatedProducts: Product[] = products.map((p) => {
        const line = target.items.find((it) => it.productId === p.id);
        if (!line) return p;
        const currentMap = { ...(p.branchStock || { [target.fromBranchId]: p.stock }) };
        const fromAvail = currentMap[target.fromBranchId] ?? p.stock;
        const toAvail = currentMap[target.toBranchId] ?? 0;
        currentMap[target.fromBranchId] = Math.max(
          0,
          roundQuantity(fromAvail - line.quantity)
        );
        currentMap[target.toBranchId] = roundQuantity(toAvail + line.quantity);
        return {
          ...p,
          branchStock: currentMap,
        };
      });
      setProducts(updatedProducts);
      const changed = updatedProducts.filter((p) =>
        target.items.some((it) => it.productId === p.id)
      );
      if (changed.length > 0) {
        bulkUpsertProductsRecord(user.id, changed).then((syncErr) => {
          if (syncErr) setCloudSyncError(syncErr);
        });
      }
    }

    updateExtended((prev) => ({
      ...prev,
      stockTransfers: prev.stockTransfers.map((tr) =>
        tr.id === transferId
          ? {
              ...tr,
              status,
              approvedBy: activeEmployee?.name || 'Manager',
              completedAt: status === 'completed' ? nowIso : undefined,
            }
          : tr
      ),
    }));
    recordAudit(
      'transfer',
      `Stock transfer ${status}`,
      `${target.fromBranchName} → ${target.toBranchName}`
    );
  };

  const handleDownloadBackup = () => {
    if (!user || !guardAction('backup.manage')) return;
    const json = buildWorkspaceBackupJson({
      userId: user.id,
      shopName: storeSettings.storeName || user.shopName || 'Khaas Retail',
      workspace: {
        products,
        orders,
        udhaarCustomers,
        udhaarEntries,
        vendors,
        purchases,
        inventoryAdjustments,
        customers,
        employees,
        expenses,
        storeSettings,
      },
      extended: extendedModules,
    });
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `smartbitz-pos-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    recordAudit('backup', 'Exported full POS JSON backup', `${products.length} products, ${orders.length} orders`);
  };

  const handleRestoreBackupJson = (
    rawJson: string
  ): { ok: boolean; error?: string } => {
    if (!user || !guardAction('backup.manage')) {
      return { ok: false, error: t.rbacUnauthorizedError };
    }
    const parsed = parseWorkspaceBackupJson(rawJson);
    if (!parsed.valid) {
      return { ok: false, error: parsed.error };
    }
    const restoredWs = restoreWorkspaceSnapshotLocally(
      user.id,
      parsed.payload.workspace
    );
    applyWorkspaceData(user.id, restoredWs);
    saveExtendedModules(user.id, parsed.payload.extended);
    setExtendedModules(parsed.payload.extended);
    recordAudit(
      'backup',
      'Restored workspace snapshot from JSON backup',
      `Exported at ${parsed.payload.exportedAt}`
    );
    return { ok: true };
  };

  const handleRefreshSubscriptionStatus = async () => {
    if (!user) return;
    setCheckingSubscription(true);
    try {
      const res = await ensureUserSubscription(
        user.id,
        user.email,
        storeSettings.storeName || user.shopName
      );
      setSubscription(res.subscription);
      if (res.syncError) setCloudSyncError(res.syncError);
    } finally {
      setCheckingSubscription(false);
    }
  };

  const handleRefreshAllSubscriptions = async () => {
    if (!user || !isSuperAdmin) return;
    setLoadingAllSubs(true);
    try {
      const res = await fetchAllSubscriptions();
      setAllSubscriptions(res.subscriptions);
      setSaasAuditLogs(res.auditLogs ?? []);
      if (res.error) setCloudSyncError(res.error);
    } finally {
      setLoadingAllSubs(false);
    }
  };

  const handleAdminSubscriptionAction = async (
    sub: SubscriptionRecord,
    action: AdminSubscriptionAction,
    options?: { suspendedReason?: string }
  ) => {
    if (!user || !isSuperAdmin) return;
    setUpdatingSubUserId(sub.userId);
    try {
      const res = await adminUpdateSubscription(sub.userId, action, sub, options);
      setAllSubscriptions((prev) =>
        prev.map((item) => (item.userId === sub.userId ? res.updated : item))
      );
      if (res.auditLog) {
        setSaasAuditLogs((prev) => [res.auditLog!, ...prev].slice(0, 100));
      }
      if (sub.userId === user.id) {
        setSubscription(res.updated);
      }
      if (res.error) setCloudSyncError(res.error);
    } finally {
      setUpdatingSubUserId(null);
    }
  };

  const handleAdminUpdateSubscriptionMeta = async (
    sub: SubscriptionRecord,
    patch: {
      planName?: string;
      maxBranches?: number;
      maxEmployees?: number;
      status?: ShopSubscriptionStatus;
      suspendedReason?: string;
      paymentEntry?: SubscriptionPaymentEntry;
      featureFlags?: SubscriptionRecord['featureFlags'];
      aiDailyLimit?: number | null;
    }
  ) => {
    if (!user || !isSuperAdmin) return;
    setUpdatingSubUserId(sub.userId);
    try {
      const res = await adminUpdateSubscriptionMeta(sub.userId, patch, sub);
      setAllSubscriptions((prev) =>
        prev.map((item) => (item.userId === sub.userId ? res.updated : item))
      );
      if (res.auditLog) {
        setSaasAuditLogs((prev) => [res.auditLog!, ...prev].slice(0, 100));
      }
      if (sub.userId === user.id) {
        setSubscription(res.updated);
      }
      if (res.error) setCloudSyncError(res.error);
    } finally {
      setUpdatingSubUserId(null);
    }
  };

  const handleVerifyStaffPin = async (
    pin: string,
    targetEmployeeId?: string
  ): Promise<{ ok: boolean; error?: string }> => {
    if (!user) return { ok: false, error: 'Not signed in.' };
    const result = await verifyStaffPinRecord(user.id, pin, targetEmployeeId);
    if (!result.ok || !result.token || !result.employeeId || !result.role || !result.expiresAt) {
      return { ok: false, error: result.error || t.invalidPinError };
    }

    const nextSession: StaffSessionInfo = {
      token: result.token,
      employeeId: result.employeeId,
      role: result.role,
      expiresAt: result.expiresAt,
    };
    saveStoredStaffSession(user.id, nextSession);
    setStaffSession(nextSession);
    setActiveEmployeeId(result.employeeId);
    setPendingSwitchEmployeeId(null);
    setIsScreenLocked(false);
    setShowStaffModal(false);
    setRbacNotice(null);

    const switchedEmp = employees.find((e) => e.id === result.employeeId);
    if (switchedEmp) {
      recordEmployeeActivity(
        switchedEmp.id,
        switchedEmp.name,
        result.role,
        activeEmployee ? 'pin_switch' : 'login'
      );
    }

    if (!canAccessTab(result.role, activeTab, isSuperAdmin)) {
      setActiveTab('pos');
    }
    return { ok: true };
  };

  const handleSetupInitialAdmin = async (payload: {
    name: string;
    phone: string;
    pin: string;
  }): Promise<{ ok: boolean; error?: string }> => {
    if (!user) return { ok: false, error: 'Not signed in.' };
    const result = await setupInitialAdminRecord(user.id, payload);
    if (!result.ok || !result.employee || !result.session) {
      return { ok: false, error: result.error || 'Failed to create initial Admin PIN.' };
    }

    const createdEmployee = result.employee;
    const nextSession = result.session;

    setEmployees((prev) =>
      prev.some((e) => e.id === createdEmployee.id)
        ? prev.map((e) => (e.id === createdEmployee.id ? createdEmployee : e))
        : [...prev, createdEmployee]
    );
    saveStoredStaffSession(user.id, nextSession);
    setStaffSession(nextSession);
    setActiveEmployeeId(createdEmployee.id);
    setPendingSwitchEmployeeId(null);
    setIsScreenLocked(false);
    setShowStaffModal(false);
    setRbacNotice(null);
    recordEmployeeActivity(createdEmployee.id, createdEmployee.name, 'admin', 'login');
    recordAudit(
      'permission_change',
      'Initial Store Admin PIN configured',
      createdEmployee.name,
      {
        targetId: createdEmployee.id,
        targetName: createdEmployee.name,
      }
    );
    return { ok: true };
  };

  const handleLockScreen = () => {
    if (!staffPinLockEnabled) return;
    if (activeEmployee) {
      recordEmployeeActivity(activeEmployee.id, activeEmployee.name, activeRole, 'lock');
    }
    if (staffSession?.token) {
      void revokeStaffSessionOnServer(staffSession.token);
    }
    if (user) {
      saveStoredStaffSession(user.id, null);
    }
    setStaffSession(null);
    setActiveEmployeeId(null);
    setPendingSwitchEmployeeId(null);
    setShowStaffModal(false);
    setIsScreenLocked(true);
  };

  const handleResetDemo = () => {
    if (!user || !guardAction('workspace.reset')) return;
    setLoadingData(true);
    const targetShopName = storeSettings.storeName || user.shopName;
    const isDemo = isDemoUserId(user.id);
    resetUserDemoWorkspace(user.id, targetShopName)
      .then(async (ws) => {
        if (isDemo) {
          const freshExt = await resetDemoExtendedModules(targetShopName);
          setExtendedModules(freshExt);
        }
        applyWorkspaceData(user.id, ws);
        setCart([]);
        setLatestNewOrderId(null);
        setActiveReceiptIsReprint(false);
        setActiveReceiptOrder(null);
      })
      .finally(() => setLoadingData(false));
  };

  const handleRefreshCustomersForPos = useCallback(() => {
    if (!user) return;
    void fetchLatestCustomersForPos(user.id).then((latest) => {
      if (!latest) return;
      setCustomers(latest.customers);
      setUdhaarCustomers(latest.udhaarCustomers);
    });
  }, [user]);

  const handleCreateInlineKhataCustomer = (payload: InlineUdhaarCustomerPayload) => {
    const cleanName = payload.name.trim();
    const cleanPhone = payload.phone.trim();
    const normalizePhone = (p: string) => p.replace(/\D/g, '');
    const digits = normalizePhone(cleanPhone);

    const existingCrm = customers.find((c) => {
      const cDigits = normalizePhone(c.phone);
      if (digits && cDigits && digits === cDigits) return true;
      return c.name.trim().toLowerCase() === cleanName.toLowerCase();
    });

    const crmCustomer =
      existingCrm ??
      handleAddCustomer({
        name: cleanName,
        phone: cleanPhone,
        address: '',
        balance: 0,
      });

    const khataCustomer = handleAddUdhaarCustomer({
      name: cleanName,
      phone: cleanPhone,
      notes: '',
      openingBalance: 0,
      reminderSchedule: payload.reminderSchedule,
      dueDate: payload.dueDate,
    });

    return { crmCustomer, khataCustomer };
  };

  const handleRefreshOmnichannelOrders = useCallback(async () => {
    if (!user) return;
    const res = await fetchOmnichannelOrdersApi();
    if (res.ok && !res.schemaPending) {
      setExtendedModules((prev) => {
        const next = { ...prev, omnichannelOrders: res.orders };
        saveExtendedModules(user.id, next);
        return next;
      });
    }
  }, [user]);

  useEffect(() => {
    if (!user || (staffPinLockEnabled && !staffSession) || activeTab !== 'orders_omnichannel') return;
    void handleRefreshOmnichannelOrders();
  }, [user, staffPinLockEnabled, staffSession, activeTab, handleRefreshOmnichannelOrders]);

  const handleCreateOmnichannelOrder = async (payload: {
    channel: import('./types').OrderChannel;
    customerId?: string;
    customerName: string;
    customerPhone: string;
    deliveryAddress: string;
    notes?: string;
    branchId?: string;
    discountAmount?: number;
    paymentMethod: import('./types').OmnichannelPaymentMethod;
    paymentStatus?: import('./types').OmnichannelPaymentStatus;
    paidAmount?: number;
    items: Array<{ productId: string; quantity: number }>;
  }): Promise<{ ok: true; order: import('./types').OmnichannelOrder } | { ok: false; error: string }> => {
    if (!user) return { ok: false, error: 'Authentication required.' };
    if (!guardAction('omnichannel.create')) {
      return { ok: false, error: t.rbacUnauthorizedError };
    }

    const idempotencyKey = `omni-ui-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const isDemoUser = user.id === 'demo-shopkeeper-1';
    if (!isDemoUser) {
      const apiRes = await createOmnichannelOrderApi({ ...payload, idempotencyKey });
      if (apiRes.ok) {
        setExtendedModules((prev) => {
          const next = {
            ...prev,
            omnichannelOrders: [
              apiRes.order,
              ...prev.omnichannelOrders.filter((o) => o.id !== apiRes.order.id),
            ],
          };
          saveExtendedModules(user.id, next);
          return next;
        });
        return { ok: true, order: apiRes.order };
      }
      if (!apiRes.unavailable) {
        return { ok: false, error: apiRes.error };
      }
    }

    // Local/demo fallback using the shared deterministic calculation engine
    const productsById = new Map(products.map((p) => [p.id, p]));
    const calc = calculateOmnichannelOrderTotals(payload.items, productsById, {
      discountAmount: payload.discountAmount,
      branchId: payload.branchId,
    });
    if (calc.ok === false) return { ok: false, error: calc.error };

    const payNorm = normalizeOmnichannelPaymentDefaults(
      payload.paymentMethod,
      payload.paymentStatus,
      false
    );
    if (payNorm.ok === false) return { ok: false, error: payNorm.error };

    const nowIso = new Date().toISOString();
    const actorName = activeEmployee?.name || activeRole.toUpperCase();
    const branch = extendedModules.branches.find((b) => b.id === payload.branchId) ?? activeBranch;
    const paidAmount = Math.min(calc.total, Math.max(0, Number(payload.paidAmount ?? 0)));
    const paymentStatus =
      paidAmount >= calc.total && calc.total > 0
        ? 'paid'
        : paidAmount > 0
        ? 'partially_paid'
        : payNorm.paymentStatus;

    let customerId = payload.customerId;
    if (!customerId && payload.customerName.trim() && payload.customerPhone.trim()) {
      const createdCust = handleAddCustomer({
        name: payload.customerName.trim(),
        phone: payload.customerPhone.trim(),
        address: payload.deliveryAddress.trim(),
        balance: 0,
      });
      customerId = createdCust.id;
    }

    const order: import('./types').OmnichannelOrder = {
      id: generateUuid(),
      userId: user.id,
      orderNumber: generateOmnichannelOrderNumber(payload.channel),
      channel: payload.channel,
      status: 'new',
      branchId: branch?.id,
      branchName: branch?.name,
      customerId,
      customerName: payload.customerName.trim(),
      customerPhone: payload.customerPhone.trim(),
      deliveryAddress: payload.deliveryAddress.trim() || 'Counter Pickup',
      notes: payload.notes?.trim() || undefined,
      items: calc.items,
      subtotal: calc.subtotal,
      discountAmount: calc.discountAmount,
      taxAmount: calc.taxAmount,
      total: calc.total,
      paymentMethod: payNorm.paymentMethod,
      paymentStatus,
      paidAmount,
      idempotencyKey,
      stockReserved: false,
      statusHistory: [
        {
          status: 'new',
          changedAt: nowIso,
          actorId: activeEmployee?.id || `staff-${activeRole}`,
          actorName,
          actorRole: activeRole,
          note: `${payload.channel} order logged`,
        },
      ],
      notificationLog: [
        {
          id: `notif-${Date.now()}`,
          event: 'new_order',
          channel: 'whatsapp',
          status: 'manual_fallback',
          recipientPhone: payload.customerPhone.trim(),
          messagePreview: buildOmnichannelNotificationMessage(
            activeStoreName,
            {
              orderNumber: 'NEW',
              customerName: payload.customerName.trim(),
              total: calc.total,
              paymentMethod: payNorm.paymentMethod,
            },
            'new_order'
          ),
          manualShareUrl: buildManualWhatsAppFallbackUrl(
            payload.customerPhone.trim(),
            buildOmnichannelNotificationMessage(
              activeStoreName,
              {
                orderNumber: 'NEW',
                customerName: payload.customerName.trim(),
                total: calc.total,
                paymentMethod: payNorm.paymentMethod,
              },
              'new_order'
            )
          ),
          createdAt: nowIso,
        },
      ],
      createdBy: actorName,
      updatedBy: actorName,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    setExtendedModules((prev) => {
      const next = { ...prev, omnichannelOrders: [order, ...prev.omnichannelOrders] };
      saveExtendedModules(user.id, next);
      return next;
    });

    return { ok: true, order };
  };

  const handleTransitionOmnichannelStatus = async (
    orderId: string,
    targetStatus: import('./types').OmnichannelOrderStatus,
    reason?: string
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!user) return { ok: false, error: 'Authentication required.' };
    const reqAction: RoleAction =
      targetStatus === 'cancelled' || targetStatus === 'rejected'
        ? 'orders.cancel'
        : 'omnichannel.manage_status';
    if (!guardAction(reqAction)) {
      return { ok: false, error: t.rbacUnauthorizedError };
    }

    const existing = extendedModules.omnichannelOrders.find((o) => o.id === orderId);
    const isDemoUser = user.id === 'demo-shopkeeper-1';
    if (!isDemoUser) {
      const apiRes = await transitionOmnichannelOrderStatusApi(orderId, targetStatus, reason);
      if (apiRes.ok) {
        if (Array.isArray(apiRes.updatedProducts) && apiRes.updatedProducts.length > 0) {
          setProducts(apiRes.updatedProducts);
        }
        if (Array.isArray(apiRes.adjustments) && apiRes.adjustments.length > 0) {
          setInventoryAdjustments((prev) => [...apiRes.adjustments!, ...prev]);
        }
        setExtendedModules((prev) => {
          const next = {
            ...prev,
            omnichannelOrders: prev.omnichannelOrders.map((o) =>
              o.id === orderId ? apiRes.order : o
            ),
          };
          saveExtendedModules(user.id, next);
          return next;
        });
        return { ok: true };
      }
      if (!apiRes.unavailable) {
        return { ok: false, error: apiRes.error };
      }
    }

    if (!existing) return { ok: false, error: 'Order not found.' };
    const actorName = activeEmployee?.name || activeRole.toUpperCase();
    const res = transitionOmnichannelOrderStatus({
      order: existing,
      targetStatus,
      actor: {
        id: activeEmployee?.id || `staff-${activeRole}`,
        name: actorName,
        role: activeRole,
      },
      products,
      reason,
    });
    if (res.ok === false) return { ok: false, error: res.error };

    if (res.didReserveStock || res.didRestoreStock) {
      setProducts(res.updatedProducts);
      for (const adj of res.adjustments) {
        setInventoryAdjustments((prev) => [adj, ...prev]);
        const updatedProd = res.updatedProducts.find((p) => p.id === adj.productId);
        if (updatedProd) {
          void insertInventoryAdjustmentRecord(user.id, adj, updatedProd);
        }
      }
    }

    setExtendedModules((prev) => {
      const next = {
        ...prev,
        omnichannelOrders: prev.omnichannelOrders.map((o) =>
          o.id === orderId ? res.order : o
        ),
      };
      saveExtendedModules(user.id, next);
      return next;
    });
    return { ok: true };
  };

  const handleUpdateOmnichannelPayment = async (
    orderId: string,
    payload: {
      paymentMethod?: import('./types').OmnichannelPaymentMethod;
      paymentStatus?: import('./types').OmnichannelPaymentStatus;
      paidAmount?: number;
    }
  ): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!user) return { ok: false, error: 'Authentication required.' };
    if (!guardAction('omnichannel.payment')) {
      return { ok: false, error: t.rbacUnauthorizedError };
    }
    const isDemoUser = user.id === 'demo-shopkeeper-1';
    if (!isDemoUser) {
      const apiRes = await updateOmnichannelPaymentApi(orderId, payload);
      if (apiRes.ok) {
        setExtendedModules((prev) => {
          const next = {
            ...prev,
            omnichannelOrders: prev.omnichannelOrders.map((o) =>
              o.id === orderId ? apiRes.order : o
            ),
          };
          saveExtendedModules(user.id, next);
          return next;
        });
        return { ok: true };
      }
      if (!apiRes.unavailable) {
        return { ok: false, error: apiRes.error };
      }
    }

    setExtendedModules((prev) => {
      const next = {
        ...prev,
        omnichannelOrders: prev.omnichannelOrders.map((o) => {
          if (o.id !== orderId) return o;
          const nextPaid =
            payload.paidAmount !== undefined
              ? Math.min(o.total, Math.max(0, payload.paidAmount))
              : payload.paymentStatus === 'paid'
              ? o.total
              : o.paidAmount;
          const nextStatus =
            payload.paymentStatus ??
            (nextPaid >= o.total && o.total > 0
              ? 'paid'
              : nextPaid > 0
              ? 'partially_paid'
              : o.paymentStatus);
          return {
            ...o,
            paymentMethod: payload.paymentMethod ?? o.paymentMethod,
            paymentStatus: nextStatus,
            paidAmount: nextPaid,
            updatedAt: new Date().toISOString(),
          };
        }),
      };
      saveExtendedModules(user.id, next);
      return next;
    });
    return { ok: true };
  };

  const handleSaveStorefrontSettings = async (payload: {
    storefrontSlug: string;
    storefrontEnabled: boolean;
    storefrontDescription: string;
    codEnabled: boolean;
    whatsappPhoneNumberId?: string;
  }): Promise<{ ok: true } | { ok: false; error: string }> => {
    if (!user) return { ok: false, error: 'Authentication required.' };
    if (!guardAction('storefront.manage')) {
      return { ok: false, error: t.rbacUnauthorizedError };
    }
    const cleanSlug = slugifyStoreName(payload.storefrontSlug);
    const updatedSettings: StoreSettings = {
      ...storeSettings,
      storefrontSlug: cleanSlug,
      storefrontEnabled: payload.storefrontEnabled,
      storefrontDescription: payload.storefrontDescription,
      codEnabled: payload.codEnabled,
      whatsappPhoneNumberId: payload.whatsappPhoneNumberId,
    };
    const isDemoUser = user.id === 'demo-shopkeeper-1';
    if (!isDemoUser) {
      const apiRes = await saveStorefrontSettingsApi({
        ...payload,
        storefrontSlug: cleanSlug,
      });
      if (apiRes.ok === false && !apiRes.unavailable) {
        return { ok: false, error: apiRes.error };
      }
    }
    await handleSaveStoreSettings(updatedSettings);
    return { ok: true };
  };

  if (publicStorefrontSlug) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
            <div className="text-sm font-medium text-slate-600">Loading Online Storefront...</div>
          </div>
        }
      >
        <PublicStorefrontView storeSlug={publicStorefrontSlug} />
      </Suspense>
    );
  }

  if (isStandaloneCustomerDisplay) {
    return (
      <CustomerDisplayView
        fallbackLang={lang}
        fallbackStoreName={storeSettings.storeName || user?.shopName || t.brandName}
      />
    );
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm font-medium text-slate-600">{t.loadingWorkspace}</div>
      </div>
    );
  }

  if (!user) {
    return (
      <>
        <AuthView
          lang={lang}
          onToggleLanguage={handleToggleLanguage}
          onSignIn={handleSignIn}
          onSignUp={handleSignUp}
          onTryDemo={handleTryDemo}
          onRequestPasswordReset={requestPasswordReset}
          t={t}
        />
        <PWAUpdatePrompt
          isOnline={isEffectiveOnline}
          pendingSyncCount={0}
          isSyncingOffline={false}
          lang={lang}
        />
      </>
    );
  }

  // Wait until initial workspace load & bootstrap-admin detection complete before rendering Staff PIN modal
  if (workspaceLoadedUserId !== user.id) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="text-sm font-medium text-slate-600">{t.loadingWorkspace}</div>
      </div>
    );
  }

  const latestCompletedOrder =
    orders.find((o) => o.id === latestNewOrderId) ?? null;
  const activeStoreName = storeSettings.storeName || user.shopName || t.brandName;
  const isDemoSession = isDemoUserId(user.id);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <TopBar
        onSelectTab={setActiveTab}
        onToggleMobileMenu={() => setMobileMenuOpen((prev) => !prev)}
        mobileMenuOpen={mobileMenuOpen}
        isSuperAdmin={isSuperAdmin && !isDemoSession}
        subscription={subscription}
        showLockRegister={staffPinLockEnabled}
        onLockScreen={handleLockScreen}
        isOnline={isEffectiveOnline}
        canRetrySync={browserOnline}
        pendingSyncCount={pendingSyncCount}
        isSyncingOffline={isSyncingOffline}
        onManualSync={() => user && void runOfflineSync(user.id, user.shopName)}
        lang={lang}
        onToggleLanguage={handleToggleLanguage}
        shopName={activeStoreName}
        onLogout={handleLogout}
        t={t}
      />

      <SidebarNav
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        activeRole={activeRole}
        activeEmployeeName={
          activeEmployee?.name ?? (staffPinLockEnabled ? t.roleCashier : activeStoreName)
        }
        isSuperAdmin={isSuperAdmin && !isDemoSession}
        staffPinLockEnabled={staffPinLockEnabled}
        onOpenStaffSwitcher={() => {
          setPendingSwitchEmployeeId(null);
          setShowStaffModal(true);
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        shopName={activeStoreName}
        t={t}
      />

      <div className="flex-1 lg:ps-64 min-w-0 flex flex-col">
        {isDemoSession && (
          <div
            role="status"
            data-testid="demo-mode-banner"
            className="no-print bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5"
          >
            <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-amber-950">
                <span className="font-bold uppercase tracking-wide text-amber-900">
                  {t.demoBannerTitle}
                </span>
                <span className="text-amber-800">{t.demoBannerSubtitle}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleResetDemo}
                  data-testid="demo-reset-btn"
                  className="px-3 py-1.5 text-xs font-semibold text-amber-950 bg-white hover:bg-amber-100 border border-amber-300 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  {t.resetDemoData}
                </button>
                <button
                  type="button"
                  onClick={handleExitDemo}
                  data-testid="demo-exit-btn"
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer whitespace-nowrap"
                >
                  {t.exitDemoBtn}
                </button>
              </div>
            </div>
          </div>
        )}

        {cloudSyncError && !isDemoSession && (
          <CloudSyncBanner
            error={cloudSyncError}
            retrying={retryingSync}
            onRetry={handleRetrySync}
            t={t}
          />
        )}

        {rbacNotice && (
          <div className="no-print bg-red-50 border-b border-red-200 px-4 sm:px-6 py-2.5">
            <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3 text-xs font-semibold text-red-900">
              <span>{rbacNotice}</span>
              <button
                type="button"
                onClick={() => setRbacNotice(null)}
                aria-label={t.closeBtn}
                className="p-1 text-red-700 hover:text-red-950 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {syncToastMessage && (
          <div className="no-print bg-emerald-50 border-b border-emerald-200 px-4 sm:px-6 py-2.5">
            <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3 text-xs font-semibold text-emerald-900">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                <span>{syncToastMessage}</span>
              </div>
              <button
                type="button"
                onClick={() => setSyncToastMessage(null)}
                aria-label={t.closeBtn}
                className="p-1 text-emerald-700 hover:text-emerald-950 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        {offlineSaleNotice && !isEffectiveOnline && (
          <div className="no-print bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2.5">
            <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-3 text-xs font-medium text-amber-950">
              <div className="flex items-center gap-2">
                <WifiOff className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
                <span>{t.offlineSaleQueuedNotice}</span>
              </div>
              <button
                type="button"
                onClick={() => setOfflineSaleNotice(false)}
                aria-label={t.closeBtn}
                className="p-1 text-amber-800 hover:text-amber-950 rounded cursor-pointer"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1">
        {loadingData && activeTab !== 'dashboard' ? (
          <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-16 text-center text-sm text-slate-500">
            {t.loadingWorkspace}
          </div>
        ) : (
          <>
            {activeTab === 'pos' && (
              <PosBillingView
                products={products}
                cart={cart}
                customers={customers}
                udhaarCustomers={udhaarCustomers}
                udhaarEntries={udhaarEntries}
                storeSettings={storeSettings}
                heldBills={extendedModules.heldBills}
                activeBranchName={activeBranch?.name}
                canViewDashboard={hasRolePermission(activeRole, 'dashboard.view', activeEmployee?.customPermissions)}
                onRefreshUdhaarCustomers={handleRefreshCustomersForPos}
                onCreateInlineKhataCustomer={handleCreateInlineKhataCustomer}
                onAddToCart={handleAddToCart}
                onUpdateQuantity={handleUpdateQuantity}
                onSetQuantity={handleSetCartQuantity}
                onSetCartItemDiscount={handleSetCartItemDiscount}
                onSwitchSellingMode={handleSwitchCartItemMode}
                onToggleReturn={handleToggleCartItemReturn}
                onRemoveFromCart={handleRemoveFromCart}
                onClearCart={handleClearCart}
                onHoldCurrentBill={handleHoldCurrentBill}
                onResumeHeldBill={handleResumeHeldBill}
                onDiscardHeldBill={handleDiscardHeldBill}
                onOpenCustomerDisplay={() => {
                  if (window.smartbitzDesktop?.openCustomerDisplay) {
                    void window.smartbitzDesktop.openCustomerDisplay();
                  } else {
                    setShowCustomerDisplayPreview(true);
                  }
                }}
                onCompleteSale={handleCompleteSale}
                onGoToDashboard={() => setActiveTab('dashboard')}
                lastCompletedOrder={latestCompletedOrder}
                scannerDisabled={
                  Boolean(activeReceiptOrder) ||
                  showStaffModal ||
                  (staffPinLockEnabled && isScreenLocked) ||
                  isAppPinLocked ||
                  isSubscriptionLocked ||
                  showCustomerDisplayPreview
                }
                lang={lang}
                t={t}
              />
            )}

            {activeTab === 'orders_omnichannel' &&
              hasRolePermission(activeRole, 'omnichannel.read', activeEmployee?.customPermissions) && (
                <Suspense
                  fallback={
                    <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
                      {t.loadingWorkspace}
                    </div>
                  }
                >
                  <OrderManagementView
                    orders={extendedModules.omnichannelOrders}
                    products={products}
                    customers={customers}
                    branches={extendedModules.branches}
                    activeBranchId={extendedModules.activeBranchId}
                    activeRole={activeRole}
                    customPermissions={activeEmployee?.customPermissions}
                    storeSettings={storeSettings}
                    whatsappConfigured={whatsappServerConfigured}
                    onRefreshOrders={handleRefreshOmnichannelOrders}
                    onCreateOrder={handleCreateOmnichannelOrder}
                    onTransitionStatus={handleTransitionOmnichannelStatus}
                    onUpdatePayment={handleUpdateOmnichannelPayment}
                    onSaveStorefrontSettings={handleSaveStorefrontSettings}
                    t={t}
                  />
                </Suspense>
              )}

            {activeTab === 'dashboard' &&
              hasRolePermission(activeRole, 'dashboard.view', activeEmployee?.customPermissions) && (
                <ExecutiveDashboardView
                  storeName={activeStoreName}
                  orders={orders}
                  omnichannelOrders={extendedModules.omnichannelOrders}
                  expenses={expenses}
                  products={products}
                  purchases={purchases}
                  cashShifts={extendedModules.cashShifts}
                  branches={extendedModules.branches}
                  latestNewOrderId={latestNewOrderId}
                  canResetDemo={activeRole === 'admin'}
                  suppressPrint={Boolean(activeReceiptOrder)}
                  isLoading={loadingData}
                  error={cloudSyncError}
                  onRetry={handleRetrySync}
                  onPrintReceipt={(order) => {
                    setActiveReceiptIsReprint(true);
                    setActiveReceiptOrder(order);
                  }}
                  onGoToPos={() => setActiveTab('pos')}
                  onGoToInventory={() => setActiveTab('inventory')}
                  onResetDemo={handleResetDemo}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'transactions' && (
              <TransactionsView
                orders={orders}
                canCancelOrders={hasRolePermission(activeRole, 'orders.cancel', activeEmployee?.customPermissions)}
                onPrintReceipt={(order, isReprint) => {
                  setActiveReceiptIsReprint(Boolean(isReprint ?? true));
                  setActiveReceiptOrder(order);
                }}
                onProcessReturn={handleProcessOrderReturn}
                onCancelOrder={handleCancelOrder}
                onSendWhatsApp={(order) => {
                  setActiveReceiptIsReprint(true);
                  setActiveReceiptOrder(order);
                }}
                lang={lang}
                t={t}
              />
            )}

            {activeTab === 'shifts' && (
              <CashDrawerView
                shifts={extendedModules.cashShifts}
                activeShift={activeShift}
                activeEmployee={activeEmployee}
                branches={extendedModules.branches}
                selectedBranchId={extendedModules.activeBranchId}
                canCloseShift={hasRolePermission(activeRole, 'shifts.close', activeEmployee?.customPermissions)}
                onOpenShift={handleOpenShift}
                onDrawerMovement={handleDrawerMovement}
                onCloseShift={handleCloseShift}
                lang={lang}
                t={t}
              />
            )}

            {activeTab === 'ai_assistant' &&
              hasRolePermission(activeRole, 'ai.assist', activeEmployee?.customPermissions) &&
              (isDemoSession ? (
                <div className="bg-white border border-amber-200 rounded-xl p-6 sm:p-8 max-w-2xl mx-auto text-center space-y-3">
                  <h2 className="text-lg font-bold text-slate-900">
                    {t.demoAiUnavailableTitle}
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    {t.demoAiUnavailableDesc}
                  </p>
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={handleExitDemo}
                      className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
                    >
                      {t.exitDemoBtn}
                    </button>
                  </div>
                </div>
              ) : (
                <Suspense
                  fallback={
                    <div className="bg-white border border-slate-200 rounded-xl p-6 text-sm text-slate-500">
                      {t.loadingWorkspace}
                    </div>
                  }
                >
                  <AiAssistantView
                    userId={user.id}
                    employeeId={activeEmployee?.id ?? null}
                    activeRole={activeRole}
                    customPermissions={activeEmployee?.customPermissions}
                    shopName={activeStoreName}
                    activeBranchName={activeBranch?.name}
                    lang={lang}
                    t={t}
                  />
                </Suspense>
              ))}

            {activeTab === 'inventory' &&
              hasRolePermission(activeRole, 'inventory.write', activeEmployee?.customPermissions) && (
                <InventoryView
                  userId={user.id}
                  shopName={activeStoreName}
                  products={products}
                  adjustments={inventoryAdjustments}
                  canDelete={activeRole === 'admin' || activeRole === 'manager'}
                  onAdjustStock={handleAdjustStock}
                  onRecordAdjustment={handleRecordInventoryAdjustment}
                  onAddProduct={handleAddProduct}
                  onUpdateProduct={handleUpdateProduct}
                  onDeleteProduct={handleDeleteProduct}
                  onBulkImportProducts={handleBulkImportProducts}
                  onBulkUpdateProducts={handleBulkUpdateProducts}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'inventory_report' &&
              hasRolePermission(activeRole, 'reports.view', activeEmployee?.customPermissions) && (
                <InventoryReportView
                  storeName={activeStoreName}
                  products={products}
                  adjustments={inventoryAdjustments}
                  suppressPrint={Boolean(activeReceiptOrder)}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'purchases' &&
              hasRolePermission(activeRole, 'purchases.write', activeEmployee?.customPermissions) && (
                <PurchasesView
                  vendors={vendors}
                  products={products}
                  purchases={purchases}
                  onReceiveInventory={handleReceiveInventory}
                  onUpdatePurchaseStatus={handleUpdatePurchaseStatus}
                  onPurchaseReturn={handlePurchaseReturn}
                  onGoToVendors={() => setActiveTab('vendors')}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'vendors' &&
              hasRolePermission(activeRole, 'vendors.write', activeEmployee?.customPermissions) && (
                <VendorsView
                  vendors={vendors}
                  purchases={purchases}
                  supplierPayments={extendedModules.supplierPayments}
                  storeName={activeStoreName}
                  onAddVendor={handleAddVendor}
                  onUpdateVendor={handleUpdateVendor}
                  onRecordVendorPayment={handleRecordVendorPayment}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'customers' && (
              <CustomersView
                storeName={activeStoreName}
                customers={customers}
                orders={orders}
                entries={udhaarEntries}
                storeSettings={storeSettings}
                canDelete={activeRole === 'admin'}
                onAddCustomer={handleAddCustomer}
                onUpdateCustomer={handleUpdateCustomer}
                onDeleteCustomer={handleDeleteCustomer}
                onRecordPayment={handleRecordCustomerPayment}
                onPrintReceipt={(order) => {
                  setActiveReceiptIsReprint(true);
                  setActiveReceiptOrder(order);
                }}
                onSendWhatsAppMessage={handleSendWhatsAppForCustomer}
                lang={lang}
                t={t}
              />
            )}

            {activeTab === 'expenses' &&
              hasRolePermission(activeRole, 'expenses.write', activeEmployee?.customPermissions) && (
                <ExpensesView
                  expenses={expenses}
                  canDelete={activeRole === 'admin'}
                  activeShiftOpen={Boolean(activeShift)}
                  canApproveExpenses={hasRolePermission(activeRole, 'expenses.approve', activeEmployee?.customPermissions)}
                  onAddExpense={handleAddExpense}
                  onUpdateExpense={handleUpdateExpense}
                  onDeleteExpense={handleDeleteExpense}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'udhaar' &&
              hasRolePermission(activeRole, 'udhaar.write', activeEmployee?.customPermissions) && (
                <UdhaarView
                  storeName={activeStoreName}
                  customers={udhaarCustomers}
                  entries={udhaarEntries}
                  onAddCustomer={handleAddUdhaarCustomer}
                  onUpdateCustomer={handleUpdateUdhaarCustomer}
                  onAddEntry={handleAddUdhaarEntry}
                  onSendWhatsAppReminder={handleSendWhatsAppUdhaarReminder}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'branches' &&
              canAccessTab(activeRole, 'branches', isSuperAdmin) && (
                <BranchesView
                  branches={extendedModules.branches}
                  activeBranchId={extendedModules.activeBranchId}
                  maxBranchesAllowed={subscription?.maxBranches ?? 3}
                  products={products}
                  orders={orders}
                  transfers={extendedModules.stockTransfers}
                  canManageBranches={hasRolePermission(activeRole, 'branches.manage', activeEmployee?.customPermissions)}
                  canApproveTransfers={hasRolePermission(activeRole, 'transfers.approve', activeEmployee?.customPermissions)}
                  onSelectBranch={handleSelectBranch}
                  onSaveBranch={handleSaveBranch}
                  onCreateTransfer={handleCreateTransfer}
                  onUpdateTransferStatus={handleUpdateTransferStatus}
                  lang={lang}
                  t={t}
                />
              )}

            {activeTab === 'staff' && activeRole === 'admin' && (
              <StaffView
                employees={employees}
                activeEmployeeId={activeEmployee?.id ?? null}
                staffPinLockEnabled={staffPinLockEnabled}
                branches={extendedModules.branches}
                maxEmployees={subscription?.maxEmployees ?? 15}
                onSaveEmployee={handleSaveEmployee}
                onDeleteEmployee={handleDeleteEmployee}
                onRequestSwitchEmployee={(empId) => {
                  setPendingSwitchEmployeeId(empId);
                  setShowStaffModal(true);
                }}
                t={t}
              />
            )}

            {activeTab === 'settings' && activeRole === 'admin' && (
              <StoreSettingsView
                userId={user.id}
                userEmail={user.email}
                isOffline={!isEffectiveOnline}
                settings={storeSettings}
                staffPinLockEnabled={staffPinLockEnabled}
                onSaveSettings={handleSaveStoreSettings}
                onToggleStaffPinLock={handleToggleStaffPinLock}
                onLockRegister={handleLockScreen}
                onSecurityUpdated={handleSecurityUpdated}
                onLockAppNow={handleLockAppNow}
                t={t}
              />
            )}

            {activeTab === 'audit_logs' &&
              hasRolePermission(activeRole, 'audit.view', activeEmployee?.customPermissions) && (
                <AuditBackupView
                  auditLogs={extendedModules.auditLogs}
                  activityLogs={extendedModules.employeeActivityLogs}
                  syncHistory={extendedModules.syncHistory}
                  offlineQueue={getOfflineQueue(user.id)}
                  whatsappLogs={extendedModules.whatsappLogs}
                  canManageBackup={hasRolePermission(activeRole, 'backup.manage', activeEmployee?.customPermissions)}
                  onDownloadBackup={handleDownloadBackup}
                  onRestoreBackupJson={handleRestoreBackupJson}
                  onRetrySyncNow={() => void runOfflineSync(user.id, user.shopName)}
                  t={t}
                />
              )}

            {activeTab === 'saas_admin' && isSuperAdmin && !isDemoSession && (
              <SaasAdminView
                subscriptions={allSubscriptions}
                auditLogs={saasAuditLogs}
                currentUserId={user.id}
                loading={loadingAllSubs}
                updatingUserId={updatingSubUserId}
                onRefresh={() => void handleRefreshAllSubscriptions()}
                onAdminAction={(sub, action, options) =>
                  void handleAdminSubscriptionAction(sub, action, options)
                }
                onUpdateSubscriptionMeta={(sub, patch) =>
                  void handleAdminUpdateSubscriptionMeta(sub, patch)
                }
                lang={lang}
                t={t}
              />
            )}
          </>
        )}
        </main>
      </div>

      <ReceiptModal
        order={activeReceiptOrder}
        storeSettings={storeSettings}
        cashierName={activeEmployee?.name}
        isReprint={activeReceiptIsReprint}
        onSendWhatsApp={handleSendWhatsAppForOrder}
        onClose={() => {
          setActiveReceiptOrder(null);
          setActiveReceiptIsReprint(false);
        }}
        lang={lang}
        t={t}
      />

      {showCustomerDisplayPreview && (
        <div className="fixed inset-0 z-50">
          <CustomerDisplayView
            fallbackLang={lang}
            fallbackStoreName={activeStoreName}
            onClose={() => setShowCustomerDisplayPreview(false)}
          />
        </div>
      )}

      {!isSubscriptionLocked && isAppPinLocked && user && (
        <AppPinLockModal
          isOpen={true}
          userId={user.id}
          userEmail={user.email}
          shopName={activeStoreName}
          isOffline={!isEffectiveOnline}
          lang={lang}
          onUnlocked={(ver) => {
            markAppPinUnlockedForSession(user.id, ver);
            setAppPinState({
              checkedUserId: user.id,
              enabled: true,
              version: ver,
              unlocked: true,
            });
          }}
          onLogout={() => void handleLogout()}
          t={t}
        />
      )}

      {!isSubscriptionLocked &&
        !isAppPinLocked &&
        isWorkspaceBootstrapReady &&
        (staffPinLockEnabled || showStaffModal) && (
          <StaffPinModal
            isOpen={showStaffModal}
            isLocked={staffPinLockEnabled && isScreenLocked}
            needsInitialAdminSetup={staffPinLockEnabled && needsInitialAdminSetup}
            defaultAdminName={
              employees.find((e) => e.role === 'admin' && e.isActive)?.name ||
              (user?.shopName ? `${user.shopName} Owner` : '')
            }
            userEmail={user?.email}
            employees={employees}
            activeEmployee={activeEmployee}
            initialTargetEmployeeId={pendingSwitchEmployeeId}
            shopName={activeStoreName}
            onVerifyPin={handleVerifyStaffPin}
            onSetupInitialAdmin={handleSetupInitialAdmin}
            onCancelInitialSetup={
              staffPinLockEnabled && needsInitialAdminSetup
                ? () => void handleToggleStaffPinLock(false)
                : undefined
            }
            onLockScreen={handleLockScreen}
            onClose={() => {
              setPendingSwitchEmployeeId(null);
              setShowStaffModal(false);
            }}
            onLogout={handleLogout}
            t={t}
          />
        )}

      {isSubscriptionLocked && subscription && (
        <SubscriptionLockModal
          subscription={subscription}
          shopName={activeStoreName}
          checkingStatus={checkingSubscription}
          onRefreshStatus={() => void handleRefreshSubscriptionStatus()}
          onLogout={() => void handleLogout()}
          lang={lang}
          t={t}
        />
      )}

      <PWAUpdatePrompt
        isOnline={browserOnline}
        pendingSyncCount={pendingSyncCount}
        isSyncingOffline={isSyncingOffline}
        onManualSync={() => user && void runOfflineSync(user.id, user.shopName)}
        lang={lang}
      />
    </div>
  );
}
