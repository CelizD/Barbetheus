import { describe, expect, it } from 'vitest';
import { assertBalancedJournalLines, buildSalePaidJournalLines } from '@/modules/finance';
import {
  computeCommission,
  computeProportionalReversal,
  selectWinningPlanVersion,
  splitMultiProviderCommission,
  type PlanVersionCandidate,
} from './engine';

const basePlan: PlanVersionCandidate = {
  planVersionId: 'pv-1',
  scopeType: 'tenant',
  priority: 0,
  validFromMs: 1_700_000_000_000,
  baseType: 'net_of_tax',
  formulaType: 'percentage',
  rateBps: 4000, // 40%
  fixedMinor: 0,
  tiers: [],
  currency: 'MXN',
};

describe('Commission Engine & Double-Entry Ledger domain (T-COM, T-MONEY)', () => {
  it('selects winning plan by precedence (resource > branch > tenant) and rejects 0 or ambiguous ties (BR-041)', () => {
    expect(() => selectWinningPlanVersion([])).toThrow();

    const branchPlan: PlanVersionCandidate = {
      ...basePlan,
      planVersionId: 'pv-branch',
      scopeType: 'branch',
    };
    const resourcePlan: PlanVersionCandidate = {
      ...basePlan,
      planVersionId: 'pv-res',
      scopeType: 'resource',
    };
    expect(selectWinningPlanVersion([basePlan, branchPlan, resourcePlan]).planVersionId).toBe(
      'pv-res',
    );

    // Ambiguous tie: same scope, priority, and validFrom
    const tieA: PlanVersionCandidate = { ...basePlan, planVersionId: 'pv-a' };
    const tieB: PlanVersionCandidate = { ...basePlan, planVersionId: 'pv-b' };
    expect(() => selectWinningPlanVersion([tieA, tieB])).toThrow();
  });

  it('computes percentage, fixed, and tiered_marginal commissions with full explainability (BR-042, BR-043)', () => {
    const pct = computeCommission({
      plan: basePlan,
      quantity: 1,
      grossMinor: 23200,
      netOfDiscountMinor: 23200,
      netOfTaxMinor: 20000,
    });
    expect(pct.commissionMinor).toBe(8000);
    expect(pct.explanation.formulaType).toBe('percentage');

    const fixed = computeCommission({
      plan: { ...basePlan, baseType: 'fixed', formulaType: 'fixed', fixedMinor: 4500 },
      quantity: 2,
      grossMinor: 20000,
      netOfDiscountMinor: 20000,
      netOfTaxMinor: 20000,
    });
    expect(fixed.commissionMinor).toBe(9000);

    // Marginal tiers: 0..10000 @ 30% (=3000) + 10000..25000 @ 50% (=7500) => total 10500
    const tiered = computeCommission({
      plan: {
        ...basePlan,
        formulaType: 'tiered_marginal',
        tiers: [
          { fromMinor: 0, upToMinor: 10000, rateBps: 3000 },
          { fromMinor: 10000, upToMinor: null, rateBps: 5000 },
        ],
      },
      quantity: 1,
      grossMinor: 25000,
      netOfDiscountMinor: 25000,
      netOfTaxMinor: 25000,
    });
    expect(tiered.commissionMinor).toBe(10500);
    expect(tiered.explanation.tiersApplied).toHaveLength(2);
  });

  it('splits multi-provider commission conserving centavos and computes proportional refund reversals (BR-045)', () => {
    const splits = splitMultiProviderCommission(100, 'MXN', [
      { resourceId: 'r1', shareBps: 3334 },
      { resourceId: 'r2', shareBps: 3333 },
      { resourceId: 'r3', shareBps: 3333 },
    ]);
    expect(splits.reduce((s, p) => s + p.commissionMinor, 0)).toBe(100);

    // Invalid share sum != 10000
    expect(() =>
      splitMultiProviderCommission(100, 'MXN', [{ resourceId: 'r1', shareBps: 5000 }]),
    ).toThrow();

    // Proportional reversal: 50% of 8000 = 4000
    expect(
      computeProportionalReversal({
        originalCommissionMinor: 8000,
        originalBaseMinor: 20000,
        refundedBaseMinor: 10000,
      }),
    ).toBe(4000);
  });

  it('validates double-entry balance and builds balanced sale journal lines (FIN-003, DB-005)', () => {
    const lines = buildSalePaidJournalLines({
      currency: 'MXN',
      paymentMethod: 'cash',
      netRevenueMinor: 20000,
      taxMinor: 3200,
      tipMinor: 1500,
    });
    expect(assertBalancedJournalLines('MXN', lines)).toEqual({
      totalDebitsMinor: 24700,
      totalCreditsMinor: 24700,
    });

    // Unbalanced rejected
    expect(() =>
      assertBalancedJournalLines('MXN', [
        { accountCode: 'asset.cash', side: 'debit', amountMinor: 1000, currency: 'MXN' },
        { accountCode: 'revenue.sales', side: 'credit', amountMinor: 999, currency: 'MXN' },
      ]),
    ).toThrow();
  });
});
