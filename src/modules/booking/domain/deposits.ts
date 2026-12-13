import { z } from 'zod';
import type { CurrencyCode } from '@/shared/kernel/money';

export interface DepositPolicy {
  readonly enabled: boolean;
  readonly mode: 'percent' | 'fixed';
  /** Basis points: 2500 = 25.00% (FIN-001, zero floating-point math) */
  readonly percentBps: number;
  /** Integer minor units (e.g. 10000 = $100.00 MXN) */
  readonly fixedAmountMinor: number;
  readonly currency: CurrencyCode;
  readonly freeCancelHours: number;
  readonly noShowForfeit: boolean;
}

export interface DepositQuote {
  readonly serviceTotalMinor: number;
  readonly depositMinor: number;
  readonly balanceAtShopMinor: number;
  readonly currency: CurrencyCode;
  readonly depositRequired: boolean;
  readonly freeCancelHours: number;
  readonly noShowForfeit: boolean;
}

export const DEFAULT_DEPOSIT_POLICY: DepositPolicy = {
  enabled: true,
  mode: 'percent',
  percentBps: 2_500,
  fixedAmountMinor: 0,
  currency: 'MXN',
  freeCancelHours: 4,
  noShowForfeit: true,
};

export const upsertDepositPolicySchema = z.object({
  branchId: z.string().uuid(),
  enabled: z.boolean(),
  mode: z.enum(['percent', 'fixed']),
  percentBps: z.number().int().min(0).max(10_000),
  fixedAmountMinor: z.number().int().min(0).max(100_000_000),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  freeCancelHours: z.number().int().min(0).max(168),
  noShowForfeit: z.boolean().default(true),
  paidBookingOptIn: z.boolean().optional(),
});

export const acceptedDepositSchema = z
  .object({
    depositMinor: z.number().int().positive().max(100_000_000),
    serviceTotalMinor: z.number().int().positive().max(100_000_000),
    currency: z.enum(['MXN', 'USD']),
    freeCancelHours: z.number().int().min(0).max(168),
    noShowForfeit: z.boolean(),
  })
  .strict();
export type AcceptedDeposit = z.infer<typeof acceptedDepositSchema>;

export const calculateDepositSchema = z.object({
  serviceTotalMinor: z.number().int().min(0).max(100_000_000),
  policy: z.object({
    enabled: z.boolean(),
    mode: z.enum(['percent', 'fixed']),
    percentBps: z.number().int().min(0).max(10_000),
    fixedAmountMinor: z.number().int().min(0).max(100_000_000),
    currency: z.enum(['MXN', 'USD']),
    freeCancelHours: z.number().int().min(0).max(168),
    noShowForfeit: z.boolean(),
  }),
});

/**
 * Computes exact integer minor-unit online deposit and remaining in-shop balance (FIN-001).
 * Invariant: depositMinor + balanceAtShopMinor === serviceTotalMinor.
 */
export function calculateDepositQuote(
  serviceTotalMinor: number,
  policy: DepositPolicy,
): DepositQuote {
  if (!Number.isInteger(serviceTotalMinor) || serviceTotalMinor < 0) {
    throw new Error('serviceTotalMinor must be a non-negative integer');
  }

  if (!policy.enabled || serviceTotalMinor === 0) {
    return {
      serviceTotalMinor,
      depositMinor: 0,
      balanceAtShopMinor: serviceTotalMinor,
      currency: policy.currency,
      depositRequired: false,
      freeCancelHours: policy.freeCancelHours,
      noShowForfeit: policy.noShowForfeit,
    };
  }

  let rawDeposit = 0;
  if (policy.mode === 'percent') {
    const bps = Math.max(0, Math.min(10_000, Math.trunc(policy.percentBps)));
    rawDeposit = Math.round((serviceTotalMinor * bps) / 10_000);
  } else {
    rawDeposit = Math.max(0, Math.trunc(policy.fixedAmountMinor));
  }

  const depositMinor = Math.min(serviceTotalMinor, rawDeposit);
  const balanceAtShopMinor = serviceTotalMinor - depositMinor;

  return {
    serviceTotalMinor,
    depositMinor,
    balanceAtShopMinor,
    currency: policy.currency,
    depositRequired: depositMinor > 0,
    freeCancelHours: policy.freeCancelHours,
    noShowForfeit: policy.noShowForfeit,
  };
}
