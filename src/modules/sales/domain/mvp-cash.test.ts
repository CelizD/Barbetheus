import { describe, it, expect } from 'vitest';
import { mvpCheckoutSchema, mvpCashCloseSchema, safeMinor } from './mvp-cash';
import { parseMinorDecimal, formatMinorExact } from '@/shared/kernel/money';

const id = '11111111-1111-4111-8111-111111111111';
describe('MVP cash financial input', () => {
  it('parses exact amounts, including one cent, without numeric coercion', () => {
    expect(parseMinorDecimal('0.01')).toBe(1);
    expect(parseMinorDecimal('100.10')).toBe(10010);
    expect(parseMinorDecimal('1.001')).toBeNull();
    expect(parseMinorDecimal('1e3')).toBeNull();
    expect(parseMinorDecimal('-1')).toBeNull();
    expect(formatMinorExact('-1', 'MXN')).toBe('-0.01 MXN');
    expect(() => safeMinor(9007199254740992n)).toThrow('RULE_VIOLATION');
  });
  it('rejects arbitrary price fields, unsupported payment methods and negative tips', () => {
    const valid = {
      appointmentId: id,
      expectedAppointmentVersion: 1,
      cashSessionId: id,
      expectedTotalMinor: 10001,
      method: 'transfer',
      tipMinor: 1,
      emailReceipt: false,
    };
    expect(mvpCheckoutSchema.safeParse(valid).success).toBe(true);
    expect(mvpCheckoutSchema.safeParse({ ...valid, priceMinor: 1 }).success).toBe(false);
    expect(mvpCheckoutSchema.safeParse({ ...valid, method: 'gift_card' }).success).toBe(false);
    expect(mvpCheckoutSchema.safeParse({ ...valid, tipMinor: -1 }).success).toBe(false);
    expect(
      mvpCashCloseSchema.safeParse({ sessionId: id, countedCashMinor: 0, expectedVersion: 0 })
        .success,
    ).toBe(false);
  });
});
