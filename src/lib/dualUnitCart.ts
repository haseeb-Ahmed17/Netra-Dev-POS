import type {
  CartItem,
  OrderLineItem,
  OrderRecord,
  Product,
  SellingMode,
  SellingUnit,
} from '../types';
import {
  computeDualUnitLine,
  getDefaultEnteredUnitForMode,
  getPackageSizeInBaseUnit,
  normalizeSellingUnit,
  resolveDefaultSellingMode,
  resolveSellingType,
  roundCurrency,
  roundQuantity,
} from './unitUtils';

export function resolveCartItemMode(
  item: Pick<CartItem, 'sellingMode' | 'enteredUnit'>,
  product: Pick<Product, 'sellingType' | 'sellingUnit'>
): SellingMode {
  const sellingType = resolveSellingType(product);
  if (sellingType === 'weight') return 'weight';
  if (sellingType === 'piece') return 'piece';
  if (item.sellingMode === 'weight' || item.sellingMode === 'piece') {
    return item.sellingMode;
  }
  if (item.enteredUnit === 'kg' || item.enteredUnit === 'g') {
    return 'weight';
  }
  return resolveDefaultSellingMode(product);
}

export function getCartItemEnteredState(
  item: CartItem,
  product: Product
): {
  sellingMode: SellingMode;
  enteredUnit: SellingUnit;
  enteredQuantity: number;
  stockQuantity: number;
} {
  const sellingMode = resolveCartItemMode(item, product);
  const baseUnit = normalizeSellingUnit(product.sellingUnit);
  const defaultUnit = getDefaultEnteredUnitForMode(product, sellingMode);
  const enteredUnit = normalizeSellingUnit(item.enteredUnit || defaultUnit);

  if (
    item.enteredQuantity !== undefined &&
    Number.isFinite(item.enteredQuantity) &&
    item.enteredQuantity > 0
  ) {
    const computed = computeDualUnitLine({
      product,
      sellingMode,
      enteredQuantity: item.enteredQuantity,
      enteredUnit,
      itemDiscountPercent: item.itemDiscountPercent,
    });
    return {
      sellingMode: computed.sellingMode,
      enteredUnit: computed.enteredUnit,
      enteredQuantity: computed.enteredQuantity,
      stockQuantity: computed.stockQuantity,
    };
  }

  // Legacy CartItem without enteredQuantity: `item.quantity` is in base unit
  const stockQty = roundQuantity(item.quantity);
  if (sellingMode === 'piece' && (baseUnit === 'kg' || baseUnit === 'g')) {
    const packInBase = getPackageSizeInBaseUnit(product);
    return {
      sellingMode,
      enteredUnit: 'piece',
      enteredQuantity: packInBase > 0 ? roundQuantity(stockQty / packInBase) : stockQty,
      stockQuantity: stockQty,
    };
  }
  if (enteredUnit !== baseUnit) {
    // Convert baseQty back to enteredUnit (e.g., 0.5 kg -> 500 g)
    const factor = computeDualUnitLine({
      product,
      sellingMode,
      enteredQuantity: 1,
      enteredUnit,
    }).stockQuantity;
    const derivedEntered = factor > 0 ? roundQuantity(stockQty / factor) : stockQty;
    return {
      sellingMode,
      enteredUnit,
      enteredQuantity: derivedEntered,
      stockQuantity: stockQty,
    };
  }
  return {
    sellingMode,
    enteredUnit,
    enteredQuantity: stockQty,
    stockQuantity: stockQty,
  };
}

function getOtherLinesBaseStock(
  cart: CartItem[],
  productId: string,
  excludeMatch: (item: CartItem) => boolean
): number {
  return roundQuantity(
    cart
      .filter((i) => i.productId === productId && !i.isReturn && !excludeMatch(i))
      .reduce((sum, i) => sum + roundQuantity(i.quantity), 0)
  );
}

function matchesCartLine(
  item: CartItem,
  product: Product,
  productId: string,
  isReturn: boolean,
  sellingMode?: SellingMode
): boolean {
  if (item.productId !== productId || Boolean(item.isReturn) !== isReturn) {
    return false;
  }
  if (!sellingMode) return true;
  return resolveCartItemMode(item, product) === sellingMode;
}

