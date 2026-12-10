import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';

export interface PromotionCandidate {
  readonly id: string;
  readonly code: string;
  readonly name: string;
  readonly discountType: 'percentage_bps' | 'fixed_minor';
  readonly discountValue: number;
  readonly currency: CurrencyCode;
  readonly stackable: boolean;
  readonly minSubtotalMinor: number;
}

export interface SelectedPromotionOutcome {
  readonly appliedPromotionIds: readonly string[];
  readonly appliedCodes: readonly string[];
  readonly totalDiscountMinor: number;
  readonly netSubtotalMinor: number;
}

function computeSingleDiscountMinor(subtotalMinor: number, promo: PromotionCandidate): number {
  if (subtotalMinor < promo.minSubtotalMinor) {
    return 0;
  }
  const raw =
    promo.discountType === 'percentage_bps'
      ? Math.round((subtotalMinor * promo.discountValue) / 10_000)
      : promo.discountValue;
  return Math.min(subtotalMinor, Math.max(0, raw));
}

/**
 * Selects the valid promotion combination with the highest customer benefit without
 * illegally stacking non-stackable promotions (BR-057). Exact integer minor units only.
 */
export function selectBestPromotion(
  subtotalMinor: number,
  currency: CurrencyCode,
  candidates: readonly PromotionCandidate[],
): SelectedPromotionOutcome {
  if (!Number.isSafeInteger(subtotalMinor) || subtotalMinor < 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'subtotalMinor', issue: 'subtotalMinor must be a non-negative integer.' }],
    });
  }

  const eligible = candidates.filter(
    (c) => c.currency === currency && subtotalMinor >= c.minSubtotalMinor,
  );
  if (eligible.length === 0) {
    return {
      appliedPromotionIds: [],
      appliedCodes: [],
      totalDiscountMinor: 0,
      netSubtotalMinor: subtotalMinor,
    };
  }

  // Option A: Best single non-stackable promotion
  let bestSingle: { promo: PromotionCandidate; discount: number } | null = null;
  for (const promo of eligible.filter((p) => !p.stackable)) {
    const discount = computeSingleDiscountMinor(subtotalMinor, promo);
    if (!bestSingle || discount > bestSingle.discount) {
      bestSingle = { promo, discount };
    }
  }

  // Option B: Combined stackable promotions (capped at subtotalMinor)
  const stackables = eligible.filter((p) => p.stackable);
  let stackableTotal = 0;
  const stackableIds: string[] = [];
  const stackableCodes: string[] = [];
  for (const promo of stackables) {
    const d = computeSingleDiscountMinor(subtotalMinor, promo);
    if (d > 0) {
      stackableTotal = Math.min(subtotalMinor, stackableTotal + d);
      stackableIds.push(promo.id);
      stackableCodes.push(promo.code);
    }
  }

  if (bestSingle && bestSingle.discount >= stackableTotal) {
    return {
      appliedPromotionIds: [bestSingle.promo.id],
      appliedCodes: [bestSingle.promo.code],
      totalDiscountMinor: bestSingle.discount,
      netSubtotalMinor: subtotalMinor - bestSingle.discount,
    };
  }

  return {
    appliedPromotionIds: stackableIds,
    appliedCodes: stackableCodes,
    totalDiscountMinor: stackableTotal,
    netSubtotalMinor: subtotalMinor - stackableTotal,
  };
}

/**
 * Validates gift card redemption invariants (BR-056: cannot exceed balance, must be active and non-expired).
 */
export function assertGiftCardRedeemable(params: {
  readonly status: 'active' | 'redeemed' | 'expired' | 'void';
  readonly balanceMinor: number;
  readonly requestedMinor: number;
  readonly expiresAt: Date | null;
  readonly now?: Date;
}): void {
  if (params.status !== 'active') {
    throw new AppError('RULE_VIOLATION', {
      details: [{ field: 'status', issue: `Gift card is not active (${params.status}) (BR-056).` }],
    });
  }
  const nowMs = (params.now ?? new Date()).getTime();
  if (params.expiresAt && params.expiresAt.getTime() <= nowMs) {
    throw new AppError('RULE_VIOLATION', {
      details: [{ field: 'expiresAt', issue: 'Gift card has expired (BR-056).' }],
    });
  }
  if (
    !Number.isSafeInteger(params.requestedMinor) ||
    params.requestedMinor <= 0 ||
    params.requestedMinor > params.balanceMinor
  ) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'amountMinor',
          issue: `Requested redemption (${params.requestedMinor}) exceeds gift card balance (${params.balanceMinor}) (BR-056).`,
        },
      ],
    });
  }
}
