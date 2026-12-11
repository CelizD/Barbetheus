import { AppError } from '@/shared/http/errors';

export interface StampCardState {
  readonly stampsCollected: number;
  readonly stampsRequired: number;
  readonly freeCutsAvailable: number;
  readonly totalRedeemed: number;
}

export interface StampEarnResult {
  readonly nextState: StampCardState;
  readonly newlyUnlockedFreeCuts: number;
  readonly remainingForNextFreeCut: number;
}

/**
 * Adds one or more stamps to a customer's digital stamp card and rolls over
 * full cards into available free cuts cleanly using integer arithmetic.
 */
export function earnStamps(card: StampCardState, stampsToAdd = 1): StampEarnResult {
  if (!Number.isInteger(stampsToAdd) || stampsToAdd < 1) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'stampsToAdd', issue: 'Must be a positive integer.' }],
    });
  }
  const required = Math.max(2, card.stampsRequired);
  const totalStamps = card.stampsCollected + stampsToAdd;
  const newlyUnlockedFreeCuts = Math.floor(totalStamps / required);
  const nextCollected = totalStamps % required;

  return {
    nextState: {
      stampsCollected: nextCollected,
      stampsRequired: required,
      freeCutsAvailable: card.freeCutsAvailable + newlyUnlockedFreeCuts,
      totalRedeemed: card.totalRedeemed,
    },
    newlyUnlockedFreeCuts,
    remainingForNextFreeCut: required - nextCollected,
  };
}

/**
 * Redeems one available free cut from a customer's digital stamp card.
 */
export function redeemFreeCut(card: StampCardState): StampCardState {
  if (card.freeCutsAvailable < 1) {
    throw new AppError('CONFLICT', {
      details: [{ issue: 'No free cuts available to redeem.' }],
    });
  }
  return {
    ...card,
    freeCutsAvailable: card.freeCutsAvailable - 1,
    totalRedeemed: card.totalRedeemed + 1,
  };
}

/**
 * Generates a readable, uppercase referral code (e.g. "DIEGO-4821").
 */
export function generateReferralCode(customerName: string, suffix: string): string {
  const cleanPrefix = customerName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 6);
  const cleanSuffix = suffix
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 4);
  return `${cleanPrefix || 'BARBER'}-${cleanSuffix || '2026'}`;
}

export interface ReferralEvaluationInput {
  readonly referrerCustomerId: string;
  readonly referredCustomerId: string;
  readonly active: boolean;
  readonly alreadyRedeemed: boolean;
  readonly rewardPoints: number;
}

export interface ReferralEvaluationResult {
  readonly allowed: boolean;
  readonly reason?: 'inactive_code' | 'self_referral' | 'already_redeemed';
  readonly pointsForReferrer: number;
  readonly pointsForReferred: number;
}

export function evaluateReferralRedemption(
  input: ReferralEvaluationInput,
): ReferralEvaluationResult {
  if (!input.active) {
    return {
      allowed: false,
      reason: 'inactive_code',
      pointsForReferrer: 0,
      pointsForReferred: 0,
    };
  }
  if (input.referrerCustomerId === input.referredCustomerId) {
    return {
      allowed: false,
      reason: 'self_referral',
      pointsForReferrer: 0,
      pointsForReferred: 0,
    };
  }
  if (input.alreadyRedeemed) {
    return {
      allowed: false,
      reason: 'already_redeemed',
      pointsForReferrer: 0,
      pointsForReferred: 0,
    };
  }
  return {
    allowed: true,
    pointsForReferrer: input.rewardPoints,
    pointsForReferred: input.rewardPoints,
  };
}
