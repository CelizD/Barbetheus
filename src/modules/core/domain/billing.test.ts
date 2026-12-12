import { createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { mapStripeEvent, parseStripeEnvelope, verifyStripeSignature } from './billing';

const SECRET = 'whsec_unit_test_secret_value';
const sign = (body: string, ts: number, secret = SECRET) =>
  `t=${ts},v1=${createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')}`;

describe('verifyStripeSignature', () => {
  const body = '{"id":"evt_1"}';
  const now = 1_800_000_000;

  it('accepts a valid signature, including when a rotated secret adds extra v1 entries', () => {
    const header = `${sign(body, now)},v1=${'0'.repeat(64)}`;
    expect(verifyStripeSignature({ rawBody: body, header, secret: SECRET, nowSeconds: now })).toBe(
      true,
    );
  });

  it.each([
    ['missing header', null],
    ['garbage', 'nope'],
    ['wrong secret', sign(body, now, 'other_secret_value_12345')],
    ['stale timestamp', sign(body, now - 301)],
    ['future timestamp', sign(body, now + 301)],
    ['non-hex signature', `t=${now},v1=zzzz`],
    ['no timestamp', `v1=${'a'.repeat(64)}`],
  ])('rejects %s', (_label, header) => {
    expect(verifyStripeSignature({ rawBody: body, header, secret: SECRET, nowSeconds: now })).toBe(
      false,
    );
  });

  it('rejects when the body was tampered with', () => {
    expect(
      verifyStripeSignature({
        rawBody: body + ' ',
        header: sign(body, now),
        secret: SECRET,
        nowSeconds: now,
      }),
    ).toBe(false);
  });
});

describe('mapStripeEvent', () => {
  const tenant = '123e4567-e89b-42d3-a456-426614174000';
  const priceToPlan = (id?: string) => (id === 'price_g' ? ('growth' as const) : undefined);
  const env = (type: string, object: Record<string, unknown>) =>
    parseStripeEnvelope(JSON.stringify({ id: 'evt_x', type, data: { object } }));

  it('takes plan limits from OUR catalog, never from the payload', () => {
    const mapped = mapStripeEvent(
      env('invoice.paid', {
        subscription: 'sub_1',
        customer: 'cus_1',
        subscription_details: { metadata: { tenant_id: tenant } },
        lines: {
          data: [
            { price: { id: 'price_g' }, period: { start: 1_700_000_000, end: 1_702_592_000 } },
          ],
        },
        max_branches: 9999,
      }),
      priceToPlan,
    );
    expect(mapped).toMatchObject({
      type: 'payment_succeeded',
      tenantId: tenant,
      planCode: 'growth',
      maxBranches: 5,
      maxStaff: 30,
      priceMinor: 149_900,
    });
  });

  it('ignores a malformed tenant id and unknown event types', () => {
    const mapped = mapStripeEvent(
      env('invoice.payment_failed', {
        subscription: 'sub_1',
        subscription_details: { metadata: { tenant_id: "x'; DROP TABLE" } },
      }),
      priceToPlan,
    );
    expect(mapped?.tenantId).toBeUndefined();
    expect(mapStripeEvent(env('charge.refunded', { id: 'ch_1' }), priceToPlan)).toBeNull();
  });

  it('maps deletion to cancellation and rejects malformed envelopes', () => {
    expect(
      mapStripeEvent(env('customer.subscription.deleted', { id: 'sub_1' }), priceToPlan),
    ).toMatchObject({ type: 'subscription_canceled', providerSubscriptionId: 'sub_1' });
    expect(() => parseStripeEnvelope('not json')).toThrow();
    expect(() => parseStripeEnvelope('{"type":"x"}')).toThrow();
  });
});
