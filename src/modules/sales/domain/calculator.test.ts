import { describe, expect, it } from 'vitest';
import { calculateSaleTotals } from './calculator';

describe('POS Money Calculator (T-MONEY, FINANCIAL_ENGINE.md §2, FIN-001)', () => {
  it('computes exclusive 16% IVA, clamps line discounts, and distributes order discounts conserving centavos', () => {
    const result = calculateSaleTotals({
      currency: 'MXN',
      orderDiscountMinor: 100, // $1.00 split across 3 equal lines -> 34 + 33 + 33
      lines: [
        {
          itemType: 'service',
          description: 'Corte',
          quantity: 1,
          unitPriceMinor: 10000,
          taxRateBps: 1600,
        },
        {
          itemType: 'service',
          description: 'Barba',
          quantity: 1,
          unitPriceMinor: 10000,
          taxRateBps: 1600,
        },
        {
          itemType: 'product',
          description: 'Cera',
          quantity: 1,
          unitPriceMinor: 10000,
          taxRateBps: 1600,
        },
      ],
    });

    expect(result.lines.map((l) => l.orderDiscountShareMinor)).toEqual([34, 33, 33]);
    expect(result.discountMinor).toBe(100);
    // FIN-001 invariant
    expect(result.subtotalMinor - result.discountMinor + result.taxMinor).toBe(result.totalMinor);
    expect(result.lines.reduce((sum, l) => sum + l.lineTotalMinor, 0)).toBe(result.totalMinor);
  });

  it('clamps excessive discounts so a line never becomes negative (BR-032)', () => {
    const result = calculateSaleTotals({
      currency: 'USD',
      orderDiscountMinor: 99999,
      lines: [
        {
          itemType: 'service',
          description: 'Trim',
          quantity: 1,
          unitPriceMinor: 2500,
          lineDiscountMinor: 5000,
          taxRateBps: 825,
        },
      ],
    });

    expect(result.totalMinor).toBe(0);
    expect(result.taxMinor).toBe(0);
    expect(result.subtotalMinor - result.discountMinor + result.taxMinor).toBe(0);
  });

  it('supports inclusive tax mode while preserving FIN-001 and exact line totals', () => {
    const result = calculateSaleTotals({
      currency: 'MXN',
      lines: [
        {
          itemType: 'service',
          description: 'Corte IVA incluido',
          quantity: 1,
          unitPriceMinor: 11600,
          taxRateBps: 1600,
          taxMode: 'inclusive',
        },
      ],
    });

    expect(result.totalMinor).toBe(11600);
    expect(result.taxMinor).toBe(1600);
    expect(result.subtotalMinor).toBe(10000);
    expect(result.subtotalMinor - result.discountMinor + result.taxMinor).toBe(result.totalMinor);
  });

  it('property-style invariant check: FIN-001 and non-negativity hold across varied prices, rates, and discounts', () => {
    const prices = [0, 1, 99, 333, 12500, 99999];
    const rates = [0, 500, 825, 1600];
    const orderDiscounts = [0, 1, 17, 500, 50000];

    for (const unitPriceMinor of prices) {
      for (const taxRateBps of rates) {
        for (const orderDiscountMinor of orderDiscounts) {
          for (const taxMode of ['exclusive', 'inclusive'] as const) {
            const res = calculateSaleTotals({
              currency: 'MXN',
              orderDiscountMinor,
              lines: [
                {
                  itemType: 'service',
                  description: 'A',
                  quantity: 2,
                  unitPriceMinor,
                  taxRateBps,
                  taxMode,
                },
                {
                  itemType: 'product',
                  description: 'B',
                  quantity: 1,
                  unitPriceMinor: unitPriceMinor + 37,
                  taxRateBps,
                  taxMode,
                },
              ],
            });

            expect(res.totalMinor).toBeGreaterThanOrEqual(0);
            expect(res.subtotalMinor - res.discountMinor + res.taxMinor).toBe(res.totalMinor);
            expect(res.lines.reduce((s, l) => s + l.lineTotalMinor, 0)).toBe(res.totalMinor);
          }
        }
      }
    }
  });
});