export function addProductToDualCart(
  cart: CartItem[],
  product: Product,
  options?: {
    sellingMode?: SellingMode;
    enteredQuantity?: number;
    enteredUnit?: SellingUnit;
  }
): CartItem[] {
  const sellingType = resolveSellingType(product);
  const mode: SellingMode =
    sellingType === 'both'
      ? options?.sellingMode === 'weight'
        ? 'weight'
        : 'piece'
      : resolveDefaultSellingMode(product);

  const defaultUnit = getDefaultEnteredUnitForMode(product, mode);
  const enteredUnit = normalizeSellingUnit(options?.enteredUnit || defaultUnit);
  const stepEnteredQty =
    options?.enteredQuantity !== undefined && options.enteredQuantity > 0
      ? roundQuantity(options.enteredQuantity)
      : 1;

  const isTargetLine = (item: CartItem) =>
    matchesCartLine(item, product, product.id, false, mode);

  const otherUsedStock = getOtherLinesBaseStock(cart, product.id, isTargetLine);
  const existing = cart.find(isTargetLine);
  const currentLineStock = existing ? roundQuantity(existing.quantity) : 0;
  const remainingForProduct = roundQuantity(
    product.stock - otherUsedStock - currentLineStock
  );

  if (remainingForProduct <= 0) return cart;

  const currentEnteredState = existing
    ? getCartItemEnteredState(existing, product)
    : null;

  const desiredStepCalc = computeDualUnitLine({
    product,
    sellingMode: mode,
    enteredQuantity: stepEnteredQty,
    enteredUnit,
  });

  if (mode === 'piece' && (product.sellingUnit === 'kg' || product.sellingUnit === 'g')) {
    const packInBase = getPackageSizeInBaseUnit(product);
    if (remainingForProduct + 0.0001 < desiredStepCalc.stockQuantity) {
      // Cannot add a partial bag/piece when remaining kg < 1 package size
      return cart;
    }
    const nextEnteredQty = roundQuantity(
      (currentEnteredState?.enteredQuantity ?? 0) + stepEnteredQty
    );
    const nextStockQty = roundQuantity(nextEnteredQty * packInBase);
    if (existing) {
      return cart.map((item) =>
        isTargetLine(item)
          ? {
              ...item,
              sellingMode: mode,
              enteredUnit: 'piece',
              enteredQuantity: nextEnteredQty,
              quantity: nextStockQty,
            }
          : item
      );
    }
    return [
      ...cart,
      {
        productId: product.id,
        sellingMode: mode,
        enteredUnit: 'piece',
        enteredQuantity: nextEnteredQty,
        quantity: nextStockQty,
        isReturn: false,
      },
    ];
  }

  // Weight or standard piece/volume/length item
  const allowedDeltaStock = Math.min(
    remainingForProduct,
    desiredStepCalc.stockQuantity
  );
  if (allowedDeltaStock <= 0) return cart;

  const nextStockQty = roundQuantity(currentLineStock + allowedDeltaStock);
  if (existing && currentEnteredState) {
    const activeEnteredUnit = currentEnteredState.enteredUnit;
    const perEnteredUnitStock = computeDualUnitLine({
      product,
      sellingMode: mode,
      enteredQuantity: 1,
      enteredUnit: activeEnteredUnit,
    }).stockQuantity;
    const nextEnteredQty =
      perEnteredUnitStock > 0
        ? roundQuantity(nextStockQty / perEnteredUnitStock)
        : nextStockQty;
    return cart.map((item) =>
      isTargetLine(item)
        ? {
            ...item,
            sellingMode: mode,
            enteredUnit: activeEnteredUnit,
            enteredQuantity: nextEnteredQty,
            quantity: nextStockQty,
          }
        : item
    );
  }

  const perEnteredUnitStock = computeDualUnitLine({
    product,
    sellingMode: mode,
    enteredQuantity: 1,
    enteredUnit,
  }).stockQuantity;
  const initialEnteredQty =
    allowedDeltaStock < desiredStepCalc.stockQuantity && perEnteredUnitStock > 0
      ? roundQuantity(allowedDeltaStock / perEnteredUnitStock)
      : stepEnteredQty;

  return [
    ...cart,
    {
      productId: product.id,
      sellingMode: mode,
      enteredUnit,
      enteredQuantity: initialEnteredQty,
      quantity: nextStockQty,
      isReturn: false,
    },
  ];
}

