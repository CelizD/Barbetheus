import { getServerEnv } from '@/shared/config/env';

export interface StripeRuntimeConfig {
  readonly secretKey: string;
  readonly priceIds: {
    readonly starter: string | undefined;
    readonly growth: string | undefined;
    readonly enterprise: string | undefined;
  };
  readonly appUrl: string;
}

/** Null when billing is not configured (no key): checkout/portal then answer 503. */
export function stripeConfigFromEnv(): StripeRuntimeConfig | null {
  const env = getServerEnv();
  if (!env.STRIPE_SECRET_KEY) return null;
  if (env.APP_ENV === 'production' && !/^(?:sk|rk)_live_/.test(env.STRIPE_SECRET_KEY)) return null;
  return {
    secretKey: env.STRIPE_SECRET_KEY,
    priceIds: {
      starter: env.STRIPE_PRICE_STARTER,
      growth: env.STRIPE_PRICE_GROWTH,
      enterprise: env.STRIPE_PRICE_ENTERPRISE,
    },
    appUrl: env.NEXT_PUBLIC_APP_URL,
  };
}
