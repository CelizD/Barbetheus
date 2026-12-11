import { describe, expect, it } from 'vitest';
import {
  earnStamps,
  evaluateReferralRedemption,
  generateReferralCode,
  redeemFreeCut,
} from './stamps-and-referrals';

describe('Digital Stamp Cards & Referral Rewards (Wave 1)', () => {
  it('earns stamps and unlocks free cuts cleanly on rollover', () => {
    const start = {
      stampsCollected: 9,
      stampsRequired: 10,
      freeCutsAvailable: 0,
      totalRedeemed: 0,
    };

    const res = earnStamps(start, 1);
    expect(res.newlyUnlockedFreeCuts).toBe(1);
    expect(res.nextState.stampsCollected).toBe(0);
    expect(res.nextState.freeCutsAvailable).toBe(1);
    expect(res.remainingForNextFreeCut).toBe(10);

    const redeemed = redeemFreeCut(res.nextState);
    expect(redeemed.freeCutsAvailable).toBe(0);
    expect(redeemed.totalRedeemed).toBe(1);

    expect(() => redeemFreeCut(redeemed)).toThrow();
    expect(() => earnStamps(start, 0)).toThrow();
  });

  it('generates clean uppercase referral codes without diacritics', () => {
    expect(generateReferralCode('Sofía García', '48ab')).toBe('SOFIAG-48AB');
    expect(generateReferralCode('!!!', '')).toBe('BARBER-2026');
  });

  it('enforces referral anti-abuse rules (inactive, self-referral, duplicate)', () => {
    expect(
      evaluateReferralRedemption({
        referrerCustomerId: 'c1',
        referredCustomerId: 'c1',
        active: true,
        alreadyRedeemed: false,
        rewardPoints: 150,
      }),
    ).toEqual({
      allowed: false,
      reason: 'self_referral',
      pointsForReferrer: 0,
      pointsForReferred: 0,
    });

    expect(
      evaluateReferralRedemption({
        referrerCustomerId: 'c1',
        referredCustomerId: 'c2',
        active: false,
        alreadyRedeemed: false,
        rewardPoints: 150,
      }).reason,
    ).toBe('inactive_code');

    expect(
      evaluateReferralRedemption({
        referrerCustomerId: 'c1',
        referredCustomerId: 'c2',
        active: true,
        alreadyRedeemed: true,
        rewardPoints: 150,
      }).reason,
    ).toBe('already_redeemed');

    expect(
      evaluateReferralRedemption({
        referrerCustomerId: 'c1',
        referredCustomerId: 'c2',
        active: true,
        alreadyRedeemed: false,
        rewardPoints: 150,
      }),
    ).toEqual({
      allowed: true,
      pointsForReferrer: 150,
      pointsForReferred: 150,
    });
  });
});