export function updateDualCartQuantity(
  cart: CartItem[],
  product: Product,
  deltaEntered: number,
  isReturn = false,
  sellingMode?: SellingMode
): CartItem[] {
  const target = cart.find((item) =>
    matchesCartLine(item, product, product.id, isReturn, sellingMode)
  );
  if (!target) return cart;

  const state = getCartItemEnteredState(target, product);
  const nextEntered = roundQuantity(state.enteredQuantity + deltaEntered);
  if (nextEntered <= 0) {
    return removeDualCartItem(cart, product.id, isReturn, state.sellingMode);
  }
  return setDualCartQuantity(
    cart,
    product,
    nextEntered,
    isReturn,
    state.enteredUnit,
    state.sellingMode
  );
}

export function setDualCartQuantity(
  cart: CartItem[],
  product: Product,
  enteredQuantity: number,
  isReturn = false,
  enteredUnit?: SellingUnit,
  sellingMode?: SellingMode
): CartItem[] {
  const target = cart.find((item) =>
    matchesCartLine(item, product, product.id, isReturn, sellingMode)
  );
  if (!target) return cart;

  const activeMode = sellingMode ?? resolveCartItemMode(target, product);
  const activeUnit = normalizeSellingUnit(
    enteredUnit ??
      target.enteredUnit ??
      getDefaultEnteredUnitForMode(product, activeMode)
  );
  const roundedEntered = roundQuantity(enteredQuantity);
  if (!Number.isFinite(roundedEntered) || roundedEntered <= 0) {
    return removeDualCartItem(cart, product.id, isReturn, activeMode);
  }

  const isTargetLine = (item: CartItem) =>
    matchesCartLine(item, product, product.id, isReturn, activeMode);

  const computed = computeDualUnitLine({
    product,
    sellingMode: activeMode,
    enteredQuantity: roundedEntered,
    enteredUnit: activeUnit,
    itemDiscountPercent: target.itemDiscountPercent,
  });

  if (isReturn) {
    return cart.map((item) =>
      isTargetLine(item)
        ? {
            ...item,
            sellingMode: computed.sellingMode,
            enteredUnit: computed.enteredUnit,
            enteredQuantity: computed.enteredQuantity,
            quantity: computed.stockQuantity,
          }
        : item
    );
  }

  const otherUsed = getOtherLinesBaseStock(cart, product.id, isTargetLine);
  const maxAllowedBase = Math.max(0, roundQuantity(product.stock - otherUsed));
  if (maxAllowedBase <= 0) {
    return removeDualCartItem(cart, product.id, isReturn, activeMode);
  }

  let finalEnteredQty = computed.enteredQuantity;
  let finalStockQty = computed.stockQuantity;

  if (finalStockQty > maxAllowedBase + 0.0001) {
    if (
      activeMode === 'piece' &&
      (product.sellingUnit === 'kg' || product.sellingUnit === 'g')
    ) {
      const packInBase = getPackageSizeInBaseUnit(product);
      const maxWholePieces = Math.floor((maxAllowedBase + 0.0001) / packInBase);
      if (maxWholePieces <= 0) {
        return removeDualCartItem(cart, product.id, isReturn, activeMode);
      }
      finalEnteredQty = maxWholePieces;
      finalStockQty = roundQuantity(maxWholePieces * packInBase);
    } else {
      finalStockQty = maxAllowedBase;
      const perUnit = computeDualUnitLine({
        product,
        sellingMode: activeMode,
        enteredQuantity: 1,
        enteredUnit: computed.enteredUnit,
      }).stockQuantity;
      finalEnteredQty =
        perUnit > 0 ? roundQuantity(maxAllowedBase / perUnit) : maxAllowedBase;
    }
  }

  return cart
    .map((item) =>
      isTargetLine(item)
        ? {
            ...item,
            sellingMode: computed.sellingMode,
            enteredUnit: computed.enteredUnit,
            enteredQuantity: finalEnteredQty,
            quantity: finalStockQty,
          }
        : item
    )
    .filter((item) => item.quantity > 0);
}

