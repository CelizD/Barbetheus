import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createDepositCheckoutProvider, parseDepositWebhook } from './deposit-checkout';

const orderId = '11111111-1111-4111-8111-111111111111';
const account = 'acct_Synthetic';
const id = 'cs_test_Synthetic';
const expiry = Math.floor(Date.now() / 1000) + 2700;
const metadata = { bt_deposit_order: orderId };
const open = {
  id,
  object: 'checkout.session',
  mode: 'payment',
  livemode: false,
  status: 'open',
  payment_status: 'unpaid',
  amount_total: 8750,
  currency: 'mxn',
  client_reference_id: orderId,
  metadata,
  expires_at: expiry,
  url: 'https://checkout.stripe.com/c/pay/synthetic',
  payment_intent: null,
};
const pi = {
  id: 'pi_Synthetic',
  object: 'payment_intent',
  livemode: false,
  status: 'succeeded',
  amount: 8750,
  amount_received: 8750,
  currency: 'mxn',
  metadata,
  latest_charge: {
    object: 'charge',
    paid: true,
    captured: true,
    amount: 8750,
    amount_refunded: 0,
    currency: 'mxn',
    disputed: false,
  },
};
const complete = {
  ...open,
  status: 'complete',
  payment_status: 'paid',
  url: null,
  payment_intent: pi,
};
function setup(
  value: unknown,
  status = 200,
  refundData: unknown = { object: 'list', has_more: false, data: [] },
) {
  const fetchImpl = vi.fn<typeof fetch>(
    async (url) =>
      new Response(JSON.stringify(String(url).includes('/refunds?') ? refundData : value), {
        status,
      }),
  );
  const provider = createDepositCheckoutProvider({
    secretKey: 'synthetic-test-only',
    appUrl: 'https://barbers.example.test',
    livemode: false,
    fetchImpl,
  });
  return { provider, fetchImpl };
}
const input = {
  accountId: account,
  orderId,
  slug: 'test-barber',
  amountMinor: 8750,
  currency: 'MXN' as const,
  expiresAt: expiry,
};
describe('Stripe Connect deposit checkout', () => {
  it('creates a direct, card-only connected Checkout with frozen integer amount and idempotency', async () => {
    const { provider, fetchImpl } = setup(open);
    expect(await provider.create(input)).toMatchObject({
      id,
      amountMinor: 8750,
      paymentVerified: false,
      checkoutUrl: open.url,
    });
    const [url, opts] = fetchImpl.mock.calls[0]!;
    expect(url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(opts?.headers).toMatchObject({
      'Stripe-Account': account,
      'Idempotency-Key': 'bt-deposit-' + orderId,
    });
    const body = opts?.body as URLSearchParams;
    expect(body.get('line_items[0][price_data][unit_amount]')).toBe('8750');
    expect(body.get('payment_method_types[0]')).toBe('card');
    expect(body.get('payment_intent_data[metadata][bt_deposit_order]')).toBe(orderId);
    expect(body.get('payment_intent_data[transfer_data][destination]')).toBeNull();
    expect(body.get('success_url')).toBe(
      'https://barbers.example.test/book/test-barber?deposit=returned',
    );
    await expect(provider.create({ ...input, amountMinor: 0 })).rejects.toThrow('VALIDATION_ERROR');
    await expect(provider.create({ ...input, amountMinor: 9000 })).rejects.toThrow(
      'SERVICE_UNAVAILABLE',
    );
    await expect(provider.retrieve('bad', id)).rejects.toThrow('VALIDATION_ERROR');
    await expect(provider.retrieve(account, 'other')).rejects.toThrow('VALIDATION_ERROR');
  });
  it('verifies expanded payment and charge; reports refunds and disputes, not a redirect result', async () => {
    const { provider, fetchImpl } = setup(complete);
    expect(await provider.retrieve(account, id)).toMatchObject({
      paymentVerified: true,
      paymentIntentId: pi.id,
      refundedMinor: 0,
      disputed: false,
    });
    expect(fetchImpl.mock.calls[0]![0]).toContain('payment_intent.latest_charge');
    expect(
      await setup({ ...complete, payment_intent: pi.id }).provider.retrieve(account, id),
    ).toMatchObject({ paymentVerified: false, paymentIntentId: pi.id });
    for (const mismatch of [
      { amount_received: 0 },
      { amount: 1 },
      { status: 'processing' },
      { currency: 'usd' },
      { livemode: true },
      { metadata: { bt_deposit_order: '22222222-2222-4222-8222-222222222222' } },
      { latest_charge: null },
      { latest_charge: { ...pi.latest_charge, captured: false } },
      { latest_charge: { ...pi.latest_charge, paid: false } },
      { latest_charge: { ...pi.latest_charge, amount: 1 } },
      { latest_charge: { ...pi.latest_charge, currency: 'usd' } },
    ]) {
      expect(
        await setup({ ...complete, payment_intent: { ...pi, ...mismatch } }).provider.retrieve(
          account,
          id,
        ),
      ).toMatchObject({ paymentVerified: false });
    }
    expect(
      await setup(
        {
          ...complete,
          payment_intent: {
            ...pi,
            latest_charge: { ...pi.latest_charge, amount_refunded: 100, disputed: true },
          },
        },
        200,
        {
          object: 'list',
          has_more: false,
          data: [
            {
              id: 're_External',
              object: 'refund',
              payment_intent: pi.id,
              amount: 100,
              currency: 'mxn',
              status: 'succeeded',
            },
          ],
        },
      ).provider.retrieve(account, id),
    ).toMatchObject({ paymentVerified: true, refundedMinor: 100, disputed: true });
    expect(
      await setup({ ...open, status: 'expired', url: null }).provider.expire(account, id),
    ).toMatchObject({ status: 'expired' });
    await expect(provider.expire(account, id)).rejects.toThrow('SERVICE_UNAVAILABLE');
  });
  it('does not treat a pending or mismatched refund as returned money', async () => {
    const refund = {
      id: 're_External',
      object: 'refund',
      payment_intent: pi.id,
      amount: 8750,
      currency: 'mxn',
      status: 'pending',
    };
    const snapshot = {
      ...complete,
      payment_intent: { ...pi, latest_charge: { ...pi.latest_charge, amount_refunded: 8750 } },
    };
    const list = (data: unknown[]) => ({ object: 'list', has_more: false, data });
    expect(await setup(snapshot, 200, list([refund])).provider.retrieve(account, id)).toMatchObject(
      { refundedMinor: 0, refundPending: true },
    );
    expect(
      await setup(snapshot, 200, list([{ ...refund, status: 'succeeded' }])).provider.retrieve(
        account,
        id,
      ),
    ).toMatchObject({ refundedMinor: 8750, refundPending: false });
    await expect(
      setup(snapshot, 200, list([{ ...refund, payment_intent: 'pi_Other' }])).provider.retrieve(
        account,
        id,
      ),
    ).rejects.toThrow('SERVICE_UNAVAILABLE');
    await expect(
      setup(complete, 200, { object: 'list', has_more: true, data: [] }).provider.retrieve(
        account,
        id,
      ),
    ).rejects.toThrow('SERVICE_UNAVAILABLE');
    await expect(
      setup(complete, 200, list([{ ...refund, status: 'succeeded' }])).provider.retrieve(
        account,
        id,
      ),
    ).rejects.toThrow('SERVICE_UNAVAILABLE');
  });
  it('finds only the original Checkout and never creates another when lookup is uncertain', async () => {
    const item = { id, client_reference_id: orderId, metadata };
    const list = (data: unknown[], has_more = false) => ({ object: 'list', has_more, data });
    const { provider, fetchImpl } = setup(
      list([item, { id: 'cs_test_Other', metadata: {}, client_reference_id: null }]),
    );
    expect(await provider.findCheckout(account, orderId, expiry - 2700, expiry)).toBe(id);
    expect(fetchImpl.mock.calls[0]![1]?.headers).toMatchObject({ 'Stripe-Account': account });
    expect(
      await setup(list([])).provider.findCheckout(account, orderId, expiry - 2700, expiry),
    ).toBeNull();
    await expect(
      setup(list([item, { ...item, id: 'cs_test_Second' }])).provider.findCheckout(
        account,
        orderId,
        expiry - 2700,
        expiry,
      ),
    ).rejects.toThrow('CONFLICT');
    await expect(
      setup(list([], true)).provider.findCheckout(account, orderId, expiry - 2700, expiry),
    ).rejects.toThrow('SERVICE_UNAVAILABLE');
    await expect(provider.findCheckout(account, orderId, expiry, expiry)).rejects.toThrow(
      'VALIDATION_ERROR',
    );
    const paged = setup(list([item], true));
    paged.fetchImpl
      .mockResolvedValueOnce(new Response(JSON.stringify(list([{ id: 'cs_test_Other' }], true))))
      .mockResolvedValueOnce(new Response(JSON.stringify(list([item]))));
    expect(await paged.provider.findCheckout(account, orderId, expiry - 2700, expiry)).toBe(id);
  });
  it('requests a single full test-only refund using the persisted identity', async () => {
    const requestId = '33333333-3333-4333-8333-333333333333';
    const refund = {
      id: 're_Test',
      object: 'refund',
      payment_intent: pi.id,
      amount: 8750,
      currency: 'mxn',
      status: 'pending',
      metadata: { bt_deposit_order: orderId, bt_refund_request: requestId },
    };
    const { provider, fetchImpl } = setup(refund);
    const req = {
      accountId: account,
      orderId,
      requestId,
      paymentIntentId: pi.id,
      amountMinor: 8750,
      currency: 'MXN' as const,
    };
    expect(await provider.refundFull(req)).toEqual({ id: 're_Test', status: 'pending' });
    expect(fetchImpl.mock.calls[0]![1]?.headers).toMatchObject({
      'Stripe-Account': account,
      'Idempotency-Key': 'bt-refund-' + requestId,
    });
    expect((fetchImpl.mock.calls[0]![1]?.body as URLSearchParams).get('amount')).toBe('8750');
    await expect(provider.refundFull({ ...req, amountMinor: 0 })).rejects.toThrow(
      'VALIDATION_ERROR',
    );
    await expect(setup({ ...refund, amount: 1 }).provider.refundFull(req)).rejects.toThrow(
      'SERVICE_UNAVAILABLE',
    );
    const live = createDepositCheckoutProvider({
      secretKey: 'synthetic',
      appUrl: 'https://example.test',
      livemode: true,
      fetchImpl,
    });
    await expect(live.refundFull(req)).rejects.toThrow('VALIDATION_ERROR');
  });
  it('rejects wrong account response, unsafe checkout URL, wrong mode and provider errors', async () => {
    for (const response of [
      null,
      { ...open, id: 'cs_test_Other' },
      { ...open, livemode: true },
      { ...open, id: 'cs_live_Other' },
      { ...open, client_reference_id: '22222222-2222-4222-8222-222222222222' },
      { ...open, url: 'https://evil.example.test/' },
      { ...open, url: 'http://checkout.stripe.com/' },
      { ...open, url: 'https://checkout.stripe.com:8443/' },
      { ...open, url: 'https://user:pass@checkout.stripe.com/' },
    ]) {
      await expect(setup(response).provider.retrieve(account, id)).rejects.toThrow(
        'SERVICE_UNAVAILABLE',
      );
    }
    await expect(setup({}, 500).provider.retrieve(account, id)).rejects.toThrow(
      'SERVICE_UNAVAILABLE',
    );
    expect(() =>
      createDepositCheckoutProvider({
        secretKey: 'synthetic',
        appUrl: 'https://example.test/some-path',
        livemode: false,
      }),
    ).toThrow('SERVICE_UNAVAILABLE');
  });
  it('requires a genuine signed event with a connected account and ignores unrelated checkouts', () => {
    const now = new Date();
    const secret = 'synthetic-test-webhook';
    const event = {
      id: 'evt_Synthetic',
      account,
      livemode: false,
      type: 'checkout.session.completed',
      data: { object: open },
    };
    function signed(value: unknown) {
      const raw = JSON.stringify(value);
      const t = Math.floor(now.getTime() / 1000);
      const mac = createHmac('sha256', secret)
        .update(t + '.' + raw)
        .digest('hex');
      return { raw, signature: 't=' + t + ',v1=' + mac, secret, now };
    }
    expect(parseDepositWebhook(signed(event))).toMatchObject({
      kind: 'checkout',
      orderId,
      sessionId: id,
      accountId: account,
    });
    expect(
      parseDepositWebhook(
        signed({ ...event, type: 'charge.refunded', data: { object: { payment_intent: pi.id } } }),
      ),
    ).toMatchObject({ kind: 'payment', paymentIntentId: pi.id });
    expect(
      parseDepositWebhook(
        signed({ ...event, type: 'charge.dispute.created', data: { object: {} } }),
      ),
    ).toBeNull();
    expect(parseDepositWebhook(signed({ ...event, type: 'customer.created' }))).toBeNull();
    expect(parseDepositWebhook(signed({ ...event, data: { object: { id } } }))).toBeNull();
    expect(() => parseDepositWebhook({ ...signed(event), signature: null })).toThrow();
    expect(() => parseDepositWebhook(signed({ ...event, account: undefined }))).toThrow(
      'VALIDATION_ERROR',
    );
  });
});
