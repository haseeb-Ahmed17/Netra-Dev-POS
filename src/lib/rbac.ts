import type { EmployeeRole, NavTab } from '../types';

export type AppTabId = NavTab;

export const ROLE_ALLOWED_TABS: Record<EmployeeRole, AppTabId[]> = {
  admin: [
    'pos',
    'orders_omnichannel',
    'dashboard',
    'transactions',
    'shifts',
    'inventory',
    'inventory_report',
    'purchases',
    'vendors',
    'expenses',
    'customers',
    'udhaar',
    'branches',
    'staff',
    'settings',
    'audit_logs',
    'ai_assistant',
  ],
  manager: [
    'pos',
    'orders_omnichannel',
    'dashboard',
    'transactions',
    'shifts',
    'inventory',
    'inventory_report',
    'purchases',
    'vendors',
    'expenses',
    'customers',
    'udhaar',
    'branches',
    'audit_logs',
    'ai_assistant',
  ],
  cashier: ['pos', 'orders_omnichannel', 'transactions', 'shifts', 'customers', 'ai_assistant'],
};

export type RoleAction =
  | 'dashboard.view'
  | 'reports.view'
  | 'pos.checkout'
  | 'orders.read'
  | 'orders.return'
  | 'orders.cancel'
  | 'omnichannel.read'
  | 'omnichannel.create'
  | 'omnichannel.manage_status'
  | 'omnichannel.payment'
  | 'storefront.manage'
  | 'integrations.manage'
  | 'shifts.manage'
  | 'shifts.close'
  | 'inventory.write'
  | 'purchases.write'
  | 'vendors.write'
  | 'expenses.write'
  | 'expenses.approve'
  | 'customers.write'
  | 'customers.delete'
  | 'udhaar.write'
  | 'branches.manage'
  | 'transfers.approve'
  | 'whatsapp.send'
  | 'audit.view'
  | 'backup.manage'
  | 'staff.manage'
  | 'settings.write'
  | 'workspace.reset'
  | 'ai.assist';

export const ALL_ROLE_ACTIONS: RoleAction[] = [
  'dashboard.view',
  'reports.view',
  'pos.checkout',
  'orders.read',
  'orders.return',
  'orders.cancel',
  'omnichannel.read',
  'omnichannel.create',
  'omnichannel.manage_status',
  'omnichannel.payment',
  'storefront.manage',
  'integrations.manage',
  'shifts.manage',
  'shifts.close',
  'inventory.write',
  'purchases.write',
  'vendors.write',
  'expenses.write',
  'expenses.approve',
  'customers.write',
  'customers.delete',
  'udhaar.write',
  'branches.manage',
  'transfers.approve',
  'whatsapp.send',
  'audit.view',
  'backup.manage',
  'staff.manage',
  'settings.write',
  'workspace.reset',
  'ai.assist',
];

const ACTION_REQUIRED_ROLES: Record<RoleAction, EmployeeRole[]> = {
  'dashboard.view': ['admin', 'manager'],
  'reports.view': ['admin', 'manager'],
  'pos.checkout': ['admin', 'manager', 'cashier'],
  'orders.read': ['admin', 'manager', 'cashier'],
  'orders.return': ['admin', 'manager', 'cashier'],
  'orders.cancel': ['admin', 'manager'],
  'omnichannel.read': ['admin', 'manager', 'cashier'],
  'omnichannel.create': ['admin', 'manager', 'cashier'],
  'omnichannel.manage_status': ['admin', 'manager', 'cashier'],
  'omnichannel.payment': ['admin', 'manager'],
  'storefront.manage': ['admin'],
  'integrations.manage': ['admin'],
  'shifts.manage': ['admin', 'manager', 'cashier'],
  'shifts.close': ['admin', 'manager'],
  'inventory.write': ['admin', 'manager'],
  'purchases.write': ['admin', 'manager'],
  'vendors.write': ['admin', 'manager'],
  'expenses.write': ['admin', 'manager'],
  'expenses.approve': ['admin', 'manager'],
  'customers.write': ['admin', 'manager', 'cashier'],
  'customers.delete': ['admin'],
  'udhaar.write': ['admin', 'manager', 'cashier'],
  'branches.manage': ['admin'],
  'transfers.approve': ['admin', 'manager'],
  'whatsapp.send': ['admin', 'manager', 'cashier'],
  'audit.view': ['admin', 'manager'],
  'backup.manage': ['admin'],
  'staff.manage': ['admin'],
  'settings.write': ['admin'],
  'workspace.reset': ['admin'],
  'ai.assist': ['admin', 'manager', 'cashier'],
};

export const ADMIN_ONLY_ACTIONS: readonly RoleAction[] = [
  'staff.manage',
  'backup.manage',
  'workspace.reset',
  'settings.write',
  'storefront.manage',
  'integrations.manage',
  'customers.delete',
  'branches.manage',
];

export const ALLOWED_CUSTOM_PERMISSIONS: readonly RoleAction[] = ALL_ROLE_ACTIONS.filter(
  (action) => !ADMIN_ONLY_ACTIONS.includes(action)
);

const ALLOWED_CUSTOM_PERMISSION_SET = new Set<string>(ALLOWED_CUSTOM_PERMISSIONS);

export function sanitizeCustomPermissions(raw: unknown): RoleAction[] {
  if (!Array.isArray(raw)) return [];
  const unique = new Set<RoleAction>();
  for (const item of raw) {
    if (typeof item === 'string') {
      const normalized = item.trim();
      if (ALLOWED_CUSTOM_PERMISSION_SET.has(normalized)) {
        unique.add(normalized as RoleAction);
      }
    }
  }
  return Array.from(unique);
}

export function getRequiredRolesForAction(action: RoleAction): EmployeeRole[] {
  return ACTION_REQUIRED_ROLES[action];
}

export function hasRolePermission(
  role: EmployeeRole | null | undefined,
  action: RoleAction,
  customPermissions?: string[] | null
): boolean {
  if (!role) return false;
  if (role === 'admin') return true;
  if (Array.isArray(customPermissions) && customPermissions.length > 0) {
    // Custom permission overrides allow granting extra safe operational actions
    // while keeping critical system actions strictly admin-only.
    const safeOverrides = sanitizeCustomPermissions(customPermissions);
    if (!ADMIN_ONLY_ACTIONS.includes(action) && safeOverrides.includes(action)) {
      return true;
    }
  }
  return ACTION_REQUIRED_ROLES[action].includes(role);
}

export function canAccessTab(
  role: EmployeeRole | null | undefined,
  tab: AppTabId,
  isSuperAdmin = false
): boolean {
  if (tab === 'saas_admin') {
    return Boolean(isSuperAdmin);
  }
  if (!role) return false;
  return ROLE_ALLOWED_TABS[role].includes(tab);
}