export function switchDualCartItemMode(
  cart: CartItem[],
  product: Product,
  isReturn: boolean,
  currentMode: SellingMode,
  nextMode: SellingMode
): CartItem[] {
  if (currentMode === nextMode || resolveSellingType(product) !== 'both') {
    return cart;
  }
  const source = cart.find((item) =>
    matchesCartLine(item, product, product.id, isReturn, currentMode)
  );
  if (!source) return cart;

  const existingTarget = cart.find((item) =>
    matchesCartLine(item, product, product.id, isReturn, nextMode)
  );

  const withoutSource = cart.filter(
    (item) => !matchesCartLine(item, product, product.id, isReturn, currentMode)
  );

  const nextDefaultUnit = getDefaultEnteredUnitForMode(product, nextMode);
  const desiredEnteredQty = 1;

  if (existingTarget) {
    const targetState = getCartItemEnteredState(existingTarget, product);
    return setDualCartQuantity(
      withoutSource,
      product,
      roundQuantity(targetState.enteredQuantity + desiredEnteredQty),
      isReturn,
      targetState.enteredUnit,
      nextMode
    );
  }

  const computed = computeDualUnitLine({
    product,
    sellingMode: nextMode,
    enteredQuantity: desiredEnteredQty,
    enteredUnit: nextDefaultUnit,
    itemDiscountPercent: source.itemDiscountPercent,
  });

  if (!isReturn) {
    const otherUsed = getOtherLinesBaseStock(withoutSource, product.id, () => false);
    const available = roundQuantity(product.stock - otherUsed);
    if (available <= 0) return cart;
    if (nextMode === 'piece' && available + 0.0001 < computed.stockQuantity) {
      return cart;
    }
    const clampedStock = Math.min(available, computed.stockQuantity);
    const clampedEntered =
      clampedStock < computed.stockQuantity ? clampedStock : computed.enteredQuantity;
    return [
      ...withoutSource,
      {
        ...source,
        sellingMode: nextMode,
        enteredUnit: computed.enteredUnit,
        enteredQuantity: clampedEntered,
        quantity: clampedStock,
      },
    ];
  }

  return [
    ...withoutSource,
    {
      ...source,
      sellingMode: nextMode,
      enteredUnit: computed.enteredUnit,
      enteredQuantity: computed.enteredQuantity,
      quantity: computed.stockQuantity,
    },
  ];
}

export function toggleDualCartItemReturn(
  cart: CartItem[],
  product: Product,
  currentIsReturn: boolean,
  sellingMode?: SellingMode
): CartItem[] {
  const mode = sellingMode ?? resolveDefaultSellingMode(product);
  const target = cart.find((item) =>
    matchesCartLine(item, product, product.id, currentIsReturn, mode)
  );
  if (!target) return cart;

  const nextIsReturn = !currentIsReturn;
  const existingOpposite = cart.find((item) =>
    matchesCartLine(item, product, product.id, nextIsReturn, mode)
  );

  const withoutCurrent = cart.filter(
    (item) => !matchesCartLine(item, product, product.id, currentIsReturn, mode)
  );

  if (existingOpposite) {
    const targetState = getCartItemEnteredState(target, product);
    const oppState = getCartItemEnteredState(existingOpposite, product);
    const mergedEntered = roundQuantity(
      oppState.enteredQuantity + targetState.enteredQuantity
    );
    return setDualCartQuantity(
      withoutCurrent,
      product,
      mergedEntered,
      nextIsReturn,
      oppState.enteredUnit,
      mode
    );
  }

  const flipped = {
    ...target,
    isReturn: nextIsReturn,
  };
  if (nextIsReturn) {
    return [...withoutCurrent, flipped];
  }

  const targetState = getCartItemEnteredState(target, product);
  const withFlipped = [...withoutCurrent, flipped];
  return setDualCartQuantity(
    withFlipped,
    product,
    targetState.enteredQuantity,
    false,
    targetState.enteredUnit,
    mode
  );
}

