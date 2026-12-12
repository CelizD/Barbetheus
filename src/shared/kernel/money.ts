import { z } from 'zod';

/**
 * Supported ISO 4217 currencies for v1.0 (NFR-007, ADR-004).
 */
export const SUPPORTED_CURRENCIES = ['MXN', 'USD'] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

/**
 * Basis points denominator: 10,000 bps = 100.00%.
 * Using integers avoids floating-point rounding drift (ADR-004, AGENTS.md §4).
 */
export const BASIS_POINTS_SCALE = 10_000n;

export const moneySchema = z.object({
  amount: z.number().int().safe(),
  currency: z.enum(SUPPORTED_CURRENCIES),
});

export interface Money {
  /** Integer minor units (e.g., centavos/cents: 12500 = 125.00). */
  readonly amount: number;
  readonly currency: CurrencyCode;
}

export type RoundingMode = 'half-even' | 'half-up';

export function createMoney(amount: number, currency: CurrencyCode): Money {
  if (!Number.isSafeInteger(amount)) {
    throw new RangeError(`Money amount must be a safe integer in minor units, received: ${amount}`);
  }
  return Object.freeze({ amount, currency });
}

export function assertSameCurrency(a: Money, b: Money): void {
  if (a.currency !== b.currency) {
    throw new Error(`Currency mismatch: cannot combine ${a.currency} and ${b.currency} (DB-004).`);
  }
}

export function addMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return createMoney(a.amount + b.amount, a.currency);
}

export function subtractMoney(a: Money, b: Money): Money {
  assertSameCurrency(a, b);
  return createMoney(a.amount - b.amount, a.currency);
}

export function negateMoney(money: Money): Money {
  return createMoney(money.amount === 0 ? 0 : -money.amount, money.currency);
}

/**
 * Multiplies a Money value by a rate expressed in integer basis points (100 bps = 1%).
 * Uses exact BigInt arithmetic with deterministic rounding (default: half-even).
 */
export function applyBasisPoints(
  money: Money,
  basisPoints: number,
  rounding: RoundingMode = 'half-even',
): Money {
  if (!Number.isSafeInteger(basisPoints)) {
    throw new RangeError(`Basis points must be a safe integer, received: ${basisPoints}`);
  }

  const numerator = BigInt(money.amount) * BigInt(basisPoints);
  const quotient = numerator / BASIS_POINTS_SCALE;
  const remainder = numerator % BASIS_POINTS_SCALE;

  if (remainder === 0n) {
    return createMoney(Number(quotient), money.currency);
  }

  const isNegative = numerator < 0n;
  const absRemainder = isNegative ? -remainder : remainder;
  const half = BASIS_POINTS_SCALE / 2n;

  let roundAwayFromZero = false;
  if (absRemainder > half) {
    roundAwayFromZero = true;
  } else if (absRemainder === half) {
    if (rounding === 'half-up') {
      roundAwayFromZero = true;
    } else {
      // half-even: round to nearest even integer
      roundAwayFromZero = (quotient < 0n ? -quotient : quotient) % 2n === 1n;
    }
  }

  const adjusted = roundAwayFromZero ? quotient + (isNegative ? -1n : 1n) : quotient;
  return createMoney(Number(adjusted), money.currency);
}

/**
 * Allocates a Money amount across integer weights while strictly conserving minor units
 * (largest-remainder distribution; sum of allocations === original amount).
 */
export function allocateMoney(money: Money, weights: readonly number[]): readonly Money[] {
  if (weights.length === 0) {
    throw new RangeError('Allocation weights must not be empty.');
  }

  let totalWeight = 0n;
  for (const weight of weights) {
    if (!Number.isSafeInteger(weight) || weight < 0) {
      throw new RangeError(`Allocation weight must be a non-negative safe integer: ${weight}`);
    }
    totalWeight += BigInt(weight);
  }

  if (totalWeight <= 0n) {
    throw new RangeError('Sum of allocation weights must be greater than zero.');
  }

  const totalAmount = BigInt(money.amount);
  const sign = totalAmount < 0n ? -1n : 1n;
  const absAmount = totalAmount < 0n ? -totalAmount : totalAmount;

  const shares = weights.map((weight, index) => {
    const scaled = absAmount * BigInt(weight);
    return {
      index,
      base: scaled / totalWeight,
      remainder: scaled % totalWeight,
    };
  });

  let allocated = shares.reduce((acc, item) => acc + item.base, 0n);
  let leftover = absAmount - allocated;

  const sortedByRemainder = [...shares].sort((a, b) => {
    if (b.remainder > a.remainder) return 1;
    if (b.remainder < a.remainder) return -1;
    return a.index - b.index;
  });

  const finalAmounts = new Array<bigint>(weights.length).fill(0n);
  for (const item of shares) {
    finalAmounts[item.index] = item.base;
  }

  let cursor = 0;
  while (leftover > 0n) {
    const target = sortedByRemainder[cursor];
    if (!target) break;
    finalAmounts[target.index] = (finalAmounts[target.index] ?? 0n) + 1n;
    leftover -= 1n;
    allocated += 1n;
    cursor += 1;
  }

  return finalAmounts.map((amount) => createMoney(Number(amount * sign), money.currency));
}

/** Parse a nonnegative decimal UI amount exactly; a bounded minor-unit result or null. */
export function parseMinorDecimal(value: string): number | null {
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(value.trim())) return null;
  const [major, fraction = ''] = value.trim().split('.');
  const minor = BigInt(major ?? '0') * 100n + BigInt(fraction.padEnd(2, '0'));
  return minor <= 1_000_000_000_000n ? Number(minor) : null;
}

/** Format persisted minor units without converting aggregate integers to binary floats. */
export function formatMinorExact(value: string | number, currency: CurrencyCode): string {
  const minor = BigInt(value);
  const abs = minor < 0n ? -minor : minor;
  return (
    (minor < 0n ? '-' : '') +
    (abs / 100n).toLocaleString('es-MX') +
    '.' +
    String(abs % 100n).padStart(2, '0') +
    ' ' +
    currency
  );
}
