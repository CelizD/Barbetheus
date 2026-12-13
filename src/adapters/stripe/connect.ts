import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import { getServerEnv } from '@/shared/config/env';

export type ConnectCountry = 'MX' | 'US';
export interface ConnectAccount {
  readonly id: string;
  readonly country: string;
  readonly detailsSubmitted: boolean;
  readonly chargesEnabled: boolean;
  readonly payoutsEnabled: boolean;
  readonly cardPaymentsActive: boolean;
}
export interface ConnectProvider {
  readonly livemode: boolean;
  createAccount(input: {
    tenantId: string;
    country: ConnectCountry;
    idempotencyKey: string;
  }): Promise<ConnectAccount>;
  retrieveAccount(accountId: string): Promise<ConnectAccount>;
  onboardingLink(accountId: string): Promise<{ url: string; expiresAt: number }>;
}
const accountSchema = z.object({
  id: z.string().regex(/^acct_[A-Za-z0-9]+$/),
  country: z.string(),
  details_submitted: z.boolean(),
  charges_enabled: z.boolean(),
  payouts_enabled: z.boolean(),
  capabilities: z.object({ card_payments: z.string().optional() }).optional(),
  controller: z.object({
    is_controller: z.literal(true),
    fees: z.object({ payer: z.literal('account') }),
    losses: z.object({ payments: z.literal('stripe') }),
    stripe_dashboard: z.object({ type: z.literal('full') }),
    requirement_collection: z.literal('stripe'),
  }),
});
export function createStripeConnectProvider(config: {
  secretKey: string;
  appUrl: string;
  livemode: boolean;
  fetchImpl?: typeof fetch;
}): ConnectProvider {
  const fetcher = config.fetchImpl ?? fetch;
  const origin = new URL(config.appUrl);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  )
    throw new AppError('SERVICE_UNAVAILABLE');
  const callback = new URL('/admin?section=settings', origin).toString();
  async function request(path: string, body?: URLSearchParams, key?: string): Promise<unknown> {
    try {
      const response = await fetcher('https://api.stripe.com/v1' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + config.secretKey,
          ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body ? { body } : {}),
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
        redirect: 'error',
      });
      if (!response.ok) throw new AppError('SERVICE_UNAVAILABLE');
      return await response.json();
    } catch {
      throw new AppError('SERVICE_UNAVAILABLE');
    }
  }
  function account(value: unknown): ConnectAccount {
    const parsed = accountSchema.safeParse(value);
    if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
    const a = parsed.data;
    return {
      id: a.id,
      country: a.country,
      detailsSubmitted: a.details_submitted,
      chargesEnabled: a.charges_enabled,
      payoutsEnabled: a.payouts_enabled,
      cardPaymentsActive: a.capabilities?.card_payments === 'active',
    };
  }
  return {
    livemode: config.livemode,
    async createAccount(input) {
      const body = new URLSearchParams({
        country: input.country,
        'controller[fees][payer]': 'account',
        'controller[losses][payments]': 'stripe',
        'controller[stripe_dashboard][type]': 'full',
        'controller[requirement_collection]': 'stripe',
        'capabilities[card_payments][requested]': 'true',
        'capabilities[transfers][requested]': 'true',
        'metadata[barbetheus_tenant_id]': input.tenantId,
      });
      const a = account(await request('/accounts', body, input.idempotencyKey));
      if (a.country !== input.country) throw new AppError('SERVICE_UNAVAILABLE');
      return a;
    },
    async retrieveAccount(accountId) {
      if (!/^acct_[A-Za-z0-9]+$/.test(accountId)) throw new AppError('VALIDATION_ERROR');
      const a = account(await request('/accounts/' + accountId));
      if (a.id !== accountId) throw new AppError('SERVICE_UNAVAILABLE');
      return a;
    },
    async onboardingLink(accountId) {
      const body = new URLSearchParams({
        account: accountId,
        type: 'account_onboarding',
        refresh_url: callback,
        return_url: callback,
      });
      const parsed = z
        .object({ url: z.string().url(), expires_at: z.number().int() })
        .safeParse(await request('/account_links', body));
      if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
      const url = new URL(parsed.data.url);
      if (
        url.protocol !== 'https:' ||
        url.hostname !== 'connect.stripe.com' ||
        url.port ||
        url.username ||
        url.password ||
        parsed.data.expires_at <= Math.floor(Date.now() / 1000)
      )
        throw new AppError('SERVICE_UNAVAILABLE');
      return { url: parsed.data.url, expiresAt: parsed.data.expires_at };
    },
  };
}
export function stripeConnectFromEnv(): ConnectProvider | null {
  const env = getServerEnv();
  const key = env.STRIPE_CONNECT_SECRET_KEY;
  if (!key) return null;
  const mode = /^(?:sk|rk)_(live|test)_/.exec(key)?.[1];
  if (!mode || (env.APP_ENV === 'production') !== (mode === 'live'))
    throw new AppError('SERVICE_UNAVAILABLE');
  return createStripeConnectProvider({
    secretKey: key,
    appUrl: env.NEXT_PUBLIC_APP_URL,
    livemode: mode === 'live',
  });
}
