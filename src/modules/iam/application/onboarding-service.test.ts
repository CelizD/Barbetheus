import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { SAAS_PLAN_CATALOG } from '@/modules/core';
import type { RequestId } from '@/shared/kernel/ids';
import {
  onboardingSchema,
  provisionTenantOnboarding,
  privateTenantSchema,
} from './onboarding-service';

const input = {
  businessName: 'Barbería Prueba',
  slug: 'barberia-prueba',
  ownerName: 'Dueño Prueba',
  branchName: 'Centro',
  branchCode: 'centro',
  firstServiceName: 'Corte',
};

describe('Onboarding plan selection (FR-017, BR-069)', () => {
  it('defaults to starter only for older clients, rejects unknown plans, and leaves private MVP input unchanged', () => {
    expect(onboardingSchema.parse(input).planCode).toBe('starter');
    expect(onboardingSchema.safeParse({ ...input, planCode: 'pro' }).success).toBe(false);
    expect(privateTenantSchema.shape).not.toHaveProperty('planCode');
  });

  it.each(['starter', 'growth', 'enterprise'] as const)(
    'creates exactly one branch and a trial of %s with server-owned catalog values',
    async (planCode) => {
      const query = vi
        .fn<(sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>>()
        .mockResolvedValue({ rows: [] });
      const release = vi.fn();
      const pool = { connect: vi.fn(async () => ({ query, release })) } as unknown as Pool;
      await provisionTenantOnboarding(
        pool,
        onboardingSchema.parse({ ...input, planCode, monthlyPriceMinor: 1 }),
        { requestId: 'plan-test' as RequestId },
      );
      const plan = SAAS_PLAN_CATALOG[planCode];
      const subscription = query.mock.calls.find(([sql]) =>
        sql.includes('INSERT INTO core.saas_subscriptions'),
      );
      expect(subscription?.[0]).toContain("'trialing'");
      expect(subscription?.[0]).toContain("interval '14 days'");
      expect(subscription?.[1]?.slice(1)).toEqual([
        planCode,
        plan.maxBranches,
        plan.maxStaff,
        plan.monthlyPriceMinor,
        plan.currency,
      ]);
      expect(
        query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO core.branches')),
      ).toHaveLength(1);
      expect(query.mock.calls.at(-1)?.[0]).toBe('COMMIT');
    },
  );
});
