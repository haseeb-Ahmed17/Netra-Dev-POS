export const SELLING_UNITS = [
  'kg',
  'g',
  'litre',
  'ml',
  'metre',
  'cm',
  'piece',
  'packet',
  'box',
  'bottle',
] as const;

export type SellingUnit = (typeof SELLING_UNITS)[number];

const SELLING_UNIT_SET = new Set<string>(SELLING_UNITS);

export function isValidSellingUnit(value?: string | null): value is SellingUnit {
  return typeof value === 'string' && SELLING_UNIT_SET.has(value);
}

export function normalizeSellingUnit(value?: string | null): SellingUnit {
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase();
    if (SELLING_UNIT_SET.has(trimmed)) {
      return trimmed as SellingUnit;
    }
  }
  return 'piece';
}

export function roundQuantity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

export function roundCurrency(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

export function parsePositiveQuantity(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed <= 0) return null;
  const rounded = roundQuantity(parsed);
  return rounded > 0 ? rounded : null;
}

export function formatQuantity(qty: number): string {
  const safe = roundQuantity(qty);
  if (safe <= 0 && qty === 0) return '0';
  return Number(safe.toFixed(3)).toString();
}

const UNIT_SHORT_EN: Record<SellingUnit, string> = {
  kg: 'kg',
  g: 'g',
  litre: 'litre',
  ml: 'ml',
  metre: 'metre',
  cm: 'cm',
  piece: 'piece',
  packet: 'packet',
  box: 'box',
  bottle: 'bottle',
};

const UNIT_SHORT_UR: Record<SellingUnit, string> = {
  kg: 'کلو',
  g: 'گرام',
  litre: 'لیٹر',
  ml: 'ملی لیٹر',
  metre: 'میٹر',
  cm: 'سینٹی میٹر',
  piece: 'پیس',
  packet: 'پیکٹ',
  box: 'ڈبہ',
  bottle: 'بوتل',
};

const UNIT_OPTION_EN: Record<SellingUnit, string> = {
  kg: 'Kilogram (kg)',
  g: 'Gram (g)',
  litre: 'Litre (litre)',
  ml: 'Millilitre (ml)',
  metre: 'Metre (metre)',
  cm: 'Centimetre (cm)',
  piece: 'Piece (piece)',
  packet: 'Packet (packet)',
  box: 'Box (box)',
  bottle: 'Bottle (bottle)',
};

const UNIT_OPTION_UR: Record<SellingUnit, string> = {
  kg: 'کلوگرام (kg)',
  g: 'گرام (g)',
  litre: 'لیٹر (litre)',
  ml: 'ملی لیٹر (ml)',
  metre: 'میٹر (metre)',
  cm: 'سینٹی میٹر (cm)',
  piece: 'پیس (piece)',
  packet: 'پیکٹ (packet)',
  box: 'ڈبہ (box)',
  bottle: 'بوتل (bottle)',
};

export function getUnitLabel(unit: SellingUnit | string | undefined | null, lang: 'en' | 'ur' = 'en'): string {
  const normalized = normalizeSellingUnit(unit);
  return lang === 'ur' ? UNIT_SHORT_UR[normalized] : UNIT_SHORT_EN[normalized];
}

export function getUnitOptionLabel(unit: SellingUnit, lang: 'en' | 'ur' = 'en'): string {
  return lang === 'ur' ? UNIT_OPTION_UR[unit] : UNIT_OPTION_EN[unit];
}

export function formatQuantityWithUnit(
  qty: number,
  unit: SellingUnit | string | undefined | null,
  lang: 'en' | 'ur' = 'en'
): string {
  return `${formatQuantity(qty)} ${getUnitLabel(unit, lang)}`;
}

// Compatible Unit Conversions (Phase 4)
// Supports kg <-> g, litre <-> ml, metre <-> cm cleanly without guessing unrelated units.

const UNIT_FAMILY: Record<SellingUnit, { family: string; factorToBase: number }> = {
  kg: { family: 'mass', factorToBase: 1000 },
  g: { family: 'mass', factorToBase: 1 },
  litre: { family: 'volume', factorToBase: 1000 },
  ml: { family: 'volume', factorToBase: 1 },
  metre: { family: 'length', factorToBase: 100 },
  cm: { family: 'length', factorToBase: 1 },
  piece: { family: 'count_piece', factorToBase: 1 },
  packet: { family: 'count_packet', factorToBase: 1 },
  box: { family: 'count_box', factorToBase: 1 },
  bottle: { family: 'count_bottle', factorToBase: 1 },
};

