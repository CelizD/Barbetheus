import { describe, expect, it } from 'vitest';
import {
  addMoney,
  allocateMoney,
  applyBasisPoints,
  createMoney,
  negateMoney,
  subtractMoney,
} from './money';

describe('Money kernel (ADR-004)', () => {
  it('creates immutable integer minor-unit money and rejects non-integers', () => {
    const m = createMoney(12500, 'MXN');
    expect(m).toEqual({ amount: 12500, currency: 'MXN' });
    expect(Object.isFrozen(m)).toBe(true);
    expect(() => createMoney(12.5, 'MXN')).toThrow(RangeError);
    expect(() => createMoney(Number.NaN, 'USD')).toThrow(RangeError);
  });

  it('adds, subtracts, and negates same-currency values and rejects currency mismatch (DB-004)', () => {
    const a = createMoney(10000, 'MXN');
    const b = createMoney(2550, 'MXN');
    const usd = createMoney(500, 'USD');

    expect(addMoney(a, b)).toEqual({ amount: 12550, currency: 'MXN' });
    expect(subtractMoney(a, b)).toEqual({ amount: 7450, currency: 'MXN' });
    expect(negateMoney(b)).toEqual({ amount: -2550, currency: 'MXN' });
    expect(negateMoney(createMoney(0, 'USD')).amount).toBe(0);

    expect(() => addMoney(a, usd)).toThrow(/Currency mismatch/);
    expect(() => subtractMoney(a, usd)).toThrow(/Currency mismatch/);
  });

  it('applies basis points with exact BigInt arithmetic and deterministic rounding', () => {
    // 16% IVA on 100.00 MXN = 16.00 MXN
    expect(applyBasisPoints(createMoney(10000, 'MXN'), 1600)).toEqual({
      amount: 1600,
      currency: 'MXN',
    });

    // Halfway case: 1 * 5000 / 10000 = 0.5 -> half-even rounds to 0, half-up rounds to 1
    expect(applyBasisPoints(createMoney(1, 'MXN'), 5000, 'half-even').amount).toBe(0);
    expect(applyBasisPoints(createMoney(1, 'MXN'), 5000, 'half-up').amount).toBe(1);

    // 3 * 5000 / 10000 = 1.5 -> half-even rounds to 2
    expect(applyBasisPoints(createMoney(3, 'MXN'), 5000, 'half-even').amount).toBe(2);

    // Negative halfway case: -3 * 5000 / 10000 = -1.5 -> half-even rounds to -2
    expect(applyBasisPoints(createMoney(-3, 'MXN'), 5000, 'half-even').amount).toBe(-2);

    // Greater than half: 1 * 6000 / 10000 = 0.6 -> rounds to 1
    expect(applyBasisPoints(createMoney(1, 'USD'), 6000).amount).toBe(1);

    expect(() => applyBasisPoints(createMoney(100, 'MXN'), 12.5)).toThrow(RangeError);
  });

  it('allocates money across weights while strictly conserving minor units', () => {
    const total = createMoney(100, 'MXN');
    const split = allocateMoney(total, [1, 1, 1]);
    expect(split.map((m) => m.amount)).toEqual([34, 33, 33]);
    expect(split.reduce((sum, m) => sum + m.amount, 0)).toBe(total.amount);

    const negative = createMoney(-100, 'USD');
    const negSplit = allocateMoney(negative, [1, 2, 1]);
    expect(negSplit.map((m) => m.amount)).toEqual([-25, -50, -25]);
    expect(negSplit.reduce((sum, m) => sum + m.amount, 0)).toBe(negative.amount);

    // Property-style invariant check across varied amounts and weights
    for (const amount of [0, 1, 7, 99, 1001, 123456, -333]) {
      const money = createMoney(amount, 'MXN');
      const weights = [3, 5, 7, 11];
      const parts = allocateMoney(money, weights);
      const sum = parts.reduce((acc, p) => acc + p.amount, 0);
      expect(sum).toBe(amount);
    }

    expect(() => allocateMoney(total, [])).toThrow(RangeError);
    expect(() => allocateMoney(total, [0, 0])).toThrow(RangeError);
    expect(() => allocateMoney(total, [-1, 2])).toThrow(RangeError);
  });
});
