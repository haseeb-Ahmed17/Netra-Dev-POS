import { roundCurrency } from './unitUtils';

export type CashPaymentStatus = 'exact' | 'overpaid' | 'insufficient' | 'invalid';

export interface CashPaymentEvaluation {
  valid: boolean;
  status: CashPaymentStatus;
  amountTendered: number;
  changeDue: number;
  shortfall: number;
  isBlank: boolean;
}

const NON_NEGATIVE_DECIMAL_RE = /^\d+(?:\.\d+)?$/;

/**
 * Evaluates a free-form cash received amount against the rounded grand total.
 * - Blank string defaults to exact grand total (preserves fast checkout when
 *   the cashier does not type an override).
 * - Non-numeric, negative, signed, scientific-notation, or non-finite inputs
 *   return status: 'invalid' and valid: false.
 * - Valid non-negative inputs below grandTotal return status: 'insufficient'
 *   with a rounded shortfall and valid: false.
 * - Inputs >= grandTotal calculate changeDue with roundCurrency() to avoid
 *   floating-point drift.
 */
export function evaluateCashReceived(
  rawInput: string | number,
  grandTotal: number
): CashPaymentEvaluation {
  const safeTotal = Number.isFinite(grandTotal)
    ? Math.max(0, roundCurrency(grandTotal))
    : 0;

  if (typeof rawInput === 'number') {
    if (!Number.isFinite(rawInput) || rawInput < 0) {
      return {
        valid: false,
        status: 'invalid',
        amountTendered: 0,
        changeDue: 0,
        shortfall: safeTotal,
        isBlank: false,
      };
    }
    const amountTendered = roundCurrency(rawInput);
    if (amountTendered < safeTotal) {
      return {
        valid: false,
        status: 'insufficient',
        amountTendered,
        changeDue: 0,
        shortfall: roundCurrency(safeTotal - amountTendered),
        isBlank: false,
      };
    }
    const changeDue = roundCurrency(Math.max(0, amountTendered - safeTotal));
    return {
      valid: true,
      status: changeDue > 0 ? 'overpaid' : 'exact',
      amountTendered,
      changeDue,
      shortfall: 0,
      isBlank: false,
    };
  }

  const trimmed = rawInput.trim();
  if (trimmed === '') {
    return {
      valid: true,
      status: 'exact',
      amountTendered: safeTotal,
      changeDue: 0,
      shortfall: 0,
      isBlank: true,
    };
  }

  if (!NON_NEGATIVE_DECIMAL_RE.test(trimmed)) {
    return {
      valid: false,
      status: 'invalid',
      amountTendered: 0,
      changeDue: 0,
      shortfall: safeTotal,
      isBlank: false,
    };
  }

  const numericValue = Number(trimmed);
  if (!Number.isFinite(numericValue) || numericValue < 0) {
    return {
      valid: false,
      status: 'invalid',
      amountTendered: 0,
      changeDue: 0,
      shortfall: safeTotal,
      isBlank: false,
    };
  }

  const amountTendered = roundCurrency(numericValue);
  if (amountTendered < safeTotal) {
    return {
      valid: false,
      status: 'insufficient',
      amountTendered,
      changeDue: 0,
      shortfall: roundCurrency(safeTotal - amountTendered),
      isBlank: false,
    };
  }

  const changeDue = roundCurrency(Math.max(0, amountTendered - safeTotal));
  return {
    valid: true,
    status: changeDue > 0 ? 'overpaid' : 'exact',
    amountTendered,
    changeDue,
    shortfall: 0,
    isBlank: false,
  };
}