export function getCompatibleUnits(unit: SellingUnit): SellingUnit[] {
  switch (unit) {
    case 'kg':
    case 'g':
      return ['kg', 'g'];
    case 'litre':
    case 'ml':
      return ['litre', 'ml'];
    case 'metre':
    case 'cm':
      return ['metre', 'cm'];
    default:
      return [unit];
  }
}

export function areUnitsCompatible(a: SellingUnit, b: SellingUnit): boolean {
  return UNIT_FAMILY[a].family === UNIT_FAMILY[b].family;
}

export function convertCompatibleQuantity(
  quantity: number,
  fromUnit: SellingUnit,
  toUnit: SellingUnit
): number {
  if (!Number.isFinite(quantity) || quantity === 0) return 0;
  if (fromUnit === toUnit) return roundQuantity(quantity);
  if (!areUnitsCompatible(fromUnit, toUnit)) {
    throw new Error(`Incompatible units: cannot convert ${fromUnit} to ${toUnit}`);
  }
  const baseQty = quantity * UNIT_FAMILY[fromUnit].factorToBase;
  const converted = baseQty / UNIT_FAMILY[toUnit].factorToBase;
  // Preserve up to 6 decimals internally if converting small grams to kg (e.g., 50g = 0.05kg), then round to 3dp for display/stock
  return Math.round((converted + Number.EPSILON) * 1000000) / 1000000;
}

export function calculateUnitAwarePrice(
  productUnitPrice: number,
  productBaseUnit: SellingUnit,
  enteredQty: number,
  enteredUnit: SellingUnit = productBaseUnit
): { baseQuantity: number; lineAmount: number } {
  const safeBaseQty = convertCompatibleQuantity(
    enteredQty,
    enteredUnit,
    productBaseUnit
  );
  return {
    baseQuantity: roundQuantity(safeBaseQty),
    lineAmount: roundCurrency(productUnitPrice * safeBaseQty),
  };
}

export interface UnitQuickShortcut {
  label: string;
  quantity: number;
  unit: SellingUnit;
}

export type SellingType = 'piece' | 'weight' | 'both';
export type SellingMode = 'piece' | 'weight';

export const SELLING_TYPES: readonly SellingType[] = ['piece', 'weight', 'both'] as const;

export function isValidSellingType(value?: string | null): value is SellingType {
  return value === 'piece' || value === 'weight' || value === 'both';
}

export interface DualUnitProductLike {
  sellingType?: SellingType | null;
  sellingUnit?: SellingUnit | string | null;
  price: number;
  piecePrice?: number | null;
  weightPrice?: number | null;
  packageSizeKg?: number | null;
  packageDescription?: string | null;
}

export function resolveSellingType(product: Pick<DualUnitProductLike, 'sellingType' | 'sellingUnit'>): SellingType {
  if (isValidSellingType(product.sellingType)) {
    return product.sellingType;
  }
  const unit = normalizeSellingUnit(product.sellingUnit);
  if (unit === 'kg' || unit === 'g') {
    return 'weight';
  }
  return 'piece';
}

export function resolveDefaultSellingMode(product: Pick<DualUnitProductLike, 'sellingType' | 'sellingUnit'>): SellingMode {
  return resolveSellingType(product) === 'weight' ? 'weight' : 'piece';
}

export function getProductPiecePrice(product: DualUnitProductLike): number {
  if (
    typeof product.piecePrice === 'number' &&
    Number.isFinite(product.piecePrice) &&
    product.piecePrice >= 0
  ) {
    return roundCurrency(product.piecePrice);
  }
  return roundCurrency(Math.max(0, Number(product.price) || 0));
}

export function getProductWeightPricePerKg(product: DualUnitProductLike): number {
  if (
    typeof product.weightPrice === 'number' &&
    Number.isFinite(product.weightPrice) &&
    product.weightPrice >= 0
  ) {
    return roundCurrency(product.weightPrice);
  }
  return roundCurrency(Math.max(0, Number(product.price) || 0));
}

/**
 * Returns how many base stock units are consumed by 1 sold piece.
 * - For 'both' mode (base stock in kg): equals packageSizeKg (e.g. 10 kg per bag).
 * - For 'piece' mode whose base stock is tracked in kg with packageSizeKg > 0: equals packageSizeKg.
 * - For pure count-unit piece items ('piece', 'packet', 'box', 'bottle'): equals 1.
 */
