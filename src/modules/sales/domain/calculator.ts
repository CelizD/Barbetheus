import {
  BASIS_POINTS_SCALE,
  allocateMoney,
  applyBasisPoints,
  createMoney,
  type CurrencyCode,
} from '@/shared/kernel/money';

export type TaxMode = 'exclusive' | 'inclusive';

export interface SaleLineCalculationInput {
  readonly itemType: 'service' | 'product';
  readonly serviceVersionId?: string | undefined;
  readonly providerResourceId?: string | undefined;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly lineDiscountMinor?: number | undefined;
  readonly taxRateBps?: number | undefined;
  readonly taxMode?: TaxMode | undefined;
}

export interface CalculatedSaleLine {
  readonly itemType: 'service' | 'product';
  readonly serviceVersionId: string | null;
  readonly providerResourceId: string | null;
  readonly description: string;
  readonly quantity: number;
  readonly unitPriceMinor: number;
  readonly grossMinor: number;
  readonly lineDiscountMinor: number;
  readonly orderDiscountShareMinor: number;
  readonly taxRateBps: number;
  readonly taxMode: TaxMode;
  readonly taxMinor: number;
  readonly lineTotalMinor: number;
}

export interface SaleCalculationResult {
  readonly currency: CurrencyCode;
  readonly lines: readonly CalculatedSaleLine[];
  readonly subtotalMinor: number;
  readonly discountMinor: number;
  readonly taxMinor: number;
  readonly totalMinor: number;
}

function divideHalfAwayFromZero(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  if (remainder * 2n >= denominator) {
    return quotient + 1n;
  }
  return quotient;
}

/**
 * Exact integer minor-unit POS calculator (FINANCIAL_ENGINE.md §2, BR-030..BR-034, FIN-001).
 * Zero floating-point arithmetic.
 */
export function calculateSaleTotals(input: {
  readonly currency: CurrencyCode;
  readonly lines: readonly SaleLineCalculationInput[];
  readonly orderDiscountMinor?: number;
}): SaleCalculationResult {
  if (input.lines.length === 0) {
    throw new RangeError('A sale must contain at least one line.');
  }

  const orderDiscountRequested = input.orderDiscountMinor ?? 0;
  if (!Number.isSafeInteger(orderDiscountRequested) || orderDiscountRequested < 0) {
    throw new RangeError('orderDiscountMinor must be a non-negative safe integer.');
  }

  // Step 1 & 2: Compute gross and clamp line discounts to [0, gross] (BR-032)
  const preOrder = input.lines.map((line) => {
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0) {
      throw new RangeError(`Line quantity must be a positive integer: ${line.quantity}`);
    }
    if (!Number.isSafeInteger(line.unitPriceMinor) || line.unitPriceMinor < 0) {
      throw new RangeError(`unitPriceMinor must be a non-negative integer: ${line.unitPriceMinor}`);
    }
    const taxRateBps = line.taxRateBps ?? 0;
    if (!Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 10_000) {
      throw new RangeError(`taxRateBps must be between 0 and 10000: ${taxRateBps}`);
    }

    const grossMinor = line.quantity * line.unitPriceMinor;
    const rawLineDiscount = line.lineDiscountMinor ?? 0;
    if (!Number.isSafeInteger(rawLineDiscount) || rawLineDiscount < 0) {
      throw new RangeError(`lineDiscountMinor must be a non-negative integer: ${rawLineDiscount}`);
    }
    const lineDiscountMinor = Math.min(rawLineDiscount, grossMinor);
    const afterLineDiscount = grossMinor - lineDiscountMinor;

    return {
      line,
      taxRateBps,
      taxMode: line.taxMode ?? ('exclusive' as const),
      grossMinor,
      lineDiscountMinor,
      afterLineDiscount,
    };
  });

  // Step 3: Distribute order discount proportionally via largest-remainder conserving centavos
  const totalPostLine = preOrder.reduce((sum, item) => sum + item.afterLineDiscount, 0);
  const effectiveOrderDiscount = Math.min(orderDiscountRequested, totalPostLine);

  const orderShares =
    effectiveOrderDiscount > 0 && totalPostLine > 0
      ? allocateMoney(
          createMoney(effectiveOrderDiscount, input.currency),
          preOrder.map((p) => p.afterLineDiscount),
        ).map((m) => m.amount)
      : preOrder.map(() => 0);

  // Step 4 & 5: Compute tax per line (exclusive or inclusive) with half-away-from-zero rounding (BR-033)
  let subtotalMinor = 0;
  let discountMinor = 0;
  let taxMinor = 0;

  const calculatedLines: CalculatedSaleLine[] = preOrder.map((item, idx) => {
    const orderShare = orderShares[idx] ?? 0;
    const netAmount = item.afterLineDiscount - orderShare;

    let lineTaxMinor = 0;
    let lineSubtotalBase = item.grossMinor;
    let lineTotalMinor = netAmount;

    if (item.taxRateBps > 0 && netAmount > 0) {
      if (item.taxMode === 'exclusive') {
        lineTaxMinor = applyBasisPoints(
          createMoney(netAmount, input.currency),
          item.taxRateBps,
          'half-up',
        ).amount;
        lineTotalMinor = netAmount + lineTaxMinor;
      } else {
        // Inclusive: netAmount already includes tax. Extract tax with half-away-from-zero.
        const denom = BASIS_POINTS_SCALE + BigInt(item.taxRateBps);
        const base = Number(divideHalfAwayFromZero(BigInt(netAmount) * BASIS_POINTS_SCALE, denom));
        lineTaxMinor = netAmount - base;
        // Adjust reported pre-tax subtotal so FIN-001 (subtotal - discount + tax === total) holds identically
        lineSubtotalBase = item.grossMinor - lineTaxMinor;
        lineTotalMinor = netAmount;
      }
    }

    subtotalMinor += lineSubtotalBase;
    discountMinor += item.lineDiscountMinor + orderShare;
    taxMinor += lineTaxMinor;

    return {
      itemType: item.line.itemType,
      serviceVersionId: item.line.serviceVersionId ?? null,
      providerResourceId: item.line.providerResourceId ?? null,
      description: item.line.description,
      quantity: item.line.quantity,
      unitPriceMinor: item.line.unitPriceMinor,
      grossMinor: item.grossMinor,
      lineDiscountMinor: item.lineDiscountMinor,
      orderDiscountShareMinor: orderShare,
      taxRateBps: item.taxRateBps,
      taxMode: item.taxMode,
      taxMinor: lineTaxMinor,
      lineTotalMinor,
    };
  });

  const totalMinor = subtotalMinor - discountMinor + taxMinor;

  return {
    currency: input.currency,
    lines: calculatedLines,
    subtotalMinor,
    discountMinor,
    taxMinor,
    totalMinor,
  };
}
