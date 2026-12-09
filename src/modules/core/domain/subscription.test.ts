import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import {
  SAAS_PLAN_CATALOG,
  assertSubscriptionAllows,
  classifySubscriptionTransition,
  evaluateSubscriptionGate,
} from './subscription';

describe('Phase 13 SaaS Subscription Domain (FR-017, BR-003, BR-069, BR-070)', () => {
  it('enforces server-side branch and staff plan limits (BR-069)', () => {
    const starter = {
      planCode: 'starter' as const,
      status: 'active' as const,
      maxBranches: SAAS_PLAN_CATALOG.starter.maxBranches,
      maxStaff: SAAS_PLAN_CATALOG.starter.maxStaff,
    };

    expect(
      evaluateSubscriptionGate(starter, 'branch.create', { activeBranches: 0, activeStaff: 1 }),
    ).toEqual({ allowed: true });

    const blockedBranch = evaluateSubscriptionGate(starter, 'branch.create', {
      activeBranches: 1,
      activeStaff: 1,
    });
    expect(blockedBranch.allowed).toBe(false);

    expect(() =>
      assertSubscriptionAllows(starter, 'staff.create', { activeBranches: 1, activeStaff: 5 }),
    ).toThrow(AppError);
  });

  it('blocks operational writes during suspension while preserving admin & export access (BR-070)', () => {
    const suspended = {
      planCode: 'growth' as const,
      status: 'suspended' as const,
      maxBranches: 5,
      maxStaff: 30,
    };

    // Operational writes MUST be blocked
    expect(
      evaluateSubscriptionGate(suspended, 'booking.write', { activeBranches: 2, activeStaff: 4 })
        .allowed,
    ).toBe(false);
    expect(
      evaluateSubscriptionGate(suspended, 'sales.write', { activeBranches: 2, activeStaff: 4 })
        .allowed,
    ).toBe(false);

    // Administrative recovery & privacy exports MUST remain preserved
    expect(
      evaluateSubscriptionGate(suspended, 'report.export', { activeBranches: 2, activeStaff: 4 }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSubscriptionGate(suspended, 'customer.export', { activeBranches: 2, activeStaff: 4 }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSubscriptionGate(suspended, 'audit.read', { activeBranches: 2, activeStaff: 4 }),
    ).toEqual({ allowed: true });
    expect(
      evaluateSubscriptionGate(suspended, 'tenant.manage', { activeBranches: 2, activeStaff: 4 }),
    ).toEqual({ allowed: true });
  });

  it('classifies upgrades, downgrades, suspensions, and reactivations accurately', () => {
    expect(
      classifySubscriptionTransition({
        fromPlan: null,
        toPlan: 'growth',
        fromStatus: null,
        toStatus: 'active',
      }),
    ).toBe('created');
    expect(
      classifySubscriptionTransition({
        fromPlan: 'growth',
        toPlan: 'starter',
        fromStatus: 'active',
        toStatus: 'active',
      }),
    ).toBe('downgraded');
    expect(
      classifySubscriptionTransition({
        fromPlan: 'starter',
        toPlan: 'enterprise',
        fromStatus: 'active',
        toStatus: 'active',
      }),
    ).toBe('upgraded');
    expect(
      classifySubscriptionTransition({
        fromPlan: 'growth',
        toPlan: 'growth',
        fromStatus: 'active',
        toStatus: 'suspended',
      }),
    ).toBe('suspended');
    expect(
      classifySubscriptionTransition({
        fromPlan: 'growth',
        toPlan: 'growth',
        fromStatus: 'suspended',
        toStatus: 'active',
      }),
    ).toBe('reactivated');
  });
});