export function getPackageSizeInBaseUnit(product: DualUnitProductLike): number {
  const baseUnit = normalizeSellingUnit(product.sellingUnit);
  const pkgKg =
    typeof product.packageSizeKg === 'number' &&
    Number.isFinite(product.packageSizeKg) &&
    product.packageSizeKg > 0
      ? product.packageSizeKg
      : 0;

  if (baseUnit === 'kg') {
    return pkgKg > 0 ? roundQuantity(pkgKg) : 1;
  }
  if (baseUnit === 'g') {
    return pkgKg > 0 ? roundQuantity(pkgKg * 1000) : 1;
  }
  return 1;
}

export function getDefaultEnteredUnitForMode(
  product: Pick<DualUnitProductLike, 'sellingType' | 'sellingUnit'>,
  mode: SellingMode
): SellingUnit {
  const baseUnit = normalizeSellingUnit(product.sellingUnit);
  if (mode === 'weight') {
    return baseUnit === 'g' ? 'g' : 'kg';
  }
  if (baseUnit === 'kg' || baseUnit === 'g') {
    return 'piece';
  }
  return baseUnit;
}

export function getCartLineKey(
  productId: string,
  isReturn = false,
  sellingMode: SellingMode = 'piece'
): string {
  return `${productId}::${isReturn ? 'ret' : 'sale'}::${sellingMode}`;
}

export interface ComputedDualUnitLine {
  sellingMode: SellingMode;
  baseUnit: SellingUnit;
  enteredUnit: SellingUnit;
  enteredQuantity: number;
  stockQuantity: number;
  enteredUnitPrice: number;
  baseUnitPrice: number;
  grossTotal: number;
  itemDiscountAmount: number;
  netTotal: number;
}

/**
 * Unified calculation engine for Per Piece, Per Weight, Both, and legacy unit-aware products.
 * Always keeps `stockQuantity` in `product.sellingUnit` (base stock unit) while billing at the
 * mode-appropriate price (`piecePrice` for Piece mode, `weightPrice` for Weight mode).
 */
export function computeDualUnitLine(params: {
  product: DualUnitProductLike;
  sellingMode?: SellingMode;
  enteredQuantity: number;
  enteredUnit?: SellingUnit;
  itemDiscountPercent?: number;
}): ComputedDualUnitLine {
  const { product, itemDiscountPercent = 0 } = params;
  const sellingType = resolveSellingType(product);
  const mode: SellingMode =
    sellingType === 'both'
      ? params.sellingMode === 'weight'
        ? 'weight'
        : 'piece'
      : sellingType === 'weight'
      ? 'weight'
      : 'piece';

  const baseUnit = normalizeSellingUnit(product.sellingUnit);
  const cleanEnteredQty = Math.max(0, roundQuantity(params.enteredQuantity));
  const discPct = Math.max(0, Math.min(100, Number(itemDiscountPercent) || 0));

  let enteredUnit: SellingUnit;
  let stockQuantity: number;
  let enteredUnitPrice: number;
  let grossTotal: number;

  if (mode === 'piece') {
    if (baseUnit === 'kg' || baseUnit === 'g') {
      enteredUnit = 'piece';
      const packInBase = getPackageSizeInBaseUnit(product);
      stockQuantity = roundQuantity(cleanEnteredQty * packInBase);
      enteredUnitPrice = getProductPiecePrice(product);
      grossTotal = roundCurrency(enteredUnitPrice * cleanEnteredQty);
    } else {
      const requestedUnit = params.enteredUnit
        ? normalizeSellingUnit(params.enteredUnit)
        : baseUnit;
      enteredUnit = areUnitsCompatible(requestedUnit, baseUnit)
        ? requestedUnit
        : baseUnit;
      enteredUnitPrice = getProductPiecePrice(product);
      const calc = calculateUnitAwarePrice(
        enteredUnitPrice,
        baseUnit,
        cleanEnteredQty,
        enteredUnit
      );
      stockQuantity = calc.baseQuantity;
      grossTotal = calc.lineAmount;
    }
  } else {
    const requestedUnit = params.enteredUnit
      ? normalizeSellingUnit(params.enteredUnit)
      : baseUnit === 'g'
      ? 'g'
      : 'kg';
    const targetWeightUnit: SellingUnit = baseUnit === 'g' ? 'g' : 'kg';
    enteredUnit = areUnitsCompatible(requestedUnit, targetWeightUnit)
      ? requestedUnit
      : targetWeightUnit;

    if (baseUnit === 'g') {
      enteredUnitPrice = roundCurrency(Math.max(0, Number(product.price) || 0));
      const calc = calculateUnitAwarePrice(
        enteredUnitPrice,
        'g',
        cleanEnteredQty,
        enteredUnit
      );
      stockQuantity = calc.baseQuantity;
      grossTotal = calc.lineAmount;
    } else {
      enteredUnitPrice = getProductWeightPricePerKg(product);
      const calc = calculateUnitAwarePrice(
        enteredUnitPrice,
        'kg',
        cleanEnteredQty,
        enteredUnit
      );
      stockQuantity = calc.baseQuantity;
      grossTotal = calc.lineAmount;
    }
  }

  const baseUnitPrice =
    stockQuantity > 0
      ? mode === 'weight' && baseUnit !== 'g'
        ? enteredUnitPrice
        : roundCurrency(grossTotal / stockQuantity)
      : enteredUnitPrice;

  const itemDiscountAmount = roundCurrency(grossTotal * (discPct / 100));
  const netTotal = roundCurrency(grossTotal - itemDiscountAmount);

  return {
    sellingMode: mode,
    baseUnit,
    enteredUnit,
    enteredQuantity: cleanEnteredQty,
    stockQuantity,
    enteredUnitPrice,
    baseUnitPrice,
    grossTotal,
    itemDiscountAmount,
    netTotal,
  };
}

