import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';

export type SaasPlanCode = 'starter' | 'growth' | 'enterprise';
export type SaasSubscriptionStatus = 'trialing' | 'active' | 'past_due' | 'suspended' | 'canceled';

export interface SaasPlanDefinition {
  readonly code: SaasPlanCode;
  readonly maxBranches: number;
  readonly maxStaff: number;
  readonly monthlyPriceMinor: number;
  readonly currency: CurrencyCode;
}

export const SAAS_PLAN_CATALOG: Readonly<Record<SaasPlanCode, SaasPlanDefinition>> = Object.freeze({
  starter: {
    code: 'starter',
    maxBranches: 1,
    maxStaff: 5,
    monthlyPriceMinor: 49_900,
    currency: 'MXN',
  },
  growth: {
    code: 'growth',
    maxBranches: 5,
    maxStaff: 30,
    monthlyPriceMinor: 149_900,
    currency: 'MXN',
  },
  enterprise: {
    code: 'enterprise',
    maxBranches: 50,
    maxStaff: 500,
    monthlyPriceMinor: 499_900,
    currency: 'MXN',
  },
});

const PLAN_RANK: Readonly<Record<SaasPlanCode, number>> = {
  starter: 1,
  growth: 2,
  enterprise: 3,
};

/**
 * Actions preserved during suspension/cancellation for legal compliance, data export,
 * and minimal administrative recovery (FR-017, BR-070).
 */
export const SUSPENSION_PRESERVED_ACTIONS: ReadonlySet<string> = new Set([
  'tenant.manage',
  'report.read',
  'report.export',
  'customer.export',
  'audit.read',
]);

export interface SubscriptionSnapshot {
  readonly planCode: SaasPlanCode;
  readonly status: SaasSubscriptionStatus;
  readonly maxBranches: number;
  readonly maxStaff: number;
}

export interface TenantUsageSnapshot {
  readonly activeBranches: number;
  readonly activeStaff: number;
}

export type SubscriptionGateResult =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: string; readonly code: 'PLAN_LIMIT' | 'SUSPENDED' };

/**
 * Evaluates server-side plan limits and suspension access policy (BR-003, BR-069, BR-070).
 */
export function evaluateSubscriptionGate(
  subscription: SubscriptionSnapshot,
  operation: string,
  usage: TenantUsageSnapshot,
): SubscriptionGateResult {
  // BR-070: Suspended or canceled blocks new operational writes while preserving admin/export access
  if (subscription.status === 'suspended' || subscription.status === 'canceled') {
    if (SUSPENSION_PRESERVED_ACTIONS.has(operation)) {
      return { allowed: true };
    }
    return {
      allowed: false,
      code: 'SUSPENDED',
      reason:
        'Subscription is suspended or canceled; new operational writes are blocked while data and administrative exports remain preserved (BR-070).',
    };
  }

  // BR-069: Server-side plan quota validation
  if (operation === 'branch.create' && usage.activeBranches >= subscription.maxBranches) {
    return {
      allowed: false,
      code: 'PLAN_LIMIT',
      reason: `Plan branch limit reached (${usage.activeBranches}/${subscription.maxBranches}) (BR-069).`,
    };
  }

  if (operation === 'staff.create' && usage.activeStaff >= subscription.maxStaff) {
    return {
      allowed: false,
      code: 'PLAN_LIMIT',
      reason: `Plan staff limit reached (${usage.activeStaff}/${subscription.maxStaff}) (BR-069).`,
    };
  }

  return { allowed: true };
}

/**
 * Asserts subscription gate or throws RULE_VIOLATION (422).
 */
export function assertSubscriptionAllows(
  subscription: SubscriptionSnapshot,
  operation: string,
  usage: TenantUsageSnapshot,
): void {
  const decision = evaluateSubscriptionGate(subscription, operation, usage);
  if (!decision.allowed) {
    throw new AppError('RULE_VIOLATION', {
      details: [{ field: 'subscription', issue: decision.reason }],
    });
  }
}

/**
 * Classifies a subscription transition for immutable billing history.
 */
export function classifySubscriptionTransition(params: {
  readonly fromPlan: SaasPlanCode | null;
  readonly toPlan: SaasPlanCode;
  readonly fromStatus: SaasSubscriptionStatus | null;
  readonly toStatus: SaasSubscriptionStatus;
}): 'created' | 'upgraded' | 'downgraded' | 'suspended' | 'reactivated' | 'canceled' | 'past_due' {
  if (!params.fromPlan || !params.fromStatus) {
    return 'created';
  }
  if (params.toStatus === 'suspended' && params.fromStatus !== 'suspended') {
    return 'suspended';
  }
  if (params.toStatus === 'canceled' && params.fromStatus !== 'canceled') {
    return 'canceled';
  }
  if (params.toStatus === 'past_due' && params.fromStatus !== 'past_due') {
    return 'past_due';
  }
  if (
    params.toStatus === 'active' &&
    (params.fromStatus === 'suspended' ||
      params.fromStatus === 'past_due' ||
      params.fromStatus === 'canceled')
  ) {
    return 'reactivated';
  }
  return PLAN_RANK[params.toPlan] >= PLAN_RANK[params.fromPlan] ? 'upgraded' : 'downgraded';
}
