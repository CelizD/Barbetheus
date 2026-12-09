import { AppError } from '@/shared/http/errors';
import {
  BASIS_POINTS_SCALE,
  allocateMoney,
  applyBasisPoints,
  createMoney,
  type CurrencyCode,
} from '@/shared/kernel/money';

export type CommissionScopeType = 'tenant' | 'branch' | 'resource';
export type CommissionBaseType = 'gross' | 'net_of_discount' | 'net_of_tax' | 'fixed';
export type CommissionFormulaType = 'percentage' | 'fixed' | 'tiered_marginal';

export interface CommissionTier {
  /** Inclusive lower bound in minor units */
  readonly fromMinor: number;
  /** Exclusive upper bound in minor units (null = infinity) */
  readonly upToMinor: number | null;
  /** Rate in basis points (1000 = 10%) */
  readonly rateBps: number;
}

export interface PlanVersionCandidate {
  readonly planVersionId: string;
  readonly scopeType: CommissionScopeType;
  readonly priority: number;
  readonly validFromMs: number;
  readonly baseType: CommissionBaseType;
  readonly formulaType: CommissionFormulaType;
  readonly rateBps: number;
  readonly fixedMinor: number;
  readonly tiers: readonly CommissionTier[];
  readonly currency: CurrencyCode;
}

const SCOPE_RANK: Record<CommissionScopeType, number> = {
  resource: 3,
  branch: 2,
  tenant: 1,
};

/**
 * Selects exactly one winning plan version (BR-041, COMMISSION_ENGINE.md §3).
 * Precedence: resource > branch > tenant, then higher priority, then newest validFrom.
 * Throws 409 CONFLICT on 0 candidates or ambiguous ties (never silent guesswork).
 */
export function selectWinningPlanVersion(
  candidates: readonly PlanVersionCandidate[],
): PlanVersionCandidate {
  if (candidates.length === 0) {
    throw new AppError('CONFLICT', {
      details: [
        { field: 'planVersion', issue: 'No eligible commission plan version found (BR-041).' },
      ],
    });
  }

  const sorted = [...candidates].sort((a, b) => {
    const scopeDiff = SCOPE_RANK[b.scopeType] - SCOPE_RANK[a.scopeType];
    if (scopeDiff !== 0) return scopeDiff;
    const priorityDiff = b.priority - a.priority;
    if (priorityDiff !== 0) return priorityDiff;
    return b.validFromMs - a.validFromMs;
  });

  const winner = sorted[0]!;
  const runnerUp = sorted[1];

  if (
    runnerUp &&
    SCOPE_RANK[runnerUp.scopeType] === SCOPE_RANK[winner.scopeType] &&
    runnerUp.priority === winner.priority &&
    runnerUp.validFromMs === winner.validFromMs
  ) {
    throw new AppError('CONFLICT', {
      details: [
        {
          field: 'planVersion',
          issue:
            'Ambiguous commission plan selection: multiple versions share identical precedence (BR-041).',
        },
      ],
    });
  }

  return winner;
}

export interface CommissionCalculationInput {
  readonly plan: PlanVersionCandidate;
  readonly quantity: number;
  readonly grossMinor: number;
  readonly netOfDiscountMinor: number;
  readonly netOfTaxMinor: number;
}

export interface TierBreakdown {
  readonly fromMinor: number;
  readonly upToMinor: number | null;
  readonly sliceMinor: number;
  readonly rateBps: number;
  readonly commissionMinor: number;
}

export interface CommissionComputationResult {
  readonly baseMinor: number;
  readonly commissionMinor: number;
  readonly currency: CurrencyCode;
  readonly explanation: {
    readonly planVersionId: string;
    readonly baseType: CommissionBaseType;
    readonly formulaType: CommissionFormulaType;
    readonly baseMinor: number;
    readonly rateBps: number;
    readonly fixedMinor: number;
    readonly tiersApplied: readonly TierBreakdown[];
    readonly rounding: 'half-up';
  };
}

/**
 * Pure deterministic commission computation (BR-042, BR-043, COMMISSION_ENGINE.md §4).
 * Rounding is half-away-from-zero per line in integer minor units.
 */
