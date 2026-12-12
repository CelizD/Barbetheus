import { describe, expect, it } from 'vitest';
import { exceedsFreeDiscountLimit } from './pos-rules';

describe('exceedsFreeDiscountLimit (BR-032)', () => {
  it('allows no discount and exactly 20 %', () => {
    expect(exceedsFreeDiscountLimit(0, 35_000)).toBe(false);
    expect(exceedsFreeDiscountLimit(7_000, 35_000)).toBe(false);
  });

  it('flags anything above 20 % by a single minor unit', () => {
    expect(exceedsFreeDiscountLimit(7_001, 35_000)).toBe(true);
    expect(exceedsFreeDiscountLimit(1, 0)).toBe(true);
  });

  it('is exact for very large amounts', () => {
    const gross = Number.MAX_SAFE_INTEGER - 4;
    expect(exceedsFreeDiscountLimit(Math.floor(gross / 5), gross)).toBe(false);
    expect(exceedsFreeDiscountLimit(Math.floor(gross / 5) + 1, gross)).toBe(true);
  });

  it('rejects invalid input', () => {
    expect(() => exceedsFreeDiscountLimit(-1, 10)).toThrow(RangeError);
    expect(() => exceedsFreeDiscountLimit(1.5, 10)).toThrow(RangeError);
  });
});