export function removeDualCartItem(
  cart: CartItem[],
  productId: string,
  isReturn = false,
  sellingMode?: SellingMode
): CartItem[] {
  return cart.filter((item) => {
    if (item.productId !== productId || Boolean(item.isReturn) !== isReturn) {
      return true;
    }
    if (!sellingMode) return false;
    const itemMode: SellingMode =
      item.sellingMode === 'weight' || item.sellingMode === 'piece'
        ? item.sellingMode
        : item.enteredUnit === 'kg' || item.enteredUnit === 'g'
        ? 'weight'
        : 'piece';
    return itemMode !== sellingMode;
  });
}

export function setDualCartItemDiscount(
  cart: CartItem[],
  productId: string,
  isReturn: boolean,
  discountPercent: number,
  sellingMode?: SellingMode
): CartItem[] {
  const clamped = Math.max(0, Math.min(100, Number(discountPercent) || 0));
  return cart.map((item) => {
    if (item.productId !== productId || Boolean(item.isReturn) !== isReturn) {
      return item;
    }
    if (sellingMode) {
      const itemMode: SellingMode =
        item.sellingMode === 'weight' || item.sellingMode === 'piece'
          ? item.sellingMode
          : item.enteredUnit === 'kg' || item.enteredUnit === 'g'
          ? 'weight'
          : 'piece';
      if (itemMode !== sellingMode) return item;
    }
    return { ...item, itemDiscountPercent: clamped };
  });
}

export function buildOrderLineItemsFromCart(
  cart: CartItem[],
  products: Product[],
  options?: {
    overrideTaxRate?: number;
    defaultTaxRate?: number;
  }
): OrderLineItem[] {
  const productMap = new Map(products.map((p) => [p.id, p]));
  const usedBaseStockByProduct = new Map<string, number>();
  const lineItems: OrderLineItem[] = [];

  for (const cartItem of cart) {
    const product = productMap.get(cartItem.productId);
    if (!product) continue;

    const isRet = Boolean(cartItem.isReturn);
    const state = getCartItemEnteredState(cartItem, product);
    const computed = computeDualUnitLine({
      product,
      sellingMode: state.sellingMode,
      enteredQuantity: state.enteredQuantity,
      enteredUnit: state.enteredUnit,
      itemDiscountPercent: cartItem.itemDiscountPercent,
    });

    if (computed.stockQuantity <= 0) continue;

    if (!isRet) {
      const prevUsed = usedBaseStockByProduct.get(product.id) ?? 0;
      const nextUsed = roundQuantity(prevUsed + computed.stockQuantity);
      if (product.stock + 0.0001 < nextUsed) {
        continue;
      }
      usedBaseStockByProduct.set(product.id, nextUsed);
    }

    const signedQty = isRet ? -computed.stockQuantity : computed.stockQuantity;
    const signedEnteredQty = isRet
      ? -computed.enteredQuantity
      : computed.enteredQuantity;
    const signedLineTotal = isRet ? -computed.netTotal : computed.netTotal;

    const itemTaxRate =
      options?.overrideTaxRate !== undefined
        ? options.overrideTaxRate
        : (product.taxRate ?? 0) > 0
        ? product.taxRate
        : options?.defaultTaxRate ?? 0;

    lineItems.push({
      productId: product.id,
      sku: product.sku,
      nameEn: product.nameEn,
      nameUr: product.nameUr,
      category: product.category,
      sellingUnit: computed.baseUnit,
      sellingMode: computed.sellingMode,
      enteredUnit: computed.enteredUnit,
      enteredQuantity: signedEnteredQty,
      enteredUnitPrice: computed.enteredUnitPrice,
      packageSizeKg:
        computed.sellingMode === 'piece' &&
        (computed.baseUnit === 'kg' || computed.baseUnit === 'g')
          ? getPackageSizeInBaseUnit(product)
          : product.packageSizeKg,
      packageDescription: product.packageDescription,
      itemDiscountAmount:
        computed.itemDiscountAmount > 0 ? computed.itemDiscountAmount : undefined,
      unitPrice: computed.baseUnitPrice,
      unitCost: product.cost,
      taxRate: itemTaxRate,
      quantity: signedQty,
      lineTotal: signedLineTotal,
      isReturn: isRet,
    });
  }

  return lineItems;
}

