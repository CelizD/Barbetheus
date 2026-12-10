import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { assertGiftCardRedeemable, selectBestPromotion } from './commercial';

describe('v1.2 Commercial Domain: Gift Cards & Promotions (BR-056, BR-057)', () => {
  it('selects highest-value valid promotion without stacking non-stackable promos (BR-057)', () => {
    const promos = [
      {
        id: 'p1',
        code: 'SUMMER10',
        name: '10% Off',
        discountType: 'percentage_bps' as const,
        discountValue: 1_000,
        currency: 'MXN' as const,
        stackable: false,
        minSubtotalMinor: 0,
      },
      {
        id: 'p2',
        code: 'VIP25',
        name: '25% VIP',
        discountType: 'percentage_bps' as const,
        discountValue: 2_500,
        currency: 'MXN' as const,
        stackable: false,
        minSubtotalMinor: 20_000,
      },
      {
        id: 'p3',
        code: 'LOYAL50',
        name: '$50 Stackable',
        discountType: 'fixed_minor' as const,
        discountValue: 5_000,
        currency: 'MXN' as const,
        stackable: true,
        minSubtotalMinor: 0,
      },
    ];

    // On 40,000 minor units: VIP25 gives 10,000 vs stackable LOYAL50 (5,000) -> VIP25 wins alone!
    const res1 = selectBestPromotion(40_000, 'MXN', promos);
    expect(res1.appliedCodes).toEqual(['VIP25']);
    expect(res1.totalDiscountMinor).toBe(10_000);
    expect(res1.netSubtotalMinor).toBe(30_000);

    // If two stackables sum to 12,000 > VIP25 (10,000), stackable combination wins!
    const res2 = selectBestPromotion(40_000, 'MXN', [
      ...promos,
      {
        id: 'p4',
        code: 'BONUS70',
        name: '$70 Stackable',
        discountType: 'fixed_minor',
        discountValue: 7_000,
        currency: 'MXN',
        stackable: true,
        minSubtotalMinor: 0,
      },
    ]);
    expect(res2.appliedCodes).toEqual(['LOYAL50', 'BONUS70']);
    expect(res2.totalDiscountMinor).toBe(12_000);
  });

  it('enforces gift card balance, status, and expiration invariants (BR-056)', () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    expect(() =>
      assertGiftCardRedeemable({
        status: 'active',
        balanceMinor: 50_000,
        requestedMinor: 20_000,
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
        now,
      }),
    ).not.toThrow();

    expect(() =>
      assertGiftCardRedeemable({
        status: 'active',
        balanceMinor: 10_000,
        requestedMinor: 15_000,
        expiresAt: null,
        now,
      }),
    ).toThrow(AppError);

    expect(() =>
      assertGiftCardRedeemable({
        status: 'active',
        balanceMinor: 50_000,
        requestedMinor: 10_000,
        expiresAt: new Date('2026-01-01T00:00:00.000Z'),
        now,
      }),
    ).toThrow(AppError);
  });
});