export function computeCommission(input: CommissionCalculationInput): CommissionComputationResult {
  const { plan } = input;
  const baseMinor =
    plan.baseType === 'gross'
      ? input.grossMinor
      : plan.baseType === 'net_of_discount'
        ? input.netOfDiscountMinor
        : plan.baseType === 'net_of_tax'
          ? input.netOfTaxMinor
          : 0;

  let commissionMinor = 0;
  const tiersApplied: TierBreakdown[] = [];

  if (plan.formulaType === 'percentage') {
    commissionMinor = applyBasisPoints(
      createMoney(baseMinor, plan.currency),
      plan.rateBps,
      'half-up',
    ).amount;
  } else if (plan.formulaType === 'fixed') {
    commissionMinor = input.quantity * plan.fixedMinor;
  } else {
    // tiered_marginal: each bracket applies ONLY to volume within [fromMinor, upToMinor)
    const sortedTiers = [...plan.tiers].sort((a, b) => a.fromMinor - b.fromMinor);
    for (const tier of sortedTiers) {
      if (baseMinor <= tier.fromMinor) break;
      const upper = tier.upToMinor === null ? baseMinor : Math.min(baseMinor, tier.upToMinor);
      const sliceMinor = Math.max(0, upper - tier.fromMinor);
      if (sliceMinor <= 0) continue;

      const sliceCommission = applyBasisPoints(
        createMoney(sliceMinor, plan.currency),
        tier.rateBps,
        'half-up',
      ).amount;
      commissionMinor += sliceCommission;
      tiersApplied.push({
        fromMinor: tier.fromMinor,
        upToMinor: tier.upToMinor,
        sliceMinor,
        rateBps: tier.rateBps,
        commissionMinor: sliceCommission,
      });
    }
  }

  return {
    baseMinor,
    commissionMinor,
    currency: plan.currency,
    explanation: {
      planVersionId: plan.planVersionId,
      baseType: plan.baseType,
      formulaType: plan.formulaType,
      baseMinor,
      rateBps: plan.rateBps,
      fixedMinor: plan.fixedMinor,
      tiersApplied,
      rounding: 'half-up',
    },
  };
}

/**
 * Splits a calculated commission across multiple providers whose shareBps sum to 10,000,
 * strictly conserving minor units via largest-remainder (COMMISSION_ENGINE.md §6).
 */
export function splitMultiProviderCommission(
  totalCommissionMinor: number,
  currency: CurrencyCode,
  shares: readonly { readonly resourceId: string; readonly shareBps: number }[],
): readonly {
  readonly resourceId: string;
  readonly shareBps: number;
  readonly commissionMinor: number;
}[] {
  const sumBps = shares.reduce((acc, s) => acc + s.shareBps, 0);
  if (shares.length === 0 || BigInt(sumBps) !== BASIS_POINTS_SCALE) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'shares',
          issue: `Provider shareBps must sum to exactly 10000, received ${sumBps} (COMMISSION_ENGINE.md §6).`,
        },
      ],
    });
  }

  const parts = allocateMoney(
    createMoney(totalCommissionMinor, currency),
    shares.map((s) => s.shareBps),
  );

  return shares.map((share, idx) => ({
    resourceId: share.resourceId,
    shareBps: share.shareBps,
    commissionMinor: parts[idx]?.amount ?? 0,
  }));
}

/**
 * Computes proportional commission reversal for a partial or full refund (BR-045).
 */
export function computeProportionalReversal(input: {
  readonly originalCommissionMinor: number;
  readonly originalBaseMinor: number;
  readonly refundedBaseMinor: number;
}): number {
  if (input.originalBaseMinor <= 0 || input.refundedBaseMinor <= 0) {
    return 0;
  }
  const clampedRefundBase = Math.min(input.refundedBaseMinor, input.originalBaseMinor);
  const numerator = BigInt(input.originalCommissionMinor) * BigInt(clampedRefundBase);
  const denominator = BigInt(input.originalBaseMinor);
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  const rounded = remainder * 2n >= denominator ? quotient + 1n : quotient;
  return Number(rounded);
}
