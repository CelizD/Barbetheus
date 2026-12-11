import type { CurrencyCode } from '@/shared/kernel/money';

export interface VipMembershipPlan {
  readonly id: string;
  readonly name: string;
  readonly priceMinor: number;
  readonly currency: CurrencyCode;
  readonly cutsPerMonth: number;
  readonly beardsPerMonth: number;
  readonly productDiscountBps: number;
  readonly perks: readonly string[];
  readonly featured: boolean;
}

export const VIP_MEMBERSHIP_PLANS: readonly VipMembershipPlan[] = [
  {
    id: 'vip-classic',
    name: 'Club Clásico',
    priceMinor: 59_000,
    currency: 'MXN',
    cutsPerMonth: 2,
    beardsPerMonth: 0,
    productDiscountBps: 1_000,
    perks: ['2 cortes al mes', '10% desc. en productos', 'Sin anticipo al reservar'],
    featured: false,
  },
  {
    id: 'vip-executive',
    name: 'Club Ejecutivo VIP',
    priceMinor: 99_000,
    currency: 'MXN',
    cutsPerMonth: 3,
    beardsPerMonth: 2,
    productDiscountBps: 1_500,
    perks: ['3 cortes + 2 barbas al mes', 'Prioridad en lista de espera', '15% desc. en productos'],
    featured: true,
  },
  {
    id: 'vip-unlimited',
    name: 'Club Ilimitado',
    priceMinor: 149_000,
    currency: 'MXN',
    cutsPerMonth: 99,
    beardsPerMonth: 99,
    productDiscountBps: 2_000,
    perks: ['Cortes y barbas ilimitados', 'Toalla caliente incluida', '20% desc. en productos'],
    featured: false,
  },
];

export interface VipCreditRedemptionResult {
  readonly redeemed: boolean;
  readonly remainingCredits: number;
  readonly chargeDueMinor: number;
}

/**
 * Deducts 1 monthly VIP credit if available; otherwise keeps the regular service price due.
 */
export function redeemVipCredit(
  availableCredits: number,
  servicePriceMinor: number,
): VipCreditRedemptionResult {
  if (availableCredits <= 0) {
    return {
      redeemed: false,
      remainingCredits: 0,
      chargeDueMinor: servicePriceMinor,
    };
  }
  return {
    redeemed: true,
    remainingCredits: availableCredits - 1,
    chargeDueMinor: 0,
  };
}