export function computeReturnAllocationForOrder(
  targetOrder: OrderRecord,
  mode: 'refund' | 'exchange',
  items: { productId: string; quantity: number; itemIndex?: number }[]
): {
  updatedItems: OrderLineItem[];
  restockByProduct: Map<string, number>;
  totalRemainingBefore: number;
  totalReturnedNow: number;
  returnedSubtotal: number;
  returnedTax: number;
} {
  const reqByIndex = new Map<number, number>();
  const reqByProduct = new Map<string, number>();

  for (const entry of items) {
    if (entry.quantity <= 0) continue;
    if (entry.itemIndex !== undefined) {
      reqByIndex.set(
        entry.itemIndex,
        roundQuantity((reqByIndex.get(entry.itemIndex) ?? 0) + entry.quantity)
      );
    } else {
      reqByProduct.set(
        entry.productId,
        roundQuantity((reqByProduct.get(entry.productId) ?? 0) + entry.quantity)
      );
    }
  }

  const restockByProduct = new Map<string, number>();
  let totalRemainingBefore = 0;
  let totalReturnedNow = 0;
  let returnedSubtotal = 0;
  let returnedTax = 0;
  const discountFactor = 1 - targetOrder.discountPercent / 100;

  const updatedItems = targetOrder.items.map((item, idx) => {
    const remaining = Math.max(
      0,
      roundQuantity(item.quantity - (item.returnedQty ?? 0))
    );
    totalRemainingBefore = roundQuantity(totalRemainingBefore + remaining);

    let qtyToApply = 0;
    if (reqByIndex.has(idx)) {
      const req = reqByIndex.get(idx) ?? 0;
      qtyToApply = Math.min(remaining, Math.max(0, roundQuantity(req)));
    } else {
      const availReq = reqByProduct.get(item.productId) ?? 0;
      if (availReq > 0 && remaining > 0) {
        qtyToApply = Math.min(remaining, roundQuantity(availReq));
        reqByProduct.set(
          item.productId,
          roundQuantity(Math.max(0, availReq - qtyToApply))
        );
      }
    }

    if (qtyToApply <= 0) return item;

    restockByProduct.set(
      item.productId,
      roundQuantity((restockByProduct.get(item.productId) ?? 0) + qtyToApply)
    );
    totalReturnedNow = roundQuantity(totalReturnedNow + qtyToApply);

    const lineSub =
      qtyToApply >= item.quantity && (item.returnedQty ?? 0) === 0
        ? roundCurrency(item.lineTotal)
        : item.quantity > 0
        ? roundCurrency((item.lineTotal / item.quantity) * qtyToApply)
        : roundCurrency(item.unitPrice * qtyToApply);
    returnedSubtotal = roundCurrency(returnedSubtotal + lineSub);
    returnedTax += lineSub * discountFactor * ((item.taxRate ?? 0) / 100);

    return {
      ...item,
      returnedQty: roundQuantity((item.returnedQty ?? 0) + qtyToApply),
      refundedQty:
        mode === 'refund'
          ? roundQuantity((item.refundedQty ?? 0) + qtyToApply)
          : item.refundedQty ?? 0,
      exchangedQty:
        mode === 'exchange'
          ? roundQuantity((item.exchangedQty ?? 0) + qtyToApply)
          : item.exchangedQty ?? 0,
    };
  });

  return {
    updatedItems,
    restockByProduct,
    totalRemainingBefore,
    totalReturnedNow,
    returnedSubtotal,
    returnedTax,
  };
}

export function applyProductStockDelta(
  product: Product,
  delta: number,
  branchId?: string
): Product {
  const nextStock = Math.max(0, roundQuantity(product.stock + delta));
  const nextBranchStock =
    branchId && product.branchStock
      ? {
          ...product.branchStock,
          [branchId]: Math.max(
            0,
            roundQuantity((product.branchStock[branchId] ?? product.stock) + delta)
          ),
        }
      : product.branchStock;
  return {
    ...product,
    stock: nextStock,
    branchStock: nextBranchStock,
  };
}
