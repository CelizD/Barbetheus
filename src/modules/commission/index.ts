/**
 * Canonical commission states (MASTER_SPECIFICATION.md §6).
 */
export const COMMISSION_STATUSES = ['pending', 'approved', 'payable', 'paid', 'reversed'] as const;

export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];

export {
  computeCommission,
  computeProportionalReversal,
  selectWinningPlanVersion,
  splitMultiProviderCommission,
  type CommissionBaseType,
  type CommissionCalculationInput,
  type CommissionComputationResult,
  type CommissionFormulaType,
  type CommissionScopeType,
  type CommissionTier,
  type PlanVersionCandidate,
  type TierBreakdown,
} from './domain/engine';

export {
  calculateAndPersistCommissions,
  calculateCommissionSchema,
  createAndPayCommissionBatch,
  createCommissionBatchSchema,
  createCommissionPlan,
  createCommissionPlanSchema,
  reverseCommissionCalculation,
  type CalculateCommissionInput,
  type CommissionAuditMeta,
  type CreateCommissionBatchInput,
  type CreateCommissionPlanInput,
} from './application/commission-service';

export {
  recordMvpCommission,
  setMvpCommissionRate,
  readMvpCommissions,
  mvpCommissionRateSchema,
  mvpCommissionMonthSchema,
} from './application/mvp-commission-service';
