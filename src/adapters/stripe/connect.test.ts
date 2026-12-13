import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStripeConnectProvider, stripeConnectFromEnv } from './connect';
import { resetEnvCacheForTesting } from '@/shared/config/env';

const account = {
  id: 'acct_synthetic',
  country: 'MX',
  details_submitted: true,
  charges_enabled: true,
  payouts_enabled: true,
  capabilities: { card_payments: 'active' },
  controller: {
    is_controller: true,
    fees: { payer: 'account' },
    losses: { payments: 'stripe' },
    stripe_dashboard: { type: 'full' },
    requirement_collection: 'stripe',
  },
};
const respond = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const make = (fetchImpl: typeof fetch, appUrl = 'https://barbetheus.example') =>
  createStripeConnectProvider({ secretKey: 'synthetic-key', appUrl, livemode: false, fetchImpl });

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvCacheForTesting();
});

describe('Stripe Connect direct account adapter', () => {
  it('uses a merchant-controlled account and a stable idempotency header', async () => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => respond(account));
    const p = make(fetcher);
    const a = await p.createAccount({
      country: 'MX',
      tenantId: 'tenant-test',
      idempotencyKey: 'intent-test',
    });
    expect(a).toEqual({
      id: account.id,
      country: 'MX',
      detailsSubmitted: true,
      chargesEnabled: true,
      payoutsEnabled: true,
      cardPaymentsActive: true,
    });
    expect(p.livemode).toBe(false);
    const [url, init] = fetcher.mock.calls[0]!;
    expect(url).toBe('https://api.stripe.com/v1/accounts');
    expect(init?.headers).toMatchObject({
      'Idempotency-Key': 'intent-test',
      Authorization: 'Bearer synthetic-key',
    });
    expect((init?.body as URLSearchParams).get('controller[losses][payments]')).toBe('stripe');
    expect((init?.body as URLSearchParams).get('controller[fees][payer]')).toBe('account');
    expect((init?.body as URLSearchParams).get('metadata[barbetheus_tenant_id]')).toBe(
      'tenant-test',
    );
    expect(await p.retrieveAccount(account.id)).toEqual(a);
    expect(fetcher.mock.calls[1]?.[0]).toBe('https://api.stripe.com/v1/accounts/' + account.id);
  });
  it('refuses an invalid account, country, controller, malformed response or transport error', async () => {
    const fetcher = vi.fn<typeof fetch>();
    const p = make(fetcher);
    const create = () =>
      p.createAccount({ country: 'MX', tenantId: 'tenant-test', idempotencyKey: 'intent-test' });
    await expect(p.retrieveAccount('../bad')).rejects.toThrow('VALIDATION_ERROR');
    fetcher.mockImplementationOnce(async () => respond({ ...account, country: 'US' }));
    await expect(create()).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockImplementationOnce(async () =>
      respond({
        ...account,
        controller: { ...account.controller, losses: { payments: 'application' } },
      }),
    );
    await expect(create()).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockImplementationOnce(async () => respond({ ...account, id: 'acct_other' }));
    await expect(p.retrieveAccount(account.id)).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockImplementationOnce(async () => respond({}, 401));
    await expect(create()).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockRejectedValueOnce(new Error('network'));
    await expect(create()).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockImplementationOnce(async () => respond({ ...account, capabilities: undefined }));
    expect((await p.retrieveAccount(account.id)).cardPaymentsActive).toBe(false);
  });
  it('returns only valid, unexpired Stripe-hosted links with fixed callbacks', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 1000;
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(async () =>
        respond({ url: 'https://connect.stripe.com/setup/test', expires_at: expiresAt }),
      );
    const p = make(fetcher);
    expect(await p.onboardingLink(account.id)).toEqual({
      url: 'https://connect.stripe.com/setup/test',
      expiresAt,
    });
    const body = fetcher.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get('return_url')).toBe('https://barbetheus.example/admin?section=settings');
    expect(body.get('refresh_url')).toBe(body.get('return_url'));
    for (const url of [
      'https://connect.stripe.com.attacker.example/x',
      'http://connect.stripe.com/x',
      'https://evil@connect.stripe.com/x',
      'https://connect.stripe.com:123/x',
      'https://evil:secret@connect.stripe.com/x',
    ]) {
      fetcher.mockImplementationOnce(async () => respond({ url, expires_at: expiresAt }));
      await expect(p.onboardingLink(account.id)).rejects.toThrow('SERVICE_UNAVAILABLE');
    }
    fetcher.mockImplementationOnce(async () =>
      respond({ url: 'https://connect.stripe.com/setup/test', expires_at: 1 }),
    );
    await expect(p.onboardingLink(account.id)).rejects.toThrow('SERVICE_UNAVAILABLE');
    fetcher.mockImplementationOnce(async () => respond({}));
    await expect(p.onboardingLink(account.id)).rejects.toThrow('SERVICE_UNAVAILABLE');
    for (const origin of [
      'http://example.test',
      'https://u:p@example.test',
      'https://u@example.test',
      'https://example.test/path',
      'https://example.test/?x=1',
      'https://example.test/#x',
    ])
      expect(() => make(fetcher, origin)).toThrow('SERVICE_UNAVAILABLE');
  });
  it('fails closed without a configured key or when the key mode does not match environment', () => {
    vi.stubEnv('APP_ENV', 'local');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://barbetheus.example');
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', '');
    resetEnvCacheForTesting();
    expect(stripeConnectFromEnv()).toBeNull();
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'sk_live_synthetic');
    resetEnvCacheForTesting();
    expect(() => stripeConnectFromEnv()).toThrow('SERVICE_UNAVAILABLE');
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'bad_mode');
    resetEnvCacheForTesting();
    expect(() => stripeConnectFromEnv()).toThrow('SERVICE_UNAVAILABLE');
    vi.stubEnv('STRIPE_CONNECT_SECRET_KEY', 'sk_test_synthetic');
    resetEnvCacheForTesting();
    expect(stripeConnectFromEnv()?.livemode).toBe(false);
  });
});
