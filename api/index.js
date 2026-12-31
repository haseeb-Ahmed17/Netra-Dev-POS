var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// serverApp.ts
var serverApp_exports = {};
__export(serverApp_exports, {
  DEFAULT_INITIAL_FOUNDER_EMAIL: () => DEFAULT_INITIAL_FOUNDER_EMAIL,
  EntitlementsUnavailableError: () => EntitlementsUnavailableError,
  StaffSessionUnavailableError: () => StaffSessionUnavailableError,
  compareFounderEmails: () => compareFounderEmails,
  createPosExpressApp: () => createPosExpressApp,
  decodeStaffTokenUnverifiedForRevocation: () => decodeStaffTokenUnverifiedForRevocation,
  maskEmailForDiagnostics: () => maskEmailForDiagnostics,
  normalizeEmailForComparison: () => normalizeEmailForComparison,
  parseEnforceSubscriptionExpiry: () => parseEnforceSubscriptionExpiry,
  resolveFounderEmailConfig: () => resolveFounderEmailConfig,
  signStaffToken: () => signStaffToken,
  verifyIsExplicitSuperAdminWithDiagnostics: () => verifyIsExplicitSuperAdminWithDiagnostics,
  verifySignedStaffToken: () => verifySignedStaffToken
});
module.exports = __toCommonJS(serverApp_exports);
var import_config = require("dotenv/config");
var import_node_crypto5 = __toESM(require("node:crypto"), 1);
var import_express = __toESM(require("express"), 1);
var import_supabase_js3 = require("@supabase/supabase-js");

// src/lib/rbac.ts
var ALL_ROLE_ACTIONS = [
  "dashboard.view",
  "reports.view",
  "pos.checkout",
  "orders.read",
  "orders.return",
  "orders.cancel",
  "omnichannel.read",
  "omnichannel.create",
  "omnichannel.manage_status",
  "omnichannel.payment",
  "storefront.manage",
  "integrations.manage",
  "shifts.manage",
  "shifts.close",
  "inventory.write",
  "purchases.write",
  "vendors.write",
  "expenses.write",
  "expenses.approve",
  "customers.write",
  "customers.delete",
  "udhaar.write",
  "branches.manage",
  "transfers.approve",
  "whatsapp.send",
  "audit.view",
  "backup.manage",
  "staff.manage",
  "settings.write",
  "workspace.reset",
  "ai.assist"
];
var ACTION_REQUIRED_ROLES = {
  "dashboard.view": ["admin", "manager"],
  "reports.view": ["admin", "manager"],
  "pos.checkout": ["admin", "manager", "cashier"],
  "orders.read": ["admin", "manager", "cashier"],
  "orders.return": ["admin", "manager", "cashier"],
  "orders.cancel": ["admin", "manager"],
  "omnichannel.read": ["admin", "manager", "cashier"],
  "omnichannel.create": ["admin", "manager", "cashier"],
  "omnichannel.manage_status": ["admin", "manager", "cashier"],
  "omnichannel.payment": ["admin", "manager"],
  "storefront.manage": ["admin"],
  "integrations.manage": ["admin"],
  "shifts.manage": ["admin", "manager", "cashier"],
  "shifts.close": ["admin", "manager"],
  "inventory.write": ["admin", "manager"],
  "purchases.write": ["admin", "manager"],
  "vendors.write": ["admin", "manager"],
  "expenses.write": ["admin", "manager"],
  "expenses.approve": ["admin", "manager"],
  "customers.write": ["admin", "manager", "cashier"],
  "customers.delete": ["admin"],
  "udhaar.write": ["admin", "manager", "cashier"],
  "branches.manage": ["admin"],
  "transfers.approve": ["admin", "manager"],
  "whatsapp.send": ["admin", "manager", "cashier"],
  "audit.view": ["admin", "manager"],
  "backup.manage": ["admin"],
  "staff.manage": ["admin"],
  "settings.write": ["admin"],
  "workspace.reset": ["admin"],
  "ai.assist": ["admin", "manager", "cashier"]
};
var ADMIN_ONLY_ACTIONS = [
  "staff.manage",
  "backup.manage",
  "workspace.reset",
  "settings.write",
  "storefront.manage",
  "integrations.manage",
  "customers.delete",
  "branches.manage"
];
var ALLOWED_CUSTOM_PERMISSIONS = ALL_ROLE_ACTIONS.filter(
  (action) => !ADMIN_ONLY_ACTIONS.includes(action)
);
var ALLOWED_CUSTOM_PERMISSION_SET = new Set(ALLOWED_CUSTOM_PERMISSIONS);
function sanitizeCustomPermissions(raw) {
  if (!Array.isArray(raw)) return [];
  const unique = /* @__PURE__ */ new Set();
  for (const item of raw) {
    if (typeof item === "string") {
      const normalized = item.trim();
      if (ALLOWED_CUSTOM_PERMISSION_SET.has(normalized)) {
        unique.add(normalized);
      }
    }
  }
  return Array.from(unique);
}
function hasRolePermission(role, action, customPermissions) {
  if (!role) return false;
  if (role === "admin") return true;
  if (Array.isArray(customPermissions) && customPermissions.length > 0) {
    const safeOverrides = sanitizeCustomPermissions(customPermissions);
    if (!ADMIN_ONLY_ACTIONS.includes(action) && safeOverrides.includes(action)) {
      return true;
    }
  }
  return ACTION_REQUIRED_ROLES[action].includes(role);
}

// src/lib/pinSecurity.ts
var PBKDF2_PREFIX = "pbkdf2_sha256";
var PBKDF2_ITERATIONS = 1e5;
var REDACTED_PIN_SENTINEL = "****";
var DEMO_PIN_HASHES = {
  "1234": "pbkdf2_sha256$100000$a1b2c3d4e5f60718293a4b5c6d7e8f90$ca1be9e2534f95e439dd905233c2cadf4be34117c0c9a790965f412ceb14ce23",
  "2222": "pbkdf2_sha256$100000$b2c3d4e5f60718293a4b5c6d7e8f90a1$91f287c6f9da3fcd127352dff45b87133486124cdce3d7ff83215cebca2ded82",
  "1111": "pbkdf2_sha256$100000$c3d4e5f60718293a4b5c6d7e8f90a1b2$a6c27b54275428421e84b039bfcee7038d2e22e317ae3bc169ba3c199a9d31e3"
};
function isValidPinFormat(pin) {
  return /^\d{4}$/.test(pin.trim());
}
function isStoredPinHash(value) {
  if (!value) return false;
  return value.startsWith(`${PBKDF2_PREFIX}$`) || value.startsWith("$2a$") || value.startsWith("$2b$") || value.startsWith("$2y$");
}
function bytesToHex(bytes) {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex) {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}
function getSubtleCrypto() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error("Web Crypto SubtleCrypto is unavailable in this environment.");
  }
  return subtle;
}
async function derivePbkdf2Sha256Hex(pin, saltBytes, iterations) {
  const subtle = getSubtleCrypto();
  const encoder = new TextEncoder();
  const baseKey = await subtle.importKey(
    "raw",
    encoder.encode(pin.trim()),
    { name: "PBKDF2" },
    false,
    ["deriveBits"]
  );
  const normalizedSalt = new Uint8Array(saltBytes.length);
  normalizedSalt.set(saltBytes);
  const derivedBits = await subtle.deriveBits(
    {
      name: "PBKDF2",
      salt: normalizedSalt,
      iterations,
      hash: "SHA-256"
    },
    baseKey,
    256
  );
  return bytesToHex(new Uint8Array(derivedBits));
}
async function hashPinAsync(pin, saltHexOverride) {
  const normalized = pin.trim();
  if (!isValidPinFormat(normalized)) {
    throw new Error("Staff PIN must be exactly 4 numeric digits.");
  }
  let saltBytes;
  if (saltHexOverride) {
    const parsed = hexToBytes(saltHexOverride);
    if (!parsed) throw new Error("Invalid PIN salt.");
    saltBytes = new Uint8Array(new ArrayBuffer(parsed.length));
    saltBytes.set(parsed);
  } else {
    saltBytes = new Uint8Array(new ArrayBuffer(16));
    globalThis.crypto.getRandomValues(saltBytes);
  }
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await derivePbkdf2Sha256Hex(normalized, saltBytes, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${saltHex}$${hashHex}`;
}
async function verifyPinHashAsync(candidatePin, storedHash) {
  const normalized = candidatePin.trim();
  if (!isValidPinFormat(normalized) || !storedHash) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
    return false;
  }
  const iterations = Number(parts[1]);
  const saltBytes = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (!Number.isInteger(iterations) || iterations < 1e4 || !saltBytes || !expectedHex) {
    return false;
  }
  const derivedHex = await derivePbkdf2Sha256Hex(normalized, saltBytes, iterations);
  if (derivedHex.length !== expectedHex.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < derivedHex.length; i++) {
    diff |= derivedHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}
var DEMO_FIXTURE_HASH_SET = new Set(Object.values(DEMO_PIN_HASHES));
function isDemoFixturePinHash(value) {
  if (!value) return false;
  return DEMO_FIXTURE_HASH_SET.has(value.trim());
}
function classifyEmployeePin(opts) {
  const pinHash = typeof opts.pinHash === "string" ? opts.pinHash.trim() : "";
  const pinCode = typeof opts.pinCode === "string" ? opts.pinCode.trim() : "";
  if (isDemoFixturePinHash(pinHash) || isDemoFixturePinHash(pinCode)) {
    return "demo_fixture";
  }
  if (isStoredPinHash(pinHash) || isStoredPinHash(pinCode)) {
    return "hashed";
  }
  if (isValidPinFormat(pinCode)) {
    return "legacy_4digit";
  }
  return "unconfigured";
}
function isValidAppPinFormat(pin) {
  return /^\d{4,6}$/.test(pin.trim());
}
async function hashAppPinAsync(pin, saltHexOverride) {
  const normalized = pin.trim();
  if (!isValidAppPinFormat(normalized)) {
    throw new Error("App PIN must be 4 to 6 numeric digits.");
  }
  let saltBytes;
  if (saltHexOverride) {
    const parsed = hexToBytes(saltHexOverride);
    if (!parsed) throw new Error("Invalid App PIN salt.");
    saltBytes = new Uint8Array(new ArrayBuffer(parsed.length));
    saltBytes.set(parsed);
  } else {
    saltBytes = new Uint8Array(new ArrayBuffer(16));
    globalThis.crypto.getRandomValues(saltBytes);
  }
  const saltHex = bytesToHex(saltBytes);
  const hashHex = await derivePbkdf2Sha256Hex(normalized, saltBytes, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${saltHex}$${hashHex}`;
}
async function verifyAppPinHashAsync(candidatePin, storedHash) {
  const normalized = candidatePin.trim();
  if (!isValidAppPinFormat(normalized) || !storedHash) {
    return false;
  }
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
    return false;
  }
  const iterations = Number(parts[1]);
  const saltBytes = hexToBytes(parts[2]);
  const expectedHex = parts[3];
  if (!Number.isInteger(iterations) || iterations < 1e4 || !saltBytes || !expectedHex) {
    return false;
  }
  const derivedHex = await derivePbkdf2Sha256Hex(normalized, saltBytes, iterations);
  if (derivedHex.length !== expectedHex.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < derivedHex.length; i++) {
    diff |= derivedHex.charCodeAt(i) ^ expectedHex.charCodeAt(i);
  }
  return diff === 0;
}

// src/lib/featureFlags.ts
var TOGGLEABLE_FEATURES = [
  {
    key: "ai_assistant",
    labelEn: "AI Assistant",
    labelUr: "AI \u0627\u0633\u0633\u0679\u0646\u0679",
    descriptionEn: "Server-side AI Q&A and screenshot guidance."
  },
  {
    key: "omnichannel",
    labelEn: "Omnichannel Orders & Storefront",
    labelUr: "\u0622\u0646 \u0644\u0627\u0626\u0646 \u0622\u0631\u0688\u0631\u0632 \u0627\u0648\u0631 \u0627\u0633\u0679\u0648\u0631 \u0641\u0631\u0646\u0679",
    descriptionEn: "Online storefront catalog and omnichannel order management."
  },
  {
    key: "external_integrations",
    labelEn: "External E-Commerce Integrations",
    labelUr: "\u0628\u06CC\u0631\u0648\u0646\u06CC \u0627\u06CC \u06A9\u0627\u0645\u0631\u0633 \u0627\u0646\u0636\u0645\u0627\u0645",
    descriptionEn: "Shopify, WooCommerce, and custom webhook integrations."
  },
  {
    key: "whatsapp",
    labelEn: "WhatsApp Messaging",
    labelUr: "\u0648\u0627\u0679\u0633 \u0627\u06CC\u067E \u067E\u06CC\u063A\u0627\u0645\u0627\u062A",
    descriptionEn: "Automated WhatsApp notifications and Cloud API sending."
  },
  {
    key: "reports_analytics",
    labelEn: "Reports & Analytics",
    labelUr: "\u0631\u067E\u0648\u0631\u0679\u0633 \u0627\u0648\u0631 \u062A\u062C\u0632\u06CC\u0627\u062A",
    descriptionEn: "Executive sales analytics and profit reports."
  },
  {
    key: "expenses",
    labelEn: "Expenses Module",
    labelUr: "\u0627\u062E\u0631\u0627\u062C\u0627\u062A",
    descriptionEn: "Shop expense tracking and approvals."
  },
  {
    key: "udhaar_khata",
    labelEn: "Udhaar / Khata Ledger",
    labelUr: "\u0627\u062F\u06BE\u0627\u0631 / \u06A9\u06BE\u0627\u062A\u06C1",
    descriptionEn: "Customer credit ledger and repayments."
  },
  {
    key: "purchases_vendors",
    labelEn: "Purchases & Vendors",
    labelUr: "\u062E\u0631\u06CC\u062F\u0627\u0631\u06CC \u0627\u0648\u0631 \u0633\u067E\u0644\u0627\u0626\u0631\u0632",
    descriptionEn: "Supplier directory, POs, and stock receiving."
  },
  {
    key: "multi_branch",
    labelEn: "Multi-Branch & Transfers",
    labelUr: "\u0645\u062A\u0639\u062F\u062F \u0628\u0631\u0627\u0646\u0686\u0632 \u0627\u0648\u0631 \u0679\u0631\u0627\u0646\u0633\u0641\u0631",
    descriptionEn: "Multiple branches and inter-branch stock transfers."
  },
  {
    key: "bulk_import",
    labelEn: "Bulk CSV Import",
    labelUr: "CSV \u0628\u0644\u06A9 \u0627\u0645\u067E\u0648\u0631\u0679",
    descriptionEn: "Bulk product catalog CSV imports."
  }
];
var TOGGLEABLE_FEATURE_KEYS = new Set(
  TOGGLEABLE_FEATURES.map((f) => f.key)
);
var PROTECTED_CORE_FEATURES = /* @__PURE__ */ new Set([
  "auth",
  "2fa",
  "app_pin",
  "billing",
  "pos_checkout",
  "receipts",
  "store_settings",
  "saas_admin"
]);
var MIN_AI_DAILY_LIMIT = 0;
var MAX_AI_DAILY_LIMIT = 5e3;
function isFeatureEnabled(featureFlags, featureKey) {
  if (PROTECTED_CORE_FEATURES.has(featureKey)) {
    return true;
  }
  if (!featureFlags || typeof featureFlags !== "object") {
    return true;
  }
  const value = featureFlags[featureKey];
  return value !== false;
}
function parseStoredFeatureFlags(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out = {};
  for (const [key, value] of Object.entries(raw)) {
    if (TOGGLEABLE_FEATURE_KEYS.has(key) && !PROTECTED_CORE_FEATURES.has(key) && typeof value === "boolean") {
      out[key] = value;
    }
  }
  return out;
}
function sanitizeFeatureFlagsPatch(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "featureFlags must be a JSON object." };
  }
  const patch = {};
  const rejectedProtectedKeys = [];
  for (const [key, value] of Object.entries(raw)) {
    if (PROTECTED_CORE_FEATURES.has(key)) {
      if (value === false) {
        rejectedProtectedKeys.push(key);
      }
      continue;
    }
    if (!TOGGLEABLE_FEATURE_KEYS.has(key)) {
      continue;
    }
    if (typeof value !== "boolean") {
      return {
        ok: false,
        error: `Feature flag "${key}" must be a boolean.`
      };
    }
    patch[key] = value;
  }
  if (rejectedProtectedKeys.length > 0) {
    return {
      ok: false,
      error: `Protected core features cannot be disabled: ${rejectedProtectedKeys.join(", ")}.`
    };
  }
  return { ok: true, patch, rejectedProtectedKeys };
}
function normalizeAiDailyLimit(raw) {
  if (raw === null || raw === void 0 || raw === "") {
    return { ok: true, value: null };
  }
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return {
      ok: false,
      error: "aiDailyLimit must be null (server default) or a whole number between 0 and 5000."
    };
  }
  if (num < MIN_AI_DAILY_LIMIT || num > MAX_AI_DAILY_LIMIT) {
    return {
      ok: false,
      error: `aiDailyLimit must be between ${MIN_AI_DAILY_LIMIT} and ${MAX_AI_DAILY_LIMIT}.`
    };
  }
  return { ok: true, value: num };
}
function resolveEffectiveAiDailyLimit(tenantLimit, serverDefaultLimit) {
  if (tenantLimit === null || tenantLimit === void 0) {
    return Math.max(1, Math.min(MAX_AI_DAILY_LIMIT, Math.floor(serverDefaultLimit)));
  }
  return Math.max(0, Math.min(MAX_AI_DAILY_LIMIT, Math.floor(tenantLimit)));
}
function formatFeatureFlagsDiff(before, after) {
  const changes = [];
  for (const descriptor of TOGGLEABLE_FEATURES) {
    const k = descriptor.key;
    const prev = before[k] !== false;
    const next = after[k] !== false;
    if (prev !== next) {
      changes.push(`${k}: ${prev ? "on" : "off"} -> ${next ? "on" : "off"}`);
    }
  }
  return changes;
}
function formatAiDailyLimitDiff(before, after) {
  const normBefore = before === void 0 ? null : before;
  const normAfter = after === void 0 ? null : after;
  if (normBefore === normAfter) return null;
  const label = (v) => v === null ? "default" : v === 0 ? "0 (disabled)" : String(v);
  return `ai_daily_limit: ${label(normBefore)} -> ${label(normAfter)}`;
}

// src/lib/posKnowledgeBase.ts
var SMARTBITZ_POS_KNOWLEDGE_MODULES = [
  {
    id: "pos_billing",
    title: "POS Billing & Checkout",
    navLabel: "POS Billing",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Search products by name, SKU, or barcode and filter by category (Beverages, Bakery, Pantry).",
      "Enter integer or decimal quantities using each product\u2019s configured sellingUnit (kg, g, litre, ml, metre, cm, piece, packet, box, bottle).",
      "Apply per-item or bill-level discounts (% or fixed Rs.).",
      "Hold active bills (Held Bills) and resume or discard them later.",
      "Process Split Payments across Cash, JazzCash, EasyPaisa, Card, Bank Transfer, and Udhaar, with transaction ID tracking.",
      "Toggle Return Mode on the register or issue printable 58mm/80mm thermal receipts and live Customer Display updates."
    ]
  },
  {
    id: "barcode_qr_scanner",
    title: "Barcode & QR Scanner",
    navLabel: "POS Billing (Scanner)",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Supports USB/Bluetooth HID keyboard barcode scanners directly in the POS search/scan input.",
      "Built-in camera scanner supports barcode and QR code detection (@zxing/browser) and adds matching products to the cart.",
      "Products can store both barcode and qrCode values, and barcode stickers can be printed from Inventory."
    ]
  },
  {
    id: "inventory_products",
    title: "Inventory & Products",
    navLabel: "Stock & Adjustments / Inventory Report",
    minRoles: ["admin", "manager"],
    capabilities: [
      "Create, edit, and (Admin/Manager) delete products with SKU, barcode, QR code, retail/wholesale/cost price, tax rate, and required sellingUnit selection.",
      "Track stock quantities with decimal precision, minStock/reorderLevel alerts, batchNumber, and expiryDate.",
      "Bulk import/update products via CSV and record audited stock adjustments (Damaged, Expired, Lost/Theft, Stock Count Correction).",
      "View Inventory Report with low-stock, out-of-stock, fast-moving, and slow-moving insights."
    ]
  },
  {
    id: "cash_drawer_shifts",
    title: "Cash Drawer & Shifts",
    navLabel: "Cash Drawer & Shifts",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Open a register shift with opening cash balance before cash billing.",
      "Automatically records cash_sale, cash_refund, and expense drawer movements linked to the active shift.",
      "Supports manual Cash In / Cash Out movements and hardware cash drawer kick when enabled in Store Settings.",
      "Close Shift reconciles expectedCash vs actualCash and records variance (closing requires Admin or Manager permission)."
    ]
  },
  {
    id: "purchases_suppliers",
    title: "Purchases & Suppliers (Vendors)",
    navLabel: "Purchases / Vendors",
    minRoles: ["admin", "manager"],
    capabilities: [
      "Manage vendor profiles, phone/address details, and payable balances.",
      "Create purchase invoices with status workflow (ordered, partial, received, returned), batch numbers, and expiry dates.",
      "Receiving stock automatically increments product inventory and logs purchase stock-in adjustments.",
      "Record vendor payments (cash, bank transfer, JazzCash, EasyPaisa) and purchase returns."
    ]
  },
  {
    id: "customers_udhaar",
    title: "Customers & Udhaar (Khata)",
    navLabel: "Customers / Udhaar / Khata",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Maintain customer CRM profiles with creditLimit, customer discount %, WhatsApp opt-in, and balance tracking.",
      "Dedicated Udhaar / Khata register for credit sales, partial/full payments, due dates, and reminder schedules (3 days, 1 week, 2 weeks, 1 month, custom).",
      "Send receipts and Udhaar reminders via manual WhatsApp wa.me links (always available) or optional server-side Meta WhatsApp Cloud API when configured."
    ]
  },
  {
    id: "returns_refunds",
    title: "Returns, Exchanges & Cancellations",
    navLabel: "Transactions",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Search completed orders by receipt number or customer and reprint thermal receipts.",
      "Process partial or full Return / Exchange from Transactions (cashiers/managers/admins), restoring returned stock quantities accurately.",
      "Cancel orders with mandatory cancellation reason (Admin/Manager permission required)."
    ]
  },
  {
    id: "expenses",
    title: "Shop Expenses",
    navLabel: "Expenses",
    minRoles: ["admin", "manager"],
    capabilities: [
      "Log expenses under Rent, Electricity, Staff Salary, Supplies, Maintenance, or Other.",
      "Optionally deduct an expense directly from an open Cash Drawer shift (paidFromDrawer).",
      "Supports recurring expenses (weekly, monthly, yearly) and pending/approved/rejected approval status."
    ]
  },
  {
    id: "analytics_reports",
    title: "Executive Dashboard & Reports",
    navLabel: "Dashboard / Audit Logs & Backups",
    minRoles: ["admin", "manager"],
    capabilities: [
      "View Revenue, COGS, Gross Profit, Expenses, Net Profit, Tax, hourly/daily/weekly/monthly/yearly sales charts, and payment method breakdowns.",
      "Review top-selling products and inventory alerts (low/out-of-stock, fast-moving, slow-moving).",
      "Inspect Business Audit Logs, Employee Login/PIN Switch Activity, Offline Sync History, and export/restore full JSON backups (Admin only for backups)."
    ]
  },
  {
    id: "staff_permissions",
    title: "Staff & Permissions",
    navLabel: "Staff & Permissions",
    minRoles: ["admin"],
    capabilities: [
      "Three roles: Admin, Manager, and Cashier, each authenticated with a hashed 4-digit Staff PIN (PBKDF2-SHA256 / pgcrypto).",
      "First-time store owners create their initial Store Admin PIN before standard PIN switching activates.",
      "Admins can add/edit/deactivate staff, assign branches/shifts, and grant safe custom operational permissions while keeping Admin-only actions protected."
    ]
  },
  {
    id: "branch_management",
    title: "Branch Management & Transfers",
    navLabel: "Branches",
    minRoles: ["admin", "manager"],
    capabilities: [
      "Create and switch active store branches (Admin manages branches within SaaS subscription limits).",
      "Track branch-specific stock levels and create inter-branch Stock Transfers (pending -> approved -> completed/rejected)."
    ]
  },
  {
    id: "online_orders_sync",
    title: "Omnichannel Orders, Public Storefront & Cloud Sync",
    navLabel: "Omnichannel Orders / Storefront",
    minRoles: ["admin", "manager", "cashier"],
    capabilities: [
      "Each shop can enable a public online storefront link (?store=<slug>) displaying only public product prices, stock availability, and images.",
      "Central Omnichannel Orders dashboard manages Website, WhatsApp, and Phone orders through New -> Accepted -> Preparing -> Ready -> Delivered (or Rejected/Cancelled).",
      "Stock is deducted once only when an order transitions to Accepted, and restored once if an accepted/preparing/ready order is cancelled.",
      "Cloud sync saves orders, inventory, customers, and Udhaar entries to Supabase when online; offline POS sales queue safely in IndexedDB/localStorage."
    ],
    limitations: [
      "Automatic WhatsApp Cloud API delivery and webhooks require server WhatsApp credentials; without them, SmartBitz uses manual wa.me fallback links. Live online card payment gateways require server payment configuration."
    ]
  }
];
var SENSITIVE_PATTERNS = [
  // JWT tokens (3 base64url segments)
  { pattern: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, replacement: "[REDACTED_TOKEN]" },
  // Bearer headers
  { pattern: /\bBearer\s+[A-Za-z0-9._-]{12,}/gi, replacement: "Bearer [REDACTED_TOKEN]" },
  // Common API keys (Google AIza, OpenAI/Stripe sk-, Supabase sb_, GitHub ghp_)
  { pattern: /\b(?:AIza[0-9A-Za-z_-]{20,}|sk-[0-9A-Za-z_-]{16,}|sb_[a-z]+_[0-9A-Za-z_-]{12,}|ghp_[0-9A-Za-z]{20,})\b/g, replacement: "[REDACTED_API_KEY]" },
  // Explicit password / pin / secret assignments
  {
    pattern: /\b(password|passcode|pin|pin_code|pinCode|pin_hash|pinHash|service_role|secret|api_key|apiKey)\b(\s*[:=]\s*)([^\s,;]+)/gi,
    replacement: "$1$2[REDACTED]"
  },
  // PBKDF2 hashes
  { pattern: /\bpbkdf2_sha256\$[^\s]+/gi, replacement: "[REDACTED_HASH]" },
  // 13-19 digit payment card sequences
  { pattern: /\b(?:\d[ -]*?){13,19}\b/g, replacement: "[REDACTED_CARD]" },
  // Pakistani CNIC (xxxxx-xxxxxxx-x)
  { pattern: /\b\d{5}-\d{7}-\d\b/g, replacement: "[REDACTED_ID]" }
];
function sanitizeTextForAi(input, maxLength = 2e3) {
  let cleaned = typeof input === "string" ? input.trim() : "";
  if (!cleaned) return "";
  for (const rule of SENSITIVE_PATTERNS) {
    cleaned = cleaned.replace(rule.pattern, rule.replacement);
  }
  if (cleaned.length > maxLength) {
    cleaned = `${cleaned.slice(0, maxLength)}\u2026`;
  }
  return cleaned;
}
var MODULE_KEYWORDS = {
  pos_billing: [
    "bill",
    "billing",
    "checkout",
    "cart",
    "sale",
    "sell",
    "discount",
    "hold",
    "held",
    "split",
    "payment",
    "cash",
    "jazzcash",
    "easypaisa",
    "card",
    "bank",
    "receipt",
    "print",
    "thermal",
    "customer display",
    "\u0628\u0644",
    "\u0633\u06CC\u0644",
    "\u0631\u0639\u0627\u06CC\u062A",
    "\u0631\u0633\u06CC\u062F",
    "\u0627\u062F\u0627\u0626\u06CC\u06AF\u06CC"
  ],
  barcode_qr_scanner: [
    "barcode",
    "qr",
    "scan",
    "scanner",
    "camera",
    "usb",
    "sticker",
    "sku",
    "\u0628\u0627\u0631\u06A9\u0648\u0688",
    "\u0627\u0633\u06A9\u06CC\u0646",
    "\u06A9\u06CC\u0645\u0631\u06C1"
  ],
  inventory_products: [
    "stock",
    "inventory",
    "product",
    "item",
    "unit",
    "kg",
    "litre",
    "reorder",
    "minstock",
    "expiry",
    "expired",
    "batch",
    "csv",
    "import",
    "adjust",
    "damage",
    "\u0627\u0633\u0679\u0627\u06A9",
    "\u0622\u0626\u0679\u0645",
    "\u0642\u06CC\u0645\u062A",
    "\u0627\u06CC\u06A9\u0633\u067E\u0627\u0626\u0631\u06CC"
  ],
  cash_drawer_shifts: [
    "shift",
    "drawer",
    "cash in",
    "cash out",
    "opening",
    "closing",
    "variance",
    "till",
    "\u0634\u0641\u0679",
    "\u0688\u0631\u0627\u0648\u0631",
    "\u06A9\u06CC\u0634"
  ],
  purchases_suppliers: [
    "purchase",
    "supplier",
    "vendor",
    "po",
    "payable",
    "receive",
    "\u062E\u0631\u06CC\u062F\u0627\u0631\u06CC",
    "\u0633\u067E\u0644\u0627\u0626\u0631"
  ],
  customers_udhaar: [
    "udhaar",
    "khata",
    "credit",
    "receivable",
    "reminder",
    "whatsapp",
    "customer",
    "\u0627\u062F\u06BE\u0627\u0631",
    "\u06A9\u06BE\u0627\u062A\u06C1",
    "\u06AF\u0627\u06C1\u06A9",
    "\u0648\u0627\u0679\u0633 \u0627\u06CC\u067E"
  ],
  returns_refunds: [
    "return",
    "refund",
    "exchange",
    "cancel",
    "void",
    "transaction",
    "\u0648\u0627\u067E\u0633\u06CC",
    "\u0631\u06CC\u0641\u0646\u0688",
    "\u0645\u0646\u0633\u0648\u062E"
  ],
  expenses: [
    "expense",
    "expenses",
    "rent",
    "salary",
    "electricity",
    "recurring",
    "kharcha",
    "\u0627\u062E\u0631\u0627\u062C\u0627\u062A",
    "\u062E\u0631\u0686\u06C1"
  ],
  analytics_reports: [
    "report",
    "dashboard",
    "profit",
    "cogs",
    "revenue",
    "analytics",
    "audit",
    "backup",
    "restore",
    "json",
    "\u0631\u067E\u0648\u0631\u0679",
    "\u0688\u06CC\u0634 \u0628\u0648\u0631\u0688",
    "\u0645\u0646\u0627\u0641\u0639",
    "\u0628\u06CC\u06A9 \u0627\u067E"
  ],
  staff_permissions: [
    "staff",
    "pin",
    "role",
    "permission",
    "admin",
    "manager",
    "cashier",
    "switch",
    "\u0627\u0633\u0679\u0627\u0641",
    "\u067E\u0646"
  ],
  branch_management: [
    "branch",
    "branches",
    "transfer",
    "\u0628\u0631\u0627\u0646\u0686",
    "\u0679\u0631\u0627\u0646\u0633\u0641\u0631"
  ],
  online_orders_sync: [
    "online",
    "ecommerce",
    "storefront",
    "web order",
    "sync",
    "offline",
    "internet",
    "\u0622\u0646 \u0644\u0627\u0626\u0646",
    "\u0622\u0641 \u0644\u0627\u0626\u0646",
    "\u0633\u0646\u06A9"
  ]
};
function selectModuleRelevance(prompt, accessibleModules) {
  const lower = (prompt || "").toLowerCase();
  if (!lower) {
    return { detailed: accessibleModules, compact: [] };
  }
  const matched = accessibleModules.filter(
    (mod) => (MODULE_KEYWORDS[mod.id] || []).some((kw) => lower.includes(kw))
  );
  if (matched.length === 0) {
    return { detailed: [], compact: accessibleModules };
  }
  const detailed = matched.slice(0, 4);
  const detailedIds = new Set(detailed.map((m) => m.id));
  const compact = accessibleModules.filter((m) => !detailedIds.has(m.id));
  return { detailed, compact };
}
function buildPosAssistantSystemPrompt(options) {
  const accessibleModules = SMARTBITZ_POS_KNOWLEDGE_MODULES.filter(
    (mod) => mod.minRoles.includes(options.staffRole)
  );
  const restrictedModules = SMARTBITZ_POS_KNOWLEDGE_MODULES.filter(
    (mod) => !mod.minRoles.includes(options.staffRole)
  );
  const { detailed, compact } = selectModuleRelevance(options.prompt, accessibleModules);
  const detailedDocs = detailed.map((m) => {
    const caps = m.capabilities.map((c) => `- ${c}`).join("\n");
    const lims = m.limitations?.length ? `
Limitations:
${m.limitations.map((l) => `- ${l}`).join("\n")}` : "";
    return `[${m.title} | ${m.navLabel}]
${caps}${lims}`;
  }).join("\n\n");
  const compactDocs = compact.map((m) => {
    const firstCap = m.capabilities[0] ?? "";
    const limNote = m.limitations?.[0] ? ` Note: ${m.limitations[0]}` : "";
    return `- ${m.title} (${m.navLabel}): ${firstCap}${limNote}`;
  }).join("\n");
  const restrictedList = restrictedModules.length > 0 ? restrictedModules.map((m) => `${m.title} (${m.minRoles.join("/")})`).join(", ") : "None";
  const languageDirective = options.languageMode === "ur" ? "Reply in clear natural Urdu (\u0627\u0631\u062F\u0648 script)." : options.languageMode === "roman_ur" ? "Reply in clear Roman Urdu (Urdu in Latin script)." : options.languageMode === "en" ? "Reply in clear concise English." : "Match the user language: English -> English, Urdu script -> Urdu (\u0627\u0631\u062F\u0648), Roman Urdu -> Roman Urdu.";
  const safeShopName = sanitizeTextForAi(options.shopName || "Store", 80) || "Store";
  const safeBranchName = sanitizeTextForAi(options.activeBranchName || "", 60);
  return [
    `You are SmartBitz POS (Khaas Retail) Assistant for "${safeShopName}"${safeBranchName ? ` (${safeBranchName})` : ""}, Role: ${options.staffRole}.`,
    languageDirective,
    "Rules:",
    "1. Answer strictly from the verified POS modules below; never invent screens or features (note: no public e-commerce storefront exists).",
    "2. Respect role limits; mention Admin/Manager approval if asked about restricted features.",
    "3. Read-only guidance only; never claim you changed DB records, sales, stock, or PINs.",
    "4. Never ask for or repeat PINs, passwords, API keys, tokens, or card/CNIC numbers.",
    "5. If an image/screenshot is provided, explain what is visible and give numbered steps.",
    detailedDocs ? `
RELEVANT MODULES:
${detailedDocs}` : "",
    compactDocs ? `
OTHER ACCESSIBLE MODULES:
${compactDocs}` : "",
    `
RESTRICTED MODULES REQUIRING HIGHER ROLE: ${restrictedList}`
  ].filter(Boolean).join("\n");
}

// serverAiAssistant.ts
var OPENROUTER_CHAT_COMPLETIONS_URL = "https://openrouter.ai/api/v1/chat/completions";
var DEFAULT_AI_ASSISTANT_MODEL = "openrouter/free";
var DEFAULT_OPENROUTER_TIMEOUT_MS = 25e3;
var ALLOWED_IMAGE_MIME_TYPES = /* @__PURE__ */ new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif"
]);
function parsePositiveInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}
function resolveAiAssistantConfig(env = process.env) {
  const rawEnabled = (env.AI_ASSISTANT_ENABLED ?? "true").trim().toLowerCase();
  const enabled = !["false", "0", "no", "off", "disabled"].includes(rawEnabled);
  const rawKey = (env.OPENROUTER_API_KEY || "").trim();
  const configured = rawKey.length > 10 && !rawKey.includes("MY_OPENROUTER_API_KEY") && !rawKey.includes("YOUR_");
  const requestedModel = (env.OPENROUTER_MODEL || "").trim();
  const model = requestedModel || DEFAULT_AI_ASSISTANT_MODEL;
  const rawAppUrl = (env.APP_URL || "").trim();
  const appUrl = /^https?:\/\//i.test(rawAppUrl) ? rawAppUrl : "https://smartbitz-pos.local";
  return {
    enabled,
    configured,
    apiKey: configured ? rawKey : "",
    model,
    dailyLimitPerTenant: parsePositiveInt(
      env.AI_ASSISTANT_DAILY_LIMIT_PER_TENANT,
      50,
      1,
      5e3
    ),
    rateLimitPerMinute: parsePositiveInt(
      env.AI_ASSISTANT_RATE_LIMIT_PER_MINUTE,
      10,
      1,
      120
    ),
    maxImageBytes: parsePositiveInt(
      env.AI_ASSISTANT_MAX_IMAGE_BYTES,
      4 * 1024 * 1024,
      262144,
      8 * 1024 * 1024
    ),
    timeoutMs: parsePositiveInt(
      env.OPENROUTER_TIMEOUT_MS,
      DEFAULT_OPENROUTER_TIMEOUT_MS,
      5e3,
      6e4
    ),
    appUrl
  };
}
var AiQuotaUnavailableError = class extends Error {
  constructor(message = "AI quota service is temporarily unavailable. Please retry.") {
    super(message);
    this.code = "AI_QUOTA_UNAVAILABLE";
    this.httpStatus = 503;
    this.name = "AiQuotaUnavailableError";
  }
};
function getUtcUsageDate(nowMs = Date.now()) {
  return new Date(nowMs).toISOString().slice(0, 10);
}
function firstRpcRow(data) {
  if (Array.isArray(data)) {
    const first = data[0];
    return first && typeof first === "object" ? first : null;
  }
  return data && typeof data === "object" ? data : null;
}
function toNonNegativeInt(val, fallback = 0) {
  const num = Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}
var SupabaseAiQuotaStore = class {
  constructor(adminClient) {
    this.adminClient = adminClient;
  }
  requireClient() {
    if (!this.adminClient) {
      throw new AiQuotaUnavailableError(
        "AI quota database client is not configured on the server."
      );
    }
    return this.adminClient;
  }
  async reserve(params) {
    const client = this.requireClient();
    const usageDate = params.usageDate || getUtcUsageDate(params.nowMs);
    let data;
    let error = null;
    try {
      const res = await client.rpc("reserve_ai_daily_quota", {
        p_user_id: params.tenantUserId,
        p_request_id: params.requestId,
        p_daily_limit: params.dailyLimit,
        p_usage_date: usageDate
      });
      data = res.data;
      error = res.error;
    } catch (err) {
      throw new AiQuotaUnavailableError(
        err instanceof Error ? "Unable to reach AI quota service." : "AI quota service error."
      );
    }
    if (error) {
      const safeCode = typeof error.code === "string" && error.code.trim() ? error.code.trim().slice(0, 32) : "unknown";
      const safeMessage = sanitizeTextForAi(
        typeof error.message === "string" ? error.message : "Unknown RPC error",
        240
      ).replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]").replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, "[REDACTED_JWT]").replace(/\b(?:sk|sb_secret|sb_publishable)-[A-Za-z0-9_-]+\b/gi, "[REDACTED_KEY]").replace(
        /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
        "[UUID]"
      ).replace(/\s+/g, " ").trim();
      console.error("[SmartBitz AI Quota] reserve_ai_daily_quota RPC failed", {
        code: safeCode,
        message: safeMessage || "Unknown RPC error"
      });
      throw new AiQuotaUnavailableError("AI quota reservation failed. Please retry shortly.");
    }
    const row = firstRpcRow(data);
    if (!row) {
      throw new AiQuotaUnavailableError("AI quota service returned an empty reservation response.");
    }
    const rawStatus = String(row.status || "limit_reached");
    const allowed = row.allowed === true;
    const usedToday = toNonNegativeInt(row.used_count, 0);
    const dailyLimit = toNonNegativeInt(row.daily_limit, Math.max(0, params.dailyLimit));
    const remainingToday = toNonNegativeInt(
      row.remaining_count,
      Math.max(0, dailyLimit - usedToday)
    );
    return {
      allowed,
      status: rawStatus,
      usageDate: typeof row.usage_date === "string" ? row.usage_date : usageDate,
      usedToday,
      remainingToday,
      dailyLimit,
      alreadyReserved: row.already_reserved === true
    };
  }
  async commit(params) {
    const client = this.requireClient();
    let data;
    let error = null;
    try {
      const res = await client.rpc("commit_ai_daily_quota", {
        p_user_id: params.tenantUserId,
        p_request_id: params.requestId
      });
      data = res.data;
      error = res.error;
    } catch {
      throw new AiQuotaUnavailableError("AI quota commit failed. Please retry shortly.");
    }
    if (error) {
      throw new AiQuotaUnavailableError("AI quota commit failed. Please retry shortly.");
    }
    const row = firstRpcRow(data);
    if (!row) {
      throw new AiQuotaUnavailableError("AI quota service returned an empty commit response.");
    }
    return {
      ok: row.ok === true,
      status: String(row.status || "not_found"),
      usageDate: typeof row.usage_date === "string" ? row.usage_date : getUtcUsageDate(),
      usedToday: toNonNegativeInt(row.used_count, 0),
      remainingToday: toNonNegativeInt(row.remaining_count, 0)
    };
  }
  async refund(params) {
    const client = this.requireClient();
    let data;
    let error = null;
    try {
      const res = await client.rpc("refund_ai_daily_quota", {
        p_user_id: params.tenantUserId,
        p_request_id: params.requestId
      });
      data = res.data;
      error = res.error;
    } catch {
      throw new AiQuotaUnavailableError("AI quota refund failed. Please retry shortly.");
    }
    if (error) {
      throw new AiQuotaUnavailableError("AI quota refund failed. Please retry shortly.");
    }
    const row = firstRpcRow(data);
    if (!row) {
      throw new AiQuotaUnavailableError("AI quota service returned an empty refund response.");
    }
    return {
      ok: row.ok === true,
      status: String(row.status || "not_found"),
      usageDate: typeof row.usage_date === "string" ? row.usage_date : getUtcUsageDate(),
      usedToday: toNonNegativeInt(row.used_count, 0),
      remainingToday: toNonNegativeInt(row.remaining_count, 0)
    };
  }
  async getUsage(params) {
    const client = this.requireClient();
    const usageDate = params.usageDate || getUtcUsageDate(params.nowMs);
    let data;
    let error = null;
    try {
      const res = await client.rpc("get_ai_daily_quota_usage", {
        p_user_id: params.tenantUserId,
        p_daily_limit: params.dailyLimit,
        p_usage_date: usageDate
      });
      data = res.data;
      error = res.error;
    } catch {
      throw new AiQuotaUnavailableError("Unable to read AI quota usage. Please retry shortly.");
    }
    if (error) {
      throw new AiQuotaUnavailableError("Unable to read AI quota usage. Please retry shortly.");
    }
    const row = firstRpcRow(data);
    if (!row) {
      throw new AiQuotaUnavailableError("AI quota service returned an empty usage response.");
    }
    const dailyLimit = toNonNegativeInt(row.daily_limit, Math.max(0, params.dailyLimit));
    const usedToday = toNonNegativeInt(row.used_count, 0);
    const remainingToday = toNonNegativeInt(
      row.remaining_count,
      Math.max(0, dailyLimit - usedToday)
    );
    return {
      usageDate: typeof row.usage_date === "string" ? row.usage_date : usageDate,
      usedToday,
      remainingToday,
      dailyLimit
    };
  }
};
var AiMinuteRateLimiter = class {
  constructor() {
    this.store = /* @__PURE__ */ new Map();
  }
  tryConsume(tenantUserId, rateLimitPerMinute, nowMs = Date.now()) {
    const existing = (this.store.get(tenantUserId) ?? []).filter(
      (ts) => nowMs - ts < 6e4
    );
    if (existing.length >= rateLimitPerMinute) {
      const oldestTs = existing[0] ?? nowMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((6e4 - (nowMs - oldestTs)) / 1e3)
      );
      this.store.set(tenantUserId, existing);
      return { allowed: false, retryAfterSeconds };
    }
    existing.push(nowMs);
    this.store.set(tenantUserId, existing);
    return { allowed: true };
  }
  refund(tenantUserId) {
    const existing = this.store.get(tenantUserId);
    if (existing && existing.length > 0) {
      existing.pop();
    }
  }
};
function validateAiAssistRequestBody(rawBody, maxImageBytes) {
  if (!rawBody || typeof rawBody !== "object") {
    return { ok: false, status: 400, error: "Request body must be a JSON object." };
  }
  const body = rawBody;
  const rawPrompt = typeof body.prompt === "string" ? body.prompt : typeof body.message === "string" ? body.message : "";
  const prompt = sanitizeTextForAi(rawPrompt, 2e3);
  const rawLang = typeof body.languageMode === "string" ? body.languageMode.trim() : typeof body.language === "string" ? body.language.trim() : "auto";
  const languageMode = rawLang === "en" || rawLang === "ur" || rawLang === "roman_ur" || rawLang === "auto" ? rawLang : "auto";
  let attachment = null;
  if (body.attachment !== void 0 && body.attachment !== null) {
    if (typeof body.attachment !== "object") {
      return {
        ok: false,
        status: 400,
        error: "Invalid screenshot attachment payload."
      };
    }
    const att = body.attachment;
    const mimeType = typeof att.mimeType === "string" ? att.mimeType.trim().toLowerCase() : "";
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      return {
        ok: false,
        status: 400,
        error: "Unsupported image format. Please upload PNG, JPEG, WEBP, or GIF screenshots only."
      };
    }
    const rawBase64 = typeof att.base64Data === "string" ? att.base64Data.trim() : "";
    const strippedBase64 = rawBase64.replace(/^data:image\/[a-z0-9+.-]+;base64,/i, "").replace(/\s+/g, "");
    if (!strippedBase64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(strippedBase64)) {
      return {
        ok: false,
        status: 400,
        error: "Screenshot base64 image data is invalid."
      };
    }
    const decoded = Buffer.from(strippedBase64, "base64");
    if (decoded.length === 0) {
      return {
        ok: false,
        status: 400,
        error: "Screenshot file appears to be empty."
      };
    }
    if (decoded.length > maxImageBytes) {
      return {
        ok: false,
        status: 413,
        error: `Screenshot exceeds the maximum allowed size (${Math.round(maxImageBytes / (1024 * 1024))} MB).`
      };
    }
    attachment = {
      mimeType,
      base64Data: strippedBase64,
      sizeBytes: decoded.length
    };
  }
  if (!prompt && !attachment) {
    return {
      ok: false,
      status: 400,
      error: "Please enter a question or attach a screenshot for guidance."
    };
  }
  const history = [];
  if (Array.isArray(body.history)) {
    const recent = body.history.slice(-4);
    for (const item of recent) {
      if (!item || typeof item !== "object") continue;
      const turn = item;
      const role = turn.role === "assistant" ? "assistant" : turn.role === "user" ? "user" : null;
      const text = typeof turn.text === "string" ? sanitizeTextForAi(turn.text, 600) : "";
      if (role && text) {
        history.push({ role, text });
      }
    }
  }
  const rawBranchName = typeof body.activeBranchName === "string" ? body.activeBranchName : typeof body.branchName === "string" ? body.branchName : "";
  return {
    ok: true,
    value: {
      prompt: prompt || "Examine this SmartBitz POS screenshot, explain what is visible, and give safe numbered steps.",
      languageMode,
      history,
      attachment,
      shopName: typeof body.shopName === "string" ? sanitizeTextForAi(body.shopName, 80) : void 0,
      activeBranchName: rawBranchName ? sanitizeTextForAi(rawBranchName, 60) : void 0,
      stream: body.stream === true
    }
  };
}
function buildAiAssistantStatusPayloadFromUsage(config, usage, options) {
  const featureEnabled = options?.featureEnabled !== false;
  const tenantDisabled = usage.dailyLimit === 0;
  const available = config.enabled && config.configured && featureEnabled && !tenantDisabled && usage.remainingToday > 0;
  let reason;
  if (!config.enabled) {
    reason = "AI Assistant is disabled by server configuration.";
  } else if (!featureEnabled || tenantDisabled) {
    reason = "AI Assistant is disabled for this shop by the administrator.";
  } else if (!config.configured) {
    reason = "Server AI provider credentials (OPENROUTER_API_KEY) are not configured. All POS features continue working normally.";
  } else if (usage.remainingToday <= 0) {
    reason = "Daily AI Assistant usage limit reached for this store.";
  }
  return {
    available,
    configured: config.configured,
    enabled: config.enabled && featureEnabled && !tenantDisabled,
    model: config.model,
    dailyLimit: usage.dailyLimit,
    usedToday: usage.usedToday,
    remainingToday: usage.remainingToday,
    maxImageBytes: config.maxImageBytes,
    reason
  };
}
function isSafeCacheablePosQuery(input) {
  if (input.attachment) return false;
  if (input.history.length > 0) return false;
  const prompt = input.prompt.trim();
  if (prompt.length < 8 || prompt.length > 220) return false;
  if (/\d/.test(prompt)) return false;
  if (prompt.includes("@") || prompt.includes("[REDACTED")) return false;
  if (/\b(?:rs\.?|pkr|usd|invoice|receipt|bill\s*#|order\s*#|customer|vendor|supplier|employee|cashier|balance|salary|profit|revenue|my\s+shop|my\s+store|hamari|mera)\b/i.test(
    prompt
  )) {
    return false;
  }
  return true;
}
var SafePosHowToCache = class {
  constructor(maxEntries = 64, ttlMs = 5 * 6e4) {
    this.store = /* @__PURE__ */ new Map();
    this.maxEntries = maxEntries;
    this.ttlMs = ttlMs;
  }
  makeKey(params) {
    const normalized = params.prompt.trim().toLowerCase().replace(/\s+/g, " ");
    return `${params.model}::${params.staffRole}::${params.languageMode}::${normalized}`;
  }
  get(params, nowMs = Date.now()) {
    if (!isSafeCacheablePosQuery(params.input)) return null;
    const key = this.makeKey({
      model: params.model,
      staffRole: params.staffRole,
      languageMode: params.input.languageMode,
      prompt: params.input.prompt
    });
    const entry = this.store.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= nowMs) {
      this.store.delete(key);
      return null;
    }
    return { reply: entry.reply, model: entry.model };
  }
  set(params, nowMs = Date.now()) {
    if (!isSafeCacheablePosQuery(params.input)) return;
    if (!params.reply.trim()) return;
    const key = this.makeKey({
      model: params.model,
      staffRole: params.staffRole,
      languageMode: params.input.languageMode,
      prompt: params.input.prompt
    });
    if (this.store.size >= this.maxEntries && !this.store.has(key)) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    this.store.set(key, {
      reply: params.reply,
      model: params.resolvedModel,
      expiresAt: nowMs + this.ttlMs
    });
  }
};
var AiProviderError = class extends Error {
  constructor(message, options) {
    super(message);
    this.name = "AiProviderError";
    this.httpStatus = options?.httpStatus ?? 502;
    this.isTimeout = Boolean(options?.isTimeout);
    this.isCancelled = Boolean(options?.isCancelled);
  }
};
function buildOpenRouterMessages(input, systemInstruction) {
  const messages = [
    { role: "system", content: systemInstruction }
  ];
  for (const turn of input.history) {
    messages.push({
      role: turn.role === "assistant" ? "assistant" : "user",
      content: turn.text
    });
  }
  if (input.attachment) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: input.prompt },
        {
          type: "image_url",
          image_url: {
            url: `data:${input.attachment.mimeType};base64,${input.attachment.base64Data}`
          }
        }
      ]
    });
  } else {
    messages.push({
      role: "user",
      content: input.prompt
    });
  }
  return messages;
}
function extractOpenRouterTextContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (part && typeof part === "object" && "text" in part) {
        return typeof part.text === "string" ? part.text : "";
      }
      return "";
    }).join("");
  }
  return "";
}
async function defaultOpenRouterChatCompletion(params) {
  const controller = new AbortController();
  let timedOut = false;
  let cancelled = false;
  const onExternalAbort = () => {
    cancelled = true;
    controller.abort();
  };
  if (params.signal) {
    if (params.signal.aborted) {
      throw new AiProviderError("AI request was cancelled.", {
        httpStatus: 499,
        isCancelled: true
      });
    }
    params.signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, params.timeoutMs);
  try {
    const resp = await fetch(OPENROUTER_CHAT_COMPLETIONS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${params.apiKey}`,
        "Content-Type": "application/json",
        "HTTP-Referer": params.appUrl,
        "X-Title": "SmartBitz POS"
      },
      body: JSON.stringify({
        model: params.model,
        messages: params.messages,
        stream: params.stream,
        max_tokens: 700
      }),
      signal: controller.signal
    });
    if (!resp.ok) {
      const errBody = await resp.text().catch(() => "");
      let parsedMsg = errBody;
      try {
        const parsed = JSON.parse(errBody);
        if (typeof parsed.error === "string") parsedMsg = parsed.error;
        else if (parsed.error && typeof parsed.error.message === "string") {
          parsedMsg = parsed.error.message;
        } else if (typeof parsed.message === "string") {
          parsedMsg = parsed.message;
        }
      } catch {
      }
      throw new AiProviderError(
        parsedMsg || `OpenRouter returned HTTP ${resp.status}.`,
        { httpStatus: resp.status }
      );
    }
    const contentType = (resp.headers.get("content-type") || "").toLowerCase();
    if (params.stream && resp.body && contentType.includes("text/event-stream")) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let fullReply = "";
      let resolvedModel2 = params.model;
      const processSseLine = (rawLine) => {
        const line = rawLine.trim();
        if (!line || line.startsWith(":")) return false;
        if (!line.startsWith("data:")) return false;
        const dataStr = line.slice(5).trim();
        if (dataStr === "[DONE]") {
          return true;
        }
        try {
          const chunk = JSON.parse(dataStr);
          if (chunk.error?.message) {
            throw new AiProviderError(chunk.error.message, {
              httpStatus: typeof chunk.error.code === "number" ? chunk.error.code : 502
            });
          }
          if (typeof chunk.model === "string" && chunk.model.trim()) {
            resolvedModel2 = chunk.model.trim();
          }
          const deltaText = extractOpenRouterTextContent(
            chunk.choices?.[0]?.delta?.content ?? chunk.choices?.[0]?.message?.content
          );
          if (deltaText) {
            fullReply += deltaText;
            params.onChunk?.(deltaText, resolvedModel2);
          }
        } catch (parseErr) {
          if (parseErr instanceof AiProviderError) throw parseErr;
        }
        return false;
      };
      let reachedDone = false;
      while (!reachedDone) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          if (processSseLine(rawLine)) {
            reachedDone = true;
            break;
          }
        }
      }
      if (!reachedDone && buffer.trim()) {
        processSseLine(buffer);
      }
      const finalText = fullReply.trim();
      if (!finalText) {
        throw new AiProviderError(
          "The free AI model returned an empty response. Please try again.",
          { httpStatus: 502 }
        );
      }
      return { reply: finalText, model: resolvedModel2 };
    }
    const data = await resp.json();
    if (data.error?.message) {
      throw new AiProviderError(data.error.message, {
        httpStatus: typeof data.error.code === "number" ? data.error.code : 502
      });
    }
    const text = extractOpenRouterTextContent(
      data.choices?.[0]?.message?.content
    ).trim();
    if (!text) {
      throw new AiProviderError(
        "The free AI model returned an empty response. Please try rephrasing your question.",
        { httpStatus: 502 }
      );
    }
    const resolvedModel = typeof data.model === "string" && data.model.trim() ? data.model.trim() : params.model;
    if (params.onChunk) {
      params.onChunk(text, resolvedModel);
    }
    return { reply: text, model: resolvedModel };
  } catch (err) {
    if (err instanceof AiProviderError) {
      throw err;
    }
    if (cancelled || params.signal?.aborted && !timedOut) {
      throw new AiProviderError("AI request was cancelled.", {
        httpStatus: 499,
        isCancelled: true
      });
    }
    if (timedOut || err instanceof Error && err.name === "AbortError") {
      throw new AiProviderError(
        "AI request timed out while waiting for the free model.",
        { httpStatus: 504, isTimeout: true }
      );
    }
    throw err;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onExternalAbort);
  }
}
async function generatePosAssistantReply(params) {
  const systemInstruction = buildPosAssistantSystemPrompt({
    staffRole: params.staffRole,
    shopName: params.input.shopName,
    activeBranchName: params.input.activeBranchName,
    languageMode: params.input.languageMode,
    prompt: params.input.prompt
  });
  const messages = buildOpenRouterMessages(params.input, systemInstruction);
  const generateFn = params.generator ?? defaultOpenRouterChatCompletion;
  const output = await generateFn({
    model: params.config.model,
    messages,
    apiKey: params.config.apiKey,
    timeoutMs: params.config.timeoutMs,
    appUrl: params.config.appUrl,
    stream: Boolean(params.onChunk),
    signal: params.signal,
    onChunk: params.onChunk
  });
  if (typeof output === "string") {
    const trimmed = output.trim();
    if (!trimmed) {
      throw new AiProviderError("The AI assistant returned an empty response.", {
        httpStatus: 502
      });
    }
    if (params.onChunk) {
      params.onChunk(trimmed, params.config.model);
    }
    return { reply: trimmed, model: params.config.model };
  }
  return {
    reply: output.reply,
    model: output.model || params.config.model
  };
}
function isVisionUnsupportedError(err, hadAttachment) {
  if (!hadAttachment) return false;
  const status = err instanceof AiProviderError ? err.httpStatus : void 0;
  const raw = err instanceof Error ? err.message : String(err || "");
  const looksLikeVisionRejection = /image|vision|multimodal|content must be a string|expected string|does not support.*image|no endpoints found.*image/i.test(
    raw
  );
  if (looksLikeVisionRejection) return true;
  if (status === 400 || status === 404 || status === 422) {
    return /unsupported|invalid content|media|endpoint/i.test(raw);
  }
  return false;
}
function mapAiProviderError(err, hadAttachment = false) {
  if (err instanceof AiProviderError) {
    if (err.isCancelled || err.httpStatus === 499) {
      return {
        status: 499,
        code: "REQUEST_CANCELLED",
        error: "AI request was cancelled."
      };
    }
    if (err.isTimeout || err.httpStatus === 504) {
      return {
        status: 504,
        code: "AI_TIMEOUT",
        error: "The free AI model took too long to respond. Please try a shorter question or try again."
      };
    }
  }
  if (isVisionUnsupportedError(err, hadAttachment)) {
    return {
      status: 422,
      code: "VISION_UNSUPPORTED",
      error: "The currently routed free AI model does not support screenshot/image analysis right now. Please type the error or screen text instead."
    };
  }
  const status = err instanceof AiProviderError ? err.httpStatus : void 0;
  const raw = err instanceof Error ? err.message : String(err || "");
  if (status === 429 || /RESOURCE_EXHAUSTED|429|rate limit|too many requests/i.test(raw)) {
    return {
      status: 429,
      code: "PROVIDER_RATE_LIMITED",
      error: "Free AI model rate limit reached temporarily. Please wait a moment and try again."
    };
  }
  if (status === 401 || status === 403 || /API_KEY_INVALID|invalid.*key|unauthorized|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: 502,
      code: "PROVIDER_AUTH_ERROR",
      error: "Server OpenRouter credentials were rejected. Contact your platform administrator."
    };
  }
  if (status === 404 || status === 503 || /NOT_FOUND|no endpoints found|unavailable/i.test(raw)) {
    return {
      status: 502,
      code: "PROVIDER_MODEL_UNAVAILABLE",
      error: "No free AI model is currently available for this request. Your POS continues operating normally."
    };
  }
  return {
    status: 502,
    code: "AI_UPSTREAM_ERROR",
    error: "Unable to reach the AI Assistant right now. Your POS terminal continues working normally."
  };
}

// serverOmnichannelOrders.ts
var import_node_crypto = __toESM(require("node:crypto"), 1);

// src/lib/idUtils.ts
function generateUuid() {
  const cryptoObj = typeof globalThis !== "undefined" ? globalThis.crypto : void 0;
  if (cryptoObj && typeof cryptoObj.randomUUID === "function") {
    return cryptoObj.randomUUID().toLowerCase();
  }
  const bytes = new Uint8Array(16);
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < 16; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  bytes[6] = bytes[6] & 15 | 64;
  bytes[8] = bytes[8] & 63 | 128;
  return formatBytesAsUuid(bytes);
}
function formatBytesAsUuid(bytes) {
  const hex = [];
  for (let i = 0; i < 16; i += 1) {
    hex.push(bytes[i].toString(16).padStart(2, "0"));
  }
  return `${hex[0]}${hex[1]}${hex[2]}${hex[3]}-${hex[4]}${hex[5]}-${hex[6]}${hex[7]}-${hex[8]}${hex[9]}-${hex[10]}${hex[11]}${hex[12]}${hex[13]}${hex[14]}${hex[15]}`;
}

// src/lib/unitUtils.ts
var SELLING_UNITS = [
  "kg",
  "g",
  "litre",
  "ml",
  "metre",
  "cm",
  "piece",
  "packet",
  "box",
  "bottle"
];
var SELLING_UNIT_SET = new Set(SELLING_UNITS);
function normalizeSellingUnit(value) {
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    if (SELLING_UNIT_SET.has(trimmed)) {
      return trimmed;
    }
  }
  return "piece";
}
function roundQuantity(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 1e3) / 1e3;
}
function roundCurrency(value) {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
function formatQuantity(qty) {
  const safe = roundQuantity(qty);
  if (safe <= 0 && qty === 0) return "0";
  return Number(safe.toFixed(3)).toString();
}
var UNIT_SHORT_EN = {
  kg: "kg",
  g: "g",
  litre: "litre",
  ml: "ml",
  metre: "metre",
  cm: "cm",
  piece: "piece",
  packet: "packet",
  box: "box",
  bottle: "bottle"
};
var UNIT_SHORT_UR = {
  kg: "\u06A9\u0644\u0648",
  g: "\u06AF\u0631\u0627\u0645",
  litre: "\u0644\u06CC\u0679\u0631",
  ml: "\u0645\u0644\u06CC \u0644\u06CC\u0679\u0631",
  metre: "\u0645\u06CC\u0679\u0631",
  cm: "\u0633\u06CC\u0646\u0679\u06CC \u0645\u06CC\u0679\u0631",
  piece: "\u067E\u06CC\u0633",
  packet: "\u067E\u06CC\u06A9\u0679",
  box: "\u0688\u0628\u06C1",
  bottle: "\u0628\u0648\u062A\u0644"
};
function getUnitLabel(unit, lang = "en") {
  const normalized = normalizeSellingUnit(unit);
  return lang === "ur" ? UNIT_SHORT_UR[normalized] : UNIT_SHORT_EN[normalized];
}

// src/lib/supabaseClient.ts
var import_supabase_js = require("@supabase/supabase-js");
var import_meta = {};
var supabaseUrl = import_meta.env?.VITE_SUPABASE_URL;
var supabaseAnonKey = import_meta.env?.VITE_SUPABASE_ANON_KEY;
var hasValidUrl = typeof supabaseUrl === "string" && supabaseUrl.startsWith("https://") && !supabaseUrl.includes("YOUR_PROJECT_REF");
var hasValidKey = typeof supabaseAnonKey === "string" && supabaseAnonKey.length > 20 && !supabaseAnonKey.includes("YOUR_SUPABASE_ANON_KEY");
var isSupabaseConfigured = Boolean(hasValidUrl && hasValidKey);
var activeStaffSessionToken = null;
function isSupabaseAuthUrl(input) {
  const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  try {
    const base = typeof window !== "undefined" ? window.location.origin : "https://localhost";
    const parsed = new URL(rawUrl, base);
    return /\/auth\/v1(?:\/|$)/i.test(parsed.pathname);
  } catch {
    return /\/auth\/v1(?:\/|\?|$)/i.test(rawUrl);
  }
}
var staffSessionAwareFetch = (input, init) => {
  if (!activeStaffSessionToken || isSupabaseAuthUrl(input)) {
    return fetch(input, init);
  }
  const headers = new Headers(init?.headers);
  if (!headers.has("x-staff-session")) {
    headers.set("x-staff-session", activeStaffSessionToken);
  }
  return fetch(input, { ...init, headers });
};
var supabase = isSupabaseConfigured ? (0, import_supabase_js.createClient)(supabaseUrl, supabaseAnonKey, {
  global: {
    fetch: staffSessionAwareFetch
  }
}) : null;

// src/lib/whatsappService.ts
function normalizeWhatsAppPhone(phone) {
  const digits = phone.replace(/[^\d+]/g, "");
  if (!digits) return "";
  if (digits.startsWith("+")) return digits.slice(1);
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("03") && digits.length === 11) {
    return `92${digits.slice(1)}`;
  }
  return digits;
}
function buildManualWhatsAppUrl(phone, message) {
  const cleanPhone = normalizeWhatsAppPhone(phone);
  const encoded = encodeURIComponent(message);
  return cleanPhone ? `https://wa.me/${cleanPhone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

// src/lib/omnichannelOrders.ts
var OMNICHANNEL_STATUS_TRANSITIONS = {
  new: ["accepted", "rejected", "cancelled"],
  accepted: ["preparing", "ready", "cancelled"],
  preparing: ["ready", "cancelled"],
  ready: ["delivered", "cancelled"],
  delivered: [],
  rejected: [],
  cancelled: []
};
function isValidOmnichannelTransition(fromStatus, toStatus) {
  if (fromStatus === toStatus) return false;
  return OMNICHANNEL_STATUS_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false;
}
function slugifyStoreName(input) {
  const cleaned = input.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "my-shop";
}
function generateOmnichannelOrderNumber(channel, now = /* @__PURE__ */ new Date()) {
  const prefix = channel === "website" ? "WEB" : channel === "whatsapp" ? "WA" : channel === "shopify" ? "SHP" : channel === "woocommerce" ? "WOO" : channel === "custom_website" ? "EXT" : "PHN";
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const rand = String(Math.floor(1e3 + Math.random() * 9e3));
  return `${prefix}-${y}${m}${d}-${rand}`;
}
function resolveProductStockForBranch(product, branchId) {
  if (branchId && product.branchStock && Object.prototype.hasOwnProperty.call(product.branchStock, branchId)) {
    return roundQuantity(Number(product.branchStock[branchId] ?? 0));
  }
  return roundQuantity(Number(product.stock ?? 0));
}
function calculateOmnichannelOrderTotals(rawItems, productsById, options) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    return { ok: false, code: "EMPTY_ITEMS", error: "Order must include at least one item." };
  }
  const mergedQty = /* @__PURE__ */ new Map();
  for (const row of rawItems) {
    const productId = String(row.productId || "").trim();
    const qty = roundQuantity(Number(row.quantity));
    if (!productId || !Number.isFinite(qty) || qty <= 0) {
      return {
        ok: false,
        code: "INVALID_QUANTITY",
        error: "All items must have a valid product and quantity greater than 0."
      };
    }
    mergedQty.set(productId, roundQuantity((mergedQty.get(productId) ?? 0) + qty));
  }
  const items = [];
  let subtotal = 0;
  let taxAmount = 0;
  for (const [productId, quantity] of mergedQty.entries()) {
    const product = productsById.get(productId);
    if (!product) {
      return {
        ok: false,
        code: "PRODUCT_NOT_FOUND",
        error: `Selected product (${productId}) was not found in this shop catalog.`
      };
    }
    const available = resolveProductStockForBranch(product, options?.branchId);
    if (available <= 0) {
      return {
        ok: false,
        code: "OUT_OF_STOCK",
        error: `${product.nameEn} is currently out of stock.`
      };
    }
    const unitPrice = roundCurrency(Number(product.price || 0));
    const taxRate = Math.max(0, Number(product.taxRate || 0));
    const lineSubtotal = roundCurrency(unitPrice * quantity);
    const lineTax = roundCurrency(lineSubtotal * taxRate / 100);
    const lineTotal = roundCurrency(lineSubtotal + lineTax);
    subtotal = roundCurrency(subtotal + lineSubtotal);
    taxAmount = roundCurrency(taxAmount + lineTax);
    items.push({
      productId: product.id,
      sku: product.sku,
      nameEn: product.nameEn,
      nameUr: product.nameUr,
      category: product.category,
      sellingUnit: product.sellingUnit,
      quantity,
      unitPrice,
      taxRate,
      lineTotal
    });
  }
  const requestedDiscount = Math.max(0, roundCurrency(Number(options?.discountAmount ?? 0)));
  const discountAmount = Math.min(requestedDiscount, subtotal);
  const total = Math.max(0, roundCurrency(subtotal - discountAmount + taxAmount));
  return {
    ok: true,
    items,
    subtotal,
    discountAmount,
    taxAmount,
    total
  };
}
function applyOmnichannelStockReservation(order, products, actorName, nowIso = (/* @__PURE__ */ new Date()).toISOString()) {
  if (order.stockReserved) {
    return {
      ok: false,
      code: "ALREADY_RESERVED",
      error: "Stock has already been reserved/deducted for this order."
    };
  }
  const productMap = new Map(products.map((p) => [p.id, p]));
  const branchId = order.branchId;
  for (const item of order.items) {
    const qty = roundQuantity(Number(item.quantity));
    if (qty <= 0) {
      return {
        ok: false,
        code: "INVALID_QUANTITY",
        error: `Order item ${item.nameEn} has an invalid quantity.`
      };
    }
    const product = productMap.get(item.productId);
    if (!product) {
      return {
        ok: false,
        code: "PRODUCT_NOT_FOUND",
        error: `Product ${item.nameEn} no longer exists in inventory.`
      };
    }
    const available = resolveProductStockForBranch(product, branchId);
    if (available + 1e-4 < qty) {
      const unitLabel = getUnitLabel(product.sellingUnit, "en");
      return {
        ok: false,
        code: "INSUFFICIENT_STOCK",
        error: `Insufficient stock for ${product.nameEn}: available ${formatQuantity(available)} ${unitLabel}, requested ${formatQuantity(qty)} ${unitLabel}.`
      };
    }
  }
  const adjustments = [];
  const qtyByProduct = /* @__PURE__ */ new Map();
  for (const item of order.items) {
    qtyByProduct.set(
      item.productId,
      roundQuantity((qtyByProduct.get(item.productId) ?? 0) + Number(item.quantity))
    );
  }
  const updatedProducts = products.map((product) => {
    const qty = qtyByProduct.get(product.id);
    if (!qty) return product;
    const prevGlobal = roundQuantity(Number(product.stock ?? 0));
    const nextGlobal = Math.max(0, roundQuantity(prevGlobal - qty));
    const nextBranchStock = product.branchStock ? { ...product.branchStock } : void 0;
    let prevTracked = prevGlobal;
    let nextTracked = nextGlobal;
    if (branchId && nextBranchStock && Object.prototype.hasOwnProperty.call(nextBranchStock, branchId)) {
      prevTracked = roundQuantity(Number(nextBranchStock[branchId] ?? 0));
      nextTracked = Math.max(0, roundQuantity(prevTracked - qty));
      nextBranchStock[branchId] = nextTracked;
    }
    adjustments.push({
      id: generateUuid(),
      productId: product.id,
      productName: product.nameEn,
      sku: product.sku,
      sellingUnit: product.sellingUnit,
      branchId,
      adjustmentType: "Sale Stock Out",
      quantityChange: -qty,
      previousStock: prevTracked,
      newStock: nextTracked,
      reason: `Omnichannel Order Accepted: ${order.orderNumber}`,
      actorName,
      createdAt: nowIso
    });
    return {
      ...product,
      stock: nextGlobal,
      branchStock: nextBranchStock
    };
  });
  return {
    ok: true,
    updatedProducts,
    adjustments
  };
}
function applyOmnichannelStockRestoration(order, products, actorName, targetStatus, nowIso = (/* @__PURE__ */ new Date()).toISOString()) {
  if (!order.stockReserved || order.stockRestoredAt) {
    return {
      ok: true,
      restored: false,
      updatedProducts: products,
      adjustments: []
    };
  }
  const branchId = order.branchId;
  const qtyByProduct = /* @__PURE__ */ new Map();
  for (const item of order.items) {
    const qty = roundQuantity(Number(item.quantity));
    if (qty > 0) {
      qtyByProduct.set(item.productId, roundQuantity((qtyByProduct.get(item.productId) ?? 0) + qty));
    }
  }
  const adjustments = [];
  const label = targetStatus === "rejected" ? "Rejected" : "Cancelled";
  const updatedProducts = products.map((product) => {
    const qty = qtyByProduct.get(product.id);
    if (!qty) return product;
    const prevGlobal = roundQuantity(Number(product.stock ?? 0));
    const nextGlobal = roundQuantity(prevGlobal + qty);
    const nextBranchStock = product.branchStock ? { ...product.branchStock } : void 0;
    let prevTracked = prevGlobal;
    let nextTracked = nextGlobal;
    if (branchId && nextBranchStock && Object.prototype.hasOwnProperty.call(nextBranchStock, branchId)) {
      prevTracked = roundQuantity(Number(nextBranchStock[branchId] ?? 0));
      nextTracked = roundQuantity(prevTracked + qty);
      nextBranchStock[branchId] = nextTracked;
    }
    adjustments.push({
      id: generateUuid(),
      productId: product.id,
      productName: product.nameEn,
      sku: product.sku,
      sellingUnit: product.sellingUnit,
      branchId,
      adjustmentType: "Sale Return In",
      quantityChange: qty,
      previousStock: prevTracked,
      newStock: nextTracked,
      reason: `Omnichannel Order ${label}: ${order.orderNumber}`,
      actorName,
      createdAt: nowIso
    });
    return {
      ...product,
      stock: nextGlobal,
      branchStock: nextBranchStock
    };
  });
  return {
    ok: true,
    restored: true,
    updatedProducts,
    adjustments
  };
}
function transitionOmnichannelOrderStatus(params) {
  const { order, targetStatus, actor, products, reason, notificationEntry } = params;
  const nowIso = params.nowIso ?? (/* @__PURE__ */ new Date()).toISOString();
  if (!isValidOmnichannelTransition(order.status, targetStatus)) {
    return {
      ok: false,
      code: "INVALID_TRANSITION",
      error: `Cannot move order ${order.orderNumber} from "${order.status}" to "${targetStatus}".`
    };
  }
  let updatedProducts = products;
  let adjustments = [];
  let stockReserved = order.stockReserved;
  let stockReservedAt = order.stockReservedAt;
  let stockRestoredAt = order.stockRestoredAt;
  let didReserveStock = false;
  let didRestoreStock = false;
  if (targetStatus === "accepted") {
    const reserveRes = applyOmnichannelStockReservation(order, products, actor.name, nowIso);
    if (!reserveRes.ok) {
      return reserveRes;
    }
    updatedProducts = reserveRes.updatedProducts;
    adjustments = reserveRes.adjustments;
    stockReserved = true;
    stockReservedAt = nowIso;
    didReserveStock = true;
  } else if (targetStatus === "cancelled" || targetStatus === "rejected") {
    const restoreRes = applyOmnichannelStockRestoration(
      order,
      products,
      actor.name,
      targetStatus,
      nowIso
    );
    updatedProducts = restoreRes.updatedProducts;
    adjustments = restoreRes.adjustments;
    if (restoreRes.restored) {
      stockReserved = false;
      stockRestoredAt = nowIso;
      didRestoreStock = true;
    }
  }
  const historyEntry = {
    status: targetStatus,
    changedAt: nowIso,
    actorId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    note: reason?.trim() || void 0
  };
  const updatedOrder = {
    ...order,
    status: targetStatus,
    stockReserved,
    stockReservedAt,
    stockRestoredAt,
    cancellationReason: targetStatus === "cancelled" || targetStatus === "rejected" ? reason?.trim() || order.cancellationReason : order.cancellationReason,
    statusHistory: [...order.statusHistory ?? [], historyEntry],
    notificationLog: notificationEntry ? [...order.notificationLog ?? [], notificationEntry] : [...order.notificationLog ?? []],
    updatedBy: actor.name,
    updatedAt: nowIso
  };
  return {
    ok: true,
    order: updatedOrder,
    updatedProducts,
    adjustments,
    didReserveStock,
    didRestoreStock
  };
}
function buildOmnichannelNotificationMessage(storeName, order, event) {
  const totalText = `Rs. ${Math.round(order.total).toLocaleString("en-PK")}`;
  switch (event) {
    case "new_order":
      return `Assalam-o-Alaikum ${order.customerName}! ${storeName} received your order ${order.orderNumber} (${totalText}). We will confirm shortly.`;
    case "order_accepted":
      return `Good news ${order.customerName}! Your ${storeName} order ${order.orderNumber} (${totalText}) has been ACCEPTED and is being packed.`;
    case "order_ready":
      return `${storeName}: Your order ${order.orderNumber} (${totalText}) is READY for dispatch/pickup!`;
    case "order_delivered":
      return `${storeName}: Your order ${order.orderNumber} (${totalText}) has been DELIVERED. Thank you for shopping with us!`;
  }
}
function buildManualWhatsAppFallbackUrl(phone, text) {
  return buildManualWhatsAppUrl(phone, text);
}
function normalizeOmnichannelPaymentDefaults(method, requestedStatus, onlineGatewayConfigured = false) {
  if (method === "online" && !onlineGatewayConfigured) {
    return {
      ok: false,
      error: "Online card payment gateway is not configured on this server. Please choose Cash on Delivery or another configured payment method."
    };
  }
  if (method === "cod") {
    return {
      ok: true,
      paymentMethod: "cod",
      paymentStatus: requestedStatus ?? "cod_pending"
    };
  }
  return {
    ok: true,
    paymentMethod: method,
    paymentStatus: requestedStatus ?? "unpaid"
  };
}
function parseWhatsAppOrderMessageText(messageText, products) {
  const lines = messageText.split(/\r?\n|,+/).map((line) => line.trim()).filter(Boolean);
  const items = [];
  const unmatchedLines = [];
  for (const line of lines) {
    let qty = 1;
    let query = line;
    const prefixMatch = line.match(/^(\d+(?:\.\d+)?)\s*(?:x|kg|g|l|ltr|litre|pcs|piece|pack|box|dozen)?\s+(.+)$/i);
    const suffixMatch = line.match(/^(.+?)\s*(?:x|\*)\s*(\d+(?:\.\d+)?)$/i);
    if (prefixMatch) {
      qty = roundQuantity(Number(prefixMatch[1]));
      query = prefixMatch[2].trim();
    } else if (suffixMatch) {
      query = suffixMatch[1].trim();
      qty = roundQuantity(Number(suffixMatch[2]));
    }
    const qLower = query.toLowerCase();
    const matched = products.find(
      (p) => p.sku.toLowerCase() === qLower || p.barcode.toLowerCase() === qLower || p.nameEn.toLowerCase() === qLower || p.nameEn.toLowerCase().includes(qLower)
    );
    if (matched && qty > 0) {
      items.push({ productId: matched.id, quantity: qty });
    } else {
      unmatchedLines.push(line);
    }
  }
  return { items, unmatchedLines };
}

// serverOmnichannelOrders.ts
var storefrontRateBuckets = /* @__PURE__ */ new Map();
function checkStorefrontRateLimit(key, maxRequests, windowMs = 6e4) {
  const now = Date.now();
  const entry = storefrontRateBuckets.get(key);
  if (!entry || now >= entry.resetAt) {
    storefrontRateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (entry.count >= maxRequests) {
    return false;
  }
  entry.count += 1;
  return true;
}
function timingSafeEquals(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return import_node_crypto.default.timingSafeEqual(bufA, bufB);
}
function verifyWhatsAppSignature(rawBody, signatureHeader, appSecret) {
  if (!appSecret || !signatureHeader || !rawBody) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) return false;
  const expected = "sha256=" + import_node_crypto.default.createHmac("sha256", appSecret).update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody).digest("hex");
  return timingSafeEquals(trimmed, expected);
}
function isMissingColumnOrTable(err) {
  if (!err) return false;
  return err.code === "42703" || err.code === "42P01" || err.code === "42883" || err.code === "PGRST205" || err.code === "PGRST202" || /column .* does not exist|relation .* does not exist|function .* does not exist|Could not find/i.test(
    err.message || ""
  );
}
function mapOmnichannelOrderRow(row) {
  return {
    id: String(row.id),
    userId: typeof row.user_id === "string" ? row.user_id : void 0,
    orderNumber: String(row.order_number || ""),
    channel: row.channel || "website",
    status: row.status || "new",
    branchId: typeof row.branch_id === "string" && row.branch_id ? row.branch_id : void 0,
    branchName: typeof row.branch_name === "string" && row.branch_name ? row.branch_name : void 0,
    customerId: typeof row.customer_id === "string" && row.customer_id ? row.customer_id : void 0,
    customerName: String(row.customer_name || ""),
    customerPhone: String(row.customer_phone || ""),
    deliveryAddress: String(row.delivery_address || ""),
    notes: typeof row.notes === "string" && row.notes ? row.notes : void 0,
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: roundCurrency(Number(row.subtotal ?? 0)),
    discountAmount: roundCurrency(Number(row.discount_amount ?? 0)),
    taxAmount: roundCurrency(Number(row.tax_amount ?? 0)),
    total: roundCurrency(Number(row.total ?? 0)),
    paymentMethod: row.payment_method || "cod",
    paymentStatus: row.payment_status || "unpaid",
    paidAmount: roundCurrency(Number(row.paid_amount ?? 0)),
    idempotencyKey: typeof row.idempotency_key === "string" && row.idempotency_key ? row.idempotency_key : void 0,
    externalMessageId: typeof row.external_message_id === "string" && row.external_message_id ? row.external_message_id : void 0,
    externalSource: row.external_source === "shopify" || row.external_source === "woocommerce" || row.external_source === "custom_website" ? row.external_source : void 0,
    externalOrderId: typeof row.external_order_id === "string" && row.external_order_id ? row.external_order_id : void 0,
    externalOrderNumber: typeof row.external_order_number === "string" && row.external_order_number ? row.external_order_number : void 0,
    integrationId: typeof row.integration_id === "string" && row.integration_id ? row.integration_id : void 0,
    stockReserved: Boolean(row.stock_reserved),
    stockReservedAt: typeof row.stock_reserved_at === "string" ? row.stock_reserved_at : void 0,
    stockRestoredAt: typeof row.stock_restored_at === "string" ? row.stock_restored_at : void 0,
    statusHistory: Array.isArray(row.status_history) ? row.status_history : [],
    notificationLog: Array.isArray(row.notification_log) ? row.notification_log : [],
    cancellationReason: typeof row.cancellation_reason === "string" && row.cancellation_reason ? row.cancellation_reason : void 0,
    createdBy: String(row.created_by || "customer"),
    updatedBy: String(row.updated_by || "customer"),
    createdAt: String(row.created_at || (/* @__PURE__ */ new Date()).toISOString()),
    updatedAt: String(row.updated_at || (/* @__PURE__ */ new Date()).toISOString())
  };
}
function mapProductRow(row) {
  return {
    id: String(row.id),
    sku: String(row.sku || ""),
    barcode: String(row.barcode || ""),
    qrCode: typeof row.qr_code === "string" ? row.qr_code : void 0,
    nameEn: String(row.name_en || ""),
    nameUr: String(row.name_ur || row.name_en || ""),
    category: row.category === "beverages" || row.category === "bakery" || row.category === "pantry" ? row.category : "pantry",
    brand: typeof row.brand === "string" ? row.brand : void 0,
    variant: typeof row.variant === "string" ? row.variant : void 0,
    price: roundCurrency(Number(row.price ?? 0)),
    cost: roundCurrency(Number(row.cost ?? 0)),
    taxRate: Number(row.tax_rate ?? 0),
    sellingUnit: row.selling_unit || "piece",
    stock: roundQuantity(Number(row.stock ?? 0)),
    branchId: typeof row.branch_id === "string" ? row.branch_id : void 0,
    branchStock: row.branch_stock && typeof row.branch_stock === "object" ? row.branch_stock : void 0,
    image: String(row.image || "")
  };
}
async function dispatchWhatsAppNotification(params) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const messagePreview = buildOmnichannelNotificationMessage(
    params.storeName,
    params.order,
    params.event
  );
  const manualShareUrl = buildManualWhatsAppFallbackUrl(
    params.order.customerPhone,
    messagePreview
  );
  const accessToken = params.env?.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN ?? "";
  const phoneNumberId = params.env?.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID ?? "";
  const apiVersion = params.env?.apiVersion ?? process.env.WHATSAPP_API_VERSION ?? "v20.0";
  if (params.sendOverride) {
    try {
      const res = await params.sendOverride({
        phone: params.order.customerPhone,
        text: messagePreview
      });
      return {
        id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        event: params.event,
        channel: "whatsapp",
        status: res.delivered ? "sent" : "manual_fallback",
        recipientPhone: params.order.customerPhone,
        messagePreview,
        manualShareUrl: res.delivered ? void 0 : manualShareUrl,
        error: res.error,
        createdAt: nowIso
      };
    } catch (err) {
      return {
        id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        event: params.event,
        channel: "whatsapp",
        status: "failed",
        recipientPhone: params.order.customerPhone,
        messagePreview,
        manualShareUrl,
        error: err instanceof Error ? err.message : "Notification dispatch failed.",
        createdAt: nowIso
      };
    }
  }
  if (!accessToken || !phoneNumberId) {
    return {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      event: params.event,
      channel: "whatsapp",
      status: "manual_fallback",
      recipientPhone: params.order.customerPhone,
      messagePreview,
      manualShareUrl,
      createdAt: nowIso
    };
  }
  const digits = params.order.customerPhone.replace(/[^\d]/g, "");
  const toPhone = digits.startsWith("0") && digits.length >= 10 ? `92${digits.slice(1)}` : digits;
  if (toPhone.length < 10) {
    return {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      event: params.event,
      channel: "whatsapp",
      status: "skipped",
      recipientPhone: params.order.customerPhone,
      messagePreview,
      error: "Invalid recipient phone number.",
      createdAt: nowIso
    };
  }
  try {
    const endpoint = `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`;
    const upstream = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: toPhone,
        type: "text",
        text: { preview_url: false, body: messagePreview.slice(0, 4096) }
      })
    });
    if (!upstream.ok) {
      const payload = await upstream.json().catch(() => ({}));
      return {
        id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        event: params.event,
        channel: "whatsapp",
        status: "manual_fallback",
        recipientPhone: params.order.customerPhone,
        messagePreview,
        manualShareUrl,
        error: payload.error?.message || `WhatsApp Cloud API HTTP ${upstream.status}`,
        createdAt: nowIso
      };
    }
    return {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      event: params.event,
      channel: "whatsapp",
      status: "sent",
      recipientPhone: params.order.customerPhone,
      messagePreview,
      createdAt: nowIso
    };
  } catch (err) {
    return {
      id: `notif-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      event: params.event,
      channel: "whatsapp",
      status: "manual_fallback",
      recipientPhone: params.order.customerPhone,
      messagePreview,
      manualShareUrl,
      error: err instanceof Error ? err.message : "Network error calling WhatsApp Cloud API.",
      createdAt: nowIso
    };
  }
}
function registerOmnichannelRoutes(app, deps) {
  const { adminSupabase: adminSupabase2, memoryStore, authenticateReq, checkOpAccess, resolveStaff } = deps;
  const onlineGatewayConfigured = Boolean(deps.onlineGatewayConfigured);
  function getWaEnv() {
    return {
      accessToken: deps.whatsappEnv?.accessToken ?? process.env.WHATSAPP_ACCESS_TOKEN ?? "",
      phoneNumberId: deps.whatsappEnv?.phoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID ?? "",
      verifyToken: deps.whatsappEnv?.verifyToken ?? process.env.WHATSAPP_VERIFY_TOKEN ?? "",
      appSecret: deps.whatsappEnv?.appSecret ?? process.env.WHATSAPP_APP_SECRET ?? "",
      apiVersion: deps.whatsappEnv?.apiVersion ?? process.env.WHATSAPP_API_VERSION ?? "v20.0"
    };
  }
  async function appendSupabaseOrderAuditLog(params) {
    if (!adminSupabase2) return;
    try {
      await adminSupabase2.from("order_audit_logs").insert({
        id: `oaud-${import_node_crypto.default.randomUUID()}`,
        user_id: params.userId,
        order_id: params.orderId,
        action: params.action,
        actor_id: params.actorId,
        actor_name: params.actorName,
        actor_role: params.actorRole,
        previous_status: params.previousStatus ?? null,
        new_status: params.newStatus ?? null,
        details: params.details,
        created_at: params.createdAt
      });
    } catch {
    }
  }
  async function requireAuthorizedStaff(req, res, requiredAction) {
    const user = await authenticateReq(req);
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return null;
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      res.status(403).json({
        ok: false,
        error: opAccess.status === "suspended" ? "Store access is suspended. Order operations are paused while records remain preserved." : "Store account is blocked."
      });
      return null;
    }
    const staff = await resolveStaff(req, user);
    if (!staff.role) {
      res.status(401).json({ ok: false, error: "Verified staff PIN session is required." });
      return null;
    }
    if (!hasRolePermission(staff.role, requiredAction)) {
      res.status(403).json({
        ok: false,
        error: `Role '${staff.role}' is not authorized for '${requiredAction}'.`
      });
      return null;
    }
    let employeeName = staff.employeeName || "";
    if (!employeeName && memoryStore) {
      employeeName = user.email.split("@")[0] || staff.role;
    } else if (!employeeName && adminSupabase2 && staff.employeeId) {
      const empRes = await adminSupabase2.from("employees").select("name").eq("id", staff.employeeId).eq("user_id", user.id).maybeSingle();
      if (!empRes.error && empRes.data?.name) {
        employeeName = String(empRes.data.name);
      }
    }
    return {
      user,
      staff: {
        role: staff.role,
        employeeId: staff.employeeId || `staff-${staff.role}`,
        employeeName: employeeName || staff.role.toUpperCase()
      }
    };
  }
  async function loadPublicStorefrontBySlug(slug) {
    const cleanSlug = slugifyStoreName(slug);
    const waEnv = getWaEnv();
    const whatsappConfigured = Boolean(waEnv.accessToken && waEnv.phoneNumberId);
    if (memoryStore) {
      const tenant = memoryStore.findTenantBySlug(cleanSlug);
      if (!tenant || !tenant.settings.storefrontEnabled) {
        return { ok: false, status: 404, error: "Online storefront not found or currently offline." };
      }
      if (tenant.subscriptionStatus === "suspended" || tenant.subscriptionStatus === "blocked") {
        return { ok: false, status: 403, error: "This store is currently unavailable for online orders." };
      }
      const publicBranches = tenant.branches.filter((b) => b.isActive).map((b) => ({ id: b.id, name: b.name, isMain: b.isMain }));
      const defaultBranchId2 = publicBranches.find((b) => b.isMain)?.id || publicBranches[0]?.id;
      const publicProducts2 = tenant.products.filter((p) => resolveProductStockForBranch(p, defaultBranchId2) > 0 || p.stock > 0).map((p) => ({
        id: p.id,
        sku: p.sku,
        nameEn: p.nameEn,
        nameUr: p.nameUr,
        category: p.category,
        brand: p.brand,
        variant: p.variant,
        price: roundCurrency(p.price),
        sellingUnit: p.sellingUnit,
        stock: roundQuantity(p.stock),
        branchStock: p.branchStock,
        image: p.image
      }));
      return {
        ok: true,
        userId: tenant.userId,
        products: tenant.products,
        data: {
          storeSlug: cleanSlug,
          storeName: tenant.settings.storeName,
          storeDescription: tenant.settings.storefrontDescription || "",
          phone: tenant.settings.phone || "",
          address: tenant.settings.address || "",
          codEnabled: tenant.settings.codEnabled !== false,
          onlinePaymentConfigured: onlineGatewayConfigured,
          whatsappConfigured,
          defaultTaxRate: Number(tenant.settings.defaultTaxRate ?? 0),
          branches: publicBranches,
          products: publicProducts2
        }
      };
    }
    if (!adminSupabase2) {
      return { ok: false, status: 503, error: "Storefront service unavailable." };
    }
    const storeRes = await adminSupabase2.from("store_settings").select(
      "user_id, store_name, phone, address, default_tax_rate, storefront_slug, storefront_enabled, storefront_description, cod_enabled"
    ).ilike("storefront_slug", cleanSlug).maybeSingle();
    if (storeRes.error) {
      if (isMissingColumnOrTable(storeRes.error)) {
        return { ok: false, status: 503, error: "Storefront schema migration has not been applied yet." };
      }
      return { ok: false, status: 500, error: storeRes.error.message };
    }
    const row = storeRes.data;
    if (!row || !row.storefront_enabled) {
      return { ok: false, status: 404, error: "Online storefront not found or currently offline." };
    }
    const tenantUserId = String(row.user_id);
    const subRes = await adminSupabase2.from("subscriptions").select("is_blocked, status").eq("user_id", tenantUserId).maybeSingle();
    if (!subRes.error && subRes.data) {
      const st = String(subRes.data.status || "");
      if (Boolean(subRes.data.is_blocked) || st === "suspended" || st === "blocked") {
        return { ok: false, status: 403, error: "This store is currently unavailable for online orders." };
      }
    }
    const [branchesRes, productsRes] = await Promise.all([
      adminSupabase2.from("branches").select("id, name, is_main, is_active").eq("user_id", tenantUserId).eq("is_active", true),
      adminSupabase2.from("products").select("id, sku, barcode, name_en, name_ur, category, brand, variant, price, tax_rate, selling_unit, stock, branch_stock, image").eq("user_id", tenantUserId).order("name_en", { ascending: true })
    ]);
    const branches = (branchesRes.data || []).map((b) => ({
      id: String(b.id),
      name: String(b.name || "Main Branch"),
      isMain: Boolean(b.is_main)
    }));
    const fullProducts = (productsRes.data || []).map(mapProductRow);
    const defaultBranchId = branches.find((b) => b.isMain)?.id || branches[0]?.id;
    const publicProducts = fullProducts.filter((p) => resolveProductStockForBranch(p, defaultBranchId) > 0 || p.stock > 0).map((p) => ({
      id: p.id,
      sku: p.sku,
      nameEn: p.nameEn,
      nameUr: p.nameUr,
      category: p.category,
      brand: p.brand,
      variant: p.variant,
      price: p.price,
      sellingUnit: p.sellingUnit,
      stock: p.stock,
      branchStock: p.branchStock,
      image: p.image
    }));
    return {
      ok: true,
      userId: tenantUserId,
      products: fullProducts,
      data: {
        storeSlug: cleanSlug,
        storeName: String(row.store_name || "Shop Storefront"),
        storeDescription: String(row.storefront_description || ""),
        phone: String(row.phone || ""),
        address: String(row.address || ""),
        codEnabled: row.cod_enabled !== false,
        onlinePaymentConfigured: onlineGatewayConfigured,
        whatsappConfigured,
        defaultTaxRate: Number(row.default_tax_rate ?? 0),
        branches,
        products: publicProducts
      }
    };
  }
  app.get("/api/storefront/:slug", async (req, res) => {
    const ip = req.ip || "unknown";
    if (!checkStorefrontRateLimit(`sf-get:${ip}`, 180)) {
      return res.status(429).json({ ok: false, error: "Too many storefront requests. Please wait a moment." });
    }
    const loaded = await loadPublicStorefrontBySlug(String(req.params.slug || ""));
    if (!loaded.ok) {
      return res.status(loaded.status).json({ ok: false, error: loaded.error });
    }
    return res.json({ ok: true, storefront: loaded.data });
  });
  app.post("/api/storefront/:slug/orders", async (req, res) => {
    const ip = req.ip || "unknown";
    if (!checkStorefrontRateLimit(`sf-post:${ip}`, 60)) {
      return res.status(429).json({ ok: false, error: "Too many order submissions. Please wait a moment." });
    }
    const loaded = await loadPublicStorefrontBySlug(String(req.params.slug || ""));
    if (!loaded.ok) {
      return res.status(loaded.status).json({ ok: false, error: loaded.error });
    }
    const body = req.body || {};
    const customerName = String(body.customerName || "").trim();
    const customerPhone = String(body.customerPhone || "").trim();
    const deliveryAddress = String(body.deliveryAddress || "").trim();
    const notes = String(body.notes || "").trim();
    const idempotencyKey = String(body.idempotencyKey || req.header("x-idempotency-key") || "").trim();
    if (customerName.length < 2) {
      return res.status(400).json({ ok: false, error: "Customer name is required." });
    }
    if (customerPhone.replace(/[^\d]/g, "").length < 7) {
      return res.status(400).json({ ok: false, error: "A valid phone number is required." });
    }
    if (deliveryAddress.length < 4) {
      return res.status(400).json({ ok: false, error: "Delivery address is required." });
    }
    const requestedMethod = body.paymentMethod || "cod";
    if (requestedMethod === "cod" && !loaded.data.codEnabled) {
      return res.status(400).json({ ok: false, error: "Cash on Delivery is disabled for this storefront." });
    }
    const allowedPublicMethods = [
      "cod",
      "bank_transfer",
      "jazzcash",
      "easypaisa",
      "online"
    ];
    if (!allowedPublicMethods.includes(requestedMethod)) {
      return res.status(400).json({ ok: false, error: "Unsupported storefront payment method." });
    }
    const paymentNorm = normalizeOmnichannelPaymentDefaults(
      requestedMethod,
      void 0,
      onlineGatewayConfigured
    );
    if (paymentNorm.ok === false) {
      return res.status(400).json({ ok: false, error: paymentNorm.error });
    }
    let resolvedBranchId;
    let resolvedBranchName;
    if (body.branchId) {
      const branchMatch = loaded.data.branches.find((b) => b.id === body.branchId);
      if (!branchMatch) {
        return res.status(400).json({ ok: false, error: "Selected store branch is invalid." });
      }
      resolvedBranchId = branchMatch.id;
      resolvedBranchName = branchMatch.name;
    } else if (loaded.data.branches.length > 0) {
      const main = loaded.data.branches.find((b) => b.isMain) || loaded.data.branches[0];
      resolvedBranchId = main.id;
      resolvedBranchName = main.name;
    }
    if (idempotencyKey) {
      if (memoryStore) {
        const tenant = memoryStore.tenants.get(loaded.userId);
        const dup = tenant?.orders.find((o) => o.idempotencyKey === idempotencyKey);
        if (dup) {
          return res.status(200).json({
            ok: true,
            deduplicated: true,
            order: {
              id: dup.id,
              orderNumber: dup.orderNumber,
              status: dup.status,
              total: dup.total,
              paymentMethod: dup.paymentMethod,
              paymentStatus: dup.paymentStatus,
              createdAt: dup.createdAt
            }
          });
        }
      } else if (adminSupabase2) {
        const dupRes = await adminSupabase2.from("omnichannel_orders").select("*").eq("user_id", loaded.userId).eq("idempotency_key", idempotencyKey).maybeSingle();
        if (!dupRes.error && dupRes.data) {
          const dup = mapOmnichannelOrderRow(dupRes.data);
          return res.status(200).json({
            ok: true,
            deduplicated: true,
            order: {
              id: dup.id,
              orderNumber: dup.orderNumber,
              status: dup.status,
              total: dup.total,
              paymentMethod: dup.paymentMethod,
              paymentStatus: dup.paymentStatus,
              createdAt: dup.createdAt
            }
          });
        }
      }
    }
    const productsById = new Map(loaded.products.map((p) => [p.id, p]));
    const calc = calculateOmnichannelOrderTotals(body.items || [], productsById, {
      branchId: resolvedBranchId
    });
    if (calc.ok === false) {
      return res.status(400).json({ ok: false, code: calc.code, error: calc.error });
    }
    for (const item of calc.items) {
      const prod = productsById.get(item.productId);
      const avail = resolveProductStockForBranch(prod, resolvedBranchId);
      if (avail + 1e-4 < item.quantity) {
        return res.status(409).json({
          ok: false,
          code: "INSUFFICIENT_STOCK",
          error: `Only ${avail} ${prod.sellingUnit} available for ${prod.nameEn}.`
        });
      }
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const orderNumber = generateOmnichannelOrderNumber("website");
    const orderId = `omni-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const newOrder = {
      id: orderId,
      userId: loaded.userId,
      orderNumber,
      channel: "website",
      status: "new",
      branchId: resolvedBranchId,
      branchName: resolvedBranchName,
      customerName,
      customerPhone,
      deliveryAddress,
      notes: notes || void 0,
      items: calc.items,
      subtotal: calc.subtotal,
      discountAmount: calc.discountAmount,
      taxAmount: calc.taxAmount,
      total: calc.total,
      paymentMethod: paymentNorm.paymentMethod,
      paymentStatus: paymentNorm.paymentStatus,
      paidAmount: 0,
      idempotencyKey: idempotencyKey || void 0,
      stockReserved: false,
      statusHistory: [
        {
          status: "new",
          changedAt: nowIso,
          actorId: "public_storefront",
          actorName: customerName,
          actorRole: "customer",
          note: "Order placed on public storefront"
        }
      ],
      notificationLog: [],
      createdBy: customerName,
      updatedBy: customerName,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const notif = await dispatchWhatsAppNotification({
      storeName: loaded.data.storeName,
      order: newOrder,
      event: "new_order",
      env: getWaEnv(),
      sendOverride: deps.whatsappSendOverride
    });
    newOrder.notificationLog = [notif];
    if (memoryStore) {
      const tenant = memoryStore.tenants.get(loaded.userId);
      tenant.orders.unshift(newOrder);
      tenant.auditLogs.unshift({
        id: `oaud-${Date.now()}`,
        orderId: newOrder.id,
        action: "website_order_created",
        actorId: "public_storefront",
        actorName: customerName,
        actorRole: "customer",
        newStatus: "new",
        details: `Website order ${orderNumber} placed (${newOrder.total}). Stock NOT deducted yet.`,
        createdAt: nowIso
      });
    } else if (adminSupabase2) {
      const rpcRes = await adminSupabase2.rpc("create_omnichannel_order", {
        p_user_id: loaded.userId,
        p_channel: "website",
        p_customer_name: customerName,
        p_customer_phone: customerPhone,
        p_delivery_address: deliveryAddress,
        p_notes: notes,
        p_branch_id: resolvedBranchId ?? null,
        p_customer_id: null,
        p_discount_amount: 0,
        p_payment_method: paymentNorm.paymentMethod,
        p_payment_status: paymentNorm.paymentStatus,
        p_paid_amount: 0,
        p_idempotency_key: idempotencyKey || null,
        p_external_message_id: null,
        p_order_number: orderNumber,
        p_items: calc.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity
        })),
        p_actor_id: "public_storefront",
        p_actor_name: customerName,
        p_actor_role: "customer",
        p_notification_entry: notif,
        p_allow_online_payment: onlineGatewayConfigured,
        p_require_stock_check: true,
        p_history_note: "Order placed on public storefront",
        p_audit_action: "website_order_created",
        p_audit_details: `Website order ${orderNumber} placed (${newOrder.total}). Stock NOT deducted yet.`
      });
      if (rpcRes.error && !isMissingColumnOrTable(rpcRes.error)) {
        const statusCode = rpcRes.error.code === "42501" ? 403 : 500;
        return res.status(statusCode).json({ ok: false, error: rpcRes.error.message });
      }
      if (!rpcRes.error && rpcRes.data) {
        const payload = rpcRes.data;
        if (!payload.ok) {
          const statusCode = payload.code === "INSUFFICIENT_STOCK" || payload.code === "OUT_OF_STOCK" ? 409 : payload.code === "STORE_UNAVAILABLE" ? 403 : payload.code === "STOREFRONT_OFFLINE" ? 404 : 400;
          return res.status(statusCode).json({
            ok: false,
            code: payload.code,
            error: payload.error || "Could not submit storefront order."
          });
        }
        const saved = mapOmnichannelOrderRow(payload.order);
        if (payload.deduplicated) {
          return res.status(200).json({
            ok: true,
            deduplicated: true,
            order: {
              id: saved.id,
              orderNumber: saved.orderNumber,
              status: saved.status,
              total: saved.total,
              paymentMethod: saved.paymentMethod,
              paymentStatus: saved.paymentStatus,
              createdAt: saved.createdAt
            }
          });
        }
        return res.status(201).json({
          ok: true,
          order: {
            id: saved.id,
            orderNumber: saved.orderNumber,
            status: saved.status,
            subtotal: saved.subtotal,
            taxAmount: saved.taxAmount,
            total: saved.total,
            paymentMethod: saved.paymentMethod,
            paymentStatus: saved.paymentStatus,
            createdAt: saved.createdAt,
            notification: notif
          }
        });
      }
      const insertRes = await adminSupabase2.from("omnichannel_orders").insert({
        id: newOrder.id,
        user_id: loaded.userId,
        branch_id: newOrder.branchId ?? null,
        branch_name: newOrder.branchName ?? "",
        order_number: newOrder.orderNumber,
        channel: "website",
        status: "new",
        customer_id: null,
        customer_name: newOrder.customerName,
        customer_phone: newOrder.customerPhone,
        delivery_address: newOrder.deliveryAddress,
        notes: newOrder.notes ?? "",
        items: newOrder.items,
        subtotal: newOrder.subtotal,
        discount_amount: newOrder.discountAmount,
        tax_amount: newOrder.taxAmount,
        total: newOrder.total,
        payment_method: newOrder.paymentMethod,
        payment_status: newOrder.paymentStatus,
        paid_amount: 0,
        idempotency_key: newOrder.idempotencyKey ?? null,
        stock_reserved: false,
        status_history: newOrder.statusHistory,
        notification_log: newOrder.notificationLog,
        created_by: newOrder.createdBy,
        updated_by: newOrder.updatedBy,
        created_at: nowIso,
        updated_at: nowIso
      });
      if (insertRes.error) {
        return res.status(500).json({ ok: false, error: insertRes.error.message });
      }
      await appendSupabaseOrderAuditLog({
        userId: loaded.userId,
        orderId: newOrder.id,
        action: "website_order_created",
        actorId: "public_storefront",
        actorName: customerName,
        actorRole: "customer",
        newStatus: "new",
        details: `Website order ${orderNumber} placed (${newOrder.total}). Stock NOT deducted yet.`,
        createdAt: nowIso
      });
    }
    return res.status(201).json({
      ok: true,
      order: {
        id: newOrder.id,
        orderNumber: newOrder.orderNumber,
        status: newOrder.status,
        subtotal: newOrder.subtotal,
        taxAmount: newOrder.taxAmount,
        total: newOrder.total,
        paymentMethod: newOrder.paymentMethod,
        paymentStatus: newOrder.paymentStatus,
        createdAt: newOrder.createdAt,
        notification: notif
      }
    });
  });
  app.get("/api/webhooks/whatsapp", async (req, res) => {
    if (deps.checkWebhookRateLimit && !await deps.checkWebhookRateLimit(req, res, "webhook_whatsapp")) {
      return;
    }
    const { verifyToken } = getWaEnv();
    const mode = String(req.query["hub.mode"] || "");
    const token = String(req.query["hub.verify_token"] || "");
    const challenge = String(req.query["hub.challenge"] || "");
    if (!verifyToken) {
      return res.status(503).json({
        ok: false,
        error: "WHATSAPP_VERIFY_TOKEN is not configured on this server."
      });
    }
    if (mode === "subscribe" && timingSafeEquals(token, verifyToken)) {
      return res.status(200).type("text/plain").send(challenge);
    }
    if (deps.logSecurityEvent) {
      await deps.logSecurityEvent({
        eventType: "unauthorized_request",
        req,
        metadata: { reason: "invalid_whatsapp_verify_token" }
      });
    }
    return res.status(403).json({ ok: false, error: "Invalid webhook verification token." });
  });
  app.post("/api/webhooks/whatsapp", async (req, res) => {
    if (deps.checkWebhookRateLimit && !await deps.checkWebhookRateLimit(req, res, "webhook_whatsapp")) {
      return;
    }
    const waEnv = getWaEnv();
    const rawBody = req.rawBody;
    const sigHeader = req.header("x-hub-signature-256");
    if (!waEnv.appSecret) {
      return res.status(503).json({
        ok: false,
        error: "WHATSAPP_APP_SECRET is not configured for webhook signature verification."
      });
    }
    const payloadBytes = rawBody ?? Buffer.from(JSON.stringify(req.body || {}), "utf8");
    if (!verifyWhatsAppSignature(payloadBytes, sigHeader, waEnv.appSecret)) {
      if (deps.logSecurityEvent) {
        await deps.logSecurityEvent({
          eventType: "unauthorized_request",
          req,
          metadata: { reason: "invalid_whatsapp_webhook_signature" }
        });
      }
      return res.status(401).json({ ok: false, error: "Invalid X-Hub-Signature-256." });
    }
    const body = req.body;
    const createdOrders = [];
    const deduplicatedMessages = [];
    const entries = Array.isArray(body?.entry) ? body.entry : [];
    for (const entry of entries) {
      for (const change of entry.changes || []) {
        const val = change.value;
        if (!val || !Array.isArray(val.messages)) continue;
        const phoneNumberId = String(val.metadata?.phone_number_id || "").trim();
        const contactsMap = /* @__PURE__ */ new Map();
        for (const c of val.contacts || []) {
          if (c.wa_id) contactsMap.set(c.wa_id, c.profile?.name || "WhatsApp Customer");
        }
        let tenantUserId = null;
        let tenantStoreName = "Shop";
        let tenantProducts = [];
        let tenantBranches = [];
        if (memoryStore) {
          const tenant = memoryStore.findTenantByWhatsAppPhoneId(phoneNumberId);
          if (!tenant) continue;
          if (tenant.subscriptionStatus === "suspended" || tenant.subscriptionStatus === "blocked") {
            continue;
          }
          tenantUserId = tenant.userId;
          tenantStoreName = tenant.settings.storeName;
          tenantProducts = tenant.products;
          tenantBranches = tenant.branches;
        } else if (adminSupabase2 && phoneNumberId) {
          const stRes = await adminSupabase2.from("store_settings").select("user_id, store_name").eq("whatsapp_business_phone_id", phoneNumberId).maybeSingle();
          if (stRes.error || !stRes.data) continue;
          tenantUserId = String(stRes.data.user_id);
          tenantStoreName = String(stRes.data.store_name || "Shop");
          const subRes = await adminSupabase2.from("subscriptions").select("is_blocked, status").eq("user_id", tenantUserId).maybeSingle();
          if (!subRes.error && subRes.data && (Boolean(subRes.data.is_blocked) || ["suspended", "blocked"].includes(
            String(subRes.data.status || "")
          ))) {
            continue;
          }
          const [prodRes, branchRes] = await Promise.all([
            adminSupabase2.from("products").select("*").eq("user_id", tenantUserId),
            adminSupabase2.from("branches").select("*").eq("user_id", tenantUserId).eq("is_active", true)
          ]);
          tenantProducts = (prodRes.data || []).map(mapProductRow);
          tenantBranches = (branchRes.data || []).map((b) => ({
            id: String(b.id),
            name: String(b.name || "Main"),
            code: String(b.code || "MAIN"),
            address: String(b.address || ""),
            phone: String(b.phone || ""),
            isMain: Boolean(b.is_main),
            isActive: b.is_active !== false,
            createdAt: String(b.created_at || "")
          }));
        }
        if (!tenantUserId) continue;
        const defaultBranch = tenantBranches.find((b) => b.isMain) || tenantBranches[0];
        const productsById = new Map(tenantProducts.map((p) => [p.id, p]));
        for (const msg of val.messages) {
          const messageId = String(msg.id || "").trim();
          const fromPhone = String(msg.from || "").trim();
          if (!messageId || !fromPhone) continue;
          const eventKey = `whatsapp:${messageId}`;
          if (memoryStore) {
            if (memoryStore.webhookEventIds.has(eventKey)) {
              deduplicatedMessages.push(messageId);
              continue;
            }
          } else if (adminSupabase2) {
            const evRes = await adminSupabase2.from("webhook_events").select("id").eq("channel", "whatsapp").eq("event_id", messageId).maybeSingle();
            if (!evRes.error && evRes.data) {
              deduplicatedMessages.push(messageId);
              continue;
            }
          }
          let rawItems = [];
          let extraNotes = "";
          if (msg.order?.product_items && Array.isArray(msg.order.product_items)) {
            for (const pi of msg.order.product_items) {
              const retailerId = String(pi.product_retailer_id || "").trim().toLowerCase();
              const matched = tenantProducts.find(
                (p) => p.sku.toLowerCase() === retailerId || p.id.toLowerCase() === retailerId
              );
              if (matched && Number(pi.quantity) > 0) {
                rawItems.push({ productId: matched.id, quantity: roundQuantity(Number(pi.quantity)) });
              }
            }
          }
          if (rawItems.length === 0 && msg.text?.body) {
            const parsed = parseWhatsAppOrderMessageText(msg.text.body, tenantProducts);
            rawItems = parsed.items;
            if (parsed.unmatchedLines.length > 0) {
              extraNotes = `Unmatched WhatsApp text: ${parsed.unmatchedLines.join("; ")}`;
            }
          }
          if (rawItems.length === 0) {
            if (memoryStore) memoryStore.webhookEventIds.add(eventKey);
            continue;
          }
          const calc = calculateOmnichannelOrderTotals(rawItems, productsById, {
            branchId: defaultBranch?.id
          });
          if (calc.ok === false) {
            if (memoryStore) memoryStore.webhookEventIds.add(eventKey);
            continue;
          }
          const customerName = contactsMap.get(fromPhone) || `WhatsApp ${fromPhone}`;
          const nowIso = (/* @__PURE__ */ new Date()).toISOString();
          const orderNumber = generateOmnichannelOrderNumber("whatsapp");
          const orderId = `omni-wa-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
          const order = {
            id: orderId,
            userId: tenantUserId,
            orderNumber,
            channel: "whatsapp",
            status: "new",
            branchId: defaultBranch?.id,
            branchName: defaultBranch?.name,
            customerName,
            customerPhone: fromPhone,
            deliveryAddress: "Confirm via WhatsApp",
            notes: extraNotes || msg.text?.body || void 0,
            items: calc.items,
            subtotal: calc.subtotal,
            discountAmount: calc.discountAmount,
            taxAmount: calc.taxAmount,
            total: calc.total,
            paymentMethod: "cod",
            paymentStatus: "cod_pending",
            paidAmount: 0,
            externalMessageId: messageId,
            stockReserved: false,
            statusHistory: [
              {
                status: "new",
                changedAt: nowIso,
                actorId: "whatsapp_webhook",
                actorName: customerName,
                actorRole: "webhook",
                note: `Incoming WhatsApp order (${messageId})`
              }
            ],
            notificationLog: [],
            createdBy: "WhatsApp Webhook",
            updatedBy: "WhatsApp Webhook",
            createdAt: nowIso,
            updatedAt: nowIso
          };
          const notif = await dispatchWhatsAppNotification({
            storeName: tenantStoreName,
            order,
            event: "new_order",
            env: waEnv,
            sendOverride: deps.whatsappSendOverride
          });
          order.notificationLog = [notif];
          if (memoryStore) {
            memoryStore.webhookEventIds.add(eventKey);
            const memTenant = memoryStore.tenants.get(tenantUserId);
            memTenant?.orders.unshift(order);
            memTenant?.auditLogs.unshift({
              id: `oaud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              orderId: order.id,
              action: "whatsapp_order_created",
              actorId: "whatsapp_webhook",
              actorName: customerName,
              actorRole: "webhook",
              newStatus: "new",
              details: `Incoming WhatsApp order ${order.orderNumber} (${messageId}) logged.`,
              createdAt: nowIso
            });
            createdOrders.push(order.orderNumber);
          } else if (adminSupabase2) {
            const payloadHash = import_node_crypto.default.createHash("sha256").update(payloadBytes).digest("hex");
            const whIns = await adminSupabase2.from("webhook_events").insert({
              id: `whev-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              channel: "whatsapp",
              event_id: messageId,
              user_id: tenantUserId,
              payload_hash: payloadHash,
              status: "processed",
              created_at: nowIso
            });
            if (whIns.error?.code === "23505") {
              deduplicatedMessages.push(messageId);
              continue;
            }
            const rpcRes = await adminSupabase2.rpc("create_omnichannel_order", {
              p_user_id: tenantUserId,
              p_channel: "whatsapp",
              p_customer_name: order.customerName,
              p_customer_phone: order.customerPhone,
              p_delivery_address: order.deliveryAddress,
              p_notes: order.notes ?? "",
              p_branch_id: order.branchId ?? null,
              p_customer_id: null,
              p_discount_amount: 0,
              p_payment_method: "cod",
              p_payment_status: "cod_pending",
              p_paid_amount: 0,
              p_idempotency_key: null,
              p_external_message_id: messageId,
              p_order_number: order.orderNumber,
              p_items: calc.items.map((item) => ({
                productId: item.productId,
                quantity: item.quantity
              })),
              p_actor_id: "whatsapp_webhook",
              p_actor_name: order.customerName,
              p_actor_role: "webhook",
              p_notification_entry: notif,
              p_allow_online_payment: onlineGatewayConfigured,
              p_require_stock_check: false,
              p_history_note: `Incoming WhatsApp order (${messageId})`,
              p_audit_action: "whatsapp_order_created",
              p_audit_details: `Incoming WhatsApp order ${order.orderNumber} (${messageId}) logged.`
            });
            if (!rpcRes.error && rpcRes.data) {
              const payload = rpcRes.data;
              if (payload.deduplicated) {
                deduplicatedMessages.push(messageId);
              } else if (payload.ok && payload.order) {
                createdOrders.push(String(payload.order.order_number || order.orderNumber));
              }
            } else if (!rpcRes.error || isMissingColumnOrTable(rpcRes.error)) {
              const ins = await adminSupabase2.from("omnichannel_orders").insert({
                id: order.id,
                user_id: tenantUserId,
                branch_id: order.branchId ?? null,
                branch_name: order.branchName ?? "",
                order_number: order.orderNumber,
                channel: "whatsapp",
                status: "new",
                customer_name: order.customerName,
                customer_phone: order.customerPhone,
                delivery_address: order.deliveryAddress,
                notes: order.notes ?? "",
                items: order.items,
                subtotal: order.subtotal,
                discount_amount: order.discountAmount,
                tax_amount: order.taxAmount,
                total: order.total,
                payment_method: order.paymentMethod,
                payment_status: order.paymentStatus,
                paid_amount: 0,
                external_message_id: messageId,
                stock_reserved: false,
                status_history: order.statusHistory,
                notification_log: order.notificationLog,
                created_by: order.createdBy,
                updated_by: order.updatedBy,
                created_at: nowIso,
                updated_at: nowIso
              });
              if (!ins.error) {
                createdOrders.push(order.orderNumber);
                await appendSupabaseOrderAuditLog({
                  userId: tenantUserId,
                  orderId: order.id,
                  action: "whatsapp_order_created",
                  actorId: "whatsapp_webhook",
                  actorName: order.customerName,
                  actorRole: "webhook",
                  newStatus: "new",
                  details: `Incoming WhatsApp order ${order.orderNumber} (${messageId}) logged.`,
                  createdAt: nowIso
                });
              }
            }
          }
        }
      }
    }
    return res.status(200).json({
      ok: true,
      createdOrders,
      deduplicatedMessages
    });
  });
  app.get("/api/omnichannel/orders", async (req, res) => {
    const auth = await requireAuthorizedStaff(req, res, "omnichannel.read");
    if (!auth) return;
    const channel = typeof req.query.channel === "string" ? req.query.channel : "";
    const status = typeof req.query.status === "string" ? req.query.status : "";
    const branchId = typeof req.query.branchId === "string" ? req.query.branchId : "";
    const paymentStatus = typeof req.query.paymentStatus === "string" ? req.query.paymentStatus : "";
    const customerQuery = typeof req.query.customerQuery === "string" ? req.query.customerQuery.trim().toLowerCase() : "";
    const dateFrom = typeof req.query.dateFrom === "string" ? req.query.dateFrom : "";
    const dateTo = typeof req.query.dateTo === "string" ? req.query.dateTo : "";
    let orders = [];
    if (memoryStore) {
      orders = [...memoryStore.tenants.get(auth.user.id)?.orders || []];
    } else if (adminSupabase2) {
      const q = adminSupabase2.from("omnichannel_orders").select("*").eq("user_id", auth.user.id).order("created_at", { ascending: false });
      const { data, error } = await q;
      if (error) {
        if (isMissingColumnOrTable(error)) {
          return res.json({ ok: true, orders: [], schemaPending: true });
        }
        return res.status(500).json({ ok: false, error: error.message });
      }
      orders = (data || []).map(mapOmnichannelOrderRow);
    }
    const filtered = orders.filter((o) => {
      if (channel && o.channel !== channel) return false;
      if (status && o.status !== status) return false;
      if (branchId && o.branchId !== branchId) return false;
      if (paymentStatus && o.paymentStatus !== paymentStatus) return false;
      if (customerQuery) {
        const hay = `${o.orderNumber} ${o.customerName} ${o.customerPhone}`.toLowerCase();
        if (!hay.includes(customerQuery)) return false;
      }
      if (dateFrom && o.createdAt.slice(0, 10) < dateFrom) return false;
      if (dateTo && o.createdAt.slice(0, 10) > dateTo) return false;
      return true;
    });
    return res.json({ ok: true, orders: filtered });
  });
  app.post("/api/omnichannel/orders", async (req, res) => {
    const auth = await requireAuthorizedStaff(req, res, "omnichannel.create");
    if (!auth) return;
    const body = req.body || {};
    if (body.channel !== void 0 && body.channel !== "whatsapp" && body.channel !== "phone") {
      return res.status(400).json({
        ok: false,
        error: "Staff order channel must be phone or whatsapp."
      });
    }
    const channel = body.channel === "whatsapp" ? "whatsapp" : "phone";
    if (body.discountAmount !== void 0 && (!Number.isFinite(Number(body.discountAmount)) || Number(body.discountAmount) < 0)) {
      return res.status(400).json({ ok: false, error: "Discount amount must be a non-negative number." });
    }
    if (body.paidAmount !== void 0 && (!Number.isFinite(Number(body.paidAmount)) || Number(body.paidAmount) < 0)) {
      return res.status(400).json({ ok: false, error: "Paid amount must be a non-negative number." });
    }
    if (body.paymentStatus !== void 0 && !["unpaid", "cod_pending", "partially_paid", "paid"].includes(body.paymentStatus)) {
      return res.status(400).json({ ok: false, error: "Invalid initial payment status." });
    }
    const idempotencyKey = String(body.idempotencyKey || req.header("x-idempotency-key") || "").trim();
    if (idempotencyKey) {
      if (memoryStore) {
        const dup = memoryStore.tenants.get(auth.user.id)?.orders.find((o) => o.idempotencyKey === idempotencyKey);
        if (dup) return res.json({ ok: true, deduplicated: true, order: dup });
      } else if (adminSupabase2) {
        const dupRes = await adminSupabase2.from("omnichannel_orders").select("*").eq("user_id", auth.user.id).eq("idempotency_key", idempotencyKey).maybeSingle();
        if (!dupRes.error && dupRes.data) {
          return res.json({
            ok: true,
            deduplicated: true,
            order: mapOmnichannelOrderRow(dupRes.data)
          });
        }
      }
    }
    let tenantProducts = [];
    let tenantBranches = [];
    let tenantCustomers = [];
    let storeName = "Shop";
    if (memoryStore) {
      const t = memoryStore.tenants.get(auth.user.id);
      if (!t) return res.status(404).json({ ok: false, error: "Shop workspace not found." });
      tenantProducts = t.products;
      tenantBranches = t.branches;
      tenantCustomers = t.customers;
      storeName = t.settings.storeName;
    } else if (adminSupabase2) {
      const [prodRes, branchRes, custRes, stRes] = await Promise.all([
        adminSupabase2.from("products").select("*").eq("user_id", auth.user.id),
        adminSupabase2.from("branches").select("*").eq("user_id", auth.user.id),
        adminSupabase2.from("customers").select("*").eq("user_id", auth.user.id),
        adminSupabase2.from("store_settings").select("store_name").eq("user_id", auth.user.id).maybeSingle()
      ]);
      tenantProducts = (prodRes.data || []).map(mapProductRow);
      tenantBranches = (branchRes.data || []).map((b) => ({
        id: String(b.id),
        name: String(b.name || "Main"),
        code: String(b.code || ""),
        address: String(b.address || ""),
        phone: String(b.phone || ""),
        isMain: Boolean(b.is_main),
        isActive: b.is_active !== false,
        createdAt: String(b.created_at || "")
      }));
      tenantCustomers = (custRes.data || []).map((c) => ({
        id: String(c.id),
        name: String(c.name || ""),
        phone: String(c.phone || ""),
        address: String(c.address || ""),
        balance: Number(c.balance ?? 0),
        createdAt: String(c.created_at || "")
      }));
      storeName = String(stRes.data?.store_name || "Shop");
    }
    const requestedBranchId = typeof body.branchId === "string" ? body.branchId.trim() : "";
    const branchMatch = requestedBranchId ? tenantBranches.find((b) => b.id === requestedBranchId && b.isActive !== false) : tenantBranches.find((b) => b.isActive !== false && b.isMain) || tenantBranches.find((b) => b.isActive !== false) || tenantBranches[0];
    if (requestedBranchId && !branchMatch) {
      return res.status(400).json({ ok: false, error: "Selected store branch is invalid or inactive." });
    }
    const paymentNorm = normalizeOmnichannelPaymentDefaults(
      body.paymentMethod || "cod",
      body.paymentStatus,
      onlineGatewayConfigured
    );
    if (paymentNorm.ok === false) {
      return res.status(400).json({ ok: false, error: paymentNorm.error });
    }
    const productsById = new Map(tenantProducts.map((p) => [p.id, p]));
    const calc = calculateOmnichannelOrderTotals(body.items || [], productsById, {
      discountAmount: body.discountAmount,
      branchId: branchMatch?.id
    });
    if (calc.ok === false) {
      return res.status(400).json({ ok: false, code: calc.code, error: calc.error });
    }
    let customerId = typeof body.customerId === "string" && body.customerId.trim() ? body.customerId.trim() : void 0;
    let customerName = String(body.customerName || "").trim();
    let customerPhone = String(body.customerPhone || "").trim();
    let deliveryAddress = String(body.deliveryAddress || "").trim();
    if (customerId) {
      const existing = tenantCustomers.find((c) => c.id === customerId);
      if (!existing) {
        return res.status(404).json({ ok: false, error: "Selected customer does not belong to this shop." });
      }
      customerName = customerName || existing.name;
      customerPhone = customerPhone || existing.phone;
      deliveryAddress = deliveryAddress || existing.address || "Shop Pickup / Phone Order";
    }
    if (customerName.length < 2 || customerPhone.replace(/[^\d]/g, "").length < 7) {
      return res.status(400).json({ ok: false, error: "Customer name and valid phone number are required." });
    }
    if (!customerId) {
      const createdCustomerId = import_node_crypto.default.randomUUID();
      const customerNowIso = (/* @__PURE__ */ new Date()).toISOString();
      const newCustomer = {
        id: createdCustomerId,
        name: customerName,
        phone: customerPhone,
        address: deliveryAddress || "",
        balance: 0,
        whatsappOptIn: true,
        createdAt: customerNowIso
      };
      customerId = createdCustomerId;
      if (memoryStore) {
        memoryStore.tenants.get(auth.user.id)?.customers.push(newCustomer);
      } else if (adminSupabase2) {
        const custIns = await adminSupabase2.from("customers").insert({
          id: newCustomer.id,
          user_id: auth.user.id,
          name: newCustomer.name,
          phone: newCustomer.phone,
          address: newCustomer.address,
          balance: 0,
          created_at: customerNowIso
        });
        if (custIns.error) {
          return res.status(500).json({ ok: false, error: custIns.error.message });
        }
      }
    }
    const paidAmount = Math.min(
      calc.total,
      Math.max(0, roundCurrency(Number(body.paidAmount ?? 0)))
    );
    const resolvedPaymentStatus = paidAmount >= calc.total && calc.total > 0 ? "paid" : paidAmount > 0 ? "partially_paid" : paymentNorm.paymentStatus;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const orderNumber = generateOmnichannelOrderNumber(channel);
    const order = {
      id: `omni-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      userId: auth.user.id,
      orderNumber,
      channel,
      status: "new",
      branchId: branchMatch?.id,
      branchName: branchMatch?.name,
      customerId,
      customerName,
      customerPhone,
      deliveryAddress: deliveryAddress || "Counter Pickup",
      notes: body.notes?.trim() || void 0,
      items: calc.items,
      subtotal: calc.subtotal,
      discountAmount: calc.discountAmount,
      taxAmount: calc.taxAmount,
      total: calc.total,
      paymentMethod: paymentNorm.paymentMethod,
      paymentStatus: resolvedPaymentStatus,
      paidAmount,
      idempotencyKey: idempotencyKey || void 0,
      stockReserved: false,
      statusHistory: [
        {
          status: "new",
          changedAt: nowIso,
          actorId: auth.staff.employeeId,
          actorName: auth.staff.employeeName,
          actorRole: auth.staff.role,
          note: `${channel === "whatsapp" ? "Manual WhatsApp" : "Phone"} order logged`
        }
      ],
      notificationLog: [],
      createdBy: auth.staff.employeeName,
      updatedBy: auth.staff.employeeName,
      createdAt: nowIso,
      updatedAt: nowIso
    };
    const notif = await dispatchWhatsAppNotification({
      storeName,
      order,
      event: "new_order",
      env: getWaEnv(),
      sendOverride: deps.whatsappSendOverride
    });
    order.notificationLog = [notif];
    if (memoryStore) {
      const tenant = memoryStore.tenants.get(auth.user.id);
      tenant.orders.unshift(order);
      tenant.auditLogs.unshift({
        id: `oaud-${Date.now()}`,
        orderId: order.id,
        action: `${channel}_order_created`,
        actorId: auth.staff.employeeId,
        actorName: auth.staff.employeeName,
        actorRole: auth.staff.role,
        newStatus: "new",
        details: `${channel} order ${order.orderNumber} created by ${auth.staff.employeeName}`,
        createdAt: nowIso
      });
    } else if (adminSupabase2) {
      const rpcRes = await adminSupabase2.rpc("create_omnichannel_order", {
        p_user_id: auth.user.id,
        p_channel: channel,
        p_customer_name: customerName,
        p_customer_phone: customerPhone,
        p_delivery_address: deliveryAddress || "Counter Pickup",
        p_notes: body.notes?.trim() || "",
        p_branch_id: branchMatch?.id ?? null,
        p_customer_id: customerId ?? null,
        p_discount_amount: calc.discountAmount,
        p_payment_method: paymentNorm.paymentMethod,
        p_payment_status: resolvedPaymentStatus,
        p_paid_amount: paidAmount,
        p_idempotency_key: idempotencyKey || null,
        p_external_message_id: null,
        p_order_number: orderNumber,
        p_items: calc.items.map((item) => ({
          productId: item.productId,
          quantity: item.quantity
        })),
        p_actor_id: auth.staff.employeeId,
        p_actor_name: auth.staff.employeeName,
        p_actor_role: auth.staff.role,
        p_notification_entry: notif,
        p_allow_online_payment: onlineGatewayConfigured,
        p_require_stock_check: false,
        p_history_note: `${channel === "whatsapp" ? "Manual WhatsApp" : "Phone"} order logged`,
        p_audit_action: `${channel}_order_created`,
        p_audit_details: `${channel} order ${order.orderNumber} created by ${auth.staff.employeeName}`
      });
      if (rpcRes.error && !isMissingColumnOrTable(rpcRes.error)) {
        const statusCode = rpcRes.error.code === "42501" ? 403 : 500;
        return res.status(statusCode).json({ ok: false, error: rpcRes.error.message });
      }
      if (!rpcRes.error && rpcRes.data) {
        const payload = rpcRes.data;
        if (!payload.ok) {
          const statusCode = payload.code === "INSUFFICIENT_STOCK" || payload.code === "OUT_OF_STOCK" ? 409 : payload.code === "STORE_UNAVAILABLE" ? 403 : 400;
          return res.status(statusCode).json({
            ok: false,
            code: payload.code,
            error: payload.error || "Could not create order."
          });
        }
        const saved = mapOmnichannelOrderRow(payload.order);
        if (payload.deduplicated) {
          return res.json({ ok: true, deduplicated: true, order: saved });
        }
        return res.status(201).json({ ok: true, order: saved, customerId: saved.customerId ?? customerId });
      }
      const ins = await adminSupabase2.from("omnichannel_orders").insert({
        id: order.id,
        user_id: auth.user.id,
        branch_id: order.branchId ?? null,
        branch_name: order.branchName ?? "",
        order_number: order.orderNumber,
        channel: order.channel,
        status: "new",
        customer_id: order.customerId ?? null,
        customer_name: order.customerName,
        customer_phone: order.customerPhone,
        delivery_address: order.deliveryAddress,
        notes: order.notes ?? "",
        items: order.items,
        subtotal: order.subtotal,
        discount_amount: order.discountAmount,
        tax_amount: order.taxAmount,
        total: order.total,
        payment_method: order.paymentMethod,
        payment_status: order.paymentStatus,
        paid_amount: order.paidAmount,
        idempotency_key: order.idempotencyKey ?? null,
        stock_reserved: false,
        status_history: order.statusHistory,
        notification_log: order.notificationLog,
        created_by: order.createdBy,
        updated_by: order.updatedBy,
        created_at: nowIso,
        updated_at: nowIso
      });
      if (ins.error) {
        return res.status(500).json({ ok: false, error: ins.error.message });
      }
      await appendSupabaseOrderAuditLog({
        userId: auth.user.id,
        orderId: order.id,
        action: `${channel}_order_created`,
        actorId: auth.staff.employeeId,
        actorName: auth.staff.employeeName,
        actorRole: auth.staff.role,
        newStatus: "new",
        details: `${channel} order ${order.orderNumber} created by ${auth.staff.employeeName}`,
        createdAt: nowIso
      });
    }
    return res.status(201).json({ ok: true, order, customerId });
  });
  app.patch("/api/omnichannel/orders/:id/status", async (req, res) => {
    const body = req.body || {};
    const targetStatus = body.status;
    if (!targetStatus || !["accepted", "preparing", "ready", "delivered", "rejected", "cancelled"].includes(
      targetStatus
    )) {
      return res.status(400).json({ ok: false, error: "Valid target status is required." });
    }
    const requiredAction = targetStatus === "cancelled" || targetStatus === "rejected" ? "orders.cancel" : "omnichannel.manage_status";
    const auth = await requireAuthorizedStaff(req, res, requiredAction);
    if (!auth) return;
    const orderId = String(req.params.id || "");
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (memoryStore) {
      const tenant = memoryStore.tenants.get(auth.user.id);
      if (!tenant) return res.status(404).json({ ok: false, error: "Shop workspace not found." });
      const existing2 = tenant.orders.find((o) => o.id === orderId);
      if (!existing2) {
        return res.status(404).json({ ok: false, error: "Order not found for this shop." });
      }
      if (!isValidOmnichannelTransition(existing2.status, targetStatus)) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_TRANSITION",
          error: `Cannot move order ${existing2.orderNumber} from "${existing2.status}" to "${targetStatus}".`
        });
      }
      let notif2;
      if (targetStatus === "accepted" || targetStatus === "ready" || targetStatus === "delivered") {
        const eventMap = {
          accepted: "order_accepted",
          ready: "order_ready",
          delivered: "order_delivered"
        };
        notif2 = await dispatchWhatsAppNotification({
          storeName: tenant.settings.storeName,
          order: existing2,
          event: eventMap[targetStatus],
          env: getWaEnv(),
          sendOverride: deps.whatsappSendOverride
        });
      }
      const result = transitionOmnichannelOrderStatus({
        order: existing2,
        targetStatus,
        actor: {
          id: auth.staff.employeeId,
          name: auth.staff.employeeName,
          role: auth.staff.role
        },
        products: tenant.products,
        reason: body.reason,
        notificationEntry: notif2,
        nowIso
      });
      if (result.ok === false) {
        const codeStatus = result.code === "INSUFFICIENT_STOCK" ? 409 : 400;
        return res.status(codeStatus).json({ ok: false, code: result.code, error: result.error });
      }
      tenant.products = result.updatedProducts;
      tenant.orders = tenant.orders.map((o) => o.id === orderId ? result.order : o);
      if (result.adjustments.length > 0) {
        tenant.adjustments.unshift(...result.adjustments);
      }
      tenant.auditLogs.unshift({
        id: `oaud-${Date.now()}`,
        orderId,
        action: `order_status_${targetStatus}`,
        actorId: auth.staff.employeeId,
        actorName: auth.staff.employeeName,
        actorRole: auth.staff.role,
        previousStatus: existing2.status,
        newStatus: targetStatus,
        details: body.reason?.trim() || `Moved from ${existing2.status} to ${targetStatus}`,
        createdAt: nowIso
      });
      return res.json({
        ok: true,
        order: result.order,
        updatedProducts: result.updatedProducts,
        adjustments: result.adjustments,
        didReserveStock: result.didReserveStock,
        didRestoreStock: result.didRestoreStock
      });
    }
    if (!adminSupabase2) {
      return res.status(503).json({ ok: false, error: "Database service unavailable." });
    }
    const orderRes = await adminSupabase2.from("omnichannel_orders").select("*").eq("id", orderId).eq("user_id", auth.user.id).maybeSingle();
    if (orderRes.error || !orderRes.data) {
      return res.status(404).json({ ok: false, error: "Order not found for this shop." });
    }
    const existing = mapOmnichannelOrderRow(orderRes.data);
    if (!isValidOmnichannelTransition(existing.status, targetStatus)) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_TRANSITION",
        error: `Cannot move order ${existing.orderNumber} from "${existing.status}" to "${targetStatus}".`
      });
    }
    const storeRes = await adminSupabase2.from("store_settings").select("store_name").eq("user_id", auth.user.id).maybeSingle();
    const storeName = String(storeRes.data?.store_name || "Shop");
    let notif;
    if (targetStatus === "accepted" || targetStatus === "ready" || targetStatus === "delivered") {
      const eventMap = {
        accepted: "order_accepted",
        ready: "order_ready",
        delivered: "order_delivered"
      };
      notif = await dispatchWhatsAppNotification({
        storeName,
        order: existing,
        event: eventMap[targetStatus],
        env: getWaEnv(),
        sendOverride: deps.whatsappSendOverride
      });
    }
    const historyEntry = {
      status: targetStatus,
      changedAt: nowIso,
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      note: body.reason?.trim() || void 0
    };
    if (targetStatus === "accepted") {
      const rpcRes = await adminSupabase2.rpc("accept_omnichannel_order_with_stock", {
        p_user_id: auth.user.id,
        p_order_id: orderId,
        p_actor_id: auth.staff.employeeId,
        p_actor_name: auth.staff.employeeName,
        p_actor_role: auth.staff.role,
        p_history_entry: historyEntry,
        p_notification_entry: notif ?? null
      });
      if (rpcRes.error && !isMissingColumnOrTable(rpcRes.error)) {
        const statusCode = rpcRes.error.code === "42501" ? 403 : 500;
        return res.status(statusCode).json({ ok: false, error: rpcRes.error.message });
      }
      if (!rpcRes.error && rpcRes.data) {
        const payload = rpcRes.data;
        if (!payload.ok) {
          return res.status(payload.code === "INSUFFICIENT_STOCK" ? 409 : 400).json({
            ok: false,
            code: payload.code,
            error: payload.error || "Could not accept order."
          });
        }
        return res.json({
          ok: true,
          order: mapOmnichannelOrderRow(payload.order),
          didReserveStock: true,
          didRestoreStock: false
        });
      }
    }
    if (targetStatus === "cancelled" || targetStatus === "rejected") {
      const rpcRes = await adminSupabase2.rpc("cancel_or_reject_omnichannel_order_with_restock", {
        p_user_id: auth.user.id,
        p_order_id: orderId,
        p_target_status: targetStatus,
        p_reason: body.reason?.trim() || "",
        p_actor_id: auth.staff.employeeId,
        p_actor_name: auth.staff.employeeName,
        p_actor_role: auth.staff.role,
        p_history_entry: historyEntry
      });
      if (rpcRes.error && !isMissingColumnOrTable(rpcRes.error)) {
        const statusCode = rpcRes.error.code === "42501" ? 403 : 500;
        return res.status(statusCode).json({ ok: false, error: rpcRes.error.message });
      }
      if (!rpcRes.error && rpcRes.data) {
        const payload = rpcRes.data;
        if (!payload.ok) {
          return res.status(400).json({ ok: false, code: payload.code, error: payload.error });
        }
        return res.json({
          ok: true,
          order: mapOmnichannelOrderRow(payload.order),
          didReserveStock: false,
          didRestoreStock: Boolean(payload.restocked)
        });
      }
    }
    if (targetStatus === "preparing" || targetStatus === "ready" || targetStatus === "delivered") {
      const rpcRes = await adminSupabase2.rpc("transition_omnichannel_order_status", {
        p_user_id: auth.user.id,
        p_order_id: orderId,
        p_target_status: targetStatus,
        p_note: body.reason?.trim() || null,
        p_actor_id: auth.staff.employeeId,
        p_actor_name: auth.staff.employeeName,
        p_actor_role: auth.staff.role,
        p_notification_entry: notif ?? null
      });
      if (rpcRes.error && !isMissingColumnOrTable(rpcRes.error)) {
        const statusCode = rpcRes.error.code === "42501" ? 403 : 500;
        return res.status(statusCode).json({ ok: false, error: rpcRes.error.message });
      }
      if (!rpcRes.error && rpcRes.data) {
        const payload = rpcRes.data;
        if (!payload.ok) {
          return res.status(400).json({
            ok: false,
            code: payload.code,
            error: payload.error || "Could not update order status."
          });
        }
        return res.json({
          ok: true,
          order: mapOmnichannelOrderRow(payload.order),
          didReserveStock: false,
          didRestoreStock: false
        });
      }
    }
    const prodRes = await adminSupabase2.from("products").select("*").eq("user_id", auth.user.id);
    const tenantProducts = (prodRes.data || []).map(mapProductRow);
    const transition = transitionOmnichannelOrderStatus({
      order: existing,
      targetStatus,
      actor: {
        id: auth.staff.employeeId,
        name: auth.staff.employeeName,
        role: auth.staff.role
      },
      products: tenantProducts,
      reason: body.reason,
      notificationEntry: notif,
      nowIso
    });
    if (transition.ok === false) {
      return res.status(transition.code === "INSUFFICIENT_STOCK" ? 409 : 400).json({ ok: false, code: transition.code, error: transition.error });
    }
    if (transition.didReserveStock || transition.didRestoreStock) {
      const prevMap = new Map(tenantProducts.map((p) => [p.id, p]));
      for (const updatedProd of transition.updatedProducts) {
        const prev = prevMap.get(updatedProd.id);
        if (prev && prev.stock !== updatedProd.stock) {
          await adminSupabase2.from("products").update({
            stock: updatedProd.stock,
            branch_stock: updatedProd.branchStock ?? {},
            updated_at: nowIso
          }).eq("id", updatedProd.id).eq("user_id", auth.user.id);
        }
      }
      if (transition.adjustments.length > 0) {
        await adminSupabase2.from("inventory_adjustments").insert(
          transition.adjustments.map((a) => ({
            id: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(a.id) ? a.id : import_node_crypto.default.randomUUID(),
            user_id: auth.user.id,
            product_id: a.productId,
            product_name: a.productName,
            sku: a.sku,
            selling_unit: a.sellingUnit,
            branch_id: a.branchId ?? null,
            adjustment_type: a.adjustmentType,
            quantity_change: a.quantityChange,
            previous_stock: a.previousStock,
            new_stock: a.newStock,
            reason: a.reason,
            actor_name: a.actorName ?? auth.staff.employeeName,
            created_at: a.createdAt
          }))
        );
      }
    }
    const upd = await adminSupabase2.from("omnichannel_orders").update({
      status: transition.order.status,
      stock_reserved: transition.order.stockReserved,
      stock_reserved_at: transition.order.stockReservedAt ?? null,
      stock_restored_at: transition.order.stockRestoredAt ?? null,
      cancellation_reason: transition.order.cancellationReason ?? null,
      status_history: transition.order.statusHistory,
      notification_log: transition.order.notificationLog,
      updated_by: auth.staff.employeeName,
      updated_at: nowIso
    }).eq("id", orderId).eq("user_id", auth.user.id);
    if (upd.error) {
      return res.status(500).json({ ok: false, error: upd.error.message });
    }
    await appendSupabaseOrderAuditLog({
      userId: auth.user.id,
      orderId,
      action: `order_status_${targetStatus}`,
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      previousStatus: existing.status,
      newStatus: targetStatus,
      details: body.reason?.trim() || `Moved from ${existing.status} to ${targetStatus}`,
      createdAt: nowIso
    });
    return res.json({
      ok: true,
      order: transition.order,
      updatedProducts: transition.updatedProducts,
      adjustments: transition.adjustments,
      didReserveStock: transition.didReserveStock,
      didRestoreStock: transition.didRestoreStock
    });
  });
  app.patch("/api/omnichannel/orders/:id/payment", async (req, res) => {
    const auth = await requireAuthorizedStaff(req, res, "omnichannel.payment");
    if (!auth) return;
    const orderId = String(req.params.id || "");
    const body = req.body || {};
    if (body.paymentMethod !== void 0 && !["cod", "cash", "card", "jazzcash", "easypaisa", "bank_transfer", "online"].includes(
      body.paymentMethod
    )) {
      return res.status(400).json({ ok: false, error: "Unsupported payment method." });
    }
    if (body.paymentStatus !== void 0 && !["unpaid", "cod_pending", "partially_paid", "paid", "refunded"].includes(body.paymentStatus)) {
      return res.status(400).json({ ok: false, error: "Invalid payment status." });
    }
    if (body.paidAmount !== void 0 && (!Number.isFinite(Number(body.paidAmount)) || Number(body.paidAmount) < 0)) {
      return res.status(400).json({ ok: false, error: "Paid amount must be a non-negative number." });
    }
    if (body.paymentMethod === "online" && !onlineGatewayConfigured) {
      return res.status(400).json({
        ok: false,
        error: "Online card payment gateway is not configured on this server."
      });
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (memoryStore) {
      const tenant = memoryStore.tenants.get(auth.user.id);
      const existing2 = tenant?.orders.find((o) => o.id === orderId);
      if (!tenant || !existing2) {
        return res.status(404).json({ ok: false, error: "Order not found for this shop." });
      }
      const nextMethod2 = body.paymentMethod ?? existing2.paymentMethod;
      const nextPaid2 = body.paidAmount !== void 0 ? Math.min(existing2.total, Math.max(0, roundCurrency(Number(body.paidAmount)))) : body.paymentStatus === "paid" ? existing2.total : existing2.paidAmount;
      const nextStatus2 = body.paymentStatus ?? (nextPaid2 >= existing2.total && existing2.total > 0 ? "paid" : nextPaid2 > 0 ? "partially_paid" : nextMethod2 === "cod" ? "cod_pending" : "unpaid");
      const updated = {
        ...existing2,
        paymentMethod: nextMethod2,
        paymentStatus: nextStatus2,
        paidAmount: nextPaid2,
        updatedBy: auth.staff.employeeName,
        updatedAt: nowIso
      };
      tenant.orders = tenant.orders.map((o) => o.id === orderId ? updated : o);
      tenant.auditLogs.unshift({
        id: `oaud-${Date.now()}`,
        orderId,
        action: "order_payment_updated",
        actorId: auth.staff.employeeId,
        actorName: auth.staff.employeeName,
        actorRole: auth.staff.role,
        previousStatus: existing2.status,
        newStatus: existing2.status,
        details: `Payment updated to ${nextStatus2} (${nextMethod2}, paid ${nextPaid2})`,
        createdAt: nowIso
      });
      return res.json({ ok: true, order: updated });
    }
    if (!adminSupabase2) {
      return res.status(503).json({ ok: false, error: "Database service unavailable." });
    }
    const orderRes = await adminSupabase2.from("omnichannel_orders").select("*").eq("id", orderId).eq("user_id", auth.user.id).maybeSingle();
    if (orderRes.error || !orderRes.data) {
      return res.status(404).json({ ok: false, error: "Order not found for this shop." });
    }
    const existing = mapOmnichannelOrderRow(orderRes.data);
    const nextMethod = body.paymentMethod ?? existing.paymentMethod;
    const nextPaid = body.paidAmount !== void 0 ? Math.min(existing.total, Math.max(0, roundCurrency(Number(body.paidAmount)))) : body.paymentStatus === "paid" ? existing.total : existing.paidAmount;
    const nextStatus = body.paymentStatus ?? (nextPaid >= existing.total && existing.total > 0 ? "paid" : nextPaid > 0 ? "partially_paid" : nextMethod === "cod" ? "cod_pending" : "unpaid");
    const upd = await adminSupabase2.from("omnichannel_orders").update({
      payment_method: nextMethod,
      payment_status: nextStatus,
      paid_amount: nextPaid,
      updated_by: auth.staff.employeeName,
      updated_at: nowIso
    }).eq("id", orderId).eq("user_id", auth.user.id).select("*").single();
    if (upd.error) {
      return res.status(500).json({ ok: false, error: upd.error.message });
    }
    await appendSupabaseOrderAuditLog({
      userId: auth.user.id,
      orderId,
      action: "order_payment_updated",
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      previousStatus: existing.status,
      newStatus: existing.status,
      details: `Payment updated to ${nextStatus} (${nextMethod}, paid ${nextPaid})`,
      createdAt: nowIso
    });
    return res.json({
      ok: true,
      order: mapOmnichannelOrderRow(upd.data)
    });
  });
  app.post("/api/omnichannel/storefront-settings", async (req, res) => {
    const auth = await requireAuthorizedStaff(req, res, "storefront.manage");
    if (!auth) return;
    const body = req.body || {};
    const cleanSlug = slugifyStoreName(String(body.storefrontSlug || ""));
    if (cleanSlug.length < 3) {
      return res.status(400).json({ ok: false, error: "Storefront slug must be at least 3 characters." });
    }
    if (memoryStore) {
      const collision = memoryStore.findTenantBySlug(cleanSlug);
      if (collision && collision.userId !== auth.user.id) {
        return res.status(409).json({ ok: false, error: "This storefront link slug is already taken by another shop." });
      }
      const tenant = memoryStore.tenants.get(auth.user.id);
      if (!tenant) return res.status(404).json({ ok: false, error: "Shop not found." });
      tenant.settings = {
        ...tenant.settings,
        storefrontSlug: cleanSlug,
        storefrontEnabled: Boolean(body.storefrontEnabled),
        storefrontDescription: String(body.storefrontDescription ?? tenant.settings.storefrontDescription ?? ""),
        codEnabled: body.codEnabled !== false,
        whatsappPhoneNumberId: String(body.whatsappPhoneNumberId ?? tenant.settings.whatsappPhoneNumberId ?? "")
      };
      return res.json({ ok: true, settings: tenant.settings });
    }
    if (!adminSupabase2) {
      return res.status(503).json({ ok: false, error: "Database service unavailable." });
    }
    const collisionRes = await adminSupabase2.from("store_settings").select("user_id").ilike("storefront_slug", cleanSlug).neq("user_id", auth.user.id).maybeSingle();
    if (!collisionRes.error && collisionRes.data) {
      return res.status(409).json({ ok: false, error: "This storefront link slug is already in use by another shop." });
    }
    const upd = await adminSupabase2.from("store_settings").update({
      storefront_slug: cleanSlug,
      storefront_enabled: Boolean(body.storefrontEnabled),
      storefront_description: String(body.storefrontDescription || ""),
      cod_enabled: body.codEnabled !== false,
      whatsapp_business_phone_id: String(body.whatsappPhoneNumberId || "").trim() || null,
      updated_at: (/* @__PURE__ */ new Date()).toISOString()
    }).eq("user_id", auth.user.id);
    if (upd.error) {
      return res.status(500).json({ ok: false, error: upd.error.message });
    }
    return res.json({
      ok: true,
      storefrontSlug: cleanSlug,
      storefrontEnabled: Boolean(body.storefrontEnabled)
    });
  });
}

// serverExternalIntegrations.ts
var import_node_crypto2 = __toESM(require("node:crypto"), 1);
var DEFAULT_SHOPIFY_SCOPES = "read_orders,read_products,write_inventory";
var DEFAULT_SHOPIFY_API_VERSION = "2025-01";
var EPHEMERAL_DEV_ENCRYPTION_SECRET = import_node_crypto2.default.randomBytes(32).toString("hex");
var warnedMissingIntegrationKey = false;
function deriveEncryptionKey(rawSecret) {
  const key = import_node_crypto2.default.createHmac("sha256", rawSecret).update("smartbitz:integration-encryption:v2").digest();
  const keyId = import_node_crypto2.default.createHash("sha256").update(`key-id:${rawSecret}`, "utf8").digest("hex").slice(0, 8);
  return { key, keyId };
}
function deriveLegacyV1Key(rawSecret) {
  return import_node_crypto2.default.createHash("sha256").update(rawSecret, "utf8").digest();
}
var MissingIntegrationEncryptionKeyError = class extends Error {
  constructor(message = "INTEGRATION_ENCRYPTION_KEY must be configured in production.") {
    super(message);
    this.code = "SECURITY_CONFIG_MISSING";
    this.status = 503;
    this.name = "MissingIntegrationEncryptionKeyError";
  }
};
function isProductionEnv() {
  return process.env.NODE_ENV === "production" || Boolean(process.env.VERCEL);
}
function resolvePrimaryRawEncryptionSecret(env) {
  const explicit = (env?.encryptionKey ?? process.env.INTEGRATION_ENCRYPTION_KEY ?? "").trim();
  const isStrong = explicit.length >= 16 && !explicit.includes("YOUR_") && !explicit.includes("CHANGE_ME");
  if (isStrong) {
    return explicit;
  }
  if (isProductionEnv()) {
    throw new MissingIntegrationEncryptionKeyError(
      "INTEGRATION_ENCRYPTION_KEY must be configured (minimum 16 characters) in production."
    );
  }
  if (!warnedMissingIntegrationKey && process.env.NODE_ENV !== "test") {
    warnedMissingIntegrationKey = true;
    console.warn(
      "[SmartBitz Security] INTEGRATION_ENCRYPTION_KEY is not configured for local development. Using an ephemeral in-memory key."
    );
  }
  return EPHEMERAL_DEV_ENCRYPTION_SECRET;
}
function resolvePreviousRawEncryptionSecrets(env) {
  const out = [];
  if (Array.isArray(env?.previousEncryptionKeys)) {
    for (const k of env.previousEncryptionKeys) {
      const clean = String(k || "").trim();
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  const rawPrevEnv = (process.env.INTEGRATION_ENCRYPTION_KEY_PREVIOUS || "").trim();
  if (rawPrevEnv) {
    for (const k of rawPrevEnv.split(",")) {
      const clean = k.trim();
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  if (!env?.encryptionKey && !process.env.INTEGRATION_ENCRYPTION_KEY) {
    const legacyStaff = (process.env.STAFF_SESSION_SECRET || "").trim();
    const legacySvc = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
    if (legacyStaff && !out.includes(legacyStaff)) out.push(legacyStaff);
    if (legacySvc && !out.includes(legacySvc)) out.push(legacySvc);
  }
  return out;
}
function encryptIntegrationSecret(plaintext, env) {
  const { key, keyId } = deriveEncryptionKey(resolvePrimaryRawEncryptionSecret(env));
  const iv = import_node_crypto2.default.randomBytes(12);
  const cipher = import_node_crypto2.default.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v2:${keyId}:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}
function decryptIntegrationSecret(ciphertext, env) {
  const parts = String(ciphertext || "").split(":");
  const primaryRaw = resolvePrimaryRawEncryptionSecret(env);
  const previousRaws = resolvePreviousRawEncryptionSecrets(env);
  const allRaws = [primaryRaw, ...previousRaws.filter((k) => k !== primaryRaw)];
  if (parts.length === 5 && parts[0] === "v2") {
    const [, keyId, ivB64, tagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const data = Buffer.from(dataB64, "base64");
    const derived = allRaws.map((raw) => deriveEncryptionKey(raw));
    const ordered = [
      ...derived.filter((entry) => entry.keyId === keyId),
      ...derived.filter((entry) => entry.keyId !== keyId)
    ];
    for (const candidate of ordered) {
      try {
        const decipher = import_node_crypto2.default.createDecipheriv("aes-256-gcm", candidate.key, iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
        return decrypted.toString("utf8");
      } catch {
      }
    }
    throw new Error("Unable to decrypt integration credentials with configured key ring.");
  }
  if (parts.length === 4 && parts[0] === "v1") {
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const data = Buffer.from(parts[3], "base64");
    for (const raw of allRaws) {
      try {
        const decipher = import_node_crypto2.default.createDecipheriv("aes-256-gcm", deriveLegacyV1Key(raw), iv);
        decipher.setAuthTag(tag);
        const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
        return decrypted.toString("utf8");
      } catch {
      }
    }
    throw new Error("Unable to decrypt legacy v1 integration credentials with configured key ring.");
  }
  throw new Error("Invalid encrypted credential envelope.");
}
function sha256Hex(input) {
  return import_node_crypto2.default.createHash("sha256").update(input, "utf8").digest("hex");
}
function timingSafeEquals2(a, b) {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return import_node_crypto2.default.timingSafeEqual(bufA, bufB);
}
function maskCredentialHint(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "\u2022\u2022\u2022\u2022" + trimmed.slice(-3);
  const prefix = trimmed.slice(0, Math.min(7, trimmed.indexOf("_") > 0 ? trimmed.indexOf("_") + 1 : 4));
  return `${prefix}\u2022\u2022\u2022\u2022${trimmed.slice(-4)}`;
}
function normalizeShopifyShopDomain(rawInput) {
  let cleaned = String(rawInput || "").trim().toLowerCase();
  cleaned = cleaned.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  if (!cleaned) return null;
  if (!cleaned.includes(".")) {
    cleaned = `${cleaned}.myshopify.com`;
  }
  if (!/^[a-z0-9][a-z0-9-]{0,61}\.myshopify\.com$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}
function isPrivateOrLocalHostname(hostname) {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0" || host.endsWith(".local") || host.endsWith(".internal")) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host)) {
    return true;
  }
  const m172 = host.match(/^172\.(\d+)\./);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
function normalizeWooStoreUrl(rawUrl, options) {
  try {
    const trimmed = String(rawUrl || "").trim();
    if (!trimmed) return null;
    const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const parsed = new URL(candidate);
    if (!options?.allowUnsafeTestUrls) {
      if (parsed.protocol !== "https:") return null;
      if (isPrivateOrLocalHostname(parsed.hostname)) return null;
    } else if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}
function resolveAppBaseUrl(req, env) {
  const configured = String(env?.appUrl ?? process.env.APP_URL ?? "").trim();
  if (configured && configured !== "MY_APP_URL" && /^https?:\/\//i.test(configured)) {
    return configured.replace(/\/+$/, "");
  }
  const host = req.get("x-forwarded-host") || req.get("host") || "localhost:3000";
  const proto = req.get("x-forwarded-proto") || req.protocol || "http";
  return `${proto}://${host}`.replace(/\/+$/, "");
}
function verifyShopifyOAuthHmac(query, clientSecret) {
  if (!clientSecret) return false;
  const providedHmac = typeof query.hmac === "string" ? query.hmac.trim().toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(providedHmac)) return false;
  const entries = [];
  for (const [key, val] of Object.entries(query)) {
    if (key === "hmac" || key === "signature") continue;
    if (Array.isArray(val)) {
      entries.push([key, val.map(String).join(", ")]);
    } else if (val !== void 0 && val !== null) {
      entries.push([key, String(val)]);
    }
  }
  entries.sort(([a], [b]) => a.localeCompare(b));
  const message = entries.map(([k, v]) => `${k.replace(/%/g, "%25").replace(/=/g, "%3D").replace(/&/g, "%26")}=${v.replace(/%/g, "%25").replace(/&/g, "%26")}`).join("&");
  const expected = import_node_crypto2.default.createHmac("sha256", clientSecret).update(message, "utf8").digest("hex");
  return timingSafeEquals2(providedHmac, expected);
}
function verifyShopifyWebhookHmac(rawBody, hmacHeader, clientSecret) {
  if (!rawBody || !hmacHeader || !clientSecret) return false;
  const expected = import_node_crypto2.default.createHmac("sha256", clientSecret).update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody).digest("base64");
  return timingSafeEquals2(hmacHeader.trim(), expected);
}
function verifyWooCommerceWebhookSignature(rawBody, signatureHeader, secret) {
  if (!rawBody || !signatureHeader || !secret) return false;
  const expected = import_node_crypto2.default.createHmac("sha256", secret).update(typeof rawBody === "string" ? Buffer.from(rawBody, "utf8") : rawBody).digest("base64");
  return timingSafeEquals2(signatureHeader.trim(), expected);
}
function verifyCustomWebhookSignature(rawBody, signatureHeader, webhookSecret, timestampHeader) {
  if (!rawBody || !signatureHeader || !webhookSecret) {
    return { valid: false, reason: "Missing webhook signature or payload." };
  }
  const bodyStr = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
  const trimmedSig = signatureHeader.trim().toLowerCase();
  if (!trimmedSig.startsWith("sha256=")) {
    return { valid: false, reason: "Invalid signature format; expected sha256=<hex>." };
  }
  if (timestampHeader && timestampHeader.trim()) {
    const tsSec = Number(timestampHeader.trim());
    if (!Number.isFinite(tsSec)) {
      return { valid: false, reason: "Invalid X-SmartBitz-Timestamp header." };
    }
    const nowSec = Math.floor(Date.now() / 1e3);
    if (Math.abs(nowSec - tsSec) > 300) {
      return { valid: false, reason: "Webhook timestamp is expired (>300s)." };
    }
    const expected2 = "sha256=" + import_node_crypto2.default.createHmac("sha256", webhookSecret).update(`${timestampHeader.trim()}.${bodyStr}`, "utf8").digest("hex");
    return timingSafeEquals2(trimmedSig, expected2) ? { valid: true } : { valid: false, reason: "Webhook HMAC signature mismatch." };
  }
  const expected = "sha256=" + import_node_crypto2.default.createHmac("sha256", webhookSecret).update(bodyStr, "utf8").digest("hex");
  return timingSafeEquals2(trimmedSig, expected) ? { valid: true } : { valid: false, reason: "Webhook HMAC signature mismatch." };
}
function signOAuthStatePayload(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = import_node_crypto2.default.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url");
  return `${encoded}.${sig}`;
}
function verifySignedOAuthState(stateToken, secret) {
  const parts = String(stateToken || "").split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;
  const expectedSig = import_node_crypto2.default.createHmac("sha256", secret).update(encoded, "utf8").digest("base64url");
  if (!timingSafeEquals2(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed.userId || !parsed.shopDomain || !parsed.nonce || !parsed.exp || Date.now() > parsed.exp) {
      return null;
    }
    return {
      userId: parsed.userId,
      shopDomain: parsed.shopDomain,
      nonce: parsed.nonce,
      exp: parsed.exp
    };
  } catch {
    return null;
  }
}
async function executeShopifyGraphql(params) {
  const fetchFn = params.fetchImpl ?? fetch;
  const version = params.apiVersion || DEFAULT_SHOPIFY_API_VERSION;
  const endpoint = `https://${params.shopDomain}/admin/api/${version}/graphql.json`;
  const resp = await fetchFn(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Shopify-Access-Token": params.accessToken
    },
    body: JSON.stringify({
      query: params.query,
      variables: params.variables ?? {}
    })
  });
  if (!resp.ok) {
    const text = await resp.text().catch(() => "");
    return {
      ok: false,
      status: resp.status,
      error: text || `Shopify GraphQL API returned HTTP ${resp.status}`
    };
  }
  const json = await resp.json().catch(() => ({}));
  if (Array.isArray(json.errors) && json.errors.length > 0) {
    return {
      ok: false,
      status: 502,
      error: json.errors.map((e) => e.message || "GraphQL error").join("; ")
    };
  }
  return { ok: true, data: json.data ?? {} };
}
var SHOPIFY_GRAPHQL_PRODUCTS_QUERY = `
  query SmartBitzSyncProducts($first: Int!) {
    products(first: $first) {
      nodes {
        id
        title
        variants(first: 20) {
          nodes {
            id
            sku
            price
            inventoryQuantity
            inventoryItem {
              id
            }
          }
        }
      }
    }
  }
`;
var SHOPIFY_GRAPHQL_ORDERS_QUERY = `
  query SmartBitzSyncOrders($first: Int!, $query: String) {
    orders(first: $first, query: $query, sortKey: CREATED_AT, reverse: true) {
      nodes {
        id
        name
        createdAt
        displayFinancialStatus
        cancelledAt
        cancelReason
        note
        customer {
          firstName
          lastName
          phone
        }
        shippingAddress {
          name
          phone
          address1
          address2
          city
        }
        totalPriceSet {
          shopMoney {
            amount
          }
        }
        lineItems(first: 50) {
          nodes {
            quantity
            sku
            title
            variant {
              id
              sku
              product {
                id
              }
            }
          }
        }
      }
    }
  }
`;
function escapeHtml(text) {
  return String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}
function isMissingColumnOrTable2(err) {
  if (!err) return false;
  return err.code === "42703" || err.code === "42P01" || err.code === "42883" || err.code === "PGRST205" || err.code === "PGRST202" || /column .* does not exist|relation .* does not exist|function .* does not exist|Could not find/i.test(
    err.message || ""
  );
}
function toSummary(rec, mappedProductsCount = 0) {
  return {
    id: rec.id,
    provider: rec.provider,
    status: rec.status,
    displayName: rec.displayName,
    storeDomain: rec.storeDomain,
    apiKeyMasked: rec.apiKeyMasked,
    scopes: rec.scopes,
    lastSyncAt: rec.lastSyncAt,
    lastSyncStatus: rec.lastSyncStatus,
    lastError: rec.lastError,
    connectedAt: rec.connectedAt,
    disconnectedAt: rec.disconnectedAt,
    mappedProductsCount,
    metadata: rec.metadata
  };
}
function mapSupabaseIntegrationRow(row) {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    provider: row.provider,
    status: row.status || "not_connected",
    displayName: String(row.display_name || ""),
    storeDomain: String(row.store_domain || ""),
    apiKeyMasked: String(row.api_key_masked || ""),
    webhookSecretHash: typeof row.webhook_secret_hash === "string" ? row.webhook_secret_hash : void 0,
    encryptedCredentials: typeof row.encrypted_credentials === "string" ? row.encrypted_credentials : void 0,
    scopes: Array.isArray(row.scopes) ? row.scopes : [],
    lastSyncAt: typeof row.last_sync_at === "string" ? row.last_sync_at : void 0,
    lastSyncStatus: row.last_sync_status || "never",
    lastError: typeof row.last_error === "string" ? row.last_error : void 0,
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : {},
    connectedAt: typeof row.connected_at === "string" ? row.connected_at : void 0,
    disconnectedAt: typeof row.disconnected_at === "string" ? row.disconnected_at : void 0,
    createdAt: String(row.created_at || (/* @__PURE__ */ new Date()).toISOString()),
    updatedAt: String(row.updated_at || (/* @__PURE__ */ new Date()).toISOString())
  };
}
function mapOmnichannelOrderRowLocal(row) {
  return {
    id: String(row.id),
    userId: typeof row.user_id === "string" ? row.user_id : void 0,
    orderNumber: String(row.order_number || ""),
    channel: row.channel || "website",
    status: row.status || "new",
    branchId: typeof row.branch_id === "string" && row.branch_id ? row.branch_id : void 0,
    branchName: typeof row.branch_name === "string" && row.branch_name ? row.branch_name : void 0,
    customerId: typeof row.customer_id === "string" && row.customer_id ? row.customer_id : void 0,
    customerName: String(row.customer_name || ""),
    customerPhone: String(row.customer_phone || ""),
    deliveryAddress: String(row.delivery_address || ""),
    notes: typeof row.notes === "string" && row.notes ? row.notes : void 0,
    items: Array.isArray(row.items) ? row.items : [],
    subtotal: roundCurrency(Number(row.subtotal ?? 0)),
    discountAmount: roundCurrency(Number(row.discount_amount ?? 0)),
    taxAmount: roundCurrency(Number(row.tax_amount ?? 0)),
    total: roundCurrency(Number(row.total ?? 0)),
    paymentMethod: row.payment_method || "online",
    paymentStatus: row.payment_status || "unpaid",
    paidAmount: roundCurrency(Number(row.paid_amount ?? 0)),
    idempotencyKey: typeof row.idempotency_key === "string" && row.idempotency_key ? row.idempotency_key : void 0,
    externalSource: row.external_source === "shopify" || row.external_source === "woocommerce" || row.external_source === "custom_website" ? row.external_source : void 0,
    externalOrderId: typeof row.external_order_id === "string" && row.external_order_id ? row.external_order_id : void 0,
    externalOrderNumber: typeof row.external_order_number === "string" && row.external_order_number ? row.external_order_number : void 0,
    integrationId: typeof row.integration_id === "string" && row.integration_id ? row.integration_id : void 0,
    stockReserved: Boolean(row.stock_reserved),
    stockReservedAt: typeof row.stock_reserved_at === "string" ? row.stock_reserved_at : void 0,
    stockRestoredAt: typeof row.stock_restored_at === "string" ? row.stock_restored_at : void 0,
    statusHistory: Array.isArray(row.status_history) ? row.status_history : [],
    notificationLog: Array.isArray(row.notification_log) ? row.notification_log : [],
    cancellationReason: typeof row.cancellation_reason === "string" && row.cancellation_reason ? row.cancellation_reason : void 0,
    createdBy: String(row.created_by || "external"),
    updatedBy: String(row.updated_by || "external"),
    createdAt: String(row.created_at || (/* @__PURE__ */ new Date()).toISOString()),
    updatedAt: String(row.updated_at || (/* @__PURE__ */ new Date()).toISOString())
  };
}
var CART_OR_DRAFT_EVENTS = /* @__PURE__ */ new Set([
  "cart.created",
  "cart.updated",
  "cart.item_added",
  "carts/create",
  "carts/update",
  "checkout.started",
  "checkout.abandoned",
  "checkouts/create",
  "checkouts/update"
]);
function isNonOrderCartOrDraftEvent(eventName, orderStatus) {
  const ev = String(eventName || "").trim().toLowerCase();
  const st = String(orderStatus || "").trim().toLowerCase();
  if (ev && CART_OR_DRAFT_EVENTS.has(ev)) return true;
  if (st && ["cart", "draft", "checkout-draft", "abandoned", "pending_cart"].includes(st)) {
    return true;
  }
  return false;
}
function registerExternalIntegrationRoutes(app, deps) {
  const {
    adminSupabase: adminSupabase2,
    omnichannelMemoryStore,
    integrationsMemoryStore,
    authenticateReq,
    checkOpAccess,
    resolveStaff
  } = deps;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const getEnvConfig = () => ({
    appUrl: deps.env?.appUrl ?? process.env.APP_URL,
    shopifyApiKey: deps.env?.shopifyApiKey ?? process.env.SHOPIFY_API_KEY,
    shopifyApiSecret: deps.env?.shopifyApiSecret ?? process.env.SHOPIFY_API_SECRET,
    shopifyScopes: deps.env?.shopifyScopes ?? process.env.SHOPIFY_SCOPES ?? DEFAULT_SHOPIFY_SCOPES,
    shopifyApiVersion: deps.env?.shopifyApiVersion ?? process.env.SHOPIFY_API_VERSION ?? DEFAULT_SHOPIFY_API_VERSION,
    encryptionKey: deps.env?.encryptionKey ?? process.env.INTEGRATION_ENCRYPTION_KEY,
    previousEncryptionKeys: deps.env?.previousEncryptionKeys,
    whatsappAccessToken: deps.env?.whatsappAccessToken ?? process.env.WHATSAPP_ACCESS_TOKEN,
    whatsappPhoneNumberId: deps.env?.whatsappPhoneNumberId ?? process.env.WHATSAPP_PHONE_NUMBER_ID,
    allowUnsafeTestUrls: deps.env?.allowUnsafeTestUrls ?? false
  });
  async function requireAdminIntegrationStaff(req, res) {
    const user = await authenticateReq(req);
    if (!user) {
      res.status(401).json({ ok: false, error: "Authentication required." });
      return null;
    }
    const op = await checkOpAccess(user);
    if (!op.allowed) {
      res.status(403).json({ ok: false, error: op.reason || "Subscription access restricted." });
      return null;
    }
    const staff = await resolveStaff(req, user);
    if (!staff.role || !hasRolePermission(staff.role, "integrations.manage")) {
      res.status(403).json({
        ok: false,
        error: "Only Shop Admin can manage external e-commerce integrations."
      });
      return null;
    }
    return {
      user,
      staff: {
        role: staff.role,
        employeeId: staff.employeeId || user.id,
        employeeName: staff.employeeName || user.email || "Admin"
      }
    };
  }
  async function recordAuditLog(params) {
    const entry = {
      id: `iaud-${import_node_crypto2.default.randomUUID()}`,
      userId: params.userId,
      provider: params.provider,
      action: params.action,
      actorId: params.actorId,
      actorName: params.actorName,
      actorRole: params.actorRole,
      details: params.details,
      metadata: params.metadata ?? {},
      createdAt: (/* @__PURE__ */ new Date()).toISOString()
    };
    if (integrationsMemoryStore) {
      integrationsMemoryStore.appendAuditLog(entry);
      return;
    }
    if (!adminSupabase2) return;
    await adminSupabase2.from("integration_audit_logs").insert({
      id: entry.id,
      user_id: params.userId,
      provider: params.provider,
      action: params.action,
      actor_id: params.actorId,
      actor_name: params.actorName,
      actor_role: params.actorRole,
      details: params.details,
      metadata: entry.metadata ?? {},
      created_at: entry.createdAt
    });
  }
  async function loadIntegrationRecord(userId, provider) {
    if (integrationsMemoryStore) {
      return integrationsMemoryStore.getIntegration(userId, provider) ?? null;
    }
    if (!adminSupabase2) return null;
    const res = await adminSupabase2.from("external_integrations").select("*").eq("user_id", userId).eq("provider", provider).maybeSingle();
    if (res.error || !res.data) return null;
    return mapSupabaseIntegrationRow(res.data);
  }
  async function saveIntegrationRecord(record) {
    if (integrationsMemoryStore) {
      return { ok: true, record: integrationsMemoryStore.upsertIntegration(record) };
    }
    if (!adminSupabase2) {
      return { ok: false, error: "Database service unavailable." };
    }
    const row = {
      id: record.id,
      user_id: record.userId,
      provider: record.provider,
      status: record.status,
      display_name: record.displayName,
      store_domain: record.storeDomain,
      api_key_masked: record.apiKeyMasked,
      webhook_secret_hash: record.webhookSecretHash ?? null,
      encrypted_credentials: record.encryptedCredentials ?? null,
      scopes: record.scopes,
      last_sync_at: record.lastSyncAt ?? null,
      last_sync_status: record.lastSyncStatus,
      last_error: record.lastError ?? null,
      metadata: record.metadata,
      connected_at: record.connectedAt ?? null,
      disconnected_at: record.disconnectedAt ?? null,
      created_at: record.createdAt,
      updated_at: record.updatedAt
    };
    const up = await adminSupabase2.from("external_integrations").upsert(row, { onConflict: "user_id,provider" }).select("*").single();
    if (up.error) {
      return { ok: false, error: up.error.message };
    }
    return {
      ok: true,
      record: mapSupabaseIntegrationRow(up.data)
    };
  }
  async function loadTenantProductsAndMappings(userId, provider) {
    if (omnichannelMemoryStore) {
      const t = omnichannelMemoryStore.tenants.get(userId);
      const mappings2 = integrationsMemoryStore ? integrationsMemoryStore.listMappings(userId, provider) : [];
      return {
        products: t?.products ?? [],
        branches: t?.branches ?? [],
        mappings: mappings2
      };
    }
    if (!adminSupabase2) {
      return { products: [], branches: [], mappings: [] };
    }
    const [prodRes, branchRes, mapRes] = await Promise.all([
      adminSupabase2.from("products").select("*").eq("user_id", userId),
      adminSupabase2.from("branches").select("*").eq("user_id", userId),
      adminSupabase2.from("external_product_mappings").select("*").eq("user_id", userId).eq("provider", provider)
    ]);
    const products = (prodRes.data || []).map(
      (row) => ({
        id: String(row.id),
        sku: String(row.sku || ""),
        barcode: String(row.barcode || ""),
        nameEn: String(row.name_en || ""),
        nameUr: String(row.name_ur || row.name_en || ""),
        category: row.category === "beverages" || row.category === "bakery" || row.category === "pantry" ? row.category : "pantry",
        price: roundCurrency(Number(row.price ?? 0)),
        cost: roundCurrency(Number(row.cost ?? 0)),
        taxRate: Number(row.tax_rate ?? 0),
        sellingUnit: row.selling_unit || "piece",
        stock: roundQuantity(Number(row.stock ?? 0)),
        branchStock: row.branch_stock && typeof row.branch_stock === "object" ? row.branch_stock : void 0,
        image: String(row.image || "")
      })
    );
    const branches = (branchRes.data || []).map(
      (b) => ({
        id: String(b.id),
        name: String(b.name || "Main"),
        code: String(b.code || ""),
        address: String(b.address || ""),
        phone: String(b.phone || ""),
        isMain: Boolean(b.is_main),
        isActive: b.is_active !== false,
        createdAt: String(b.created_at || "")
      })
    );
    const mappings = (mapRes.data || []).map((m) => ({
      id: String(m.id),
      userId: String(m.user_id),
      provider: m.provider,
      productId: String(m.product_id),
      externalProductId: String(m.external_product_id),
      externalVariantId: String(m.external_variant_id || ""),
      externalInventoryItemId: String(m.external_inventory_item_id || ""),
      externalSku: String(m.external_sku || ""),
      lastSyncedStock: m.last_synced_stock !== null && m.last_synced_stock !== void 0 ? Number(m.last_synced_stock) : void 0,
      lastSyncedAt: typeof m.last_synced_at === "string" ? m.last_synced_at : void 0,
      createdAt: String(m.created_at || ""),
      updatedAt: String(m.updated_at || "")
    }));
    return { products, branches, mappings };
  }
  async function upsertProductMappings(userId, provider, rows) {
    if (rows.length === 0) return;
    if (integrationsMemoryStore) {
      for (const r of rows) integrationsMemoryStore.upsertMapping(r);
      return;
    }
    if (!adminSupabase2) return;
    await adminSupabase2.from("external_product_mappings").upsert(
      rows.map((r) => ({
        id: r.id,
        user_id: userId,
        provider,
        product_id: r.productId,
        external_product_id: r.externalProductId,
        external_variant_id: r.externalVariantId,
        external_inventory_item_id: r.externalInventoryItemId,
        external_sku: r.externalSku,
        last_synced_stock: r.lastSyncedStock ?? null,
        last_synced_at: r.lastSyncedAt ?? null,
        created_at: r.createdAt,
        updated_at: r.updatedAt
      })),
      { onConflict: "user_id,provider,external_product_id,external_variant_id" }
    );
  }
  async function claimWebhookEventDedup(channel, eventId, userId, rawBody) {
    const cleanId = eventId.trim();
    if (!cleanId) return true;
    const key = `${channel}:${userId}:${cleanId}`;
    if (omnichannelMemoryStore) {
      if (omnichannelMemoryStore.webhookEventIds.has(key)) return false;
      omnichannelMemoryStore.webhookEventIds.add(key);
      return true;
    }
    if (!adminSupabase2) return true;
    const payloadHash = sha256Hex(rawBody);
    const ins = await adminSupabase2.from("webhook_events").insert({
      id: `wh-${import_node_crypto2.default.randomUUID()}`,
      channel,
      event_id: `${userId}:${cleanId}`,
      user_id: userId,
      payload_hash: payloadHash,
      status: "processed",
      created_at: (/* @__PURE__ */ new Date()).toISOString()
    });
    if (ins.error && ins.error.code === "23505") {
      return false;
    }
    return true;
  }
  async function importExternalOrderIntoOmnichannel(params) {
    const { userId, integrationId, input } = params;
    const { products, branches, mappings } = await loadTenantProductsAndMappings(
      userId,
      input.externalSource
    );
    const byId = new Map(products.map((p) => [p.id, p]));
    const bySku = new Map(
      products.filter((p) => p.sku && p.sku.trim()).map((p) => [p.sku.trim().toLowerCase(), p])
    );
    const resolvedQtyMap = /* @__PURE__ */ new Map();
    for (const line of input.items) {
      const qty = roundQuantity(Number(line.quantity));
      if (!Number.isFinite(qty) || qty <= 0) {
        return {
          ok: false,
          code: "INVALID_QUANTITY",
          error: "External order contains an item with invalid quantity."
        };
      }
      let matched;
      if (line.externalVariantId || line.externalProductId) {
        const mapped = mappings.find(
          (m) => line.externalVariantId && m.externalVariantId === line.externalVariantId || line.externalProductId && m.externalProductId === line.externalProductId
        );
        if (mapped) matched = byId.get(mapped.productId);
      }
      if (!matched && line.sku) {
        matched = bySku.get(line.sku.trim().toLowerCase());
      }
      if (!matched && line.productId) {
        matched = byId.get(line.productId.trim());
      }
      if (!matched) {
        return {
          ok: false,
          code: "UNMAPPED_PRODUCT",
          error: `External item (${line.sku || line.externalProductId || line.productId || "unknown"}) does not match any product in this shop's catalog.`
        };
      }
      resolvedQtyMap.set(matched.id, roundQuantity((resolvedQtyMap.get(matched.id) ?? 0) + qty));
    }
    if (resolvedQtyMap.size === 0) {
      return { ok: false, code: "EMPTY_ITEMS", error: "Order contains no valid items." };
    }
    const activeBranch = branches.find((b) => b.isActive !== false && b.isMain) || branches.find((b) => b.isActive !== false) || branches[0];
    if (omnichannelMemoryStore) {
      const tenant = omnichannelMemoryStore.tenants.get(userId);
      if (!tenant) {
        return { ok: false, code: "TENANT_NOT_FOUND", error: "Shop workspace not found." };
      }
      const dup = tenant.orders.find(
        (o) => o.externalSource === input.externalSource && o.externalOrderId === input.externalOrderId || input.idempotencyKey && o.idempotencyKey === input.idempotencyKey
      );
      if (dup) {
        return { ok: true, deduplicated: true, order: dup };
      }
      let subtotal = 0;
      let taxAmount = 0;
      const items = [];
      for (const [productId, quantity] of resolvedQtyMap.entries()) {
        const prod = byId.get(productId);
        const unitPrice = roundCurrency(Number(prod.price || 0));
        const taxRate = Math.max(0, Number(prod.taxRate || 0));
        const lineSub = roundCurrency(unitPrice * quantity);
        const lineTax = roundCurrency(lineSub * taxRate / 100);
        const lineTotal = roundCurrency(lineSub + lineTax);
        subtotal = roundCurrency(subtotal + lineSub);
        taxAmount = roundCurrency(taxAmount + lineTax);
        items.push({
          productId: prod.id,
          sku: prod.sku,
          nameEn: prod.nameEn,
          nameUr: prod.nameUr,
          category: prod.category,
          sellingUnit: prod.sellingUnit,
          quantity,
          unitPrice,
          taxRate,
          lineTotal
        });
      }
      const total = Math.max(0, roundCurrency(subtotal + taxAmount));
      const paidAmount = Math.min(total, Math.max(0, roundCurrency(input.paidAmount)));
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const orderNumber2 = generateOmnichannelOrderNumber(input.externalSource);
      const order = {
        id: `omni-${import_node_crypto2.default.randomUUID()}`,
        userId,
        orderNumber: orderNumber2,
        channel: input.externalSource,
        status: "new",
        branchId: activeBranch?.id,
        branchName: activeBranch?.name,
        customerName: input.customerName || "External Store Customer",
        customerPhone: input.customerPhone || "N/A",
        deliveryAddress: input.deliveryAddress || "External Delivery",
        notes: input.notes,
        items,
        subtotal,
        discountAmount: 0,
        taxAmount,
        total,
        paymentMethod: input.paymentMethod,
        paymentStatus: input.paymentStatus,
        paidAmount,
        idempotencyKey: input.idempotencyKey,
        externalSource: input.externalSource,
        externalOrderId: input.externalOrderId,
        externalOrderNumber: input.externalOrderNumber,
        integrationId,
        stockReserved: false,
        statusHistory: [
          {
            status: "new",
            changedAt: nowIso,
            actorId: `${input.externalSource}_webhook`,
            actorName: input.externalSource.replace("_", " "),
            actorRole: "webhook",
            note: `Imported from ${input.externalSource} (${input.externalOrderNumber || input.externalOrderId})`
          }
        ],
        notificationLog: [],
        createdBy: input.externalSource,
        updatedBy: input.externalSource,
        createdAt: nowIso,
        updatedAt: nowIso
      };
      tenant.orders.unshift(order);
      tenant.auditLogs.unshift({
        id: `oaud-${import_node_crypto2.default.randomUUID()}`,
        orderId: order.id,
        action: `${input.externalSource}_order_imported`,
        actorId: `${input.externalSource}_webhook`,
        actorName: input.externalSource,
        actorRole: "webhook",
        newStatus: "new",
        details: `Imported ${input.externalSource} order ${input.externalOrderNumber || input.externalOrderId} -> ${order.orderNumber}`,
        createdAt: nowIso
      });
      return { ok: true, deduplicated: false, order };
    }
    if (!adminSupabase2) {
      return { ok: false, code: "DB_UNAVAILABLE", error: "Database service unavailable." };
    }
    const orderNumber = generateOmnichannelOrderNumber(input.externalSource);
    const rpcRes = await adminSupabase2.rpc("import_external_omnichannel_order", {
      p_user_id: userId,
      p_channel: input.externalSource,
      p_external_source: input.externalSource,
      p_external_order_id: input.externalOrderId,
      p_external_order_number: input.externalOrderNumber ?? null,
      p_integration_id: integrationId ?? null,
      p_customer_name: input.customerName || "External Store Customer",
      p_customer_phone: input.customerPhone || "N/A",
      p_delivery_address: input.deliveryAddress || "External Delivery",
      p_notes: input.notes || "",
      p_branch_id: activeBranch?.id ?? null,
      p_payment_method: input.paymentMethod,
      p_payment_status: input.paymentStatus,
      p_paid_amount: input.paidAmount,
      p_idempotency_key: input.idempotencyKey ?? null,
      p_order_number: orderNumber,
      p_items: Array.from(resolvedQtyMap.entries()).map(([productId, quantity]) => ({
        productId,
        quantity
      }))
    });
    if (rpcRes.error) {
      return {
        ok: false,
        code: isMissingColumnOrTable2(rpcRes.error) ? "SCHEMA_MIGRATION_PENDING" : "RPC_ERROR",
        error: rpcRes.error.message
      };
    }
    const payload = rpcRes.data;
    if (!payload?.ok || !payload.order) {
      return {
        ok: false,
        code: payload?.code || "IMPORT_FAILED",
        error: payload?.error || "Could not import external order."
      };
    }
    return {
      ok: true,
      deduplicated: Boolean(payload.deduplicated),
      order: mapOmnichannelOrderRowLocal(payload.order)
    };
  }
  async function cancelExternalOrderSafely(params) {
    if (omnichannelMemoryStore) {
      const tenant = omnichannelMemoryStore.tenants.get(params.userId);
      if (!tenant) return { ok: false, code: "TENANT_NOT_FOUND", error: "Shop not found." };
      const existing = tenant.orders.find(
        (o) => o.externalSource === params.externalSource && o.externalOrderId === params.externalOrderId
      );
      if (!existing) {
        return { ok: true, found: false, restocked: false };
      }
      if (existing.status === "cancelled" || existing.status === "rejected") {
        return { ok: true, found: true, restocked: false, order: existing };
      }
      if (existing.status === "delivered") {
        return {
          ok: false,
          code: "ALREADY_DELIVERED",
          error: `Order ${existing.orderNumber} is already delivered.`
        };
      }
      const nowIso = (/* @__PURE__ */ new Date()).toISOString();
      const transition = transitionOmnichannelOrderStatus({
        order: existing,
        targetStatus: "cancelled",
        actor: {
          id: `${params.externalSource}_webhook`,
          name: params.externalSource,
          role: "admin"
        },
        products: tenant.products,
        reason: params.reason,
        nowIso
      });
      if (transition.ok === false) {
        return { ok: false, code: transition.code, error: transition.error };
      }
      const updatedOrder = {
        ...transition.order,
        statusHistory: transition.order.statusHistory.map(
          (h, idx, arr) => idx === arr.length - 1 ? { ...h, actorRole: "webhook" } : h
        )
      };
      tenant.products = transition.updatedProducts;
      tenant.orders = tenant.orders.map((o) => o.id === existing.id ? updatedOrder : o);
      if (transition.adjustments.length > 0) {
        tenant.adjustments.unshift(...transition.adjustments);
      }
      tenant.auditLogs.unshift({
        id: `oaud-${import_node_crypto2.default.randomUUID()}`,
        orderId: existing.id,
        action: `${params.externalSource}_order_cancelled`,
        actorId: `${params.externalSource}_webhook`,
        actorName: params.externalSource,
        actorRole: "webhook",
        previousStatus: existing.status,
        newStatus: "cancelled",
        details: params.reason,
        createdAt: nowIso
      });
      return {
        ok: true,
        found: true,
        restocked: transition.didRestoreStock,
        order: updatedOrder
      };
    }
    if (!adminSupabase2) {
      return { ok: false, code: "DB_UNAVAILABLE", error: "Database service unavailable." };
    }
    const rpcRes = await adminSupabase2.rpc("cancel_external_omnichannel_order_with_restock", {
      p_user_id: params.userId,
      p_external_source: params.externalSource,
      p_external_order_id: params.externalOrderId,
      p_reason: params.reason
    });
    if (rpcRes.error) {
      return { ok: false, code: "RPC_ERROR", error: rpcRes.error.message };
    }
    const payload = rpcRes.data;
    if (!payload.ok) {
      if (payload.code === "ORDER_NOT_FOUND") {
        return { ok: true, found: false, restocked: false };
      }
      return {
        ok: false,
        code: payload.code || "CANCEL_FAILED",
        error: payload.error || "Could not cancel order."
      };
    }
    return {
      ok: true,
      found: true,
      restocked: Boolean(payload.restocked),
      order: payload.order ? mapOmnichannelOrderRowLocal(payload.order) : void 0
    };
  }
  app.get("/api/integrations", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const env = getEnvConfig();
    const baseUrl = resolveAppBaseUrl(req, env);
    const shopifyAppConfigured = Boolean(env.shopifyApiKey && env.shopifyApiSecret);
    const whatsappCloudEnvConfigured = Boolean(env.whatsappAccessToken && env.whatsappPhoneNumberId);
    let tenantWaPhoneId = "";
    if (omnichannelMemoryStore) {
      tenantWaPhoneId = omnichannelMemoryStore.tenants.get(auth.user.id)?.settings.whatsappPhoneNumberId || "";
    } else if (adminSupabase2) {
      const st = await adminSupabase2.from("store_settings").select("whatsapp_business_phone_id").eq("user_id", auth.user.id).maybeSingle();
      tenantWaPhoneId = String(
        st.data?.whatsapp_business_phone_id || ""
      );
    }
    let records = [];
    const mappingCounts = /* @__PURE__ */ new Map();
    if (integrationsMemoryStore) {
      records = integrationsMemoryStore.listTenantIntegrations(auth.user.id);
      for (const m of integrationsMemoryStore.listMappings(auth.user.id)) {
        mappingCounts.set(m.provider, (mappingCounts.get(m.provider) ?? 0) + 1);
      }
    } else if (adminSupabase2) {
      const [intRes, mapRes] = await Promise.all([
        adminSupabase2.from("external_integrations").select(
          "id,user_id,provider,status,display_name,store_domain,api_key_masked,scopes,last_sync_at,last_sync_status,last_error,metadata,connected_at,disconnected_at,created_at,updated_at"
        ).eq("user_id", auth.user.id),
        adminSupabase2.from("external_product_mappings").select("provider").eq("user_id", auth.user.id)
      ]);
      if (!intRes.error && Array.isArray(intRes.data)) {
        records = intRes.data.map(mapSupabaseIntegrationRow);
      }
      if (!mapRes.error && Array.isArray(mapRes.data)) {
        for (const row of mapRes.data) {
          if (row.provider) {
            mappingCounts.set(row.provider, (mappingCounts.get(row.provider) ?? 0) + 1);
          }
        }
      }
    }
    const byProvider = new Map(records.map((r) => [r.provider, r]));
    const buildDefaultSummary = (provider) => {
      const existing = byProvider.get(provider);
      if (existing) {
        return toSummary(existing, mappingCounts.get(provider) ?? 0);
      }
      if (provider === "whatsapp_business") {
        const waReady = whatsappCloudEnvConfigured && Boolean(tenantWaPhoneId.trim());
        return {
          provider: "whatsapp_business",
          status: waReady ? "connected" : "not_connected",
          displayName: "WhatsApp Business Cloud API",
          storeDomain: tenantWaPhoneId.trim(),
          apiKeyMasked: waReady ? maskCredentialHint(tenantWaPhoneId) : "",
          scopes: [],
          lastSyncStatus: "never",
          metadata: {
            personalWhatsAppUnsupported: true,
            manualFallbackActive: true,
            requiresMetaBusinessAuth: !whatsappCloudEnvConfigured,
            serverConfigured: whatsappCloudEnvConfigured
          }
        };
      }
      return {
        provider,
        status: "not_connected",
        displayName: provider === "shopify" ? "Shopify" : provider === "woocommerce" ? "WooCommerce" : "Custom Website",
        storeDomain: "",
        apiKeyMasked: "",
        scopes: [],
        lastSyncStatus: "never",
        mappedProductsCount: 0,
        metadata: {}
      };
    };
    const integrations = [
      buildDefaultSummary("shopify"),
      buildDefaultSummary("woocommerce"),
      buildDefaultSummary("custom_website"),
      buildDefaultSummary("whatsapp_business")
    ];
    return res.json({
      ok: true,
      integrations,
      capabilities: {
        shopifyOAuthAppConfigured: shopifyAppConfigured,
        whatsappCloudConfigured: whatsappCloudEnvConfigured,
        appUrl: baseUrl,
        shopifyCallbackUrl: `${baseUrl}/api/integrations/shopify/oauth/callback`,
        customWebhookUrl: `${baseUrl}/api/integrations/custom/webhooks/orders`,
        wooWebhookUrl: `${baseUrl}/api/integrations/woocommerce/webhooks?tenant=${encodeURIComponent(auth.user.id)}`
      }
    });
  });
  app.get("/api/integrations/audit-logs", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    if (integrationsMemoryStore) {
      return res.json({
        ok: true,
        logs: integrationsMemoryStore.listAuditLogs(auth.user.id).slice(0, 50)
      });
    }
    if (!adminSupabase2) {
      return res.status(503).json({ ok: false, error: "Database service unavailable." });
    }
    const q = await adminSupabase2.from("integration_audit_logs").select("*").eq("user_id", auth.user.id).order("created_at", { ascending: false }).limit(50);
    if (q.error) {
      if (isMissingColumnOrTable2(q.error)) {
        return res.json({ ok: true, logs: [], schemaPending: true });
      }
      return res.status(500).json({ ok: false, error: q.error.message });
    }
    const logs = (q.data || []).map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      provider: String(r.provider),
      action: String(r.action),
      actorId: String(r.actor_id),
      actorName: String(r.actor_name),
      actorRole: String(r.actor_role),
      details: String(r.details || ""),
      metadata: r.metadata && typeof r.metadata === "object" ? r.metadata : {},
      createdAt: String(r.created_at)
    }));
    return res.json({ ok: true, logs });
  });
  app.get("/api/integrations/shopify/oauth/url", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const env = getEnvConfig();
    const shopDomain = normalizeShopifyShopDomain(String(req.query.shop || ""));
    if (!shopDomain) {
      return res.status(400).json({
        ok: false,
        code: "INVALID_SHOP_DOMAIN",
        error: "Enter a valid Shopify store domain (e.g., your-store.myshopify.com)."
      });
    }
    if (!env.shopifyApiKey || !env.shopifyApiSecret) {
      return res.status(503).json({
        ok: false,
        code: "SHOPIFY_APP_NOT_CONFIGURED",
        error: "Shopify OAuth credentials (SHOPIFY_API_KEY and SHOPIFY_API_SECRET) are not configured on this server yet. Connection remains Not Connected until a real Shopify store owner authorizes the app."
      });
    }
    const baseUrl = resolveAppBaseUrl(req, env);
    const redirectUri = `${baseUrl}/api/integrations/shopify/oauth/callback`;
    const scopes = (env.shopifyScopes || DEFAULT_SHOPIFY_SCOPES).trim();
    const nonce = import_node_crypto2.default.randomBytes(16).toString("hex");
    const exp = Date.now() + 10 * 60 * 1e3;
    if (integrationsMemoryStore) {
      integrationsMemoryStore.oauthStates.set(nonce, {
        nonce,
        userId: auth.user.id,
        provider: "shopify",
        shopDomain,
        expiresAt: new Date(exp).toISOString()
      });
    } else if (adminSupabase2) {
      const ins = await adminSupabase2.from("integration_oauth_states").insert({
        nonce,
        user_id: auth.user.id,
        provider: "shopify",
        shop_domain: shopDomain,
        expires_at: new Date(exp).toISOString(),
        created_at: (/* @__PURE__ */ new Date()).toISOString()
      });
      if (ins.error) {
        return res.status(500).json({ ok: false, error: ins.error.message });
      }
    }
    const state = signOAuthStatePayload(
      { userId: auth.user.id, shopDomain, nonce, exp },
      env.shopifyApiSecret
    );
    const authUrl = new URL(`https://${shopDomain}/admin/oauth/authorize`);
    authUrl.searchParams.set("client_id", env.shopifyApiKey);
    authUrl.searchParams.set("scope", scopes);
    authUrl.searchParams.set("redirect_uri", redirectUri);
    authUrl.searchParams.set("state", state);
    await recordAuditLog({
      userId: auth.user.id,
      provider: "shopify",
      action: "shopify_oauth_started",
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      details: `Initiated Shopify OAuth authorization for ${shopDomain}`,
      metadata: { shopDomain, scopes }
    });
    return res.json({
      ok: true,
      authUrl: authUrl.toString(),
      redirectUri,
      shopDomain
    });
  });
  const handleShopifyCallback = async (req, res) => {
    const env = getEnvConfig();
    const renderCallbackHtml = (payload) => {
      const msg = payload.ok ? { type: "SHOPIFY_OAUTH_SUCCESS", provider: "shopify", shop: payload.shop || "" } : { type: "SHOPIFY_OAUTH_ERROR", provider: "shopify", error: payload.error || "Authorization failed." };
      const title = payload.ok ? "Shopify Connected" : "Shopify Authorization Failed";
      const bodyText = payload.ok ? `Connected ${escapeHtml(payload.shop || "Shopify store")}. This window will close automatically.` : escapeHtml(payload.error || "Could not complete Shopify authorization.");
      return res.status(payload.ok ? 200 : 400).type("html").send(`<!doctype html><html><head><title>${title}</title></head><body style="font-family:system-ui,sans-serif;padding:24px;color:#0f172a;">
<p>${bodyText}</p>
<script>
try {
  if (window.opener && typeof window.opener.postMessage === 'function') {
    window.opener.postMessage(${JSON.stringify(msg)}, '*');
  }
} catch (e) {}
window.close();
</script></body></html>`);
    };
    if (!env.shopifyApiKey || !env.shopifyApiSecret) {
      return renderCallbackHtml({
        ok: false,
        error: "Shopify OAuth credentials are not configured on this server."
      });
    }
    const shopDomain = normalizeShopifyShopDomain(String(req.query.shop || ""));
    const code = typeof req.query.code === "string" ? req.query.code.trim() : "";
    const stateParam = typeof req.query.state === "string" ? req.query.state.trim() : "";
    if (!shopDomain || !code || !stateParam) {
      return renderCallbackHtml({
        ok: false,
        error: "Missing required Shopify OAuth callback parameters (shop, code, or state)."
      });
    }
    if (!verifyShopifyOAuthHmac(req.query, env.shopifyApiSecret)) {
      return renderCallbackHtml({
        ok: false,
        error: "Invalid Shopify OAuth HMAC signature."
      });
    }
    const verifiedState = verifySignedOAuthState(stateParam, env.shopifyApiSecret);
    if (!verifiedState || verifiedState.shopDomain !== shopDomain) {
      return renderCallbackHtml({
        ok: false,
        error: "Invalid, expired, or mismatched OAuth state parameter."
      });
    }
    if (integrationsMemoryStore) {
      const stored = integrationsMemoryStore.oauthStates.get(verifiedState.nonce);
      if (!stored || stored.consumedAt || stored.userId !== verifiedState.userId || stored.shopDomain !== shopDomain || Date.now() > new Date(stored.expiresAt).getTime()) {
        return renderCallbackHtml({
          ok: false,
          error: "OAuth authorization state has already been used or expired."
        });
      }
      stored.consumedAt = (/* @__PURE__ */ new Date()).toISOString();
    } else if (adminSupabase2) {
      const stateRow = await adminSupabase2.from("integration_oauth_states").select("*").eq("nonce", verifiedState.nonce).eq("user_id", verifiedState.userId).maybeSingle();
      const row = stateRow.data;
      if (stateRow.error || !row || row.consumed_at || String(row.shop_domain) !== shopDomain || Date.now() > new Date(String(row.expires_at)).getTime()) {
        return renderCallbackHtml({
          ok: false,
          error: "OAuth authorization state has already been used or expired."
        });
      }
      await adminSupabase2.from("integration_oauth_states").update({ consumed_at: (/* @__PURE__ */ new Date()).toISOString() }).eq("nonce", verifiedState.nonce);
    }
    let tokenData = {};
    try {
      const tokenResp = await fetchImpl(`https://${shopDomain}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_id: env.shopifyApiKey,
          client_secret: env.shopifyApiSecret,
          code
        })
      });
      if (!tokenResp.ok) {
        return renderCallbackHtml({
          ok: false,
          error: `Shopify token exchange failed with HTTP ${tokenResp.status}.`
        });
      }
      tokenData = await tokenResp.json();
    } catch {
      return renderCallbackHtml({
        ok: false,
        error: "Network error while exchanging Shopify authorization code."
      });
    }
    if (!tokenData.access_token) {
      return renderCallbackHtml({
        ok: false,
        error: "Shopify did not return an Admin API access token."
      });
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const grantedScopes = String(tokenData.scope || env.shopifyScopes || DEFAULT_SHOPIFY_SCOPES).split(",").map((s) => s.trim()).filter(Boolean);
    const existing = await loadIntegrationRecord(verifiedState.userId, "shopify");
    const encrypted = encryptIntegrationSecret(
      JSON.stringify({
        accessToken: tokenData.access_token,
        apiVersion: env.shopifyApiVersion || DEFAULT_SHOPIFY_API_VERSION
      }),
      env
    );
    const saved = await saveIntegrationRecord({
      id: existing?.id || `int-${import_node_crypto2.default.randomUUID()}`,
      userId: verifiedState.userId,
      provider: "shopify",
      status: "connected",
      displayName: `Shopify (${shopDomain})`,
      storeDomain: shopDomain,
      apiKeyMasked: maskCredentialHint(tokenData.access_token),
      encryptedCredentials: encrypted,
      scopes: grantedScopes,
      lastSyncAt: existing?.lastSyncAt,
      lastSyncStatus: existing?.lastSyncStatus ?? "never",
      lastError: void 0,
      metadata: {
        apiVersion: env.shopifyApiVersion || DEFAULT_SHOPIFY_API_VERSION
      },
      connectedAt: nowIso,
      disconnectedAt: void 0,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    });
    if (saved.ok === false) {
      return renderCallbackHtml({ ok: false, error: saved.error });
    }
    await recordAuditLog({
      userId: verifiedState.userId,
      provider: "shopify",
      action: "shopify_connected",
      actorId: verifiedState.userId,
      actorName: "Shop Owner",
      actorRole: "admin",
      details: `Connected Shopify store ${shopDomain} with scopes: ${grantedScopes.join(", ")}`,
      metadata: { shopDomain, scopes: grantedScopes }
    });
    return renderCallbackHtml({ ok: true, shop: shopDomain });
  };
  app.get(
    ["/api/integrations/shopify/oauth/callback", "/api/integrations/shopify/oauth/callback/"],
    handleShopifyCallback
  );
  app.post("/api/integrations/woocommerce/connect", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const env = getEnvConfig();
    const body = req.body || {};
    const storeUrl = normalizeWooStoreUrl(body.storeUrl || "", {
      allowUnsafeTestUrls: env.allowUnsafeTestUrls
    });
    const consumerKey = String(body.consumerKey || "").trim();
    const consumerSecret = String(body.consumerSecret || "").trim();
    const webhookSecret = String(body.webhookSecret || consumerSecret).trim();
    if (!storeUrl) {
      return res.status(400).json({
        ok: false,
        error: "Enter a valid public HTTPS WooCommerce store URL (e.g., https://shop.example.com)."
      });
    }
    if (consumerKey.length < 6 || consumerSecret.length < 6) {
      return res.status(400).json({
        ok: false,
        error: "Valid WooCommerce Consumer Key and Consumer Secret are required."
      });
    }
    try {
      const authHeader = "Basic " + Buffer.from(`${consumerKey}:${consumerSecret}`, "utf8").toString("base64");
      const verifyResp = await fetchImpl(`${storeUrl}/wp-json/wc/v3/orders?per_page=1`, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json"
        }
      });
      if (!verifyResp.ok) {
        return res.status(verifyResp.status === 401 || verifyResp.status === 403 ? 401 : 502).json({
          ok: false,
          code: "WOOCOMMERCE_VERIFICATION_FAILED",
          error: `Could not verify WooCommerce REST API credentials (HTTP ${verifyResp.status}). Status remains Not Connected.`
        });
      }
    } catch {
      return res.status(502).json({
        ok: false,
        code: "WOOCOMMERCE_UNREACHABLE",
        error: "Could not reach the WooCommerce store URL to verify credentials. Status remains Not Connected."
      });
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const existing = await loadIntegrationRecord(auth.user.id, "woocommerce");
    const encrypted = encryptIntegrationSecret(
      JSON.stringify({ consumerKey, consumerSecret, webhookSecret }),
      env
    );
    const saved = await saveIntegrationRecord({
      id: existing?.id || `int-${import_node_crypto2.default.randomUUID()}`,
      userId: auth.user.id,
      provider: "woocommerce",
      status: "connected",
      displayName: `WooCommerce (${new URL(storeUrl).hostname})`,
      storeDomain: storeUrl,
      apiKeyMasked: maskCredentialHint(consumerKey),
      webhookSecretHash: sha256Hex(webhookSecret),
      encryptedCredentials: encrypted,
      scopes: ["read_orders", "read_products", "write_inventory"],
      lastSyncAt: existing?.lastSyncAt,
      lastSyncStatus: existing?.lastSyncStatus ?? "never",
      lastError: void 0,
      metadata: {
        restApiVersion: "wc/v3"
      },
      connectedAt: nowIso,
      disconnectedAt: void 0,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    });
    if (saved.ok === false) {
      return res.status(500).json({ ok: false, error: saved.error });
    }
    await recordAuditLog({
      userId: auth.user.id,
      provider: "woocommerce",
      action: "woocommerce_connected",
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      details: `Connected & verified WooCommerce store ${storeUrl}`,
      metadata: { storeUrl }
    });
    return res.json({
      ok: true,
      integration: toSummary(saved.record)
    });
  });
  app.post("/api/integrations/custom/credentials", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const env = getEnvConfig();
    const body = req.body || {};
    const storeDomain = String(body.storeDomain || "").trim().slice(0, 180);
    const displayName = String(body.displayName || "Custom Website Checkout").trim().slice(0, 120);
    const apiKey = `sb_live_${import_node_crypto2.default.randomBytes(16).toString("hex")}`;
    const webhookSecret = `whsec_${import_node_crypto2.default.randomBytes(24).toString("hex")}`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const existing = await loadIntegrationRecord(auth.user.id, "custom_website");
    const encrypted = encryptIntegrationSecret(JSON.stringify({ webhookSecret }), env);
    const baseUrl = resolveAppBaseUrl(req, env);
    const webhookUrl = `${baseUrl}/api/integrations/custom/webhooks/orders`;
    const saved = await saveIntegrationRecord({
      id: existing?.id || `int-${import_node_crypto2.default.randomUUID()}`,
      userId: auth.user.id,
      provider: "custom_website",
      status: "connected",
      displayName: displayName || "Custom Website",
      storeDomain,
      apiKeyMasked: maskCredentialHint(apiKey),
      webhookSecretHash: sha256Hex(apiKey),
      encryptedCredentials: encrypted,
      scopes: ["orders:ingest_completed_checkout"],
      lastSyncAt: existing?.lastSyncAt,
      lastSyncStatus: existing?.lastSyncStatus ?? "never",
      lastError: void 0,
      metadata: { webhookUrl },
      connectedAt: existing?.connectedAt || nowIso,
      disconnectedAt: void 0,
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso
    });
    if (saved.ok === false) {
      return res.status(500).json({ ok: false, error: saved.error });
    }
    await recordAuditLog({
      userId: auth.user.id,
      provider: "custom_website",
      action: existing ? "custom_website_credentials_rotated" : "custom_website_credentials_created",
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      details: `${existing ? "Rotated" : "Generated"} custom website API key (${maskCredentialHint(apiKey)})`,
      metadata: { storeDomain }
    });
    return res.json({
      ok: true,
      integration: toSummary(saved.record),
      apiKey,
      webhookSecret,
      webhookUrl
    });
  });
  app.post("/api/integrations/:provider/disconnect", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const provider = String(req.params.provider || "").trim();
    if (!["shopify", "woocommerce", "custom_website"].includes(provider)) {
      return res.status(400).json({ ok: false, error: "Unsupported integration provider." });
    }
    const existing = await loadIntegrationRecord(auth.user.id, provider);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    if (!existing) {
      return res.json({
        ok: true,
        integration: {
          provider,
          status: "not_connected",
          displayName: provider,
          storeDomain: "",
          apiKeyMasked: "",
          scopes: [],
          lastSyncStatus: "never"
        }
      });
    }
    const saved = await saveIntegrationRecord({
      ...existing,
      status: "disconnected",
      apiKeyMasked: "",
      webhookSecretHash: void 0,
      encryptedCredentials: void 0,
      scopes: [],
      disconnectedAt: nowIso,
      updatedAt: nowIso
    });
    if (saved.ok === false) {
      return res.status(500).json({ ok: false, error: saved.error });
    }
    await recordAuditLog({
      userId: auth.user.id,
      provider,
      action: `${provider}_disconnected`,
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      details: `Disconnected ${provider} integration and wiped stored credentials.`
    });
    return res.json({ ok: true, integration: toSummary(saved.record) });
  });
  app.post("/api/integrations/:provider/sync", async (req, res) => {
    const auth = await requireAdminIntegrationStaff(req, res);
    if (!auth) return;
    const provider = String(req.params.provider || "").trim();
    if (provider !== "shopify" && provider !== "woocommerce") {
      return res.status(400).json({
        ok: false,
        error: "Manual sync is supported only for Shopify and WooCommerce integrations."
      });
    }
    const existing = await loadIntegrationRecord(auth.user.id, provider);
    if (!existing || existing.status !== "connected" || !existing.encryptedCredentials) {
      return res.status(400).json({
        ok: false,
        code: "INTEGRATION_NOT_CONNECTED",
        error: `${provider === "shopify" ? "Shopify" : "WooCommerce"} is not connected yet.`
      });
    }
    const env = getEnvConfig();
    let creds;
    try {
      creds = JSON.parse(decryptIntegrationSecret(existing.encryptedCredentials, env));
    } catch {
      return res.status(500).json({
        ok: false,
        error: "Stored integration credentials could not be decrypted."
      });
    }
    const { products } = await loadTenantProductsAndMappings(auth.user.id, provider);
    const bySku = new Map(
      products.filter((p) => p.sku && p.sku.trim()).map((p) => [p.sku.trim().toLowerCase(), p])
    );
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    let mappedCount = 0;
    let importedOrders = 0;
    let skippedOrders = 0;
    const newMappings = [];
    if (provider === "shopify") {
      const prodGql = await executeShopifyGraphql({
        shopDomain: existing.storeDomain,
        accessToken: creds.accessToken,
        apiVersion: creds.apiVersion || env.shopifyApiVersion,
        query: SHOPIFY_GRAPHQL_PRODUCTS_QUERY,
        variables: { first: 50 },
        fetchImpl
      });
      if (prodGql.ok === false) {
        await saveIntegrationRecord({
          ...existing,
          lastSyncAt: nowIso,
          lastSyncStatus: "error",
          lastError: prodGql.error,
          updatedAt: nowIso
        });
        return res.status(502).json({ ok: false, error: prodGql.error });
      }
      for (const sp of prodGql.data.products?.nodes || []) {
        for (const variant of sp.variants?.nodes || []) {
          const sku = String(variant.sku || "").trim();
          const local = sku ? bySku.get(sku.toLowerCase()) : void 0;
          if (local) {
            mappedCount += 1;
            newMappings.push({
              id: `map-${import_node_crypto2.default.randomUUID()}`,
              userId: auth.user.id,
              provider: "shopify",
              productId: local.id,
              externalProductId: sp.id,
              externalVariantId: variant.id,
              externalInventoryItemId: variant.inventoryItem?.id || "",
              externalSku: sku,
              lastSyncedStock: local.stock,
              lastSyncedAt: nowIso,
              createdAt: nowIso,
              updatedAt: nowIso
            });
          }
        }
      }
      await upsertProductMappings(auth.user.id, "shopify", newMappings);
      const ordersGql = await executeShopifyGraphql({
        shopDomain: existing.storeDomain,
        accessToken: creds.accessToken,
        apiVersion: creds.apiVersion || env.shopifyApiVersion,
        query: SHOPIFY_GRAPHQL_ORDERS_QUERY,
        variables: { first: 25, query: "-status:cancelled" },
        fetchImpl
      });
      if (ordersGql.ok) {
        for (const so of ordersGql.data.orders?.nodes || []) {
          if (so.cancelledAt) continue;
          const fin = String(so.displayFinancialStatus || "").toUpperCase();
          const isPaid = fin === "PAID" || fin === "PARTIALLY_PAID";
          const items = (so.lineItems?.nodes || []).map((li) => ({
            externalProductId: li.variant?.product?.id,
            externalVariantId: li.variant?.id,
            sku: li.sku,
            quantity: Number(li.quantity || 0)
          }));
          const custName = so.shippingAddress?.name || [so.customer?.firstName, so.customer?.lastName].filter(Boolean).join(" ") || "Shopify Customer";
          const custPhone = so.shippingAddress?.phone || so.customer?.phone || "N/A";
          const address = [so.shippingAddress?.address1, so.shippingAddress?.city].filter(Boolean).join(", ") || "Shopify Delivery";
          const paidAmount = isPaid ? Number(so.totalPriceSet?.shopMoney?.amount || 0) : 0;
          const imp = await importExternalOrderIntoOmnichannel({
            userId: auth.user.id,
            integrationId: existing.id,
            input: {
              externalSource: "shopify",
              externalOrderId: so.id,
              externalOrderNumber: so.name,
              idempotencyKey: `shopify:${so.id}`,
              customerName: custName,
              customerPhone: custPhone,
              deliveryAddress: address,
              notes: so.note || void 0,
              paymentMethod: isPaid ? "online" : "cod",
              paymentStatus: fin === "PAID" ? "paid" : fin === "PARTIALLY_PAID" ? "partially_paid" : "cod_pending",
              paidAmount,
              items
            }
          });
          if (imp.ok && !imp.deduplicated) importedOrders += 1;
          else if (!imp.ok) skippedOrders += 1;
        }
      }
    } else {
      const authHeader = "Basic " + Buffer.from(`${creds.consumerKey}:${creds.consumerSecret}`, "utf8").toString("base64");
      const [wcProdResp, wcOrdersResp] = await Promise.all([
        fetchImpl(`${existing.storeDomain}/wp-json/wc/v3/products?per_page=50`, {
          headers: { Authorization: authHeader, Accept: "application/json" }
        }),
        fetchImpl(`${existing.storeDomain}/wp-json/wc/v3/orders?per_page=25`, {
          headers: { Authorization: authHeader, Accept: "application/json" }
        })
      ]);
      if (!wcProdResp.ok) {
        return res.status(502).json({
          ok: false,
          error: `WooCommerce products sync failed (HTTP ${wcProdResp.status}).`
        });
      }
      const wcProducts = await wcProdResp.json().catch(() => []);
      for (const wp of Array.isArray(wcProducts) ? wcProducts : []) {
        const sku = String(wp.sku || "").trim();
        const local = sku ? bySku.get(sku.toLowerCase()) : void 0;
        if (local) {
          mappedCount += 1;
          newMappings.push({
            id: `map-${import_node_crypto2.default.randomUUID()}`,
            userId: auth.user.id,
            provider: "woocommerce",
            productId: local.id,
            externalProductId: String(wp.id),
            externalVariantId: "",
            externalInventoryItemId: "",
            externalSku: sku,
            lastSyncedStock: local.stock,
            lastSyncedAt: nowIso,
            createdAt: nowIso,
            updatedAt: nowIso
          });
        }
      }
      await upsertProductMappings(auth.user.id, "woocommerce", newMappings);
      if (wcOrdersResp.ok) {
        const wcOrders = await wcOrdersResp.json().catch(() => []);
        for (const wo of Array.isArray(wcOrders) ? wcOrders : []) {
          const st = String(wo.status || "").toLowerCase();
          if (isNonOrderCartOrDraftEvent(void 0, st) || st === "cancelled") continue;
          const isPaid = Boolean(wo.date_paid);
          const isCod = String(wo.payment_method || "").toLowerCase() === "cod";
          const imp = await importExternalOrderIntoOmnichannel({
            userId: auth.user.id,
            integrationId: existing.id,
            input: {
              externalSource: "woocommerce",
              externalOrderId: String(wo.id),
              externalOrderNumber: wo.number ? `#${wo.number}` : `#${wo.id}`,
              idempotencyKey: `woocommerce:${wo.id}`,
              customerName: [wo.billing?.first_name, wo.billing?.last_name].filter(Boolean).join(" ") || "WooCommerce Customer",
              customerPhone: wo.billing?.phone || "N/A",
              deliveryAddress: [wo.billing?.address_1, wo.billing?.city].filter(Boolean).join(", ") || "WooCommerce Delivery",
              paymentMethod: isCod ? "cod" : "online",
              paymentStatus: isPaid ? "paid" : isCod ? "cod_pending" : "unpaid",
              paidAmount: isPaid ? Number(wo.total || 0) : 0,
              items: (wo.line_items || []).map((li) => ({
                externalProductId: li.product_id ? String(li.product_id) : void 0,
                externalVariantId: li.variation_id ? String(li.variation_id) : void 0,
                sku: li.sku,
                quantity: Number(li.quantity || 0)
              }))
            }
          });
          if (imp.ok && !imp.deduplicated) importedOrders += 1;
          else if (!imp.ok) skippedOrders += 1;
        }
      }
    }
    const updated = await saveIntegrationRecord({
      ...existing,
      lastSyncAt: nowIso,
      lastSyncStatus: skippedOrders > 0 ? "partial" : "success",
      lastError: void 0,
      updatedAt: nowIso
    });
    await recordAuditLog({
      userId: auth.user.id,
      provider,
      action: `${provider}_sync_completed`,
      actorId: auth.staff.employeeId,
      actorName: auth.staff.employeeName,
      actorRole: auth.staff.role,
      details: `Synced ${mappedCount} SKU mappings and imported ${importedOrders} new orders (${skippedOrders} skipped).`,
      metadata: { mappedCount, importedOrders, skippedOrders }
    });
    return res.json({
      ok: true,
      integration: updated.ok ? toSummary(updated.record, mappedCount) : toSummary(existing, mappedCount),
      mappedProductsCount: mappedCount,
      importedOrders,
      skippedOrders
    });
  });
  app.post("/api/integrations/shopify/webhooks", async (req, res) => {
    if (deps.checkWebhookRateLimit && !await deps.checkWebhookRateLimit(req, res, "webhook_integration")) {
      return;
    }
    const env = getEnvConfig();
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const hmacHeader = req.header("x-shopify-hmac-sha256") || "";
    const topic = String(req.header("x-shopify-topic") || "").trim().toLowerCase();
    const shopDomain = normalizeShopifyShopDomain(req.header("x-shopify-shop-domain") || "");
    const webhookId = req.header("x-shopify-webhook-id") || "";
    if (!env.shopifyApiSecret) {
      return res.status(503).json({ ok: false, error: "Shopify webhook secret not configured." });
    }
    if (!verifyShopifyWebhookHmac(rawBody, hmacHeader, env.shopifyApiSecret)) {
      if (deps.logSecurityEvent) {
        await deps.logSecurityEvent({
          eventType: "unauthorized_request",
          req,
          metadata: { reason: "invalid_shopify_webhook_hmac" }
        });
      }
      return res.status(401).json({ ok: false, error: "Invalid Shopify webhook HMAC signature." });
    }
    if (!shopDomain) {
      return res.status(400).json({ ok: false, error: "Missing X-Shopify-Shop-Domain header." });
    }
    if (isNonOrderCartOrDraftEvent(topic)) {
      return res.status(202).json({
        ok: true,
        ignored: true,
        reason: "Cart and draft checkout events are ignored; only placed orders are imported."
      });
    }
    let integration = null;
    if (integrationsMemoryStore) {
      integration = integrationsMemoryStore.findConnectedIntegrationByDomain("shopify", shopDomain) ?? null;
    } else if (adminSupabase2) {
      const q = await adminSupabase2.from("external_integrations").select("*").eq("provider", "shopify").eq("status", "connected").eq("store_domain", shopDomain).maybeSingle();
      if (!q.error && q.data) {
        integration = mapSupabaseIntegrationRow(q.data);
      }
    }
    if (!integration) {
      return res.status(404).json({ ok: false, error: "No connected Shopify store for domain." });
    }
    const rawStr = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    const eventKey = webhookId || `${topic}:${sha256Hex(rawStr).slice(0, 24)}`;
    const claimed = await claimWebhookEventDedup("shopify", eventKey, integration.userId, rawStr);
    if (!claimed) {
      return res.json({ ok: true, deduplicated: true });
    }
    const body = req.body || {};
    const externalOrderId = body.id ? String(body.id) : "";
    if (!externalOrderId) {
      return res.status(400).json({ ok: false, error: "Missing Shopify order ID." });
    }
    if (topic === "orders/cancelled" || body.cancelled_at) {
      const cancelRes = await cancelExternalOrderSafely({
        userId: integration.userId,
        externalSource: "shopify",
        externalOrderId,
        reason: body.cancel_reason || "Cancelled in Shopify"
      });
      if (cancelRes.ok === false) {
        return res.status(409).json(cancelRes);
      }
      return res.json(cancelRes);
    }
    const fin = String(body.financial_status || "").toLowerCase();
    const isPaid = fin === "paid" || fin === "partially_paid";
    const imp = await importExternalOrderIntoOmnichannel({
      userId: integration.userId,
      integrationId: integration.id,
      input: {
        externalSource: "shopify",
        externalOrderId,
        externalOrderNumber: body.name || (body.order_number ? `#${body.order_number}` : void 0),
        idempotencyKey: `shopify:${externalOrderId}`,
        customerName: body.shipping_address?.name || [body.customer?.first_name, body.customer?.last_name].filter(Boolean).join(" ") || "Shopify Customer",
        customerPhone: body.shipping_address?.phone || body.customer?.phone || "N/A",
        deliveryAddress: [body.shipping_address?.address1, body.shipping_address?.city].filter(Boolean).join(", ") || "Shopify Delivery",
        notes: body.note || void 0,
        paymentMethod: isPaid ? "online" : "cod",
        paymentStatus: fin === "paid" ? "paid" : fin === "partially_paid" ? "partially_paid" : "cod_pending",
        paidAmount: isPaid ? Number(body.total_price || 0) : 0,
        items: (body.line_items || []).map((li) => ({
          externalProductId: li.product_id ? String(li.product_id) : void 0,
          externalVariantId: li.variant_id ? String(li.variant_id) : void 0,
          sku: li.sku,
          quantity: Number(li.quantity || 0)
        }))
      }
    });
    if (imp.ok === false) {
      return res.status(400).json(imp);
    }
    return res.status(imp.deduplicated ? 200 : 201).json(imp);
  });
  app.post("/api/integrations/woocommerce/webhooks", async (req, res) => {
    if (deps.checkWebhookRateLimit && !await deps.checkWebhookRateLimit(req, res, "webhook_integration")) {
      return;
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const sigHeader = req.header("x-wc-webhook-signature") || "";
    const topic = String(req.header("x-wc-webhook-topic") || "").trim().toLowerCase();
    const deliveryId = req.header("x-wc-webhook-delivery-id") || "";
    const tenantParam = typeof req.query.tenant === "string" ? req.query.tenant.trim() : "";
    const sourceHeader = String(req.header("x-wc-webhook-source") || "").trim().replace(/\/+$/, "");
    let integration = null;
    if (tenantParam) {
      integration = await loadIntegrationRecord(tenantParam, "woocommerce");
    } else if (sourceHeader) {
      if (integrationsMemoryStore) {
        integration = integrationsMemoryStore.findConnectedIntegrationByDomain("woocommerce", sourceHeader) ?? null;
      } else if (adminSupabase2) {
        const q = await adminSupabase2.from("external_integrations").select("*").eq("provider", "woocommerce").eq("status", "connected").eq("store_domain", sourceHeader).maybeSingle();
        if (!q.error && q.data) {
          integration = mapSupabaseIntegrationRow(q.data);
        }
      }
    }
    if (!integration || integration.status !== "connected" || !integration.encryptedCredentials) {
      return res.status(404).json({ ok: false, error: "WooCommerce integration not connected." });
    }
    const env = getEnvConfig();
    let creds;
    try {
      creds = JSON.parse(decryptIntegrationSecret(integration.encryptedCredentials, env));
    } catch {
      return res.status(500).json({ ok: false, error: "Could not verify WooCommerce secret." });
    }
    const secret = creds.webhookSecret || creds.consumerSecret || "";
    if (!verifyWooCommerceWebhookSignature(rawBody, sigHeader, secret)) {
      return res.status(401).json({ ok: false, error: "Invalid WooCommerce webhook signature." });
    }
    const body = req.body || {};
    if (isNonOrderCartOrDraftEvent(topic, body.status)) {
      return res.status(202).json({
        ok: true,
        ignored: true,
        reason: "Draft or cart events are ignored; only placed WooCommerce orders are imported."
      });
    }
    const rawStr = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    const eventKey = deliveryId || `${topic}:${sha256Hex(rawStr).slice(0, 24)}`;
    const claimed = await claimWebhookEventDedup("woocommerce", eventKey, integration.userId, rawStr);
    if (!claimed) {
      return res.json({ ok: true, deduplicated: true });
    }
    const externalOrderId = body.id ? String(body.id) : "";
    if (!externalOrderId) {
      return res.status(400).json({ ok: false, error: "Missing WooCommerce order ID." });
    }
    const statusLower = String(body.status || "").toLowerCase();
    if (topic === "order.cancelled" || topic === "order.deleted" || statusLower === "cancelled") {
      const cancelRes = await cancelExternalOrderSafely({
        userId: integration.userId,
        externalSource: "woocommerce",
        externalOrderId,
        reason: "Cancelled in WooCommerce"
      });
      if (cancelRes.ok === false) {
        return res.status(409).json(cancelRes);
      }
      return res.json(cancelRes);
    }
    const isPaid = Boolean(body.date_paid) || statusLower === "completed" || statusLower === "processing";
    const isCod = String(body.payment_method || "").toLowerCase() === "cod";
    const imp = await importExternalOrderIntoOmnichannel({
      userId: integration.userId,
      integrationId: integration.id,
      input: {
        externalSource: "woocommerce",
        externalOrderId,
        externalOrderNumber: body.number ? `#${body.number}` : `#${externalOrderId}`,
        idempotencyKey: `woocommerce:${externalOrderId}`,
        customerName: [body.billing?.first_name, body.billing?.last_name].filter(Boolean).join(" ") || "WooCommerce Customer",
        customerPhone: body.billing?.phone || "N/A",
        deliveryAddress: [body.billing?.address_1, body.billing?.city].filter(Boolean).join(", ") || "WooCommerce Delivery",
        paymentMethod: isCod ? "cod" : "online",
        paymentStatus: isPaid ? "paid" : isCod ? "cod_pending" : "unpaid",
        paidAmount: isPaid ? Number(body.total || 0) : 0,
        items: (body.line_items || []).map((li) => ({
          externalProductId: li.product_id ? String(li.product_id) : void 0,
          externalVariantId: li.variation_id ? String(li.variation_id) : void 0,
          sku: li.sku,
          quantity: Number(li.quantity || 0)
        }))
      }
    });
    if (imp.ok === false) {
      return res.status(400).json(imp);
    }
    return res.status(imp.deduplicated ? 200 : 201).json(imp);
  });
  app.post("/api/integrations/custom/webhooks/orders", async (req, res) => {
    if (deps.checkWebhookRateLimit && !await deps.checkWebhookRateLimit(req, res, "webhook_integration")) {
      return;
    }
    const rawBody = req.rawBody ?? JSON.stringify(req.body ?? {});
    const apiKeyHeader = String(req.header("x-smartbitz-key") || "").trim();
    const signatureHeader = req.header("x-smartbitz-signature") || "";
    const timestampHeader = req.header("x-smartbitz-timestamp") || "";
    if (!apiKeyHeader) {
      return res.status(401).json({ ok: false, error: "Missing X-SmartBitz-Key header." });
    }
    const keyHash = sha256Hex(apiKeyHeader);
    let integration = null;
    if (integrationsMemoryStore) {
      integration = integrationsMemoryStore.findCustomIntegrationByApiKeyHash(keyHash) ?? null;
    } else if (adminSupabase2) {
      const q = await adminSupabase2.from("external_integrations").select("*").eq("provider", "custom_website").eq("status", "connected").eq("webhook_secret_hash", keyHash).maybeSingle();
      if (!q.error && q.data) {
        integration = mapSupabaseIntegrationRow(q.data);
      }
    }
    if (!integration || !integration.encryptedCredentials) {
      return res.status(401).json({ ok: false, error: "Invalid or disconnected store API key." });
    }
    const env = getEnvConfig();
    let webhookSecret = "";
    try {
      const parsed = JSON.parse(decryptIntegrationSecret(integration.encryptedCredentials, env));
      webhookSecret = parsed.webhookSecret || "";
    } catch {
      return res.status(500).json({ ok: false, error: "Could not decrypt webhook secret." });
    }
    const sigCheck = verifyCustomWebhookSignature(
      rawBody,
      signatureHeader,
      webhookSecret,
      timestampHeader
    );
    if (!sigCheck.valid) {
      return res.status(401).json({ ok: false, error: sigCheck.reason || "Invalid signature." });
    }
    const body = req.body || {};
    if (isNonOrderCartOrDraftEvent(body.event, body.status)) {
      return res.status(202).json({
        ok: true,
        ignored: true,
        reason: "Only completed checkouts/placed orders are imported; cart/draft events are ignored."
      });
    }
    const externalOrderId = String(body.externalOrderId || "").trim();
    if (!externalOrderId) {
      return res.status(400).json({ ok: false, error: "externalOrderId is required." });
    }
    const rawStr = typeof rawBody === "string" ? rawBody : rawBody.toString("utf8");
    const eventKey = String(body.eventId || "").trim() || `${String(body.event || "order.placed")}:${externalOrderId}:${sha256Hex(rawStr).slice(0, 12)}`;
    const claimed = await claimWebhookEventDedup(
      "custom_website",
      eventKey,
      integration.userId,
      rawStr
    );
    if (!claimed) {
      return res.json({ ok: true, deduplicated: true });
    }
    const evLower = String(body.event || "").trim().toLowerCase();
    const stLower = String(body.status || "").trim().toLowerCase();
    if (evLower === "order.cancelled" || stLower === "cancelled") {
      const cancelRes = await cancelExternalOrderSafely({
        userId: integration.userId,
        externalSource: "custom_website",
        externalOrderId,
        reason: body.reason || "Cancelled on custom website"
      });
      if (cancelRes.ok === false) {
        return res.status(409).json(cancelRes);
      }
      return res.json(cancelRes);
    }
    const payMethod = body.payment?.method || "cod";
    const payStatus = body.payment?.status || (payMethod === "cod" ? "cod_pending" : "paid");
    const imp = await importExternalOrderIntoOmnichannel({
      userId: integration.userId,
      integrationId: integration.id,
      input: {
        externalSource: "custom_website",
        externalOrderId,
        externalOrderNumber: body.orderNumber,
        idempotencyKey: body.idempotencyKey || `custom:${externalOrderId}`,
        customerName: body.customer?.name || "Website Customer",
        customerPhone: body.customer?.phone || "N/A",
        deliveryAddress: body.customer?.deliveryAddress || "Online Delivery",
        notes: body.notes,
        paymentMethod: payMethod,
        paymentStatus: payStatus,
        paidAmount: Number(body.payment?.paidAmount ?? 0),
        items: (body.items || []).map((li) => ({
          productId: li.productId,
          sku: li.sku,
          quantity: Number(li.quantity || 0)
        }))
      }
    });
    if (imp.ok === false) {
      return res.status(400).json(imp);
    }
    await recordAuditLog({
      userId: integration.userId,
      provider: "custom_website",
      action: imp.deduplicated ? "custom_order_deduplicated" : "custom_order_imported",
      actorId: "custom_website_webhook",
      actorName: "Custom Website",
      actorRole: "webhook",
      details: `Processed custom website order ${externalOrderId} (${imp.order.orderNumber})`
    });
    return res.status(imp.deduplicated ? 200 : 201).json(imp);
  });
}

// serverSecurityAuth.ts
var import_node_crypto3 = __toESM(require("node:crypto"), 1);
var import_supabase_js2 = require("@supabase/supabase-js");
var SecurityAuthMemoryStore = class {
  constructor() {
    this.settings = /* @__PURE__ */ new Map();
    this.auditEvents = [];
  }
};
function clampInt(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}
function redactSensitiveTokens(text) {
  return text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]").replace(/\bre_[A-Za-z0-9_]{6,}\b/g, "re_[REDACTED]");
}
function resolveSecurityAuthConfig(override) {
  return {
    appPinMaxAttempts: clampInt(
      override?.appPinMaxAttempts ?? process.env.APP_PIN_MAX_ATTEMPTS,
      5,
      2,
      10
    ),
    appPinLockoutSeconds: clampInt(
      override?.appPinLockoutSeconds ?? process.env.APP_PIN_LOCKOUT_SECONDS,
      300,
      10,
      3600
    )
  };
}
function isMissingSecurityTable(err) {
  if (!err) return false;
  return err.code === "PGRST205" || err.code === "42P01" || /Could not find the table|relation .* does not exist/i.test(err.message || "");
}
function defaultSecurityRecord(userId, nowIso) {
  return {
    user_id: userId,
    email_2fa_enabled: false,
    email_2fa_enabled_at: null,
    app_pin_enabled: false,
    app_pin_hash: null,
    app_pin_version: 1,
    app_pin_updated_at: null,
    failed_pin_attempts: 0,
    pin_locked_until: null,
    last_security_verified_at: null,
    created_at: nowIso,
    updated_at: nowIso
  };
}
function toSafeSummary(row) {
  return {
    appPinEnabled: Boolean(row.app_pin_enabled),
    appPinVersion: Number(row.app_pin_version) || 1,
    appPinUpdatedAt: row.app_pin_updated_at,
    failedPinAttempts: Number(row.failed_pin_attempts) || 0,
    pinLockedUntil: row.pin_locked_until,
    lastSecurityVerifiedAt: row.last_security_verified_at
  };
}
function registerSecurityAuthRoutes(app, deps) {
  const getConfig = () => resolveSecurityAuthConfig(deps.env);
  const mem = deps.memoryStore ?? new SecurityAuthMemoryStore();
  const getNowMs = () => deps.nowMs ? deps.nowMs() : Date.now();
  const getSecurityRecord = async (userId) => {
    const nowIso = new Date(getNowMs()).toISOString();
    if (deps.adminSupabase && !deps.memoryStore) {
      const { data, error } = await deps.adminSupabase.from("user_security_settings").select("*").eq("user_id", userId).maybeSingle();
      if (!error && data) {
        return data;
      }
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    const existing = mem.settings.get(userId);
    if (existing) return existing;
    const fresh = defaultSecurityRecord(userId, nowIso);
    mem.settings.set(userId, fresh);
    return fresh;
  };
  const saveSecurityRecord = async (record) => {
    const updated = {
      ...record,
      updated_at: new Date(getNowMs()).toISOString()
    };
    mem.settings.set(updated.user_id, updated);
    if (deps.adminSupabase && !deps.memoryStore) {
      const { data, error } = await deps.adminSupabase.from("user_security_settings").upsert(updated, { onConflict: "user_id" }).select("*").single();
      if (!error && data) {
        const persisted = data;
        mem.settings.set(updated.user_id, persisted);
        return persisted;
      }
      if (error && !isMissingSecurityTable(error)) {
        throw new Error(error.message);
      }
    }
    return updated;
  };
  const recordAudit = async (userId, eventType, metadata = {}) => {
    const entry = {
      id: import_node_crypto3.default.randomUUID(),
      user_id: userId,
      event_type: eventType,
      metadata,
      created_at: new Date(getNowMs()).toISOString()
    };
    mem.auditEvents.unshift(entry);
    if (mem.auditEvents.length > 300) mem.auditEvents.length = 300;
    if (deps.adminSupabase && !deps.memoryStore) {
      try {
        await deps.adminSupabase.from("security_audit_events").insert(entry);
      } catch {
      }
    }
  };
  const verifyPassword = async (email, password) => {
    if (deps.passwordVerifierOverride) {
      return deps.passwordVerifierOverride(email, password);
    }
    if (!deps.supabaseUrl || !deps.supabaseAnonKey) {
      return {
        ok: false,
        status: 503,
        error: "Supabase authentication is not configured on the server."
      };
    }
    try {
      const ephemeral = (0, import_supabase_js2.createClient)(deps.supabaseUrl, deps.supabaseAnonKey, {
        auth: { persistSession: false, autoRefreshToken: false }
      });
      const { data, error } = await ephemeral.auth.signInWithPassword({
        email: email.trim().toLowerCase(),
        password
      });
      if (error || !data?.user || !data?.session) {
        return {
          ok: false,
          status: 401,
          error: error?.message || "Invalid email or password."
        };
      }
      const u = data.user;
      return {
        ok: true,
        user: {
          id: u.id,
          email: (u.email || email).trim().toLowerCase(),
          shopName: u.user_metadata?.shop_name || "Khaas Retail",
          emailConfirmed: Boolean(
            u.email_confirmed_at || u.confirmed_at
          )
        },
        session: {
          access_token: data.session.access_token,
          refresh_token: data.session.refresh_token,
          expires_at: data.session.expires_at,
          token_type: data.session.token_type
        }
      };
    } catch {
      return {
        ok: false,
        status: 503,
        error: "Authentication service is temporarily unreachable."
      };
    }
  };
  app.get("/api/security/settings", async (req, res) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: "Authentication required." });
      }
      const row = await getSecurityRecord(user.id);
      return res.json({
        ok: true,
        settings: toSafeSummary(row)
      });
    } catch (err) {
      const message = redactSensitiveTokens(
        err instanceof Error ? err.message : "Unable to load account security settings."
      );
      console.error("[SmartBitz Security Route]", { route: "/api/security/settings", message });
      return res.status(500).json({
        ok: false,
        error: message
      });
    }
  });
  const checkAndTrackPinVerification = async (row, candidatePin) => {
    const config = getConfig();
    const nowMs = getNowMs();
    if (row.pin_locked_until) {
      const lockMs = new Date(row.pin_locked_until).getTime();
      if (nowMs < lockMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((lockMs - nowMs) / 1e3));
        return {
          ok: false,
          status: 429,
          code: "APP_PIN_LOCKED",
          lockedUntil: row.pin_locked_until,
          retryAfterSeconds,
          attemptsRemaining: 0,
          error: `Too many incorrect PIN attempts. Try again in ${retryAfterSeconds}s or sign out and sign back in.`
        };
      }
    }
    const valid = await verifyAppPinHashAsync(candidatePin, row.app_pin_hash);
    if (!valid) {
      const nextAttempts = (row.failed_pin_attempts || 0) + 1;
      const shouldLock = nextAttempts >= config.appPinMaxAttempts;
      const lockedUntil = shouldLock ? new Date(nowMs + config.appPinLockoutSeconds * 1e3).toISOString() : null;
      await saveSecurityRecord({
        ...row,
        failed_pin_attempts: nextAttempts,
        pin_locked_until: lockedUntil
      });
      if (shouldLock) {
        await recordAudit(row.user_id, "app_pin_locked", { attempts: nextAttempts });
      }
      const remaining = Math.max(0, config.appPinMaxAttempts - nextAttempts);
      return {
        ok: false,
        status: shouldLock ? 429 : 401,
        code: shouldLock ? "APP_PIN_LOCKED" : "INVALID_APP_PIN",
        attemptsRemaining: remaining,
        lockedUntil: lockedUntil ?? void 0,
        retryAfterSeconds: shouldLock ? config.appPinLockoutSeconds : void 0,
        error: shouldLock ? `Too many incorrect App PIN attempts. Locked for ${config.appPinLockoutSeconds}s. Sign out and sign back in if needed.` : `Incorrect App PIN. ${remaining} attempt(s) remaining.`
      };
    }
    const updated = await saveSecurityRecord({
      ...row,
      failed_pin_attempts: 0,
      pin_locked_until: null,
      last_security_verified_at: new Date(nowMs).toISOString()
    });
    return { ok: true, record: updated };
  };
  app.post("/api/security/app-pin/set", async (req, res) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: "Authentication required." });
      }
      const newPin = typeof req.body?.newPin === "string" ? req.body.newPin.trim() : "";
      const currentPin = typeof req.body?.currentPin === "string" ? req.body.currentPin.trim() : "";
      const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
      if (!isValidAppPinFormat(newPin)) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_APP_PIN_FORMAT",
          error: "App PIN must be 4 to 6 numeric digits."
        });
      }
      const current = await getSecurityRecord(user.id);
      const wasEnabled = Boolean(current.app_pin_enabled && current.app_pin_hash);
      if (wasEnabled) {
        if (currentPin) {
          const pinCheck = await checkAndTrackPinVerification(current, currentPin);
          if (pinCheck.ok === false) {
            return res.status(pinCheck.status).json({
              ok: false,
              code: pinCheck.code,
              attemptsRemaining: pinCheck.attemptsRemaining,
              lockedUntil: pinCheck.lockedUntil,
              retryAfterSeconds: pinCheck.retryAfterSeconds,
              error: pinCheck.error
            });
          }
        } else if (currentPassword && user.email) {
          const authCheck = await verifyPassword(user.email, currentPassword);
          if (!authCheck.ok || authCheck.user?.id !== user.id) {
            return res.status(401).json({
              ok: false,
              code: "INVALID_PASSWORD",
              error: "Current password is incorrect."
            });
          }
        } else {
          return res.status(400).json({
            ok: false,
            code: "CURRENT_PIN_REQUIRED",
            error: "Current App PIN or account password is required to change your PIN."
          });
        }
      }
      const pinHash = await hashAppPinAsync(newPin);
      const nowIso = new Date(getNowMs()).toISOString();
      const latest = await getSecurityRecord(user.id);
      const updated = await saveSecurityRecord({
        ...latest,
        app_pin_enabled: true,
        app_pin_hash: pinHash,
        app_pin_version: (Number(latest.app_pin_version) || 1) + (wasEnabled ? 1 : 0),
        app_pin_updated_at: nowIso,
        failed_pin_attempts: 0,
        pin_locked_until: null,
        last_security_verified_at: nowIso
      });
      await recordAudit(user.id, wasEnabled ? "app_pin_changed" : "app_pin_enabled", {
        appPinVersion: updated.app_pin_version
      });
      return res.json({
        ok: true,
        settings: toSafeSummary(updated)
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Unable to save App PIN."
      });
    }
  });
  app.post("/api/security/app-pin/disable", async (req, res) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: "Authentication required." });
      }
      const currentPin = typeof req.body?.currentPin === "string" ? req.body.currentPin.trim() : "";
      const currentPassword = typeof req.body?.currentPassword === "string" ? req.body.currentPassword : "";
      const current = await getSecurityRecord(user.id);
      if (current.app_pin_enabled && current.app_pin_hash) {
        if (currentPin) {
          const pinCheck = await checkAndTrackPinVerification(current, currentPin);
          if (pinCheck.ok === false) {
            return res.status(pinCheck.status).json({
              ok: false,
              code: pinCheck.code,
              attemptsRemaining: pinCheck.attemptsRemaining,
              lockedUntil: pinCheck.lockedUntil,
              retryAfterSeconds: pinCheck.retryAfterSeconds,
              error: pinCheck.error
            });
          }
        } else if (currentPassword && user.email) {
          const authCheck = await verifyPassword(user.email, currentPassword);
          if (!authCheck.ok || authCheck.user?.id !== user.id) {
            return res.status(401).json({
              ok: false,
              code: "INVALID_PASSWORD",
              error: "Current password is incorrect."
            });
          }
        } else {
          return res.status(400).json({
            ok: false,
            code: "CURRENT_PIN_REQUIRED",
            error: "Enter your current App PIN or account password to disable App PIN lock."
          });
        }
      }
      const nowIso = new Date(getNowMs()).toISOString();
      const updated = await saveSecurityRecord({
        ...current,
        app_pin_enabled: false,
        app_pin_hash: null,
        app_pin_version: (Number(current.app_pin_version) || 1) + 1,
        app_pin_updated_at: nowIso,
        failed_pin_attempts: 0,
        pin_locked_until: null,
        last_security_verified_at: nowIso
      });
      await recordAudit(user.id, "app_pin_disabled", {
        appPinVersion: updated.app_pin_version
      });
      return res.json({
        ok: true,
        settings: toSafeSummary(updated)
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Unable to disable App PIN."
      });
    }
  });
  app.post("/api/security/app-pin/verify", async (req, res) => {
    try {
      const user = await deps.authenticateReq(req);
      if (!user) {
        return res.status(401).json({ ok: false, error: "Authentication required." });
      }
      const pin = typeof req.body?.pin === "string" ? req.body.pin.trim() : "";
      if (!isValidAppPinFormat(pin)) {
        return res.status(400).json({
          ok: false,
          code: "INVALID_APP_PIN_FORMAT",
          error: "App PIN must be 4 to 6 numeric digits."
        });
      }
      const current = await getSecurityRecord(user.id);
      if (!current.app_pin_enabled || !current.app_pin_hash) {
        return res.json({
          ok: true,
          settings: toSafeSummary(current)
        });
      }
      const pinCheck = await checkAndTrackPinVerification(current, pin);
      if (pinCheck.ok === false) {
        return res.status(pinCheck.status).json({
          ok: false,
          code: pinCheck.code,
          attemptsRemaining: pinCheck.attemptsRemaining,
          lockedUntil: pinCheck.lockedUntil,
          retryAfterSeconds: pinCheck.retryAfterSeconds,
          error: pinCheck.error
        });
      }
      return res.json({
        ok: true,
        settings: toSafeSummary(pinCheck.record)
      });
    } catch (err) {
      return res.status(500).json({
        ok: false,
        error: err instanceof Error ? err.message : "Unable to verify App PIN."
      });
    }
  });
}

// serverSecurityCore.ts
var import_node_crypto4 = __toESM(require("node:crypto"), 1);
function sha256Hex2(value) {
  return import_node_crypto4.default.createHash("sha256").update(value, "utf8").digest("hex");
}
function isProductionRuntime(env = process.env) {
  return env.NODE_ENV === "production" || Boolean(env.VERCEL);
}
var MissingSecuritySecretError = class extends Error {
  constructor(message = "Required server security secret is missing or invalid.") {
    super(message);
    this.code = "SECURITY_CONFIG_MISSING";
    this.status = 503;
    this.name = "MissingSecuritySecretError";
  }
};
function isValidIpLiteral(candidate) {
  return Boolean(candidate && candidate.length <= 64 && /^[a-fA-F0-9.:]+$/.test(candidate));
}
function getClientIp(req) {
  const vercelForwarded = req.header("x-vercel-forwarded-for");
  if (vercelForwarded) {
    const first = vercelForwarded.split(",")[0]?.trim() || "";
    if (isValidIpLiteral(first)) {
      return first;
    }
  }
  const expressIp = (req.ip || "").replace(/^::ffff:/, "").trim();
  if (isValidIpLiteral(expressIp) && expressIp !== "127.0.0.1" && expressIp !== "::1") {
    return expressIp;
  }
  const realIp = (req.header("x-real-ip") || "").trim();
  if (isValidIpLiteral(realIp)) {
    return realIp;
  }
  const forwarded = req.header("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((part) => part.trim()).filter((part) => isValidIpLiteral(part));
    if (parts.length > 0) {
      return parts[parts.length - 1];
    }
  }
  const remote = (req.socket?.remoteAddress || req.ip || "unknown").replace(/^::ffff:/, "");
  return remote.slice(0, 64);
}
function hashIdentifier(raw) {
  return sha256Hex2(raw.trim().toLowerCase()).slice(0, 32);
}
function clampInt2(raw, fallback, min, max) {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(num)));
}
function isMissingSecurityObjectError(err) {
  if (!err) return false;
  return err.code === "PGRST202" || err.code === "PGRST205" || err.code === "42883" || err.code === "42P01" || err.code === "42703" || /Could not find the (function|table|column)|relation .* does not exist|function .* does not exist|column .* does not exist/i.test(
    err.message || ""
  );
}
var FORBIDDEN_KEY_PATTERN = /pass(word|phrase)?|pin(_?(code|hash|salt|secret))?|token|jwt|secret|api_?key|authorization|cookie|credential|encryption_?key|service_?role|bearer|sbz_/i;
function sanitizeSecretStrings(input) {
  return input.replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]").replace(/\bsbz_[A-Za-z0-9._\-]+/gi, "sbz_[REDACTED]").replace(/\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+/g, "[REDACTED_JWT]").replace(/\b(sk|pk|whsec|re|shpat|shpca|ck|cs)_[A-Za-z0-9_\-]{6,}/gi, "$1_[REDACTED]").replace(/\bpbkdf2_sha256\$[^\s"']+/gi, "[REDACTED_HASH]").slice(0, 500);
}
function sanitizeSecurityMetadata(raw, depth = 0) {
  if (!raw || typeof raw !== "object" || depth > 3) return {};
  const clean = {};
  for (const [key, value] of Object.entries(raw)) {
    if (FORBIDDEN_KEY_PATTERN.test(key)) {
      continue;
    }
    if (value === null || value === void 0) {
      clean[key] = null;
    } else if (typeof value === "boolean" || typeof value === "number") {
      clean[key] = Number.isNaN(value) ? null : value;
    } else if (typeof value === "string") {
      clean[key] = sanitizeSecretStrings(value);
    } else if (Array.isArray(value)) {
      clean[key] = value.slice(0, 20).map(
        (item) => typeof item === "string" ? sanitizeSecretStrings(item) : typeof item === "number" || typeof item === "boolean" ? item : "[item]"
      );
    } else if (typeof value === "object") {
      clean[key] = sanitizeSecurityMetadata(value, depth + 1);
    }
  }
  return clean;
}
var SecurityEventMonitor = class {
  constructor(deps) {
    this.events = [];
    this.adminSupabase = deps?.adminSupabase ?? null;
    this.nowMs = deps?.nowMs ?? (() => Date.now());
    this.maxEvents = deps?.maxInMemoryEvents ?? 500;
    this.disableConsoleLog = Boolean(deps?.disableConsoleLog);
  }
  async log(input) {
    const severity = input.severity ?? (input.eventType === "session_violation" || input.eventType === "unauthorized_admin_access" || input.eventType === "csrf_violation" ? "critical" : input.eventType === "login_succeeded" ? "info" : "warning");
    const record = {
      id: import_node_crypto4.default.randomUUID(),
      event_type: input.eventType,
      severity,
      user_id: input.userId ?? null,
      ip_hash: input.ip ? hashIdentifier(input.ip) : null,
      route: sanitizeSecretStrings(String(input.route || "unknown")).slice(0, 160),
      metadata: sanitizeSecurityMetadata(input.metadata),
      created_at: new Date(this.nowMs()).toISOString()
    };
    this.events.unshift(record);
    if (this.events.length > this.maxEvents) {
      this.events.length = this.maxEvents;
    }
    if (!this.disableConsoleLog && severity !== "info" && process.env.NODE_ENV !== "test") {
      console.warn("[SmartBitz SecurityEvent]", {
        eventType: record.event_type,
        severity: record.severity,
        route: record.route,
        userId: record.user_id ? record.user_id.slice(0, 8) + "\u2026" : null,
        ipHash: record.ip_hash ? record.ip_hash.slice(0, 12) : null,
        metadata: record.metadata
      });
    }
    if (this.adminSupabase) {
      try {
        await this.adminSupabase.from("security_events").insert(record);
      } catch {
      }
    }
    return record;
  }
  getRecent(filter) {
    const limit = Math.min(200, Math.max(1, filter?.limit ?? 50));
    return this.events.filter((e) => {
      if (filter?.userId && e.user_id !== filter.userId) return false;
      if (filter?.eventType && e.event_type !== filter.eventType) return false;
      return true;
    }).slice(0, limit);
  }
};
var RATE_LIMIT_RULES = {
  AUTH_LOGIN_IP: { scope: "auth_login_ip", maxRequests: 10, windowSeconds: 60 },
  AUTH_LOGIN_EMAIL: { scope: "auth_login_email", maxRequests: 8, windowSeconds: 60 },
  AUTH_RECOVERY_IP: { scope: "auth_recovery_ip", maxRequests: 5, windowSeconds: 300 },
  AUTH_RECOVERY_EMAIL: { scope: "auth_recovery_email", maxRequests: 3, windowSeconds: 300 },
  STAFF_PIN: { scope: "staff_pin", maxRequests: 8, windowSeconds: 60 },
  APP_PIN: { scope: "app_pin", maxRequests: 10, windowSeconds: 60 },
  AI_ASSIST: { scope: "ai_assist", maxRequests: 12, windowSeconds: 60 },
  SUBSCRIPTIONS: { scope: "subscriptions", maxRequests: 15, windowSeconds: 60 },
  WHATSAPP_SEND: { scope: "whatsapp_send", maxRequests: 25, windowSeconds: 60 },
  WEBHOOK_WHATSAPP: { scope: "webhook_whatsapp", maxRequests: 60, windowSeconds: 60 },
  WEBHOOK_INTEGRATION: { scope: "webhook_integration", maxRequests: 60, windowSeconds: 60 },
  ADMIN_API: { scope: "admin_api", maxRequests: 30, windowSeconds: 60 },
  SECURITY_API: { scope: "security_api", maxRequests: 20, windowSeconds: 60 }
};
var SharedRateLimiter = class {
  constructor(deps) {
    this.buckets = /* @__PURE__ */ new Map();
    this.rpcUnavailableUntilMs = 0;
    this.adminSupabase = deps?.adminSupabase ?? null;
    this.nowMs = deps?.nowMs ?? (() => Date.now());
    this.maxBuckets = deps?.maxBuckets ?? 2e4;
  }
  pruneExpired(now) {
    if (this.buckets.size < this.maxBuckets) return;
    for (const [k, v] of this.buckets.entries()) {
      if (now >= v.resetAtMs) {
        this.buckets.delete(k);
      }
    }
    if (this.buckets.size >= this.maxBuckets) {
      const dropCount = Math.ceil(this.maxBuckets * 0.2);
      let i = 0;
      for (const k of this.buckets.keys()) {
        this.buckets.delete(k);
        if (++i >= dropCount) break;
      }
    }
  }
  consumeMemory(key, maxRequests, windowSeconds) {
    const now = this.nowMs();
    const windowMs = windowSeconds * 1e3;
    const existing = this.buckets.get(key);
    if (!existing || now >= existing.resetAtMs) {
      this.pruneExpired(now);
      const resetAtMs = now + windowMs;
      this.buckets.set(key, { count: 1, resetAtMs });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        resetAtMs,
        retryAfterSeconds: 0,
        source: "memory"
      };
    }
    if (existing.count >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((existing.resetAtMs - now) / 1e3));
      return {
        allowed: false,
        remaining: 0,
        resetAtMs: existing.resetAtMs,
        retryAfterSeconds,
        source: "memory"
      };
    }
    existing.count += 1;
    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - existing.count),
      resetAtMs: existing.resetAtMs,
      retryAfterSeconds: 0,
      source: "memory"
    };
  }
  async consume(rule, identifier) {
    const safeKey = `${rule.scope}:${hashIdentifier(identifier)}`;
    const now = this.nowMs();
    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc("consume_rate_limit", {
          p_key: safeKey,
          p_max_requests: rule.maxRequests,
          p_window_seconds: rule.windowSeconds
        });
        if (!error && data && typeof data === "object") {
          const row = data;
          const resetAtMs = row.reset_at ? new Date(row.reset_at).getTime() : now + rule.windowSeconds * 1e3;
          return {
            allowed: Boolean(row.allowed),
            remaining: Math.max(0, Number(row.remaining ?? 0)),
            resetAtMs: Number.isFinite(resetAtMs) ? resetAtMs : now + rule.windowSeconds * 1e3,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0)),
            source: "supabase"
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          this.rpcUnavailableUntilMs = now + 5 * 6e4;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 6e4;
      }
    }
    return this.consumeMemory(safeKey, rule.maxRequests, rule.windowSeconds);
  }
};
function setRateLimitHeaders(res, result, limit) {
  res.setHeader("X-RateLimit-Limit", String(limit));
  res.setHeader("X-RateLimit-Remaining", String(result.remaining));
  res.setHeader("X-RateLimit-Reset", String(Math.ceil(result.resetAtMs / 1e3)));
  if (!result.allowed) {
    res.setHeader("Retry-After", String(Math.max(1, result.retryAfterSeconds)));
  }
}
function resolveLoginLockoutConfig(env = process.env) {
  return {
    maxAttempts: clampInt2(env.LOGIN_MAX_ATTEMPTS, 5, 3, 15),
    lockoutSeconds: clampInt2(env.LOGIN_LOCKOUT_SECONDS, 900, 60, 3600),
    windowSeconds: 900
  };
}
function resolveStaffPinLockoutConfig(env = process.env) {
  return {
    maxAttempts: clampInt2(env.STAFF_PIN_MAX_ATTEMPTS, 5, 3, 15),
    lockoutSeconds: clampInt2(env.STAFF_PIN_LOCKOUT_SECONDS, 300, 60, 3600),
    windowSeconds: 600
  };
}
var AttemptLockoutTracker = class {
  constructor(deps) {
    this.entries = /* @__PURE__ */ new Map();
    this.rpcUnavailableUntilMs = 0;
    this.scope = deps.scope;
    this.adminSupabase = deps.adminSupabase ?? null;
    this.nowMs = deps.nowMs ?? (() => Date.now());
  }
  toKey(identifier) {
    return `${this.scope}:${hashIdentifier(identifier)}`;
  }
  async getStatus(identifier, config) {
    const key = this.toKey(identifier);
    const now = this.nowMs();
    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc("get_login_lockout_status", {
          p_key: key,
          p_max_attempts: config.maxAttempts
        });
        if (!error && data && typeof data === "object") {
          const row = data;
          const attempts = Number(row.attempts ?? 0);
          return {
            locked: Boolean(row.locked),
            attempts,
            remainingAttempts: Math.max(0, config.maxAttempts - attempts),
            lockedUntilMs: row.locked_until ? new Date(row.locked_until).getTime() : null,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0))
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          this.rpcUnavailableUntilMs = now + 5 * 6e4;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 6e4;
      }
    }
    const existing = this.entries.get(key);
    if (!existing) {
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0
      };
    }
    if (existing.lockedUntilMs && now < existing.lockedUntilMs) {
      return {
        locked: true,
        attempts: existing.attempts,
        remainingAttempts: 0,
        lockedUntilMs: existing.lockedUntilMs,
        retryAfterSeconds: Math.max(1, Math.ceil((existing.lockedUntilMs - now) / 1e3))
      };
    }
    if (existing.lockedUntilMs && now >= existing.lockedUntilMs) {
      this.entries.delete(key);
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0
      };
    }
    if (now - existing.windowStartMs > config.windowSeconds * 1e3) {
      this.entries.delete(key);
      return {
        locked: false,
        attempts: 0,
        remainingAttempts: config.maxAttempts,
        lockedUntilMs: null,
        retryAfterSeconds: 0
      };
    }
    return {
      locked: false,
      attempts: existing.attempts,
      remainingAttempts: Math.max(0, config.maxAttempts - existing.attempts),
      lockedUntilMs: null,
      retryAfterSeconds: 0
    };
  }
  async recordFailure(identifier, config) {
    const key = this.toKey(identifier);
    const now = this.nowMs();
    if (this.adminSupabase && now >= this.rpcUnavailableUntilMs) {
      try {
        const { data, error } = await this.adminSupabase.rpc("record_failed_login_attempt", {
          p_key: key,
          p_max_attempts: config.maxAttempts,
          p_window_seconds: config.windowSeconds,
          p_lockout_seconds: config.lockoutSeconds
        });
        if (!error && data && typeof data === "object") {
          const row = data;
          const attempts = Number(row.attempts ?? 1);
          return {
            locked: Boolean(row.locked),
            attempts,
            remainingAttempts: Math.max(0, config.maxAttempts - attempts),
            lockedUntilMs: row.locked_until ? new Date(row.locked_until).getTime() : null,
            retryAfterSeconds: Math.max(0, Number(row.retry_after_seconds ?? 0))
          };
        }
        if (error && isMissingSecurityObjectError(error)) {
          this.rpcUnavailableUntilMs = now + 5 * 6e4;
        }
      } catch {
        this.rpcUnavailableUntilMs = now + 6e4;
      }
    }
    const existing = this.entries.get(key);
    if (!existing || now - existing.windowStartMs > config.windowSeconds * 1e3 || existing.lockedUntilMs && now >= existing.lockedUntilMs) {
      const lockedUntilMs = 1 >= config.maxAttempts ? now + config.lockoutSeconds * 1e3 : null;
      this.entries.set(key, { attempts: 1, windowStartMs: now, lockedUntilMs });
      return {
        locked: Boolean(lockedUntilMs),
        attempts: 1,
        remainingAttempts: Math.max(0, config.maxAttempts - 1),
        lockedUntilMs,
        retryAfterSeconds: lockedUntilMs ? config.lockoutSeconds : 0
      };
    }
    existing.attempts += 1;
    if (existing.attempts >= config.maxAttempts) {
      existing.lockedUntilMs = now + config.lockoutSeconds * 1e3;
      return {
        locked: true,
        attempts: existing.attempts,
        remainingAttempts: 0,
        lockedUntilMs: existing.lockedUntilMs,
        retryAfterSeconds: config.lockoutSeconds
      };
    }
    return {
      locked: false,
      attempts: existing.attempts,
      remainingAttempts: Math.max(0, config.maxAttempts - existing.attempts),
      lockedUntilMs: null,
      retryAfterSeconds: 0
    };
  }
  async clear(identifier) {
    const key = this.toKey(identifier);
    this.entries.delete(key);
    if (this.adminSupabase && this.nowMs() >= this.rpcUnavailableUntilMs) {
      try {
        await this.adminSupabase.rpc("clear_login_attempts", { p_key: key });
      } catch {
      }
    }
  }
};
var EPHEMERAL_STAFF_SIGNING_SECRET = import_node_crypto4.default.randomBytes(32).toString("hex");
var warnedMissingStaffSecret = false;
function resolveStaffSessionSecret(override) {
  const rawEnv = (override ?? process.env.STAFF_SESSION_SECRET ?? "").trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const reusesServiceRoleKey = Boolean(serviceRoleKey && rawEnv && rawEnv === serviceRoleKey);
  const isStrongConfigured = rawEnv.length >= 16 && !rawEnv.includes("YOUR_") && !rawEnv.includes("CHANGE_ME") && !reusesServiceRoleKey;
  if (isStrongConfigured) {
    return {
      key: import_node_crypto4.default.createHmac("sha256", rawEnv).update("smartbitz:staff-session:v2").digest(),
      source: "env_secret"
    };
  }
  if (isProductionRuntime()) {
    throw new MissingSecuritySecretError(
      reusesServiceRoleKey ? "STAFF_SESSION_SECRET must not reuse SUPABASE_SERVICE_ROLE_KEY." : "STAFF_SESSION_SECRET must be configured (minimum 16 characters) in production."
    );
  }
  if (!warnedMissingStaffSecret && process.env.NODE_ENV !== "test") {
    warnedMissingStaffSecret = true;
    console.warn(
      "[SmartBitz Security] STAFF_SESSION_SECRET is not configured for local development. Using an ephemeral in-memory signing key."
    );
  }
  return {
    key: import_node_crypto4.default.createHmac("sha256", EPHEMERAL_STAFF_SIGNING_SECRET).update("smartbitz:staff-session:v2").digest(),
    source: "ephemeral_memory"
  };
}
function resolveStaffSessionTtlMs(env = process.env) {
  const hours = clampInt2(env.STAFF_SESSION_TTL_HOURS, 12, 1, 24);
  return hours * 60 * 60 * 1e3;
}
var SessionRevocationStore = class {
  constructor() {
    this.revokedJtis = /* @__PURE__ */ new Map();
    this.revokedTokenHashes = /* @__PURE__ */ new Map();
    this.userRevokedBeforeMs = /* @__PURE__ */ new Map();
    this.employeeRevokedBeforeMs = /* @__PURE__ */ new Map();
  }
  prune(now) {
    if (this.revokedJtis.size > 5e3) {
      for (const [k, exp] of this.revokedJtis.entries()) {
        if (now > exp) this.revokedJtis.delete(k);
      }
    }
    if (this.revokedTokenHashes.size > 5e3) {
      for (const [k, exp] of this.revokedTokenHashes.entries()) {
        if (now > exp) this.revokedTokenHashes.delete(k);
      }
    }
  }
  revokeToken(token, jti, expiresAtMs, nowMs = Date.now()) {
    this.prune(nowMs);
    const keepUntil = Math.max(expiresAtMs, nowMs + 6e4);
    if (token) {
      this.revokedTokenHashes.set(sha256Hex2(token), keepUntil);
    }
    if (jti) {
      this.revokedJtis.set(jti, keepUntil);
    }
  }
  revokeAllForUser(userId, nowMs = Date.now()) {
    this.userRevokedBeforeMs.set(userId, nowMs);
  }
  revokeAllForEmployee(userId, employeeId, nowMs = Date.now()) {
    this.employeeRevokedBeforeMs.set(`${userId}:${employeeId}`, nowMs);
  }
  isRevoked(params) {
    const now = params.nowMs ?? Date.now();
    if (params.token) {
      const exp = this.revokedTokenHashes.get(sha256Hex2(params.token));
      if (exp && now <= exp) return true;
    }
    if (params.jti) {
      const exp = this.revokedJtis.get(params.jti);
      if (exp && now <= exp) return true;
    }
    if (typeof params.issuedAtMs === "number") {
      const userCutoff = this.userRevokedBeforeMs.get(params.userId);
      if (userCutoff && params.issuedAtMs <= userCutoff) return true;
      if (params.employeeId) {
        const empCutoff = this.employeeRevokedBeforeMs.get(`${params.userId}:${params.employeeId}`);
        if (empCutoff && params.issuedAtMs <= empCutoff) return true;
      }
    }
    return false;
  }
};
var COOKIE_NAME_STAFF_SESSION = "sbz_staff_session";
function buildSecureStaffCookie(token, maxAgeSeconds, isSecure) {
  const parts = [
    `${COOKIE_NAME_STAFF_SESSION}=${encodeURIComponent(token)}`,
    "Path=/api",
    `Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`,
    "HttpOnly",
    isSecure ? "SameSite=None" : "SameSite=Lax"
  ];
  if (isSecure) {
    parts.push("Secure");
    parts.push("Partitioned");
  }
  return parts.join("; ");
}
function clearSecureStaffCookie(isSecure) {
  return buildSecureStaffCookie("", 0, isSecure);
}
function parseOrigin(raw) {
  const clean = (raw || "").trim();
  if (!clean || clean === "MY_APP_URL") return "";
  try {
    return new URL(clean).origin;
  } catch {
    return "";
  }
}
function resolveAllowedOrigins(req) {
  const allowed = /* @__PURE__ */ new Set();
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) allowed.add(appOrigin);
  const viteApiOrigin = parseOrigin(process.env.VITE_API_ORIGIN);
  if (viteApiOrigin) allowed.add(viteApiOrigin);
  const extra = (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => parseOrigin(s)).filter(Boolean);
  for (const origin of extra) allowed.add(origin);
  const forwardedHost = (req.header("x-forwarded-host") || req.header("host") || "").split(",")[0]?.trim();
  if (forwardedHost && /^[a-zA-Z0-9._:\-]+$/.test(forwardedHost)) {
    const proto = (req.header("x-forwarded-proto") || req.protocol || "http").split(",")[0]?.trim() || "http";
    const hostOrigin = parseOrigin(`${proto}://${forwardedHost}`);
    if (hostOrigin) allowed.add(hostOrigin);
  }
  return allowed;
}
function isLoopbackOrigin(origin) {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}
function isHttpsRequest(req) {
  const forwardedProto = (req.header("x-forwarded-proto") || "").split(",")[0]?.trim().toLowerCase();
  if (forwardedProto === "https") return true;
  if (forwardedProto === "http") return false;
  return req.secure;
}
function buildAppContentSecurityPolicy(req) {
  const extraConnectOrigins = [];
  const appOrigin = parseOrigin(process.env.APP_URL);
  if (appOrigin) extraConnectOrigins.push(appOrigin);
  const apiOrigin = parseOrigin(process.env.VITE_API_ORIGIN);
  if (apiOrigin) extraConnectOrigins.push(apiOrigin);
  const supabaseOrigin = parseOrigin(process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL);
  if (supabaseOrigin) {
    extraConnectOrigins.push(supabaseOrigin);
    extraConnectOrigins.push(supabaseOrigin.replace(/^https:/, "wss:"));
  }
  const connectSrc = [
    "'self'",
    "https://*.supabase.co",
    "wss://*.supabase.co",
    "https://graph.facebook.com",
    "https://fonts.googleapis.com",
    "https://fonts.gstatic.com",
    ...Array.from(new Set(extraConnectOrigins))
  ].join(" ");
  const isLocal = !isHttpsRequest(req) && /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(req.header("host") || "");
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob: https:",
    `connect-src ${connectSrc}${isLocal ? " http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*" : ""}`,
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'self' https://*.google.com https://*.usercontent.goog https://*.run.app"
  ].join("; ");
}
var CSRF_EXEMPT_PREFIXES = [
  "/api/webhooks/",
  "/api/integrations/shopify/webhooks",
  "/api/integrations/woocommerce/webhooks",
  "/api/integrations/custom/webhooks",
  "/api/storefront/"
];
var SENSITIVE_NO_STORE_PREFIXES = [
  "/api/auth/",
  "/api/admin/",
  "/api/staff/",
  "/api/security/",
  "/api/subscriptions/",
  "/api/rbac/"
];
function createHttpSecurityMiddleware(monitor) {
  return (req, res, next) => {
    const pathname = req.path || req.originalUrl || "";
    const isApi = pathname.startsWith("/api/");
    const method = req.method.toUpperCase();
    const isSecure = isHttpsRequest(req);
    const requestOrigin = typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader(
      "Permissions-Policy",
      "camera=(self), microphone=(), geolocation=(), payment=(), usb=()"
    );
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    if (isSecure) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains; preload");
    }
    if (isApi) {
      res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
      res.setHeader("X-Frame-Options", "DENY");
      if (SENSITIVE_NO_STORE_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
        res.setHeader("Pragma", "no-cache");
      }
    } else {
      res.setHeader("Content-Security-Policy", buildAppContentSecurityPolicy(req));
    }
    const allowedOrigins = resolveAllowedOrigins(req);
    const originAllowed = !requestOrigin || isLoopbackOrigin(requestOrigin) || allowedOrigins.has(requestOrigin);
    if (requestOrigin && originAllowed) {
      res.setHeader("Access-Control-Allow-Origin", requestOrigin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, x-staff-session, x-requested-with"
      );
      res.setHeader(
        "Access-Control-Expose-Headers",
        "X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After"
      );
      if (method === "OPTIONS") {
        return res.status(204).end();
      }
    } else if (requestOrigin && !originAllowed && isApi) {
      const isExemptWebhook = CSRF_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
      if (!isExemptWebhook && ["POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(method)) {
        void monitor.log({
          eventType: "cors_violation",
          severity: "warning",
          ip: getClientIp(req),
          route: pathname,
          metadata: { method, originHost: requestOrigin.slice(0, 120) }
        });
        return res.status(403).json({ error: "Cross-origin request blocked by security policy." });
      }
    }
    if (isApi && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      const isExempt = CSRF_EXEMPT_PREFIXES.some((prefix) => pathname.startsWith(prefix));
      if (!isExempt) {
        const hasCookies = Boolean(req.header("cookie"));
        const hasCustomHeader = Boolean(
          req.header("authorization") || req.header("x-staff-session") || req.header("x-requested-with")
        );
        if (hasCookies && !requestOrigin && !hasCustomHeader) {
          void monitor.log({
            eventType: "csrf_violation",
            severity: "critical",
            ip: getClientIp(req),
            route: pathname,
            metadata: { method, reason: "missing_origin_and_custom_header" }
          });
          return res.status(403).json({ error: "CSRF validation failed." });
        }
        if (requestOrigin && !originAllowed) {
          void monitor.log({
            eventType: "csrf_violation",
            severity: "critical",
            ip: getClientIp(req),
            route: pathname,
            metadata: { method, reason: "origin_mismatch" }
          });
          return res.status(403).json({ error: "CSRF validation failed." });
        }
      }
    }
    return next();
  };
}
function extractValidPasswordResetRedirect(raw, req) {
  if (typeof raw !== "string" || !raw.trim()) {
    const appOrigin = parseOrigin(process.env.APP_URL);
    return appOrigin || void 0;
  }
  const parsedOrigin = parseOrigin(raw);
  if (!parsedOrigin) return void 0;
  const allowed = resolveAllowedOrigins(req);
  if (allowed.has(parsedOrigin) || isLoopbackOrigin(parsedOrigin)) {
    return parsedOrigin;
  }
  return void 0;
}

// serverApp.ts
function isRpcMissingError(message) {
  return /PGRST202|Could not find the function/i.test(message || "");
}
function isTableMissingError(err) {
  if (!err) return false;
  return err.code === "PGRST205" || err.code === "42P01" || /Could not find the table|relation .* does not exist/i.test(err.message || "");
}
function isMissingColumnError(err) {
  if (!err) return false;
  return err.code === "42703" || /column .* does not exist|Could not find the .* column/i.test(err.message || "");
}
function timingSafePinEquals(a, b) {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return import_node_crypto5.default.timingSafeEqual(bufA, bufB);
}
function normalizeEmployeeRole(value) {
  const raw = String(value ?? "").trim().toLowerCase();
  if (raw === "admin" || raw === "manager" || raw === "cashier") {
    return raw;
  }
  return "cashier";
}
function rowHasConfiguredPin(row) {
  const pinHash = typeof row.pin_hash === "string" ? row.pin_hash.trim() : "";
  const pinCode = typeof row.pin_code === "string" ? row.pin_code.trim() : "";
  if (isDemoFixturePinHash(pinHash) || isDemoFixturePinHash(pinCode)) {
    return false;
  }
  return isStoredPinHash(pinHash) || isStoredPinHash(pinCode) || isValidPinFormat(pinCode);
}
function classifyPinState(row) {
  return classifyEmployeePin({
    pinHash: typeof row.pin_hash === "string" ? row.pin_hash : void 0,
    pinCode: typeof row.pin_code === "string" ? row.pin_code : void 0
  });
}
async function selectEmployeesWithSchemaFallback(client, userId, options) {
  let query = client.from("employees").select("id, name, phone, role, is_active, pin_hash, pin_code, created_at").eq("user_id", userId);
  if (options?.activeOnly) query = query.eq("is_active", true);
  if (options?.employeeId) query = query.eq("id", options.employeeId);
  const res = await query;
  if (!res.error) {
    return {
      rows: res.data || [],
      supportsPinHashColumn: true,
      error: null
    };
  }
  if (!isMissingColumnError(res.error)) {
    return { rows: [], supportsPinHashColumn: true, error: res.error };
  }
  let legacyQuery = client.from("employees").select("id, name, phone, role, is_active, pin_code, created_at").eq("user_id", userId);
  if (options?.activeOnly) legacyQuery = legacyQuery.eq("is_active", true);
  if (options?.employeeId) legacyQuery = legacyQuery.eq("id", options.employeeId);
  const legacyRes = await legacyQuery;
  return {
    rows: legacyRes.data || [],
    supportsPinHashColumn: false,
    error: legacyRes.error
  };
}
var SUPABASE_URL = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || "";
var SUPABASE_ANON_KEY = process.env.VITE_SUPABASE_ANON_KEY || process.env.SUPABASE_ANON_KEY || "";
var SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
var WHATSAPP_ACCESS_TOKEN = process.env.WHATSAPP_ACCESS_TOKEN || "";
var WHATSAPP_PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_NUMBER_ID || "";
var WHATSAPP_API_VERSION = process.env.WHATSAPP_API_VERSION || "v20.0";
function getStaffSessionSigningKey() {
  return resolveStaffSessionSecret().key;
}
var hasPublicSupabase = SUPABASE_URL.startsWith("https://") && !SUPABASE_URL.includes("YOUR_PROJECT_REF") && SUPABASE_ANON_KEY.length > 20 && !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY");
var hasServiceRole = hasPublicSupabase && SUPABASE_SERVICE_ROLE_KEY.length > 20 && !SUPABASE_SERVICE_ROLE_KEY.includes("YOUR_");
var adminSupabase = hasServiceRole ? (0, import_supabase_js3.createClient)(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false }
}) : null;
function createUserScopedSupabase(jwt, staffSessionToken) {
  if (!hasPublicSupabase) return null;
  const headers = {
    Authorization: `Bearer ${jwt}`
  };
  if (staffSessionToken) {
    headers["x-staff-session"] = staffSessionToken;
  }
  return (0, import_supabase_js3.createClient)(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers }
  });
}
function extractBearerToken(req) {
  const raw = req.header("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
  return match ? match[1].trim() : null;
}
var DEFAULT_INITIAL_FOUNDER_EMAIL = "";
function stripZeroWidthChars(value) {
  return value.replace(/[\u200B-\u200D\uFEFF]/g, "");
}
function normalizeEmailForComparison(raw) {
  if (typeof raw !== "string") return "";
  let cleaned = stripZeroWidthChars(raw).trim();
  cleaned = cleaned.replace(/^['"]+|['"]+$/g, "").trim();
  return cleaned.toLowerCase();
}
function resolveFounderEmailConfig(rawEnvValue = process.env.INITIAL_FOUNDER_EMAIL) {
  const raw = typeof rawEnvValue === "string" ? stripZeroWidthChars(rawEnvValue) : "";
  const trimmed = raw.trim();
  const rawEnvHadWhitespace = raw !== trimmed;
  const rawEnvHadSurroundingQuotes = trimmed.length >= 2 && (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'"));
  const unquoted = trimmed.replace(/^['"]+|['"]+$/g, "").trim().toLowerCase();
  if (unquoted && unquoted !== "undefined" && unquoted !== "null") {
    return {
      effectiveFounderEmail: unquoted,
      founderEmailSource: "env_override",
      rawEnvHadSurroundingQuotes,
      rawEnvHadWhitespace
    };
  }
  return {
    effectiveFounderEmail: "",
    founderEmailSource: "unconfigured",
    rawEnvHadSurroundingQuotes,
    rawEnvHadWhitespace
  };
}
function maskEmailForDiagnostics(email) {
  const normalized = normalizeEmailForComparison(email);
  if (!normalized) return "(empty)";
  const atIdx = normalized.indexOf("@");
  if (atIdx <= 0) return "***";
  const local = normalized.slice(0, atIdx);
  const domain = normalized.slice(atIdx + 1);
  const maskedLocal = local.length <= 2 ? `${local[0] || ""}***` : local.length <= 4 ? `${local[0]}***${local.slice(-1)}` : `${local.slice(0, 3)}***${local.slice(-1)}`;
  return `${maskedLocal}@${domain}`;
}
function compareFounderEmails(verifiedEmail, effectiveFounderEmail) {
  const normalizedUser = normalizeEmailForComparison(verifiedEmail);
  const normalizedFounder = normalizeEmailForComparison(effectiveFounderEmail);
  if (!normalizedFounder) {
    return {
      emailMatchesFounder: false,
      domainsMatch: false,
      localPartsMatch: false,
      emailComparisonSummary: "founder_email_unconfigured"
    };
  }
  if (!normalizedUser) {
    return {
      emailMatchesFounder: false,
      domainsMatch: false,
      localPartsMatch: false,
      emailComparisonSummary: "authenticated_email_missing"
    };
  }
  const [userLocal = "", userDomain = ""] = normalizedUser.split("@");
  const [founderLocal = "", founderDomain = ""] = normalizedFounder.split("@");
  const domainsMatch = Boolean(userDomain && founderDomain && userDomain === founderDomain);
  const localPartsMatch = Boolean(userLocal && founderLocal && userLocal === founderLocal);
  const emailMatchesFounder = normalizedUser === normalizedFounder;
  const emailComparisonSummary = emailMatchesFounder ? "exact_match" : localPartsMatch && !domainsMatch ? "domain_mismatch" : !localPartsMatch && domainsMatch ? "local_part_mismatch" : "both_local_and_domain_mismatch";
  return {
    emailMatchesFounder,
    domainsMatch,
    localPartsMatch,
    emailComparisonSummary
  };
}
function resolveSuperAdminAllowlist(rawEnvValue = process.env.SUPER_ADMIN_USER_IDS) {
  return new Set(
    (rawEnvValue || "").replace(/['"]/g, "").split(",").map((s) => s.trim()).filter(Boolean)
  );
}
var platformAuditMemoryLog = [];
var unmigratedStatusOverlay = /* @__PURE__ */ new Map();
async function recordSaasAuditLog(client, entry) {
  const full = {
    id: `saas-audit-${import_node_crypto5.default.randomUUID()}`,
    ...entry,
    created_at: (/* @__PURE__ */ new Date()).toISOString()
  };
  platformAuditMemoryLog.unshift(full);
  if (platformAuditMemoryLog.length > 200) {
    platformAuditMemoryLog.length = 200;
  }
  if (client) {
    try {
      await client.from("saas_audit_logs").insert(full);
    } catch {
    }
  }
  return full;
}
async function authenticateSupabaseRequest(req) {
  if (!hasPublicSupabase) return null;
  const jwt = extractBearerToken(req);
  if (!jwt) return null;
  const client = adminSupabase ?? createUserScopedSupabase(jwt);
  if (!client) return null;
  const { data, error } = await client.auth.getUser(jwt);
  if (error || !data?.user) {
    return null;
  }
  const rawRole = typeof data.user.app_metadata?.role === "string" ? data.user.app_metadata.role.trim().toLowerCase() : void 0;
  return {
    id: data.user.id,
    email: normalizeEmailForComparison(data.user.email || ""),
    emailConfirmed: Boolean(
      data.user.email_confirmed_at || data.user.confirmed_at
    ),
    appMetadataRole: rawRole,
    jwt
  };
}
async function verifyIsExplicitSuperAdminWithDiagnostics(user, overrides) {
  const effectiveAdminClient = overrides && "adminClient" in overrides ? overrides.adminClient ?? null : adminSupabase;
  const founderConfig = resolveFounderEmailConfig(
    overrides && "rawFounderEnv" in overrides ? overrides.rawFounderEnv : process.env.INITIAL_FOUNDER_EMAIL
  );
  const allowlist = resolveSuperAdminAllowlist(
    overrides && "rawAllowlistEnv" in overrides ? overrides.rawAllowlistEnv : process.env.SUPER_ADMIN_USER_IDS
  );
  const initialComparison = compareFounderEmails(
    user.email,
    founderConfig.effectiveFounderEmail
  );
  const diagnostics = {
    hasServiceRole: Boolean(effectiveAdminClient),
    allowlistMatched: allowlist.has(user.id),
    jwtAppMetadataIsSuperAdmin: user.appMetadataRole === "super_admin",
    authAdminLookupSucceeded: false,
    authAdminAppMetadataIsSuperAdmin: false,
    superAdminsTableAvailable: false,
    inSuperAdminsTable: false,
    emailMatchesFounder: initialComparison.emailMatchesFounder,
    emailConfirmed: user.emailConfirmed,
    founderEmailSource: founderConfig.founderEmailSource,
    configuredFounderEmailMasked: maskEmailForDiagnostics(founderConfig.effectiveFounderEmail),
    authenticatedUserEmailMasked: maskEmailForDiagnostics(user.email),
    authenticatedEmailSource: user.email ? "jwt_user" : "none",
    rawEnvHadSurroundingQuotes: founderConfig.rawEnvHadSurroundingQuotes,
    rawEnvHadWhitespace: founderConfig.rawEnvHadWhitespace,
    domainsMatch: initialComparison.domainsMatch,
    localPartsMatch: initialComparison.localPartsMatch,
    emailComparisonSummary: initialComparison.emailComparisonSummary,
    founderProvisioningAttempted: false,
    founderProvisionedNow: false,
    founderProvisioningBlockedReason: null,
    rpcFallbackIsSuperAdmin: false
  };
  if (diagnostics.allowlistMatched || diagnostics.jwtAppMetadataIsSuperAdmin) {
    return { isSuperAdmin: true, diagnostics };
  }
  if (effectiveAdminClient) {
    let authUser = null;
    try {
      const { data: authLookup, error: authErr } = await effectiveAdminClient.auth.admin.getUserById(user.id);
      if (!authErr && authLookup?.user) {
        diagnostics.authAdminLookupSucceeded = true;
        authUser = authLookup.user;
        if (authUser?.app_metadata?.role === "super_admin") {
          diagnostics.authAdminAppMetadataIsSuperAdmin = true;
          return { isSuperAdmin: true, diagnostics };
        }
      }
    } catch {
      diagnostics.authAdminLookupSucceeded = false;
    }
    const saLookup = await effectiveAdminClient.from("super_admins").select("user_id").eq("user_id", user.id).maybeSingle();
    diagnostics.superAdminsTableAvailable = !isTableMissingError(saLookup.error);
    if (!saLookup.error && saLookup.data?.user_id) {
      diagnostics.inSuperAdminsTable = true;
      if (diagnostics.authAdminLookupSucceeded && authUser?.app_metadata?.role !== "super_admin") {
        await effectiveAdminClient.auth.admin.updateUserById(user.id, {
          app_metadata: {
            ...authUser?.app_metadata || {},
            role: "super_admin",
            super_admin_provisioned_at: (/* @__PURE__ */ new Date()).toISOString()
          }
        }).catch(() => void 0);
      }
      return { isSuperAdmin: true, diagnostics };
    }
    const rawAuthAdminEmail = typeof authUser?.email === "string" ? authUser.email : "";
    const rawJwtEmail = typeof user.email === "string" ? user.email : "";
    diagnostics.authenticatedEmailSource = rawAuthAdminEmail.trim() ? "auth_admin" : rawJwtEmail.trim() ? "jwt_user" : "none";
    const verifiedEmail = normalizeEmailForComparison(rawAuthAdminEmail || rawJwtEmail);
    diagnostics.authenticatedUserEmailMasked = maskEmailForDiagnostics(verifiedEmail);
    diagnostics.emailConfirmed = Boolean(
      authUser?.email_confirmed_at || authUser?.confirmed_at || user.emailConfirmed
    );
    const comparison = compareFounderEmails(verifiedEmail, founderConfig.effectiveFounderEmail);
    diagnostics.emailMatchesFounder = comparison.emailMatchesFounder;
    diagnostics.domainsMatch = comparison.domainsMatch;
    diagnostics.localPartsMatch = comparison.localPartsMatch;
    diagnostics.emailComparisonSummary = comparison.emailComparisonSummary;
    if (!founderConfig.effectiveFounderEmail) {
      diagnostics.founderProvisioningBlockedReason = "founder_email_unconfigured";
    } else if (diagnostics.emailMatchesFounder && diagnostics.emailConfirmed) {
      diagnostics.founderProvisioningAttempted = true;
      try {
        const { error: metaErr } = await effectiveAdminClient.auth.admin.updateUserById(user.id, {
          app_metadata: {
            ...authUser?.app_metadata || {},
            role: "super_admin",
            super_admin_provisioned_at: (/* @__PURE__ */ new Date()).toISOString()
          }
        });
        if (!metaErr) {
          diagnostics.founderProvisionedNow = true;
          if (diagnostics.superAdminsTableAvailable) {
            const byEmailUpsert = await effectiveAdminClient.from("super_admins").upsert(
              { user_id: user.id, email: verifiedEmail },
              { onConflict: "email" }
            );
            if (byEmailUpsert.error) {
              await effectiveAdminClient.from("super_admins").upsert(
                { user_id: user.id, email: verifiedEmail },
                { onConflict: "user_id" }
              );
            }
          }
          await recordSaasAuditLog(effectiveAdminClient, {
            actor_user_id: user.id,
            actor_email: verifiedEmail,
            target_user_id: user.id,
            target_email: verifiedEmail,
            target_shop_name: String(authUser?.user_metadata?.shop_name || "Platform Founder"),
            action: "founder_provisioned",
            previous_status: "unassigned",
            new_status: "super_admin",
            details: "Server-verified Founder Super Admin provisioning succeeded."
          });
          return { isSuperAdmin: true, diagnostics };
        }
        diagnostics.founderProvisioningBlockedReason = "auth_admin_update_failed";
      } catch {
        diagnostics.founderProvisioningBlockedReason = "auth_admin_update_exception";
      }
    } else if (diagnostics.emailMatchesFounder && !diagnostics.emailConfirmed) {
      diagnostics.founderProvisioningBlockedReason = "email_unconfirmed";
    } else {
      diagnostics.founderProvisioningBlockedReason = "email_mismatch";
    }
  } else {
    diagnostics.founderProvisioningBlockedReason = "service_role_unavailable";
  }
  const userClient = overrides && "userClient" in overrides ? overrides.userClient ?? null : createUserScopedSupabase(user.jwt);
  if (userClient) {
    const { data: rpcOk, error: rpcErr } = await userClient.rpc("is_super_admin");
    if (!rpcErr && rpcOk === true) {
      diagnostics.rpcFallbackIsSuperAdmin = true;
      return { isSuperAdmin: true, diagnostics };
    }
    const { data, error } = await userClient.from("super_admins").select("user_id").eq("user_id", user.id).maybeSingle();
    if (!error && data?.user_id) {
      diagnostics.inSuperAdminsTable = true;
      diagnostics.superAdminsTableAvailable = true;
      return { isSuperAdmin: true, diagnostics };
    }
  }
  return { isSuperAdmin: false, diagnostics };
}
async function verifyIsExplicitSuperAdmin(user) {
  const result = await verifyIsExplicitSuperAdminWithDiagnostics(user);
  return result.isSuperAdmin;
}
var StaffSessionUnavailableError = class extends Error {
  constructor(message = "Staff security verification service is temporarily unavailable.") {
    super(message);
    this.code = "STAFF_SECURITY_UNAVAILABLE";
    this.httpStatus = 503;
    this.name = "StaffSessionUnavailableError";
  }
};
var EntitlementsUnavailableError = class extends Error {
  constructor(message = "Tenant entitlements service is temporarily unavailable.") {
    super(message);
    this.code = "ENTITLEMENTS_UNAVAILABLE";
    this.httpStatus = 503;
    this.name = "EntitlementsUnavailableError";
  }
};
function parseEnforceSubscriptionExpiry(raw = process.env.ENFORCE_SUBSCRIPTION_EXPIRY) {
  const normalized = String(raw ?? "").trim().toLowerCase();
  return ["true", "1", "yes", "on"].includes(normalized);
}
async function checkTenantOperationalAccess(user, deps) {
  const effectiveAdmin = deps && "adminClient" in deps ? deps.adminClient : adminSupabase;
  const client = effectiveAdmin ?? createUserScopedSupabase(user.jwt);
  if (!client) return { allowed: true };
  let subRow = null;
  const primary = await client.from("subscriptions").select("is_blocked, status, suspended_reason, expires_at").eq("user_id", user.id).maybeSingle();
  if (!primary.error) {
    subRow = primary.data ?? null;
  } else if (isMissingColumnError(primary.error)) {
    const legacy = await client.from("subscriptions").select("is_blocked, expires_at").eq("user_id", user.id).maybeSingle();
    if (!legacy.error) {
      subRow = legacy.data ?? null;
    }
  }
  const overlay = unmigratedStatusOverlay.get(user.id);
  const rawStatus = typeof subRow?.status === "string" && ["active", "suspended", "blocked"].includes(subRow.status) ? subRow.status : overlay?.status;
  const isBlocked = Boolean(subRow?.is_blocked);
  const effectiveStatus = rawStatus === "suspended" ? "suspended" : rawStatus === "blocked" || isBlocked ? "blocked" : "active";
  if (effectiveStatus === "suspended" || effectiveStatus === "blocked") {
    const reason = typeof subRow?.suspended_reason === "string" && subRow.suspended_reason ? subRow.suspended_reason : overlay?.suspendedReason || "";
    return {
      allowed: false,
      status: effectiveStatus,
      reason
    };
  }
  const enforceExpiry = deps?.enforceExpiry ?? parseEnforceSubscriptionExpiry();
  if (enforceExpiry && typeof subRow?.expires_at === "string" && subRow.expires_at.trim()) {
    const expiresMs = Date.parse(subRow.expires_at);
    const nowMs = deps?.nowMs ?? Date.now();
    if (Number.isFinite(expiresMs) && expiresMs <= nowMs) {
      return {
        allowed: false,
        status: "active",
        expired: true,
        reason: "Subscription expired. Please renew your plan to continue."
      };
    }
  }
  return { allowed: true, status: "active" };
}
var defaultSessionRevocations = new SessionRevocationStore();
function signStaffToken(payload) {
  const now = Date.now();
  const normalized = {
    ver: 2,
    uid: payload.uid,
    shop: payload.shop || payload.uid,
    empId: payload.empId,
    role: payload.role,
    iat: payload.iat ?? now,
    exp: payload.exp,
    jti: payload.jti || import_node_crypto5.default.randomBytes(16).toString("hex")
  };
  const body = Buffer.from(JSON.stringify(normalized)).toString("base64url");
  const sig = import_node_crypto5.default.createHmac("sha256", getStaffSessionSigningKey()).update(body).digest("base64url");
  return `sbz_${body}.${sig}`;
}
function verifySignedStaffToken(token, expectedUserId, revocationStore = defaultSessionRevocations, nowMs = Date.now()) {
  if (!token || !token.startsWith("sbz_")) return null;
  const rest = token.slice(4);
  const dotIdx = rest.indexOf(".");
  if (dotIdx <= 0) return null;
  const body = rest.slice(0, dotIdx);
  const sig = rest.slice(dotIdx + 1);
  const expectedSig = import_node_crypto5.default.createHmac("sha256", getStaffSessionSigningKey()).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !import_node_crypto5.default.timingSafeEqual(a, b)) {
    return null;
  }
  try {
    const parsed = JSON.parse(
      Buffer.from(body, "base64url").toString("utf8")
    );
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.uid !== expectedUserId) return null;
    if (parsed.shop && parsed.shop !== expectedUserId) return null;
    if (!parsed.empId || typeof parsed.empId !== "string") return null;
    if (typeof parsed.exp !== "number" || nowMs > parsed.exp) return null;
    if (typeof parsed.iat === "number" && parsed.iat > nowMs + 6e4) return null;
    if (!["admin", "manager", "cashier"].includes(parsed.role)) return null;
    if (revocationStore.isRevoked({
      token,
      jti: parsed.jti,
      userId: parsed.uid,
      employeeId: parsed.empId,
      issuedAtMs: parsed.iat,
      nowMs
    })) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
function decodeStaffTokenUnverifiedForRevocation(token) {
  if (!token || !token.startsWith("sbz_")) return null;
  const rest = token.slice(4);
  const dotIdx = rest.indexOf(".");
  if (dotIdx <= 0) return null;
  try {
    return JSON.parse(
      Buffer.from(rest.slice(0, dotIdx), "base64url").toString("utf8")
    );
  } catch {
    return null;
  }
}
async function isStaffPinLockEnabledForUser(user, adminClientOverride) {
  const effectiveAdmin = adminClientOverride !== void 0 ? adminClientOverride : adminSupabase;
  const client = effectiveAdmin ?? createUserScopedSupabase(user.jwt);
  if (!client) return false;
  try {
    const { data, error } = await client.from("store_settings").select("staff_pin_lock_enabled").eq("user_id", user.id).maybeSingle();
    if (error) {
      if (isMissingColumnError(error) || isTableMissingError(error)) {
        return false;
      }
      throw new StaffSessionUnavailableError(
        "Unable to verify store staff PIN lock settings. Please retry."
      );
    }
    return Boolean(
      data?.staff_pin_lock_enabled
    );
  } catch (err) {
    if (err instanceof StaffSessionUnavailableError) throw err;
    throw new StaffSessionUnavailableError(
      "Unable to verify store staff PIN lock settings. Please retry."
    );
  }
}
async function loadEmployeeStateFromDb(client, userId, employeeId) {
  if (!client || !employeeId) return { customPermissions: [], deactivated: false };
  try {
    const { data, error } = await client.from("employees").select("custom_permissions, is_active").eq("user_id", userId).eq("id", employeeId).maybeSingle();
    if (error) {
      if (isMissingColumnError(error) || isTableMissingError(error)) {
        return { customPermissions: [], deactivated: false };
      }
      throw new StaffSessionUnavailableError(
        "Unable to verify staff account status. Please retry."
      );
    }
    if (!data) return { customPermissions: [], deactivated: false };
    const row = data;
    if (row.is_active === false) {
      return { customPermissions: [], deactivated: true };
    }
    return {
      customPermissions: sanitizeCustomPermissions(row.custom_permissions),
      deactivated: false
    };
  } catch (err) {
    if (err instanceof StaffSessionUnavailableError) throw err;
    throw new StaffSessionUnavailableError(
      "Unable to verify staff account status. Please retry."
    );
  }
}
async function resolveVerifiedStaffRole(req, user, deps) {
  const token = (req.header("x-staff-session") || "").trim();
  const revocationStore = deps?.revocationStore ?? defaultSessionRevocations;
  const effectiveAdmin = deps?.adminClient !== void 0 ? deps.adminClient : adminSupabase;
  if (token) {
    if (deps?.verifyTokenOverride) {
      const resolved = await deps.verifyTokenOverride(token, user);
      return {
        role: resolved.role,
        employeeId: resolved.employeeId,
        customPermissions: sanitizeCustomPermissions(resolved.customPermissions)
      };
    }
    let signed = null;
    try {
      signed = verifySignedStaffToken(token, user.id, revocationStore);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: "session_violation",
            severity: "critical",
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: "missing_staff_session_secret" }
          });
        }
        throw err;
      }
      signed = null;
    }
    if (signed) {
      if (effectiveAdmin && signed.jti) {
        try {
          const { data: revData, error: revErr } = await effectiveAdmin.from("staff_sessions").select("revoked_at, expires_at").eq("jti", signed.jti).eq("user_id", user.id).maybeSingle();
          if (!revErr && revData) {
            const revRow = revData;
            const dbExpMs = revRow.expires_at ? new Date(String(revRow.expires_at)).getTime() : NaN;
            if (revRow.revoked_at) {
              revocationStore.revokeToken(token, signed.jti, signed.exp);
              if (deps?.monitor) {
                void deps.monitor.log({
                  eventType: "session_violation",
                  userId: user.id,
                  ip: getClientIp(req),
                  route: req.path,
                  metadata: { reason: "cross_instance_revoked_jti" }
                });
              }
              return { role: null, employeeId: null, customPermissions: [] };
            }
            if (Number.isFinite(dbExpMs) && dbExpMs <= Date.now()) {
              return { role: null, employeeId: null, customPermissions: [] };
            }
          } else if (revErr && !isMissingColumnError(revErr) && !isTableMissingError(revErr)) {
            throw new StaffSessionUnavailableError(
              "Unable to verify staff session revocation status. Please retry."
            );
          }
        } catch (err) {
          if (err instanceof StaffSessionUnavailableError) throw err;
          throw new StaffSessionUnavailableError(
            "Unable to verify staff session revocation status. Please retry."
          );
        }
      }
      const empState = await loadEmployeeStateFromDb(
        effectiveAdmin ?? createUserScopedSupabase(user.jwt, token),
        user.id,
        signed.empId
      );
      if (empState.deactivated) {
        revocationStore.revokeAllForEmployee(user.id, signed.empId);
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: "session_violation",
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: "deactivated_employee_session" }
          });
        }
        return { role: null, employeeId: null, customPermissions: [] };
      }
      return { role: signed.role, employeeId: signed.empId, customPermissions: empState.customPermissions };
    }
    if (effectiveAdmin) {
      if (revocationStore.isRevoked({ token, userId: user.id })) {
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: "session_violation",
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { reason: "revoked_staff_token_replay" }
          });
        }
        return { role: null, employeeId: null, customPermissions: [] };
      }
      const { data, error } = await effectiveAdmin.from("staff_sessions").select("role, employee_id, expires_at, revoked_at, created_at").eq("token", token).eq("user_id", user.id).maybeSingle();
      let sessionRow = data;
      if (error && isMissingColumnError(error)) {
        const legacy = await effectiveAdmin.from("staff_sessions").select("role, employee_id, expires_at").eq("token", token).eq("user_id", user.id).maybeSingle();
        if (legacy.error && !isTableMissingError(legacy.error)) {
          throw new StaffSessionUnavailableError(
            "Unable to verify staff session record. Please retry."
          );
        }
        sessionRow = legacy.error ? null : legacy.data;
      } else if (error && !isTableMissingError(error)) {
        throw new StaffSessionUnavailableError(
          "Unable to verify staff session record. Please retry."
        );
      } else if (error) {
        sessionRow = null;
      }
      if (sessionRow) {
        const revokedAt = sessionRow.revoked_at;
        const expiresAtMs = new Date(String(sessionRow.expires_at || "")).getTime();
        const createdAtMs = sessionRow.created_at ? new Date(String(sessionRow.created_at)).getTime() : void 0;
        const employeeId = String(sessionRow.employee_id || "");
        if (revokedAt || revocationStore.isRevoked({
          token,
          userId: user.id,
          employeeId,
          issuedAtMs: createdAtMs
        })) {
          if (deps?.monitor) {
            void deps.monitor.log({
              eventType: "session_violation",
              userId: user.id,
              ip: getClientIp(req),
              route: req.path,
              metadata: { reason: "revoked_db_staff_session_replay" }
            });
          }
          return { role: null, employeeId: null, customPermissions: [] };
        }
        if (Number.isFinite(expiresAtMs) && expiresAtMs > Date.now()) {
          const empState = await loadEmployeeStateFromDb(
            effectiveAdmin,
            user.id,
            employeeId
          );
          if (empState.deactivated) {
            revocationStore.revokeAllForEmployee(user.id, employeeId);
            return { role: null, employeeId: null, customPermissions: [] };
          }
          return { role: sessionRow.role, employeeId, customPermissions: empState.customPermissions };
        }
        if (deps?.monitor) {
          void deps.monitor.log({
            eventType: "session_expired",
            userId: user.id,
            ip: getClientIp(req),
            route: req.path,
            metadata: { source: "staff_sessions" }
          });
        }
      } else if (deps?.monitor && token.startsWith("sbz_")) {
        void deps.monitor.log({
          eventType: "session_violation",
          userId: user.id,
          ip: getClientIp(req),
          route: req.path,
          metadata: { reason: "invalid_or_forged_signed_staff_token" }
        });
      }
      return { role: null, employeeId: null, customPermissions: [] };
    }
    const userClient = createUserScopedSupabase(user.jwt, token);
    if (userClient) {
      const { data, error } = await userClient.rpc("current_staff_role");
      if (error && !isRpcMissingError(error.message)) {
        throw new StaffSessionUnavailableError(
          "Unable to verify staff role via database RPC. Please retry."
        );
      }
      if (!error && typeof data === "string" && ["admin", "manager", "cashier"].includes(data)) {
        return { role: data, employeeId: null, customPermissions: [] };
      }
    }
    if (deps?.monitor && token.startsWith("sbz_")) {
      void deps.monitor.log({
        eventType: "session_violation",
        userId: user.id,
        ip: getClientIp(req),
        route: req.path,
        metadata: { reason: "invalid_or_forged_signed_staff_token" }
      });
    }
    return { role: null, employeeId: null, customPermissions: [] };
  }
  const pinLockEnabled = deps?.checkPinLockEnabled ? await deps.checkPinLockEnabled(user) : await isStaffPinLockEnabledForUser(user);
  if (pinLockEnabled) {
    return { role: null, employeeId: null, customPermissions: [] };
  }
  return { role: "admin", employeeId: null, customPermissions: [] };
}
async function issueFallbackStaffToken(userId, employeeId, role, req, adminClientOverride) {
  const effectiveAdmin = adminClientOverride !== void 0 ? adminClientOverride : adminSupabase;
  const nowMs = Date.now();
  const expiresMs = nowMs + resolveStaffSessionTtlMs();
  const expiresAt = new Date(expiresMs).toISOString();
  const jti = import_node_crypto5.default.randomBytes(16).toString("hex");
  const signedToken = signStaffToken({
    uid: userId,
    shop: userId,
    empId: employeeId,
    role,
    iat: nowMs,
    exp: expiresMs,
    jti,
    ver: 2
  });
  if (effectiveAdmin) {
    try {
      const dbToken = import_node_crypto5.default.randomBytes(32).toString("hex");
      const baseInsert = {
        token: dbToken,
        user_id: userId,
        employee_id: employeeId,
        role,
        expires_at: expiresAt
      };
      const extendedInsert = {
        ...baseInsert,
        jti,
        ip_hash: req ? hashIdentifier(getClientIp(req)) : null,
        user_agent_hash: req ? hashIdentifier(req.header("user-agent") || "") : null
      };
      let { error } = await effectiveAdmin.from("staff_sessions").insert(extendedInsert);
      if (error && isMissingColumnError(error)) {
        const retry = await effectiveAdmin.from("staff_sessions").insert(baseInsert);
        error = retry.error;
      }
      if (!error) {
        return { token: dbToken, signedToken, expiresAt, jti };
      }
    } catch {
    }
  }
  return { token: signedToken, signedToken, expiresAt, jti };
}
function createPosExpressApp(options) {
  const app = (0, import_express.default)();
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  const effectiveAdminSupabase = options?.adminSupabaseOverride !== void 0 ? options.adminSupabaseOverride : adminSupabase;
  const enforceSubscriptionExpiry = options?.enforceSubscriptionExpiryOverride ?? parseEnforceSubscriptionExpiry();
  const aiMinuteLimiter = new AiMinuteRateLimiter();
  const aiQuotaStore = options?.aiQuotaStoreOverride ?? new SupabaseAiQuotaStore(effectiveAdminSupabase);
  const aiHowToCache = new SafePosHowToCache();
  const nowFn = options?.securityNowMsOverride ?? (() => Date.now());
  const securityMonitor = options?.securityMonitorOverride ?? new SecurityEventMonitor({ adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const rateLimiter = options?.rateLimiterOverride ?? new SharedRateLimiter({ adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const sessionRevocations = options?.sessionRevocationStoreOverride ?? defaultSessionRevocations;
  const loginLockout = options?.loginLockoutTrackerOverride ?? new AttemptLockoutTracker({ scope: "auth_login", adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const staffPinLockout = options?.staffPinLockoutTrackerOverride ?? new AttemptLockoutTracker({ scope: "staff_pin", adminSupabase: effectiveAdminSupabase, nowMs: nowFn });
  const enforceRateLimit = async (req, res, rule, identifier, userId) => {
    const result = await rateLimiter.consume(rule, identifier);
    setRateLimitHeaders(res, result, rule.maxRequests);
    if (!result.allowed) {
      void securityMonitor.log({
        eventType: "rate_limit_exceeded",
        severity: "warning",
        userId: userId ?? null,
        ip: getClientIp(req),
        route: req.path,
        metadata: {
          scope: rule.scope,
          retryAfterSeconds: result.retryAfterSeconds,
          source: result.source
        }
      });
      res.status(429).json({
        ok: false,
        code: "RATE_LIMIT_EXCEEDED",
        retryAfterSeconds: result.retryAfterSeconds,
        error: `Too many requests. Please wait ${result.retryAfterSeconds}s and try again.`
      });
      return false;
    }
    return true;
  };
  app.use(createHttpSecurityMiddleware(securityMonitor));
  app.use(
    [
      "/api/webhooks/whatsapp",
      "/api/integrations/shopify/webhooks",
      "/api/integrations/woocommerce/webhooks",
      "/api/integrations/custom/webhooks"
    ],
    import_express.default.json({
      limit: "1mb",
      verify: (req, _res, buf) => {
        req.rawBody = buf;
      }
    })
  );
  app.use("/api/ai/assist", import_express.default.json({ limit: "8mb" }));
  app.use(import_express.default.json({ limit: "1mb" }));
  const authenticateReq = options?.authenticateOverride ?? authenticateSupabaseRequest;
  const verifySuperAdmin = options?.verifySuperAdminOverride ?? ((user) => verifyIsExplicitSuperAdminWithDiagnostics(user, {
    adminClient: effectiveAdminSupabase
  }).then((r) => r.isSuperAdmin));
  const checkOpAccess = options?.tenantAccessOverride ?? ((user) => checkTenantOperationalAccess(user, {
    adminClient: effectiveAdminSupabase,
    enforceExpiry: enforceSubscriptionExpiry,
    nowMs: nowFn()
  }));
  const checkStaffPinLockEnabled = options?.staffPinLockEnabledOverride ?? ((user) => isStaffPinLockEnabledForUser(user, effectiveAdminSupabase));
  const getTenantEntitlements = async (user) => {
    if (options?.tenantEntitlementsOverride) {
      return options.tenantEntitlementsOverride(user);
    }
    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return { featureFlags: {}, aiDailyLimit: null };
    }
    try {
      const { data, error } = await client.from("subscriptions").select("feature_flags, ai_daily_limit").eq("user_id", user.id).maybeSingle();
      if (error) {
        if (isMissingColumnError(error) || isTableMissingError(error)) {
          return { featureFlags: {}, aiDailyLimit: null };
        }
        throw new EntitlementsUnavailableError();
      }
      if (!data) {
        return { featureFlags: {}, aiDailyLimit: null };
      }
      const row = data;
      const limitCheck = normalizeAiDailyLimit(row.ai_daily_limit);
      return {
        featureFlags: parseStoredFeatureFlags(row.feature_flags),
        aiDailyLimit: limitCheck.ok ? limitCheck.value : null
      };
    } catch (err) {
      if (err instanceof EntitlementsUnavailableError) throw err;
      throw new EntitlementsUnavailableError();
    }
  };
  const resolveStaff = options?.staffRoleOverride ?? ((req, user) => resolveVerifiedStaffRole(req, user, {
    adminClient: effectiveAdminSupabase,
    checkPinLockEnabled: checkStaffPinLockEnabled,
    revocationStore: sessionRevocations,
    monitor: securityMonitor,
    verifyTokenOverride: options?.staffTokenVerifyOverride
  }));
  const resolveStaffSafe = async (req, res, user) => {
    try {
      return await resolveStaff(req, user);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        res.status(503).json({
          ok: false,
          allowed: false,
          code: err.code,
          error: "Server security configuration is unavailable."
        });
        return null;
      }
      if (err instanceof StaffSessionUnavailableError) {
        res.status(503).json({
          ok: false,
          allowed: false,
          code: err.code,
          retryable: true,
          error: err.message
        });
        return null;
      }
      throw err;
    }
  };
  const requireTenantFeature = (featureKey) => {
    return async (req, res, next) => {
      const user = await authenticateReq(req);
      if (!user) {
        return next();
      }
      try {
        const entitlements = await getTenantEntitlements(user);
        if (!isFeatureEnabled(entitlements.featureFlags, featureKey)) {
          return res.status(403).json({
            ok: false,
            code: "FEATURE_DISABLED",
            feature: featureKey,
            error: `The '${featureKey}' feature is disabled for this shop.`
          });
        }
        return next();
      } catch (err) {
        if (err instanceof EntitlementsUnavailableError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            retryable: true,
            error: err.message
          });
        }
        return res.status(503).json({
          ok: false,
          code: "ENTITLEMENTS_UNAVAILABLE",
          retryable: true,
          error: "Unable to verify feature access for this shop."
        });
      }
    };
  };
  app.use("/api/security", async (req, res, next) => {
    if (req.path === "/events") return next();
    const ip = getClientIp(req);
    const rule = req.path.includes("app-pin") ? RATE_LIMIT_RULES.APP_PIN : RATE_LIMIT_RULES.SECURITY_API;
    const ok = await enforceRateLimit(req, res, rule, `${ip}:${req.path}`);
    if (!ok) return;
    return next();
  });
  app.post("/api/auth/login", async (req, res) => {
    const ip = getClientIp(req);
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_LOGIN_IP, ip)) {
      return;
    }
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!rawEmail || !password || rawEmail.length > 254 || password.length > 256) {
      return res.status(400).json({ ok: false, error: "Invalid email or password." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_LOGIN_EMAIL, rawEmail)) {
      return;
    }
    const lockoutConfig = resolveLoginLockoutConfig();
    const lockKeyEmail = `email:${rawEmail}`;
    const lockKeyEmailIp = `email_ip:${rawEmail}|${ip}`;
    const [emailLockStatus, emailIpLockStatus] = await Promise.all([
      loginLockout.getStatus(lockKeyEmail, lockoutConfig),
      loginLockout.getStatus(lockKeyEmailIp, lockoutConfig)
    ]);
    const lockStatus = emailLockStatus.locked ? emailLockStatus : emailIpLockStatus;
    if (lockStatus.locked) {
      res.setHeader("Retry-After", String(Math.max(1, lockStatus.retryAfterSeconds)));
      void securityMonitor.log({
        eventType: "login_lockout",
        severity: "warning",
        ip,
        route: "/api/auth/login",
        metadata: { emailHash: hashIdentifier(rawEmail), retryAfterSeconds: lockStatus.retryAfterSeconds }
      });
      return res.status(429).json({
        ok: false,
        code: "LOGIN_LOCKED",
        retryAfterSeconds: lockStatus.retryAfterSeconds,
        error: `Too many failed sign-in attempts. Please wait ${lockStatus.retryAfterSeconds}s and try again.`
      });
    }
    const verifyResult = options?.securityPasswordVerifierOverride ? await options.securityPasswordVerifierOverride(rawEmail, password) : await (async () => {
      if (!hasPublicSupabase) {
        return {
          ok: false,
          status: 503,
          error: "Authentication service is not configured on the server."
        };
      }
      try {
        const ephemeral = (0, import_supabase_js3.createClient)(SUPABASE_URL, SUPABASE_ANON_KEY, {
          auth: { persistSession: false, autoRefreshToken: false }
        });
        const { data, error } = await ephemeral.auth.signInWithPassword({
          email: rawEmail,
          password
        });
        if (error || !data?.user || !data?.session) {
          const status = error?.status;
          if (status && status >= 500) {
            return {
              ok: false,
              status: 503,
              error: "Authentication service is temporarily unavailable."
            };
          }
          return { ok: false, status: 401, error: "Invalid email or password." };
        }
        return {
          ok: true,
          user: {
            id: data.user.id,
            email: (data.user.email || rawEmail).trim().toLowerCase(),
            shopName: data.user.user_metadata?.shop_name || "Khaas Retail",
            emailConfirmed: Boolean(data.user.email_confirmed_at)
          },
          session: {
            access_token: data.session.access_token,
            refresh_token: data.session.refresh_token,
            expires_at: data.session.expires_at,
            token_type: data.session.token_type
          }
        };
      } catch {
        return {
          ok: false,
          status: 503,
          error: "Authentication service is temporarily unreachable."
        };
      }
    })();
    if (!verifyResult.ok || !verifyResult.user || !verifyResult.session) {
      if (verifyResult.status && verifyResult.status >= 500) {
        return res.status(verifyResult.status).json({
          ok: false,
          error: "Authentication service is temporarily unavailable."
        });
      }
      const [nextEmailLock, nextIpLock] = await Promise.all([
        loginLockout.recordFailure(lockKeyEmail, lockoutConfig),
        loginLockout.recordFailure(lockKeyEmailIp, lockoutConfig)
      ]);
      const nextLock = nextEmailLock.locked ? nextEmailLock : nextIpLock;
      void securityMonitor.log({
        eventType: nextLock.locked ? "login_lockout" : "login_failed",
        severity: "warning",
        ip,
        route: "/api/auth/login",
        metadata: {
          emailHash: hashIdentifier(rawEmail),
          attempts: nextLock.attempts,
          locked: nextLock.locked
        }
      });
      if (nextLock.locked) {
        res.setHeader("Retry-After", String(Math.max(1, nextLock.retryAfterSeconds)));
        return res.status(429).json({
          ok: false,
          code: "LOGIN_LOCKED",
          retryAfterSeconds: nextLock.retryAfterSeconds,
          error: `Too many failed sign-in attempts. Please wait ${nextLock.retryAfterSeconds}s and try again.`
        });
      }
      return res.status(401).json({ ok: false, error: "Invalid email or password." });
    }
    await Promise.all([
      loginLockout.clear(lockKeyEmail),
      loginLockout.clear(lockKeyEmailIp)
    ]);
    void securityMonitor.log({
      eventType: "login_succeeded",
      severity: "info",
      userId: verifyResult.user.id,
      ip,
      route: "/api/auth/login",
      metadata: { emailHash: hashIdentifier(rawEmail) }
    });
    return res.json({
      ok: true,
      user: verifyResult.user,
      session: verifyResult.session
    });
  });
  app.post("/api/auth/forgot-password", async (req, res) => {
    const ip = getClientIp(req);
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_RECOVERY_IP, ip)) {
      return;
    }
    const rawEmail = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) && rawEmail.length <= 254;
    if (validEmail) {
      if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.AUTH_RECOVERY_EMAIL, rawEmail)) {
        return;
      }
    }
    const redirectTo = extractValidPasswordResetRedirect(req.body?.redirectTo, req);
    if (validEmail) {
      try {
        if (options?.passwordRecoveryOverride) {
          await options.passwordRecoveryOverride(rawEmail, redirectTo);
        } else if (hasPublicSupabase) {
          const ephemeral = (0, import_supabase_js3.createClient)(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: { persistSession: false, autoRefreshToken: false }
          });
          await ephemeral.auth.resetPasswordForEmail(
            rawEmail,
            redirectTo ? { redirectTo } : void 0
          );
        }
      } catch {
      }
      void securityMonitor.log({
        eventType: "password_recovery_requested",
        severity: "info",
        ip,
        route: "/api/auth/forgot-password",
        metadata: { emailHash: hashIdentifier(rawEmail) }
      });
    }
    return res.json({
      ok: true,
      message: "If an account exists for this email, a password reset link has been sent."
    });
  });
  app.get("/api/security/events", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    const isSuperAdmin = await verifyIsExplicitSuperAdmin(user);
    if (!isSuperAdmin && staff.role !== "admin") {
      void securityMonitor.log({
        eventType: "unauthorized_admin_access",
        severity: "critical",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/security/events",
        metadata: { role: staff.role || "none" }
      });
      return res.status(403).json({ ok: false, error: "Admin access required." });
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    if (effectiveAdminSupabase) {
      let query = effectiveAdminSupabase.from("security_events").select("id, event_type, severity, user_id, ip_hash, route, metadata, created_at").order("created_at", { ascending: false }).limit(limit);
      if (!isSuperAdmin) {
        query = query.eq("user_id", user.id);
      }
      const { data, error } = await query;
      if (!error && Array.isArray(data)) {
        return res.json({ ok: true, events: data });
      }
    }
    return res.json({
      ok: true,
      events: securityMonitor.getRecent({
        userId: isSuperAdmin ? void 0 : user.id,
        limit
      })
    });
  });
  app.get("/api/health", (_req, res) => {
    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    res.json({
      ok: true,
      supabaseConfigured: hasPublicSupabase,
      adminServiceConfigured: hasServiceRole,
      whatsappConfigured: Boolean(WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
      aiConfigured: aiConfig.configured && aiConfig.enabled
    });
  });
  app.get("/api/admin/me", async (req, res) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required.", isSuperAdmin: false });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const result = await verifyIsExplicitSuperAdminWithDiagnostics(user);
    return res.json({
      isSuperAdmin: result.isSuperAdmin,
      userId: user.id,
      diagnostics: result.diagnostics
    });
  });
  app.post("/api/subscriptions/ensure", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.SUBSCRIPTIONS, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    if (!effectiveAdminSupabase) {
      return res.status(503).json({ error: "Subscription service unavailable on server." });
    }
    try {
      const existing = await effectiveAdminSupabase.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
      if (existing.error) {
        return res.status(500).json({ error: existing.error.message });
      }
      if (existing.data) {
        return res.json({ ok: true, subscription: existing.data, created: false });
      }
      const now = /* @__PURE__ */ new Date();
      const expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1e3);
      let shopName = "";
      let verifiedEmail = (user.email || "").trim().toLowerCase();
      try {
        const { data: authData } = await effectiveAdminSupabase.auth.admin.getUserById(user.id);
        if (authData?.user) {
          if (typeof authData.user.email === "string" && authData.user.email.trim()) {
            verifiedEmail = authData.user.email.trim().toLowerCase();
          }
          if (typeof authData.user.user_metadata?.shop_name === "string") {
            shopName = authData.user.user_metadata.shop_name.trim().slice(0, 120);
          }
        }
      } catch {
      }
      const basePayload = {
        user_id: user.id,
        email: verifiedEmail,
        shop_name: shopName,
        plan_name: "Trial",
        expires_at: expiresAt.toISOString(),
        is_blocked: false,
        status: "active",
        trial_ends_at: expiresAt.toISOString(),
        max_branches: 3,
        max_employees: 15,
        payment_history: [],
        created_at: now.toISOString(),
        updated_at: now.toISOString()
      };
      const insertRes = await effectiveAdminSupabase.from("subscriptions").insert(basePayload).select("*").maybeSingle();
      if (!insertRes.error && insertRes.data) {
        return res.status(201).json({ ok: true, subscription: insertRes.data, created: true });
      }
      if (insertRes.error?.code === "23505") {
        const reread = await effectiveAdminSupabase.from("subscriptions").select("*").eq("user_id", user.id).maybeSingle();
        if (!reread.error && reread.data) {
          return res.json({ ok: true, subscription: reread.data, created: false });
        }
      }
      if (insertRes.error && isMissingColumnError(insertRes.error)) {
        const legacyInsert = await effectiveAdminSupabase.from("subscriptions").insert({
          user_id: user.id,
          email: verifiedEmail,
          shop_name: shopName,
          plan_name: "Trial",
          expires_at: expiresAt.toISOString(),
          is_blocked: false,
          created_at: now.toISOString(),
          updated_at: now.toISOString()
        }).select("*").maybeSingle();
        if (!legacyInsert.error && legacyInsert.data) {
          return res.status(201).json({ ok: true, subscription: legacyInsert.data, created: true });
        }
        return res.status(500).json({ error: legacyInsert.error?.message || "Unable to create trial subscription." });
      }
      return res.status(500).json({ error: insertRes.error?.message || "Unable to create trial subscription." });
    } catch (err) {
      return res.status(500).json({
        error: err instanceof Error ? err.message : "Unable to ensure subscription."
      });
    }
  });
  app.get("/api/admin/subscriptions", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: "unauthorized_admin_access",
        severity: "critical",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/admin/subscriptions"
      });
      return res.status(403).json({ error: "Forbidden: explicit super_admin role required." });
    }
    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return res.status(503).json({ error: "Supabase client unavailable on server." });
    }
    const { data: subRows, error: subErr } = await client.from("subscriptions").select("*").order("created_at", { ascending: false });
    if (subErr) {
      return res.status(500).json({ error: subErr.message });
    }
    const subByUserId = new Map(
      (subRows || []).map((r) => [String(r.user_id), r])
    );
    const storeNameByUserId = /* @__PURE__ */ new Map();
    const empStatsByUserId = /* @__PURE__ */ new Map();
    const authUsersList = [];
    if (effectiveAdminSupabase) {
      const [usersRes, settingsRes, empPrimary] = await Promise.all([
        effectiveAdminSupabase.auth.admin.listUsers({ page: 1, perPage: 1e3 }),
        effectiveAdminSupabase.from("store_settings").select("user_id, store_name"),
        effectiveAdminSupabase.from("employees").select("id, user_id, role, is_active, pin_hash, pin_code")
      ]);
      if (!usersRes.error && Array.isArray(usersRes.data?.users)) {
        for (const u of usersRes.data.users) {
          authUsersList.push({
            id: u.id,
            email: (u.email || "").trim().toLowerCase(),
            shopName: typeof u.user_metadata?.shop_name === "string" && u.user_metadata.shop_name.trim() ? u.user_metadata.shop_name.trim() : void 0,
            createdAt: u.created_at || (/* @__PURE__ */ new Date()).toISOString(),
            lastSignInAt: u.last_sign_in_at || void 0
          });
        }
      }
      if (!settingsRes.error && Array.isArray(settingsRes.data)) {
        for (const row of settingsRes.data) {
          const uid = String(row.user_id || "");
          const sname = typeof row.store_name === "string" ? row.store_name.trim() : "";
          if (uid && sname) {
            storeNameByUserId.set(uid, sname);
          }
        }
      }
      let empRows = [];
      if (!empPrimary.error && Array.isArray(empPrimary.data)) {
        empRows = empPrimary.data;
      } else if (isMissingColumnError(empPrimary.error)) {
        const empLegacy = await effectiveAdminSupabase.from("employees").select("id, user_id, role, is_active, pin_code");
        if (!empLegacy.error && Array.isArray(empLegacy.data)) {
          empRows = empLegacy.data;
        }
      }
      for (const row of empRows) {
        const uid = String(row.user_id || "");
        if (!uid) continue;
        const curr = empStatsByUserId.get(uid) ?? {
          employeeCount: 0,
          activeEmployeeCount: 0,
          adminConfigured: false
        };
        curr.employeeCount += 1;
        const isActive = row.is_active !== false;
        if (isActive) curr.activeEmployeeCount += 1;
        if (normalizeEmployeeRole(row.role) === "admin" && isActive && rowHasConfiguredPin(row)) {
          curr.adminConfigured = true;
        }
        empStatsByUserId.set(uid, curr);
      }
    }
    const allUserIds = /* @__PURE__ */ new Set([
      ...subByUserId.keys(),
      ...authUsersList.map((u) => u.id)
    ]);
    const authByUserId = new Map(authUsersList.map((u) => [u.id, u]));
    const merged = Array.from(allUserIds).map((uid) => {
      const row = subByUserId.get(uid);
      const authU = authByUserId.get(uid);
      const empStats = empStatsByUserId.get(uid) ?? {
        employeeCount: 0,
        activeEmployeeCount: 0,
        adminConfigured: false
      };
      const overlay = unmigratedStatusOverlay.get(uid);
      const createdAt = String(row?.created_at || authU?.createdAt || (/* @__PURE__ */ new Date()).toISOString());
      const defaultTrialExpiry = new Date(
        new Date(createdAt).getTime() + 30 * 24 * 60 * 60 * 1e3
      ).toISOString();
      const rawStatus = typeof row?.status === "string" && ["active", "suspended", "blocked"].includes(row.status) ? row.status : overlay?.status;
      const isBlocked = Boolean(row?.is_blocked);
      const status = rawStatus === "suspended" ? "suspended" : rawStatus === "blocked" || isBlocked ? "blocked" : "active";
      return {
        user_id: uid,
        email: String(row?.email || authU?.email || ""),
        shop_name: storeNameByUserId.get(uid) || (row?.shop_name ? String(row.shop_name) : "") || authU?.shopName || "",
        plan_name: String(row?.plan_name || "30-Day Free Trial"),
        expires_at: String(row?.expires_at || defaultTrialExpiry),
        is_blocked: status !== "active" || isBlocked,
        status,
        suspended_reason: typeof row?.suspended_reason === "string" && row.suspended_reason || overlay?.suspendedReason || "",
        suspended_at: row?.suspended_at || overlay?.suspendedAt || null,
        trial_ends_at: row?.trial_ends_at || defaultTrialExpiry,
        max_branches: row?.max_branches ?? 3,
        max_employees: row?.max_employees ?? 15,
        payment_history: Array.isArray(row?.payment_history) ? row.payment_history : [],
        feature_flags: parseStoredFeatureFlags(row?.feature_flags),
        ai_daily_limit: row?.ai_daily_limit === null || row?.ai_daily_limit === void 0 ? null : Number.isFinite(Number(row.ai_daily_limit)) ? Number(row.ai_daily_limit) : null,
        employee_count: empStats.employeeCount,
        active_employee_count: empStats.activeEmployeeCount,
        admin_configured: empStats.adminConfigured,
        last_sign_in_at: authU?.lastSignInAt ?? null,
        created_at: createdAt,
        updated_at: row?.updated_at || createdAt
      };
    });
    merged.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    let dbAuditRows = [];
    const auditRes = await client.from("saas_audit_logs").select("*").order("created_at", { ascending: false }).limit(100);
    if (!auditRes.error && Array.isArray(auditRes.data)) {
      dbAuditRows = auditRes.data;
    }
    const seenIds = new Set(dbAuditRows.map((a) => a.id));
    const combinedLogs = [
      ...dbAuditRows,
      ...platformAuditMemoryLog.filter((a) => !seenIds.has(a.id))
    ].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 100);
    return res.json({ subscriptions: merged, auditLogs: combinedLogs });
  });
  app.get("/api/admin/audit-logs", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: "unauthorized_admin_access",
        severity: "critical",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/admin/audit-logs"
      });
      return res.status(403).json({ error: "Forbidden: explicit super_admin role required." });
    }
    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    let dbAuditRows = [];
    if (client) {
      const auditRes = await client.from("saas_audit_logs").select("*").order("created_at", { ascending: false }).limit(100);
      if (!auditRes.error && Array.isArray(auditRes.data)) {
        dbAuditRows = auditRes.data;
      }
    }
    const seenIds = new Set(dbAuditRows.map((a) => a.id));
    const combinedLogs = [
      ...dbAuditRows,
      ...platformAuditMemoryLog.filter((a) => !seenIds.has(a.id))
    ].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 100);
    return res.json({ auditLogs: combinedLogs });
  });
  app.post("/api/admin/subscriptions/:userId", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.ADMIN_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const isSuperAdmin = await verifySuperAdmin(user);
    if (!isSuperAdmin) {
      void securityMonitor.log({
        eventType: "unauthorized_admin_access",
        severity: "critical",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/admin/subscriptions/:userId",
        metadata: { targetUserId: String(req.params.userId || "").slice(0, 64) }
      });
      return res.status(403).json({ error: "Forbidden: explicit super_admin role required." });
    }
    const targetUserId = String(req.params.userId || "").trim();
    if (!targetUserId) {
      return res.status(400).json({ error: "Target userId is required." });
    }
    const {
      expiresAt,
      isBlocked,
      status,
      suspendedReason,
      planName,
      maxBranches,
      maxEmployees,
      paymentHistory,
      featureFlags,
      aiDailyLimit,
      actionLabel
    } = req.body;
    let validatedFeaturePatch;
    if (featureFlags !== void 0) {
      const checkedFlags = sanitizeFeatureFlagsPatch(featureFlags);
      if (!checkedFlags.ok) {
        return res.status(400).json({ error: checkedFlags.error });
      }
      validatedFeaturePatch = checkedFlags.patch;
    }
    let hasAiDailyLimitUpdate = false;
    let normalizedAiDailyLimit = null;
    if (aiDailyLimit !== void 0) {
      const checkedLimit = normalizeAiDailyLimit(aiDailyLimit);
      if (!checkedLimit.ok) {
        return res.status(400).json({ error: checkedLimit.error });
      }
      hasAiDailyLimitUpdate = true;
      normalizedAiDailyLimit = checkedLimit.value;
    }
    const normalizedStatus = status && ["active", "suspended", "blocked"].includes(status) ? status : typeof isBlocked === "boolean" ? isBlocked ? "blocked" : "active" : void 0;
    const effectiveBlocked = normalizedStatus !== void 0 ? normalizedStatus !== "active" : typeof isBlocked === "boolean" ? isBlocked : void 0;
    if (targetUserId === user.id && effectiveBlocked === true) {
      return res.status(400).json({
        error: "Cannot suspend or block the active platform Super Admin account."
      });
    }
    const client = effectiveAdminSupabase ?? createUserScopedSupabase(user.jwt);
    if (!client) {
      return res.status(503).json({ error: "Supabase client unavailable on server." });
    }
    const existingSubRes = await client.from("subscriptions").select("*").eq("user_id", targetUserId).maybeSingle();
    const existingRow = existingSubRes.data ?? null;
    const prevOverlay = unmigratedStatusOverlay.get(targetUserId);
    const previousStatus = typeof existingRow?.status === "string" ? existingRow.status : existingRow?.is_blocked ? prevOverlay?.status || "blocked" : "active";
    const previousFeatureFlags = parseStoredFeatureFlags(existingRow?.feature_flags);
    const previousAiDailyLimit = existingRow?.ai_daily_limit === null || existingRow?.ai_daily_limit === void 0 ? null : Number.isFinite(Number(existingRow.ai_daily_limit)) ? Number(existingRow.ai_daily_limit) : null;
    let targetEmail = String(existingRow?.email || "");
    let targetShopName = String(existingRow?.shop_name || "");
    if ((!targetEmail || !targetShopName) && effectiveAdminSupabase) {
      const authLookup = await effectiveAdminSupabase.auth.admin.getUserById(targetUserId);
      if (!authLookup.error && authLookup.data?.user) {
        targetEmail = targetEmail || (authLookup.data.user.email || "").toLowerCase();
        targetShopName = targetShopName || String(authLookup.data.user.user_metadata?.shop_name || "");
      }
    }
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const defaultExpiry = new Date(Date.now() + 30 * 24 * 60 * 60 * 1e3).toISOString();
    const payload = {
      updated_at: nowIso
    };
    if (typeof expiresAt === "string" && !Number.isNaN(Date.parse(expiresAt))) {
      payload.expires_at = expiresAt;
    }
    if (typeof effectiveBlocked === "boolean") {
      payload.is_blocked = effectiveBlocked;
    }
    if (normalizedStatus) {
      payload.status = normalizedStatus;
      payload.suspended_at = normalizedStatus === "active" ? null : nowIso;
      payload.suspended_reason = normalizedStatus === "active" ? "" : String(suspendedReason || "").trim();
      if (normalizedStatus === "active") {
        unmigratedStatusOverlay.delete(targetUserId);
      } else {
        unmigratedStatusOverlay.set(targetUserId, {
          status: normalizedStatus,
          suspendedReason: String(suspendedReason || "").trim(),
          suspendedAt: nowIso
        });
      }
    }
    if (typeof planName === "string" && planName.trim()) {
      payload.plan_name = planName.trim();
    }
    if (typeof maxBranches === "number" && Number.isFinite(maxBranches) && maxBranches >= 1) {
      payload.max_branches = Math.floor(maxBranches);
    }
    if (typeof maxEmployees === "number" && Number.isFinite(maxEmployees) && maxEmployees >= 1) {
      payload.max_employees = Math.floor(maxEmployees);
    }
    if (Array.isArray(paymentHistory)) {
      payload.payment_history = paymentHistory;
    }
    let nextFeatureFlags = previousFeatureFlags;
    if (validatedFeaturePatch !== void 0) {
      nextFeatureFlags = { ...previousFeatureFlags, ...validatedFeaturePatch };
      payload.feature_flags = nextFeatureFlags;
    }
    const nextAiDailyLimit = hasAiDailyLimitUpdate ? normalizedAiDailyLimit : previousAiDailyLimit;
    if (hasAiDailyLimitUpdate) {
      payload.ai_daily_limit = normalizedAiDailyLimit;
    }
    const writeSubscriptionCompat = async (fields) => {
      const optionalCols = [
        "status",
        "suspended_at",
        "suspended_reason",
        "max_branches",
        "max_employees",
        "payment_history",
        "feature_flags",
        "ai_daily_limit"
      ];
      let candidate = { ...fields };
      for (let attempt = 0; attempt <= optionalCols.length; attempt++) {
        const op = existingRow ? await client.from("subscriptions").update(candidate).eq("user_id", targetUserId) : await client.from("subscriptions").upsert(
          {
            user_id: targetUserId,
            email: targetEmail || "owner@store.local",
            shop_name: targetShopName,
            plan_name: String(candidate.plan_name || "30-Day Free Trial"),
            expires_at: String(candidate.expires_at || defaultExpiry),
            is_blocked: Boolean(candidate.is_blocked ?? false),
            created_at: nowIso,
            ...candidate
          },
          { onConflict: "user_id" }
        );
        if (!op.error) return { error: null };
        if (!isMissingColumnError(op.error)) return { error: op.error };
        const msg = op.error.message || "";
        const matchedCol = optionalCols.find(
          (col) => col in candidate && new RegExp(`\\b${col}\\b`, "i").test(msg)
        );
        if (matchedCol) {
          const nextCandidate = { ...candidate };
          delete nextCandidate[matchedCol];
          candidate = nextCandidate;
        } else {
          const coreOnly = {
            updated_at: nowIso
          };
          if ("expires_at" in candidate) coreOnly.expires_at = candidate.expires_at;
          if ("is_blocked" in candidate) coreOnly.is_blocked = candidate.is_blocked;
          if ("plan_name" in candidate) coreOnly.plan_name = candidate.plan_name;
          candidate = coreOnly;
        }
      }
      return { error: null };
    };
    const writeRes = await writeSubscriptionCompat(payload);
    if (writeRes.error) {
      return res.status(500).json({ error: writeRes.error.message });
    }
    const nextStatusLabel = normalizedStatus ?? (effectiveBlocked === true ? "blocked" : effectiveBlocked === false ? "active" : previousStatus);
    const flagDiffs = validatedFeaturePatch !== void 0 ? formatFeatureFlagsDiff(previousFeatureFlags, nextFeatureFlags) : [];
    const aiLimitDiff = hasAiDailyLimitUpdate ? formatAiDailyLimitDiff(previousAiDailyLimit, nextAiDailyLimit) : null;
    const derivedAction = actionLabel || (normalizedStatus === "suspended" ? "shop_suspended" : normalizedStatus === "blocked" ? "shop_blocked" : normalizedStatus === "active" && previousStatus !== "active" ? "shop_activated" : flagDiffs.length > 0 || aiLimitDiff ? "feature_entitlements_updated" : "subscription_updated");
    const auditEntry = await recordSaasAuditLog(client, {
      actor_user_id: user.id,
      actor_email: user.email,
      target_user_id: targetUserId,
      target_email: targetEmail,
      target_shop_name: targetShopName || targetEmail,
      action: derivedAction,
      previous_status: previousStatus,
      new_status: nextStatusLabel,
      details: [
        planName ? `Plan: ${planName}` : null,
        expiresAt ? `Expires: ${expiresAt.slice(0, 10)}` : null,
        suspendedReason ? `Reason: ${suspendedReason}` : null,
        flagDiffs.length > 0 ? `Features: ${flagDiffs.join(", ")}` : null,
        aiLimitDiff
      ].filter(Boolean).join(" \u2022 ") || `Updated status to ${nextStatusLabel}`
    });
    return res.json({
      ok: true,
      auditLog: auditEntry,
      featureFlags: nextFeatureFlags,
      aiDailyLimit: nextAiDailyLimit
    });
  });
  app.get("/api/staff/bootstrap-status", async (req, res) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    const userClient = createUserScopedSupabase(user.jwt);
    if (!userClient && !effectiveAdminSupabase) {
      return res.status(503).json({ ok: false, error: "Supabase client unavailable." });
    }
    const userLookup = userClient ? await selectEmployeesWithSchemaFallback(userClient, user.id) : null;
    let effectiveRows = userLookup?.rows ?? [];
    let supportsPinHashColumn = userLookup?.supportsPinHashColumn ?? false;
    let source = "user_rls";
    const rlsReadable = Boolean(userLookup && !userLookup.error);
    const rlsError = userLookup?.error?.message ?? null;
    if ((!userLookup || userLookup.error) && effectiveAdminSupabase) {
      const adminLookup = await selectEmployeesWithSchemaFallback(effectiveAdminSupabase, user.id);
      if (adminLookup.error) {
        return res.status(500).json({ ok: false, error: adminLookup.error.message });
      }
      effectiveRows = adminLookup.rows;
      supportsPinHashColumn = adminLookup.supportsPinHashColumn;
      source = "service_role_scoped";
    } else if (userLookup?.error) {
      return res.status(500).json({ ok: false, error: userLookup.error.message });
    }
    const employees = effectiveRows.map((row) => {
      const pinState = classifyPinState(row);
      const isDemoFixturePin = pinState === "demo_fixture";
      return {
        id: String(row.id),
        name: String(row.name || ""),
        phone: String(row.phone || ""),
        role: normalizeEmployeeRole(row.role),
        hasPin: !isDemoFixturePin && rowHasConfiguredPin(row),
        isDemoFixturePin,
        pinState,
        isActive: row.is_active !== false,
        createdAt: String(row.created_at || "")
      };
    });
    const adminConfigured = employees.some(
      (emp) => emp.role === "admin" && emp.isActive && emp.hasPin && !emp.isDemoFixturePin
    );
    return res.json({
      ok: true,
      userId: user.id,
      source,
      rlsReadable,
      rlsError,
      supportsPinHashColumn,
      employeeCount: employees.length,
      hasConfiguredAdmin: adminConfigured,
      needsInitialAdminSetup: !adminConfigured,
      employees
    });
  });
  app.post("/api/staff/bootstrap-admin", async (req, res) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    const body = req.body;
    const cleanName = String(body.name || "").trim();
    const cleanPhone = String(body.phone || "").trim();
    const cleanPin = String(body.pin || "").trim();
    if (!cleanName || cleanName.length > 80) {
      return res.status(400).json({ ok: false, error: "Valid Admin name (1-80 characters) is required." });
    }
    if (!isValidPinFormat(cleanPin)) {
      return res.status(400).json({ ok: false, error: "PIN must be exactly 4 numeric digits." });
    }
    if (isStoredPinHash(cleanPin)) {
      return res.status(400).json({ ok: false, error: "Send raw 4-digit PIN only over TLS; never pass precomputed hash." });
    }
    const userClient = createUserScopedSupabase(user.jwt);
    const dbClient = effectiveAdminSupabase ?? userClient;
    if (!userClient || !dbClient) {
      return res.status(503).json({ ok: false, error: "Supabase client unavailable." });
    }
    const existingLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id);
    if (existingLookup.error) {
      return res.status(500).json({ ok: false, error: existingLookup.error.message });
    }
    const existingRows = existingLookup.rows;
    const alreadyConfigured = existingRows.some(
      (r) => normalizeEmployeeRole(r.role) === "admin" && r.is_active !== false && rowHasConfiguredPin(r)
    );
    if (alreadyConfigured) {
      return res.status(409).json({
        ok: false,
        error: "An active Store Admin PIN is already configured. Sign in with your Admin PIN to manage staff."
      });
    }
    const unconfiguredAdmin = existingRows.find(
      (r) => normalizeEmployeeRole(r.role) === "admin" && r.is_active !== false && !rowHasConfiguredPin(r)
    );
    const targetEmployeeId = typeof unconfiguredAdmin?.id === "string" && unconfiguredAdmin.id ? unconfiguredAdmin.id : `${user.id.slice(0, 8)}-emp-admin`;
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const createdAt = typeof unconfiguredAdmin?.created_at === "string" && unconfiguredAdmin.created_at ? unconfiguredAdmin.created_at : nowIso;
    const { error: setRpcErr } = await userClient.rpc("set_staff_pin", {
      p_employee_id: targetEmployeeId,
      p_name: cleanName,
      p_role: "admin",
      p_phone: cleanPhone,
      p_pin: cleanPin,
      p_is_active: true
    });
    if (!setRpcErr) {
      const { data: verifyData, error: verifyRpcErr } = await userClient.rpc("verify_staff_pin", {
        p_pin: cleanPin,
        p_employee_id: targetEmployeeId
      });
      const verified = verifyData || {};
      const jti = import_node_crypto5.default.randomBytes(16).toString("hex");
      let signedToken;
      try {
        signedToken = signStaffToken({
          uid: user.id,
          shop: user.id,
          empId: targetEmployeeId,
          role: "admin",
          exp: Date.now() + resolveStaffSessionTtlMs(),
          jti
        });
      } catch (err) {
        if (err instanceof MissingSecuritySecretError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            error: "Staff session signing secret is not configured on the server."
          });
        }
        throw err;
      }
      if (!verifyRpcErr && verified.ok && verified.token && verified.expiresAt) {
        if (effectiveAdminSupabase) {
          try {
            await effectiveAdminSupabase.from("staff_sessions").update({
              jti,
              ip_hash: hashIdentifier(getClientIp(req)),
              user_agent_hash: hashIdentifier(req.header("user-agent") || "")
            }).eq("token", verified.token).eq("user_id", user.id);
          } catch {
          }
        }
        return res.json({
          ok: true,
          employee: {
            id: targetEmployeeId,
            name: cleanName,
            phone: cleanPhone,
            role: "admin",
            hasPin: true,
            isActive: true,
            createdAt
          },
          session: {
            token: verified.token,
            employeeId: targetEmployeeId,
            role: "admin",
            expiresAt: verified.expiresAt,
            signedToken
          }
        });
      }
    }
    const canFallback = !setRpcErr || isRpcMissingError(setRpcErr.message) || setRpcErr.code === "42501" && Boolean(effectiveAdminSupabase);
    if (!canFallback) {
      const status = setRpcErr?.code === "42501" ? 403 : 400;
      return res.status(status).json({ ok: false, error: setRpcErr?.message || "Unable to create initial Admin." });
    }
    const pbkdf2Hash = await hashPinAsync(cleanPin);
    let upsertErr = null;
    if (existingLookup.supportsPinHashColumn) {
      const resUp = await dbClient.from("employees").upsert(
        {
          id: targetEmployeeId,
          user_id: user.id,
          name: cleanName,
          phone: cleanPhone,
          role: "admin",
          pin_code: REDACTED_PIN_SENTINEL,
          pin_hash: pbkdf2Hash,
          pin_updated_at: nowIso,
          is_active: true,
          created_at: createdAt
        },
        { onConflict: "id" }
      );
      upsertErr = resUp.error;
    }
    if (!existingLookup.supportsPinHashColumn || isMissingColumnError(upsertErr)) {
      const legacyUp = await dbClient.from("employees").upsert(
        {
          id: targetEmployeeId,
          user_id: user.id,
          name: cleanName,
          phone: cleanPhone,
          role: "admin",
          pin_code: pbkdf2Hash,
          is_active: true,
          created_at: createdAt
        },
        { onConflict: "id" }
      );
      upsertErr = legacyUp.error;
    }
    if (upsertErr) {
      return res.status(upsertErr.code === "42501" ? 403 : 400).json({
        ok: false,
        error: upsertErr.message
      });
    }
    let issued;
    try {
      issued = await issueFallbackStaffToken(user.id, targetEmployeeId, "admin", req);
    } catch (err) {
      if (err instanceof MissingSecuritySecretError) {
        return res.status(503).json({
          ok: false,
          code: err.code,
          error: "Staff session signing secret is not configured on the server."
        });
      }
      throw err;
    }
    return res.json({
      ok: true,
      employee: {
        id: targetEmployeeId,
        name: cleanName,
        phone: cleanPhone,
        role: "admin",
        hasPin: true,
        isActive: true,
        createdAt
      },
      session: {
        token: issued.token,
        employeeId: targetEmployeeId,
        role: "admin",
        expiresAt: issued.expiresAt,
        signedToken: issued.signedToken
      }
    });
  });
  app.post("/api/staff/verify-pin", async (req, res) => {
    const ip = getClientIp(req);
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.STAFF_PIN, `${user.id}:${ip}`, user.id)) {
      return;
    }
    const pinLockConfig = resolveStaffPinLockoutConfig();
    const { pin, employeeId } = req.body;
    const pinLockKeyScoped = `staff:${user.id}|${String(employeeId || "any")}`;
    const pinLockKeyIp = `staff_ip:${user.id}|${String(employeeId || "any")}|${ip}`;
    const [scopedPinLock, ipPinLock] = await Promise.all([
      staffPinLockout.getStatus(pinLockKeyScoped, pinLockConfig),
      staffPinLockout.getStatus(pinLockKeyIp, pinLockConfig)
    ]);
    const pinLockStatus = scopedPinLock.locked ? scopedPinLock : ipPinLock;
    if (pinLockStatus.locked) {
      res.setHeader("Retry-After", String(Math.max(1, pinLockStatus.retryAfterSeconds)));
      void securityMonitor.log({
        eventType: "staff_pin_lockout",
        severity: "warning",
        userId: user.id,
        ip,
        route: "/api/staff/verify-pin",
        metadata: { retryAfterSeconds: pinLockStatus.retryAfterSeconds }
      });
      return res.status(429).json({
        ok: false,
        code: "STAFF_PIN_LOCKED",
        retryAfterSeconds: pinLockStatus.retryAfterSeconds,
        error: `Too many incorrect staff PIN attempts. Wait ${pinLockStatus.retryAfterSeconds}s and try again.`
      });
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        error: opAccess.status === "suspended" ? "This store subscription is currently suspended. POS access is paused while all shop records remain preserved." : "This store account is blocked. Contact platform support while your shop records remain preserved."
      });
    }
    const cleanPin = String(pin || "").trim();
    if (!isValidPinFormat(cleanPin)) {
      return res.status(400).json({ ok: false, error: "PIN must be exactly 4 numeric digits." });
    }
    const userClient = createUserScopedSupabase(user.jwt);
    if (!userClient) {
      return res.status(503).json({ ok: false, error: "Supabase client unavailable." });
    }
    const { data, error } = await userClient.rpc("verify_staff_pin", {
      p_pin: cleanPin,
      p_employee_id: employeeId || null
    });
    const result = data || {};
    if (!error && result.ok && result.token && result.employeeId && result.role) {
      const jti = import_node_crypto5.default.randomBytes(16).toString("hex");
      let signedToken;
      try {
        signedToken = signStaffToken({
          uid: user.id,
          shop: user.id,
          empId: result.employeeId,
          role: result.role,
          exp: Date.now() + resolveStaffSessionTtlMs(),
          jti
        });
      } catch (err) {
        if (err instanceof MissingSecuritySecretError) {
          return res.status(503).json({
            ok: false,
            code: err.code,
            error: "Staff session signing secret is not configured on the server."
          });
        }
        throw err;
      }
      if (effectiveAdminSupabase) {
        try {
          await effectiveAdminSupabase.from("staff_sessions").update({
            jti,
            ip_hash: hashIdentifier(ip),
            user_agent_hash: hashIdentifier(req.header("user-agent") || "")
          }).eq("token", result.token).eq("user_id", user.id);
        } catch {
        }
      }
      await Promise.all([
        staffPinLockout.clear(pinLockKeyScoped),
        staffPinLockout.clear(pinLockKeyIp)
      ]);
      return res.json({
        ok: true,
        token: result.token,
        employeeId: result.employeeId,
        name: result.name,
        role: result.role,
        expiresAt: result.expiresAt,
        signedToken
      });
    }
    const dbClient = effectiveAdminSupabase ?? userClient;
    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id, {
      employeeId: employeeId || void 0,
      activeOnly: true
    });
    for (const row of empLookup.rows) {
      const storedHash = typeof row.pin_hash === "string" ? row.pin_hash.trim() : "";
      const storedPinCode = typeof row.pin_code === "string" ? row.pin_code.trim() : "";
      const hashCandidate = storedHash.startsWith("pbkdf2_sha256$") ? storedHash : storedPinCode.startsWith("pbkdf2_sha256$") ? storedPinCode : "";
      const hashMatches = hashCandidate ? await verifyPinHashAsync(cleanPin, hashCandidate) : isValidPinFormat(storedPinCode) && timingSafePinEquals(cleanPin, storedPinCode);
      if (hashMatches) {
        const empId = String(row.id);
        const empRole = row.role;
        const empName = String(row.name || "");
        let issued;
        try {
          issued = await issueFallbackStaffToken(user.id, empId, empRole, req);
        } catch (err) {
          if (err instanceof MissingSecuritySecretError) {
            return res.status(503).json({
              ok: false,
              code: err.code,
              error: "Staff session signing secret is not configured on the server."
            });
          }
          throw err;
        }
        await Promise.all([
          staffPinLockout.clear(pinLockKeyScoped),
          staffPinLockout.clear(pinLockKeyIp)
        ]);
        return res.json({
          ok: true,
          token: issued.token,
          employeeId: empId,
          name: empName,
          role: empRole,
          expiresAt: issued.expiresAt,
          signedToken: issued.signedToken
        });
      }
    }
    if (error && !isRpcMissingError(error.message)) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    const [nextScopedPinLock, nextIpPinLock] = await Promise.all([
      staffPinLockout.recordFailure(pinLockKeyScoped, pinLockConfig),
      staffPinLockout.recordFailure(pinLockKeyIp, pinLockConfig)
    ]);
    const nextPinLock = nextScopedPinLock.locked ? nextScopedPinLock : nextIpPinLock;
    void securityMonitor.log({
      eventType: nextPinLock.locked ? "staff_pin_lockout" : "staff_pin_failed",
      severity: "warning",
      userId: user.id,
      ip,
      route: "/api/staff/verify-pin",
      metadata: {
        employeeId: employeeId ? String(employeeId).slice(0, 64) : "any",
        attempts: nextPinLock.attempts,
        locked: nextPinLock.locked
      }
    });
    if (nextPinLock.locked) {
      res.setHeader("Retry-After", String(Math.max(1, nextPinLock.retryAfterSeconds)));
      return res.status(429).json({
        ok: false,
        code: "STAFF_PIN_LOCKED",
        retryAfterSeconds: nextPinLock.retryAfterSeconds,
        error: `Too many incorrect staff PIN attempts. Wait ${nextPinLock.retryAfterSeconds}s and try again.`
      });
    }
    return res.status(401).json({
      ok: false,
      error: result.error || "Invalid or inactive staff PIN."
    });
  });
  app.post("/api/staff/logout", async (req, res) => {
    const user = await authenticateReq(req);
    const token = (req.header("x-staff-session") || "").trim();
    if (!user) {
      res.setHeader("Set-Cookie", clearSecureStaffCookie(req.secure || req.header("x-forwarded-proto") === "https"));
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    if (token) {
      const decoded = decodeStaffTokenUnverifiedForRevocation(token);
      if (decoded && decoded.uid === user.id) {
        sessionRevocations.revokeToken(token, decoded.jti, decoded.exp);
      } else {
        sessionRevocations.revokeToken(token, void 0, Date.now() + resolveStaffSessionTtlMs());
      }
      if (effectiveAdminSupabase) {
        const revokedAtIso = (/* @__PURE__ */ new Date()).toISOString();
        try {
          await effectiveAdminSupabase.from("staff_sessions").update({ revoked_at: revokedAtIso, revoked_reason: "logout" }).eq("token", token).eq("user_id", user.id);
        } catch {
        }
        if (decoded && decoded.uid === user.id && decoded.jti) {
          try {
            await effectiveAdminSupabase.from("staff_sessions").update({ revoked_at: revokedAtIso, revoked_reason: "logout" }).eq("jti", decoded.jti).eq("user_id", user.id);
          } catch {
          }
        }
      }
      void securityMonitor.log({
        eventType: "session_revoked",
        severity: "info",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/staff/logout",
        metadata: { scope: "single_session" }
      });
    }
    res.setHeader("Set-Cookie", clearSecureStaffCookie(req.secure || req.header("x-forwarded-proto") === "https"));
    return res.json({ ok: true });
  });
  app.post("/api/staff/sessions/revoke-all", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.SECURITY_API, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== "admin") {
      void securityMonitor.log({
        eventType: "unauthorized_admin_access",
        severity: "critical",
        userId: user.id,
        ip: getClientIp(req),
        route: "/api/staff/sessions/revoke-all",
        metadata: { role: staff.role || "none" }
      });
      return res.status(403).json({ ok: false, error: "Only an Admin can revoke staff sessions." });
    }
    const employeeId = typeof req.body?.employeeId === "string" && req.body.employeeId.trim() ? req.body.employeeId.trim() : null;
    if (employeeId) {
      sessionRevocations.revokeAllForEmployee(user.id, employeeId);
    } else {
      sessionRevocations.revokeAllForUser(user.id);
    }
    if (effectiveAdminSupabase) {
      try {
        let query = effectiveAdminSupabase.from("staff_sessions").update({ revoked_at: (/* @__PURE__ */ new Date()).toISOString(), revoked_reason: "admin_revoke_all" }).eq("user_id", user.id);
        if (employeeId) {
          query = query.eq("employee_id", employeeId);
        }
        await query;
      } catch {
      }
    }
    void securityMonitor.log({
      eventType: "session_revoked",
      severity: "info",
      userId: user.id,
      ip: getClientIp(req),
      route: "/api/staff/sessions/revoke-all",
      metadata: { scope: employeeId ? "employee" : "all_shop_sessions" }
    });
    return res.json({ ok: true, scope: employeeId ? "employee" : "all_shop_sessions" });
  });
  app.post("/api/staff/owner-session", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        error: opAccess.status === "suspended" ? "This store subscription is currently suspended. POS access is paused while all shop records remain preserved." : "This store account is blocked. Contact platform support while your shop records remain preserved."
      });
    }
    const pinLockEnabled = await checkStaffPinLockEnabled(user);
    if (pinLockEnabled) {
      return res.status(403).json({
        ok: false,
        error: "Staff PIN lock is enabled for this store. Unlock with your 4-digit staff PIN."
      });
    }
    if (options?.ownerStaffSessionIssueOverride) {
      const issuedOverride = await options.ownerStaffSessionIssueOverride(user);
      return res.json({ ok: true, session: issuedOverride });
    }
    const userClient = createUserScopedSupabase(user.jwt);
    const dbClient = effectiveAdminSupabase ?? userClient;
    if (!dbClient) {
      const expiresAt = new Date(Date.now() + 12 * 60 * 60 * 1e3).toISOString();
      const signedToken = signStaffToken({
        uid: user.id,
        empId: `${user.id.slice(0, 8)}-owner`,
        role: "admin",
        exp: Date.now() + 12 * 60 * 60 * 1e3
      });
      return res.json({
        ok: true,
        session: {
          token: signedToken,
          employeeId: `${user.id.slice(0, 8)}-owner`,
          role: "admin",
          expiresAt,
          signedToken
        }
      });
    }
    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id, {
      activeOnly: true
    });
    if (empLookup.error) {
      return res.status(500).json({ ok: false, error: empLookup.error.message });
    }
    const activeAdminRow = empLookup.rows.find(
      (r) => normalizeEmployeeRole(r.role) === "admin"
    );
    if (!activeAdminRow) {
      return res.json({ ok: true, session: null });
    }
    const empId = String(activeAdminRow.id);
    const issued = await issueFallbackStaffToken(user.id, empId, "admin", req, effectiveAdminSupabase);
    return res.json({
      ok: true,
      session: {
        token: issued.token,
        employeeId: empId,
        role: "admin",
        expiresAt: issued.expiresAt,
        signedToken: issued.signedToken
      }
    });
  });
  app.post("/api/staff/save-employee", async (req, res) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const opAccess = await checkTenantOperationalAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        error: opAccess.status === "suspended" ? "Store access is suspended. Staff changes are disabled while records remain preserved." : "Store account is blocked."
      });
    }
    const staffToken = (req.header("x-staff-session") || "").trim();
    const userClient = createUserScopedSupabase(user.jwt, staffToken || null);
    if (!userClient) {
      return res.status(503).json({ error: "Supabase client unavailable." });
    }
    const body = req.body;
    if (!body.id || !body.name || !body.role) {
      return res.status(400).json({ error: "Employee id, name, and role are required." });
    }
    if (!["admin", "manager", "cashier"].includes(body.role)) {
      return res.status(400).json({ error: "Invalid employee role." });
    }
    if (body.pin && body.pin !== REDACTED_PIN_SENTINEL && !isValidPinFormat(body.pin)) {
      return res.status(400).json({ error: "PIN must be exactly 4 numeric digits." });
    }
    if (body.pin && isStoredPinHash(body.pin)) {
      return res.status(400).json({ error: "Send raw 4-digit PIN only over TLS; never pass precomputed hash." });
    }
    const { data, error } = await userClient.rpc("set_staff_pin", {
      p_employee_id: body.id,
      p_name: body.name,
      p_role: body.role,
      p_phone: body.phone || "",
      p_pin: body.pin && body.pin !== REDACTED_PIN_SENTINEL ? body.pin : null,
      p_is_active: typeof body.isActive === "boolean" ? body.isActive : true
    });
    if (!error) {
      return res.json(data || { ok: true });
    }
    const allowUnlockedOwnerFallback = error.code === "42501" && !staffToken && !await checkStaffPinLockEnabled(user) && Boolean(effectiveAdminSupabase);
    if (!isRpcMissingError(error.message) && !allowUnlockedOwnerFallback) {
      const status = error.code === "42501" ? 403 : error.code === "23505" ? 409 : 400;
      return res.status(status).json({ error: error.message });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== "admin") {
      return res.status(403).json({ error: "Only an authenticated Admin can manage staff accounts." });
    }
    const dbClient = effectiveAdminSupabase ?? userClient;
    const empLookup = await selectEmployeesWithSchemaFallback(dbClient, user.id);
    if (empLookup.error) {
      return res.status(500).json({ error: empLookup.error.message });
    }
    const existingList = empLookup.rows;
    const existingRow = existingList.find((r) => String(r.id) === body.id);
    const cleanPin = body.pin && body.pin !== REDACTED_PIN_SENTINEL ? body.pin.trim() : "";
    if (!existingRow && !cleanPin) {
      return res.status(400).json({ error: "A 4-digit PIN is required when adding a new employee." });
    }
    if (cleanPin) {
      for (const other of existingList) {
        if (String(other.id) !== body.id) {
          const otherHash = typeof other.pin_hash === "string" && other.pin_hash.startsWith("pbkdf2_sha256$") ? other.pin_hash : typeof other.pin_code === "string" && other.pin_code.startsWith("pbkdf2_sha256$") ? other.pin_code : "";
          if (otherHash && await verifyPinHashAsync(cleanPin, otherHash)) {
            return res.status(409).json({ error: "This 4-digit PIN is already assigned to another staff member." });
          }
          if (!otherHash && typeof other.pin_code === "string" && isValidPinFormat(other.pin_code) && timingSafePinEquals(cleanPin, other.pin_code.trim())) {
            return res.status(409).json({ error: "This 4-digit PIN is already assigned to another staff member." });
          }
        }
      }
    }
    const existingHash = typeof existingRow?.pin_hash === "string" && existingRow.pin_hash ? existingRow.pin_hash : typeof existingRow?.pin_code === "string" ? existingRow.pin_code : void 0;
    const nextHash = cleanPin ? await hashPinAsync(cleanPin) : existingHash;
    let upsertErr = null;
    if (empLookup.supportsPinHashColumn) {
      const payload = {
        id: body.id,
        user_id: user.id,
        name: body.name.trim(),
        phone: (body.phone || "").trim(),
        role: body.role,
        pin_code: REDACTED_PIN_SENTINEL,
        is_active: typeof body.isActive === "boolean" ? body.isActive : true
      };
      if (nextHash) {
        payload.pin_hash = nextHash;
        payload.pin_updated_at = (/* @__PURE__ */ new Date()).toISOString();
      }
      const resUp = await dbClient.from("employees").upsert(payload, { onConflict: "id" });
      upsertErr = resUp.error;
    }
    if (!empLookup.supportsPinHashColumn || isMissingColumnError(upsertErr)) {
      const legacyPayload = {
        id: body.id,
        user_id: user.id,
        name: body.name.trim(),
        phone: (body.phone || "").trim(),
        role: body.role,
        pin_code: nextHash || REDACTED_PIN_SENTINEL,
        is_active: typeof body.isActive === "boolean" ? body.isActive : true
      };
      const legacyUp = await dbClient.from("employees").upsert(legacyPayload, { onConflict: "id" });
      upsertErr = legacyUp.error;
    }
    if (upsertErr) {
      return res.status(upsertErr.code === "42501" ? 403 : 400).json({ error: upsertErr.message });
    }
    return res.json({ ok: true, id: body.id, role: body.role, hasPin: Boolean(nextHash) });
  });
  app.delete("/api/staff/:id", async (req, res) => {
    const user = await authenticateSupabaseRequest(req);
    if (!user) {
      return res.status(401).json({ error: "Authentication required." });
    }
    const opAccess = await checkTenantOperationalAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        error: opAccess.status === "suspended" ? "Store access is suspended. Staff changes are disabled while records remain preserved." : "Store account is blocked."
      });
    }
    const staffToken = (req.header("x-staff-session") || "").trim();
    const userClient = createUserScopedSupabase(user.jwt, staffToken || null);
    if (!userClient) {
      return res.status(503).json({ error: "Supabase client unavailable." });
    }
    const targetId = String(req.params.id || "").trim();
    const { data, error } = await userClient.rpc("delete_staff_member", {
      p_employee_id: targetId
    });
    if (!error) {
      return res.json(data || { ok: true });
    }
    const allowUnlockedOwnerDeleteFallback = error.code === "42501" && !staffToken && !await checkStaffPinLockEnabled(user) && Boolean(effectiveAdminSupabase);
    if (!isRpcMissingError(error.message) && !allowUnlockedOwnerDeleteFallback) {
      const status = error.code === "42501" ? 403 : 400;
      return res.status(status).json({ error: error.message });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (staff.role !== "admin") {
      return res.status(403).json({ error: "Only an authenticated Admin can remove staff accounts." });
    }
    const dbClient = effectiveAdminSupabase ?? userClient;
    const { error: delErr } = await dbClient.from("employees").delete().eq("id", targetId).eq("user_id", user.id);
    if (delErr) {
      return res.status(400).json({ error: delErr.message });
    }
    return res.json({ ok: true });
  });
  app.post("/api/rbac/authorize", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ allowed: false, error: "Authentication required." });
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        allowed: false,
        error: opAccess.status === "suspended" ? "Store access is currently suspended. POS billing is disabled while all shop records remain preserved." : "Store account is blocked."
      });
    }
    const { action } = req.body;
    if (!action) {
      return res.status(400).json({ allowed: false, error: "Action parameter is required." });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        allowed: false,
        error: "Verified staff PIN session is required."
      });
    }
    const dbCustomPermissions = sanitizeCustomPermissions(
      "customPermissions" in staff ? staff.customPermissions : []
    );
    if (!hasRolePermission(staff.role, action, dbCustomPermissions)) {
      return res.status(403).json({
        allowed: false,
        role: staff.role,
        error: `Role '${staff.role}' is not authorized to perform '${action}'.`
      });
    }
    return res.json({ allowed: true, role: staff.role, employeeId: staff.employeeId });
  });
  app.post("/api/whatsapp/send", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ delivered: false, configured: false, error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.WHATSAPP_SEND, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        delivered: false,
        configured: false,
        code: opAccess.expired ? "SUBSCRIPTION_EXPIRED" : "STORE_ACCESS_RESTRICTED",
        error: opAccess.expired ? opAccess.reason || "Subscription expired." : "Store access is suspended or blocked."
      });
    }
    try {
      const entitlements = await getTenantEntitlements(user);
      if (!isFeatureEnabled(entitlements.featureFlags, "whatsapp")) {
        return res.status(403).json({
          delivered: false,
          configured: false,
          code: "FEATURE_DISABLED",
          feature: "whatsapp",
          error: "WhatsApp messaging is disabled for this shop."
        });
      }
    } catch {
      return res.status(503).json({
        delivered: false,
        configured: false,
        code: "ENTITLEMENTS_UNAVAILABLE",
        retryable: true,
        error: "Unable to verify WhatsApp feature access. Please retry."
      });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        delivered: false,
        configured: false,
        error: "Verified staff PIN session is required."
      });
    }
    if (!hasRolePermission(staff.role, "whatsapp.send")) {
      return res.status(403).json({
        delivered: false,
        configured: false,
        error: "Not authorized to dispatch WhatsApp messages."
      });
    }
    const { phone, to, text, message } = req.body;
    const digits = String(phone || to || "").replace(/[^\d]/g, "");
    const normalizedPhone = digits.startsWith("0") && digits.length >= 10 ? `92${digits.slice(1)}` : digits;
    const messageBody = String(text || message || "").trim();
    if (normalizedPhone.length < 10 || !messageBody) {
      return res.status(400).json({
        delivered: false,
        configured: Boolean(WHATSAPP_ACCESS_TOKEN && WHATSAPP_PHONE_NUMBER_ID),
        error: "Valid recipient phone number and non-empty message text are required."
      });
    }
    if (!WHATSAPP_ACCESS_TOKEN || !WHATSAPP_PHONE_NUMBER_ID) {
      return res.status(200).json({
        delivered: false,
        configured: false,
        error: "WhatsApp Cloud API credentials are not configured on the server. Use manual WhatsApp share fallback."
      });
    }
    try {
      const endpoint = `https://graph.facebook.com/${WHATSAPP_API_VERSION}/${WHATSAPP_PHONE_NUMBER_ID}/messages`;
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${WHATSAPP_ACCESS_TOKEN}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: normalizedPhone,
          type: "text",
          text: {
            preview_url: false,
            body: messageBody.slice(0, 4096)
          }
        })
      });
      const payload = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return res.status(502).json({
          delivered: false,
          configured: true,
          error: payload.error?.message || `WhatsApp Graph API returned HTTP ${upstream.status}.`
        });
      }
      return res.json({
        delivered: true,
        configured: true,
        providerMessageId: payload.messages?.[0]?.id
      });
    } catch (err) {
      return res.status(502).json({
        delivered: false,
        configured: true,
        error: err instanceof Error ? err.message : "Network error calling WhatsApp Cloud API."
      });
    }
  });
  app.get("/api/ai/status", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ available: false, error: "Authentication required." });
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        available: false,
        code: opAccess.expired ? "SUBSCRIPTION_EXPIRED" : "STORE_ACCESS_RESTRICTED",
        error: opAccess.expired ? opAccess.reason || "Subscription expired." : opAccess.status === "suspended" ? "Store access is suspended. AI Assistant is unavailable while records remain preserved." : "Store account is blocked."
      });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        available: false,
        error: "Verified staff PIN session is required."
      });
    }
    if (!hasRolePermission(staff.role, "ai.assist")) {
      return res.status(403).json({
        available: false,
        error: `Role '${staff.role}' is not authorized to access AI Assistant.`
      });
    }
    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    let entitlements;
    try {
      entitlements = await getTenantEntitlements(user);
    } catch {
      return res.status(503).json({
        available: false,
        code: "ENTITLEMENTS_UNAVAILABLE",
        retryable: true,
        error: "Unable to verify AI Assistant entitlement for this shop. Please retry."
      });
    }
    const featureEnabled = isFeatureEnabled(entitlements.featureFlags, "ai_assistant");
    const effectiveDailyLimit = resolveEffectiveAiDailyLimit(
      entitlements.aiDailyLimit,
      aiConfig.dailyLimitPerTenant
    );
    if (!featureEnabled || effectiveDailyLimit === 0) {
      return res.json(
        buildAiAssistantStatusPayloadFromUsage(
          aiConfig,
          { dailyLimit: effectiveDailyLimit, usedToday: 0, remainingToday: 0 },
          { featureEnabled }
        )
      );
    }
    try {
      const usage = await aiQuotaStore.getUsage({
        tenantUserId: user.id,
        dailyLimit: effectiveDailyLimit,
        nowMs: nowFn()
      });
      return res.json(
        buildAiAssistantStatusPayloadFromUsage(aiConfig, usage, { featureEnabled })
      );
    } catch (err) {
      return res.status(503).json({
        available: false,
        code: err instanceof AiQuotaUnavailableError ? err.code : "AI_QUOTA_UNAVAILABLE",
        retryable: true,
        error: err instanceof AiQuotaUnavailableError ? err.message : "AI quota service is temporarily unavailable. Please retry."
      });
    }
  });
  app.post("/api/ai/assist", async (req, res) => {
    const user = await authenticateReq(req);
    if (!user) {
      return res.status(401).json({ ok: false, error: "Authentication required." });
    }
    if (!await enforceRateLimit(req, res, RATE_LIMIT_RULES.AI_ASSIST, `${user.id}:${getClientIp(req)}`, user.id)) {
      return;
    }
    const opAccess = await checkOpAccess(user);
    if (!opAccess.allowed) {
      return res.status(403).json({
        ok: false,
        code: opAccess.expired ? "SUBSCRIPTION_EXPIRED" : "STORE_ACCESS_RESTRICTED",
        error: opAccess.expired ? opAccess.reason || "Subscription expired." : opAccess.status === "suspended" ? "Store access is suspended. AI Assistant is unavailable while records remain preserved." : "Store account is blocked."
      });
    }
    const staff = await resolveStaffSafe(req, res, user);
    if (!staff) return;
    if (!staff.role) {
      return res.status(401).json({
        ok: false,
        error: "Verified staff PIN session is required."
      });
    }
    const aiConfig = resolveAiAssistantConfig(options?.aiEnv);
    const validated = validateAiAssistRequestBody(req.body, aiConfig.maxImageBytes);
    if (!validated.ok) {
      return res.status(validated.status).json({
        ok: false,
        error: validated.error
      });
    }
    const aiDbCustomPermissions = sanitizeCustomPermissions(
      "customPermissions" in staff ? staff.customPermissions : []
    );
    if (!hasRolePermission(staff.role, "ai.assist", aiDbCustomPermissions)) {
      return res.status(403).json({
        ok: false,
        role: staff.role,
        error: `Role '${staff.role}' is not authorized to use AI Assistant.`
      });
    }
    if (!aiConfig.enabled) {
      return res.status(503).json({
        ok: false,
        configured: aiConfig.configured,
        enabled: false,
        code: "AI_DISABLED",
        error: "AI Assistant is currently disabled on the server."
      });
    }
    if (!aiConfig.configured) {
      return res.status(503).json({
        ok: false,
        configured: false,
        enabled: true,
        code: "AI_NOT_CONFIGURED",
        error: "AI Assistant is not configured on the server yet (OPENROUTER_API_KEY missing). All POS features remain fully operational."
      });
    }
    let entitlements;
    try {
      entitlements = await getTenantEntitlements(user);
    } catch {
      return res.status(503).json({
        ok: false,
        code: "ENTITLEMENTS_UNAVAILABLE",
        retryable: true,
        error: "Unable to verify AI Assistant entitlement for this shop. Please retry."
      });
    }
    if (!isFeatureEnabled(entitlements.featureFlags, "ai_assistant")) {
      return res.status(403).json({
        ok: false,
        code: "FEATURE_DISABLED",
        feature: "ai_assistant",
        error: "AI Assistant is disabled for this shop by the administrator."
      });
    }
    const effectiveDailyLimit = resolveEffectiveAiDailyLimit(
      entitlements.aiDailyLimit,
      aiConfig.dailyLimitPerTenant
    );
    if (effectiveDailyLimit === 0) {
      return res.status(403).json({
        ok: false,
        code: "FEATURE_DISABLED",
        feature: "ai_assistant",
        error: "AI Assistant daily quota is set to 0 (disabled) for this shop."
      });
    }
    const wantsStream = validated.value.stream || (req.header("accept") || "").toLowerCase().includes("text/event-stream");
    const cached = aiHowToCache.get({
      model: aiConfig.model,
      staffRole: staff.role,
      input: validated.value
    });
    if (cached) {
      let cachedUsage;
      try {
        const currentUsage = await aiQuotaStore.getUsage({
          tenantUserId: user.id,
          dailyLimit: effectiveDailyLimit,
          nowMs: nowFn()
        });
        cachedUsage = {
          dailyLimit: currentUsage.dailyLimit,
          usedToday: currentUsage.usedToday,
          remainingToday: currentUsage.remainingToday
        };
      } catch (err) {
        return res.status(503).json({
          ok: false,
          code: err instanceof AiQuotaUnavailableError ? err.code : "AI_QUOTA_UNAVAILABLE",
          retryable: true,
          error: err instanceof AiQuotaUnavailableError ? err.message : "AI quota service is temporarily unavailable. Please retry."
        });
      }
      if (wantsStream) {
        res.status(200);
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.write(
          `event: chunk
data: ${JSON.stringify({ delta: cached.reply, model: cached.model })}

`
        );
        res.write(
          `event: done
data: ${JSON.stringify({
            ok: true,
            reply: cached.reply,
            model: cached.model,
            cached: true,
            usage: cachedUsage
          })}

`
        );
        return res.end();
      }
      return res.json({
        ok: true,
        reply: cached.reply,
        model: cached.model,
        cached: true,
        usage: cachedUsage
      });
    }
    const burst = aiMinuteLimiter.tryConsume(user.id, aiConfig.rateLimitPerMinute, nowFn());
    if (!burst.allowed) {
      res.setHeader("Retry-After", String(burst.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        configured: true,
        enabled: true,
        code: "RATE_LIMIT_EXCEEDED",
        error: `Too many AI requests in a short time. Please wait ${burst.retryAfterSeconds}s before asking again.`
      });
    }
    const requestId = import_node_crypto5.default.randomUUID();
    let reservation;
    try {
      reservation = await aiQuotaStore.reserve({
        tenantUserId: user.id,
        requestId,
        dailyLimit: effectiveDailyLimit,
        nowMs: nowFn()
      });
    } catch (err) {
      aiMinuteLimiter.refund(user.id);
      return res.status(503).json({
        ok: false,
        configured: true,
        enabled: true,
        code: err instanceof AiQuotaUnavailableError ? err.code : "AI_QUOTA_UNAVAILABLE",
        retryable: true,
        error: err instanceof AiQuotaUnavailableError ? err.message : "AI quota service is temporarily unavailable. Please retry."
      });
    }
    if (!reservation.allowed) {
      aiMinuteLimiter.refund(user.id);
      if (reservation.status === "disabled") {
        return res.status(403).json({
          ok: false,
          configured: true,
          enabled: false,
          code: "FEATURE_DISABLED",
          feature: "ai_assistant",
          error: "AI Assistant is disabled for this shop.",
          usage: {
            dailyLimit: reservation.dailyLimit,
            usedToday: reservation.usedToday,
            remainingToday: reservation.remainingToday
          }
        });
      }
      if (reservation.status === "cross_tenant_conflict") {
        return res.status(409).json({
          ok: false,
          code: "QUOTA_REQUEST_CONFLICT",
          error: "Quota reservation conflict detected. Please retry."
        });
      }
      res.setHeader("Retry-After", "3600");
      return res.status(429).json({
        ok: false,
        configured: true,
        enabled: true,
        code: "DAILY_LIMIT_REACHED",
        error: `Daily AI Assistant limit (${reservation.dailyLimit} requests) reached for this store.`,
        usage: {
          dailyLimit: reservation.dailyLimit,
          usedToday: reservation.usedToday,
          remainingToday: reservation.remainingToday
        }
      });
    }
    const usageSnapshot = {
      dailyLimit: reservation.dailyLimit,
      usedToday: reservation.usedToday,
      remainingToday: reservation.remainingToday
    };
    const abortController = new AbortController();
    const onResponseClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on("close", onResponseClose);
    let streamHeadersSent = false;
    let chunksSent = 0;
    let streamCommitted = false;
    let refunded = false;
    let commitPromise = null;
    const triggerCommitOnce = () => {
      streamCommitted = true;
      if (!commitPromise) {
        commitPromise = aiQuotaStore.commit({ tenantUserId: user.id, requestId }).then(() => void 0).catch(() => {
        });
      }
      return commitPromise;
    };
    const ensureStreamHeaders = () => {
      if (!streamHeadersSent) {
        streamHeadersSent = true;
        res.status(200);
        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
      }
    };
    try {
      const result = await generatePosAssistantReply({
        input: validated.value,
        staffRole: staff.role,
        config: aiConfig,
        generator: options?.aiGenerator,
        signal: abortController.signal,
        onChunk: wantsStream ? (delta, resolvedModel) => {
          if (res.writableEnded || abortController.signal.aborted) return;
          void triggerCommitOnce();
          ensureStreamHeaders();
          chunksSent += 1;
          res.write(
            `event: chunk
data: ${JSON.stringify({
              delta,
              model: resolvedModel || aiConfig.model
            })}

`
          );
        } : void 0
      });
      await triggerCommitOnce();
      aiHowToCache.set({
        model: aiConfig.model,
        staffRole: staff.role,
        input: validated.value,
        reply: result.reply,
        resolvedModel: result.model
      });
      if (wantsStream) {
        ensureStreamHeaders();
        res.write(
          `event: done
data: ${JSON.stringify({
            ok: true,
            reply: result.reply,
            model: result.model,
            cached: false,
            usage: usageSnapshot
          })}

`
        );
        return res.end();
      }
      return res.json({
        ok: true,
        reply: result.reply,
        model: result.model,
        cached: false,
        usage: usageSnapshot
      });
    } catch (err) {
      let updatedUsage = usageSnapshot;
      if (chunksSent === 0 && !streamCommitted && !refunded) {
        refunded = true;
        aiMinuteLimiter.refund(user.id);
        try {
          const refundRes = await aiQuotaStore.refund({
            tenantUserId: user.id,
            requestId
          });
          updatedUsage = {
            dailyLimit: reservation.dailyLimit,
            usedToday: refundRes.usedToday,
            remainingToday: Math.max(0, reservation.dailyLimit - refundRes.usedToday)
          };
        } catch {
        }
      }
      const mapped = mapAiProviderError(err, Boolean(validated.value.attachment));
      if (abortController.signal.aborted && res.writableEnded) {
        return;
      }
      if (streamHeadersSent) {
        if (!res.writableEnded) {
          res.write(
            `event: error
data: ${JSON.stringify({
              ok: false,
              code: mapped.code,
              error: mapped.error,
              usage: updatedUsage
            })}

`
          );
          res.end();
        }
        return;
      }
      return res.status(mapped.status).json({
        ok: false,
        configured: true,
        enabled: true,
        code: mapped.code,
        error: mapped.error,
        usage: updatedUsage
      });
    } finally {
      res.off("close", onResponseClose);
    }
  });
  app.use("/api/omnichannel", requireTenantFeature("omnichannel"));
  app.use("/api/integrations", (req, res, next) => {
    if (req.path.includes("/webhooks") || req.path.includes("/shopify/oauth/callback")) {
      return next();
    }
    return requireTenantFeature("external_integrations")(req, res, next);
  });
  registerOmnichannelRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    memoryStore: options?.omnichannelStoreOverride,
    authenticateReq,
    checkOpAccess,
    resolveStaff,
    whatsappEnv: options?.whatsappEnvOverride,
    whatsappSendOverride: options?.whatsappSendOverride,
    onlineGatewayConfigured: options?.onlineGatewayConfigured,
    checkWebhookRateLimit: (req, res, scope) => enforceRateLimit(
      req,
      res,
      scope === "webhook_whatsapp" ? RATE_LIMIT_RULES.WEBHOOK_WHATSAPP : RATE_LIMIT_RULES.WEBHOOK_INTEGRATION,
      getClientIp(req)
    ),
    logSecurityEvent: async ({ eventType, req, metadata }) => {
      await securityMonitor.log({
        eventType,
        ip: getClientIp(req),
        route: req.path,
        metadata
      });
    }
  });
  registerExternalIntegrationRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    omnichannelMemoryStore: options?.omnichannelStoreOverride,
    integrationsMemoryStore: options?.integrationsStoreOverride,
    authenticateReq,
    checkOpAccess,
    resolveStaff,
    env: options?.externalIntegrationsEnvOverride,
    fetchImpl: options?.externalFetchOverride,
    checkWebhookRateLimit: (req, res) => enforceRateLimit(req, res, RATE_LIMIT_RULES.WEBHOOK_INTEGRATION, getClientIp(req)),
    logSecurityEvent: async ({ eventType, req, metadata }) => {
      await securityMonitor.log({
        eventType,
        ip: getClientIp(req),
        route: req.path,
        metadata
      });
    }
  });
  let bootSigningKeyHex;
  try {
    bootSigningKeyHex = getStaffSessionSigningKey().toString("hex");
  } catch (err) {
    if (!(err instanceof MissingSecuritySecretError)) {
      throw err;
    }
    bootSigningKeyHex = void 0;
  }
  registerSecurityAuthRoutes(app, {
    adminSupabase: effectiveAdminSupabase,
    supabaseUrl: SUPABASE_URL,
    supabaseAnonKey: SUPABASE_ANON_KEY,
    signingKey: bootSigningKeyHex,
    memoryStore: options?.securityStoreOverride,
    env: options?.securityEnvOverride,
    passwordVerifierOverride: options?.securityPasswordVerifierOverride,
    nowMs: options?.securityNowMsOverride,
    authenticateReq
  });
  app.use((err, _req, res, _next) => {
    if (err instanceof MissingSecuritySecretError) {
      return res.status(503).json({
        ok: false,
        code: err.code,
        error: "Server security configuration is unavailable."
      });
    }
    return res.status(500).json({
      ok: false,
      error: "Internal server error."
    });
  });
  return app;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  DEFAULT_INITIAL_FOUNDER_EMAIL,
  EntitlementsUnavailableError,
  StaffSessionUnavailableError,
  compareFounderEmails,
  createPosExpressApp,
  decodeStaffTokenUnverifiedForRevocation,
  maskEmailForDiagnostics,
  normalizeEmailForComparison,
  parseEnforceSubscriptionExpiry,
  resolveFounderEmailConfig,
  signStaffToken,
  verifyIsExplicitSuperAdminWithDiagnostics,
  verifySignedStaffToken
});
module.exports = module.exports.createPosExpressApp();