/** Optional non-forced convenience chips for fractional billing (cashier can always enter any decimal directly). */
export function getOptionalUnitShortcuts(productUnit: SellingUnit): UnitQuickShortcut[] {
  switch (productUnit) {
    case 'kg':
      return [
        { label: '250g', quantity: 250, unit: 'g' },
        { label: '500g', quantity: 500, unit: 'g' },
        { label: '750g', quantity: 750, unit: 'g' },
        { label: '1kg', quantity: 1, unit: 'kg' },
        { label: '3kg', quantity: 3, unit: 'kg' },
      ];
    case 'g':
      return [
        { label: '50g', quantity: 50, unit: 'g' },
        { label: '125g', quantity: 125, unit: 'g' },
        { label: '250g', quantity: 250, unit: 'g' },
        { label: '500g', quantity: 500, unit: 'g' },
      ];
    case 'litre':
      return [
        { label: '250ml', quantity: 250, unit: 'ml' },
        { label: '500ml', quantity: 500, unit: 'ml' },
        { label: '0.75L', quantity: 0.75, unit: 'litre' },
        { label: '1.5L', quantity: 1.5, unit: 'litre' },
      ];
    case 'ml':
      return [
        { label: '100ml', quantity: 100, unit: 'ml' },
        { label: '250ml', quantity: 250, unit: 'ml' },
        { label: '500ml', quantity: 500, unit: 'ml' },
      ];
    case 'metre':
      return [
        { label: '0.5m', quantity: 0.5, unit: 'metre' },
        { label: '1.5m', quantity: 1.5, unit: 'metre' },
        { label: '2m', quantity: 2, unit: 'metre' },
      ];
    case 'cm':
      return [
        { label: '25cm', quantity: 25, unit: 'cm' },
        { label: '50cm', quantity: 50, unit: 'cm' },
        { label: '100cm', quantity: 100, unit: 'cm' },
      ];
    default:
      return [];
  }
}

export function formatLineItemDisplayQuantity(
  item: {
    quantity: number;
    sellingUnit?: SellingUnit;
    enteredQuantity?: number;
    enteredUnit?: SellingUnit;
    sellingMode?: SellingMode;
    packageDescription?: string;
  },
  lang: 'en' | 'ur' = 'en'
): string {
  const qty =
    item.enteredQuantity !== undefined && Number.isFinite(item.enteredQuantity)
      ? item.enteredQuantity
      : item.quantity;
  const unit = item.enteredUnit || item.sellingUnit || 'piece';
  const baseStr = formatQuantityWithUnit(qty, unit, lang);
  if (
    item.sellingMode === 'piece' &&
    item.packageDescription &&
    item.enteredUnit === 'piece'
  ) {
    return `${baseStr} (${item.packageDescription})`;
  }
  return baseStr;
}

