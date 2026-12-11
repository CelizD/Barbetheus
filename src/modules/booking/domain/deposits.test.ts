import { describe, expect, it } from 'vitest';
import { DEFAULT_DEPOSIT_POLICY, calculateDepositQuote, type DepositPolicy } from './deposits';

describe('Online booking deposit calculator (FIN-001 integer minor units)', () => {
  it('computes 25% deposit in basis points with exact integer invariant', () => {
    const quote = calculateDepositQuote(35_000, DEFAULT_DEPOSIT_POLICY);
    expect(quote.depositRequired).toBe(true);
    expect(quote.depositMinor).toBe(8_750);
    expect(quote.balanceAtShopMinor).toBe(26_250);
    expect(quote.depositMinor + quote.balanceAtShopMinor).toBe(35_000);
  });

  it('caps fixed deposit at service total when fixedAmountMinor exceeds price', () => {
    const policy: DepositPolicy = {
      enabled: true,
      mode: 'fixed',
      percentBps: 0,
      fixedAmountMinor: 50_000,
      currency: 'MXN',
      freeCancelHours: 6,
      noShowForfeit: true,
    };
    const quote = calculateDepositQuote(25_000, policy);
    expect(quote.depositMinor).toBe(25_000);
    expect(quote.balanceAtShopMinor).toBe(0);
  });

  it('returns zero deposit when disabled or service total is zero', () => {
    const disabledQuote = calculateDepositQuote(35_000, {
      ...DEFAULT_DEPOSIT_POLICY,
      enabled: false,
    });
    expect(disabledQuote.depositRequired).toBe(false);
    expect(disabledQuote.depositMinor).toBe(0);
    expect(disabledQuote.balanceAtShopMinor).toBe(35_000);

    const zeroQuote = calculateDepositQuote(0, DEFAULT_DEPOSIT_POLICY);
    expect(zeroQuote.depositRequired).toBe(false);
    expect(zeroQuote.depositMinor).toBe(0);
  });

  it('rejects negative or non-integer service totals', () => {
    expect(() => calculateDepositQuote(-100, DEFAULT_DEPOSIT_POLICY)).toThrow();
    expect(() => calculateDepositQuote(12.5, DEFAULT_DEPOSIT_POLICY)).toThrow();
  });
});
