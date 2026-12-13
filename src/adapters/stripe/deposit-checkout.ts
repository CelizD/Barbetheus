import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import { getServerEnv } from '@/shared/config/env';
import { verifyStripeWebhookSignature } from './client';
import type { CurrencyCode } from '@/shared/kernel/money';

const accountId = z.string().regex(/^acct_[A-Za-z0-9]+$/);
const sessionId = z.string().regex(/^cs_(test|live)_[A-Za-z0-9]+$/);
const paymentId = z.string().regex(/^pi_[A-Za-z0-9]+$/);
const intentMetadata = z.object({ bt_deposit_order: z.string().uuid() });
const stripeCurrency = z.enum(['mxn', 'usd']);
const minor = z.number().int().min(0).max(100_000_000);
const sessionSchema = z.object({
  id: sessionId,
  object: z.literal('checkout.session'),
  mode: z.literal('payment'),
  livemode: z.boolean(),
  status: z.enum(['open', 'complete', 'expired']),
  payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  amount_total: minor,
  currency: stripeCurrency,
  client_reference_id: z.string().uuid(),
  metadata: intentMetadata,
  expires_at: z.number().int().positive(),
  url: z.string().url().nullable(),
  payment_intent: z
    .union([
      paymentId,
      z.object({
        id: paymentId,
        object: z.literal('payment_intent'),
        livemode: z.boolean(),
        status: z.string(),
        amount: minor,
        amount_received: minor,
        currency: stripeCurrency,
        metadata: intentMetadata,
        latest_charge: z
          .object({
            object: z.literal('charge'),
            paid: z.boolean(),
            captured: z.boolean(),
            amount: minor,
            amount_refunded: minor,
            currency: stripeCurrency,
            disputed: z.boolean(),
          })
          .nullable(),
      }),
    ])
    .nullable(),
});

export type DepositSession = {
  id: string;
  orderId: string;
  livemode: boolean;
  expiresAt: number;
  currency: CurrencyCode;
  amountMinor: number;
  status: 'open' | 'complete' | 'expired';
  paymentStatus: 'paid' | 'unpaid' | 'no_payment_required';
  checkoutUrl: string | null;
  paymentIntentId: string | null;
  paymentVerified: boolean;
  refundedMinor: number;
  disputed: boolean;
  refundPending?: boolean;
};
export interface DepositCheckoutProvider {
  readonly livemode: boolean;
  create(input: {
    accountId: string;
    orderId: string;
    slug: string;
    amountMinor: number;
    currency: CurrencyCode;
    expiresAt: number;
  }): Promise<DepositSession>;
  retrieve(account: string, session: string): Promise<DepositSession>;
  expire(account: string, session: string): Promise<DepositSession>;
}
export interface DepositRecoveryProvider extends DepositCheckoutProvider {
  findCheckout(
    account: string,
    orderId: string,
    createdAt: number,
    expiresAt: number,
  ): Promise<string | null>;
  refundFull(input: {
    accountId: string;
    orderId: string;
    requestId: string;
    paymentIntentId: string;
    currency: CurrencyCode;
    amountMinor: number;
  }): Promise<{ id: string; status: string }>;
}
const refundSchema = z.object({
  id: z.string().regex(/^re_[A-Za-z0-9]+$/),
  object: z.literal('refund'),
  payment_intent: paymentId,
  amount: minor,
  currency: stripeCurrency,
  status: z.enum(['pending', 'requires_action', 'succeeded', 'failed', 'canceled']),
  metadata: z.record(z.string(), z.string()).nullable().optional(),
});
const checkoutListItem = z.object({
  id: sessionId,
  metadata: z.record(z.string(), z.string()).nullable().optional(),
  client_reference_id: z.string().nullable().optional(),
});
function parseSession(value: unknown, expectedMode: boolean): DepositSession {
  const parsed = sessionSchema.safeParse(value);
  if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
  const s = parsed.data;
  if (
    s.livemode !== expectedMode ||
    !s.id.startsWith(expectedMode ? 'cs_live_' : 'cs_test_') ||
    s.client_reference_id !== s.metadata.bt_deposit_order
  )
    throw new AppError('SERVICE_UNAVAILABLE');
  let checkoutUrl: string | null = null;
  if (s.url) {
    const url = new URL(s.url);
    if (
      url.protocol !== 'https:' ||
      url.hostname !== 'checkout.stripe.com' ||
      url.port ||
      url.username ||
      url.password
    )
      throw new AppError('SERVICE_UNAVAILABLE');
    checkoutUrl = s.url;
  }
  const pi = typeof s.payment_intent === 'object' ? s.payment_intent : null;
  const charge = pi?.latest_charge;
  const paymentVerified = Boolean(
    s.status === 'complete' &&
    s.payment_status === 'paid' &&
    pi &&
    charge &&
    pi.livemode === expectedMode &&
    pi.status === 'succeeded' &&
    pi.amount === s.amount_total &&
    pi.amount_received === s.amount_total &&
    pi.currency === s.currency &&
    pi.metadata.bt_deposit_order === s.client_reference_id &&
    charge.paid &&
    charge.captured &&
    charge.amount === s.amount_total &&
    charge.currency === s.currency,
  );
  return {
    id: s.id,
    orderId: s.client_reference_id,
    livemode: s.livemode,
    expiresAt: s.expires_at,
    currency: s.currency.toUpperCase() as CurrencyCode,
    amountMinor: s.amount_total,
    status: s.status,
    paymentStatus: s.payment_status,
    checkoutUrl,
    paymentIntentId: pi?.id ?? (typeof s.payment_intent === 'string' ? s.payment_intent : null),
    paymentVerified,
    refundedMinor: charge?.amount_refunded ?? 0,
    disputed: charge?.disputed ?? false,
  };
}

/** Direct Checkout on the merchant's account; never handle card data or transfer funds via the platform. */
export function createDepositCheckoutProvider(config: {
  secretKey: string;
  appUrl: string;
  livemode: boolean;
  fetchImpl?: typeof fetch;
}): DepositRecoveryProvider {
  const origin = new URL(config.appUrl);
  if (
    origin.protocol !== 'https:' ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    origin.port
  )
    throw new AppError('SERVICE_UNAVAILABLE');
  const fetcher = config.fetchImpl ?? fetch;
  async function request(account: string, path: string, body?: URLSearchParams, key?: string) {
    if (!accountId.safeParse(account).success) throw new AppError('VALIDATION_ERROR');
    try {
      const r = await fetcher('https://api.stripe.com/v1' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: 'Bearer ' + config.secretKey,
          'Stripe-Account': account,
          ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
          ...(key ? { 'Idempotency-Key': key } : {}),
        },
        ...(body ? { body } : {}),
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error('provider');
      return (await r.json()) as unknown;
    } catch {
      throw new AppError('SERVICE_UNAVAILABLE');
    }
  }
  const checkout = async (account: string, path: string, body?: URLSearchParams, key?: string) =>
    parseSession(await request(account, path, body, key), config.livemode);
  async function refundSnapshot(account: string, s: DepositSession) {
    if (!s.paymentVerified || !s.paymentIntentId) return s;
    const params = new URLSearchParams({ payment_intent: s.paymentIntentId, limit: '100' });
    const parsed = z
      .object({
        object: z.literal('list'),
        has_more: z.literal(false),
        data: z.array(refundSchema).max(100),
      })
      .safeParse(await request(account, '/refunds?' + params));
    if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
    const refunds = parsed.data.data;
    if (
      refunds.some(
        (r) => r.payment_intent !== s.paymentIntentId || r.currency.toUpperCase() !== s.currency,
      )
    )
      throw new AppError('SERVICE_UNAVAILABLE');
    const refundedMinor = refunds
      .filter((r) => r.status === 'succeeded')
      .reduce((total, r) => total + r.amount, 0);
    if (refundedMinor > s.amountMinor || refundedMinor > s.refundedMinor)
      throw new AppError('SERVICE_UNAVAILABLE');
    return {
      ...s,
      refundedMinor,
      refundPending:
        refunds.some((r) => r.status === 'pending' || r.status === 'requires_action') ||
        s.refundedMinor !== refundedMinor,
    };
  }
  return {
    livemode: config.livemode,
    async findCheckout(account, order, createdAt, expiresAt) {
      if (
        !z.string().uuid().safeParse(order).success ||
        !Number.isSafeInteger(createdAt) ||
        !Number.isSafeInteger(expiresAt) ||
        expiresAt <= createdAt ||
        expiresAt - createdAt > 3600
      )
        throw new AppError('VALIDATION_ERROR');
      const params = new URLSearchParams({
        'created[gte]': String(createdAt - 60),
        'created[lte]': String(expiresAt),
        limit: '100',
      });
      // Bounded pagination. A missing result is NOT proof that no payment exists.
      const found: string[] = [];
      for (let page = 0; page < 5; page++) {
        const list = z
          .object({
            object: z.literal('list'),
            has_more: z.boolean(),
            data: z.array(checkoutListItem).max(100),
          })
          .safeParse(await request(account, '/checkout/sessions?' + params));
        if (!list.success) throw new AppError('SERVICE_UNAVAILABLE');
        for (const item of list.data.data)
          if (item.metadata?.bt_deposit_order === order && item.client_reference_id === order)
            found.push(item.id);
        if (!list.data.has_more) {
          if (found.length > 1) throw new AppError('CONFLICT');
          return found[0] ?? null;
        }
        const last = list.data.data.at(-1);
        if (!last || params.get('starting_after') === last.id)
          throw new AppError('SERVICE_UNAVAILABLE');
        params.set('starting_after', last.id);
      }
      throw new AppError('SERVICE_UNAVAILABLE');
    },
    async refundFull(i) {
      if (
        config.livemode ||
        !paymentId.safeParse(i.paymentIntentId).success ||
        !z.string().uuid().safeParse(i.orderId).success ||
        !z.string().uuid().safeParse(i.requestId).success ||
        !minor.positive().safeParse(i.amountMinor).success
      )
        throw new AppError('VALIDATION_ERROR');
      const body = new URLSearchParams({
        payment_intent: i.paymentIntentId,
        amount: String(i.amountMinor),
        'metadata[bt_deposit_order]': i.orderId,
        'metadata[bt_refund_request]': i.requestId,
      });
      const parsed = refundSchema.safeParse(
        await request(i.accountId, '/refunds', body, 'bt-refund-' + i.requestId),
      );
      if (
        !parsed.success ||
        parsed.data.payment_intent !== i.paymentIntentId ||
        parsed.data.amount !== i.amountMinor ||
        parsed.data.currency.toUpperCase() !== i.currency ||
        parsed.data.metadata?.bt_refund_request !== i.requestId ||
        parsed.data.metadata?.bt_deposit_order !== i.orderId
      )
        throw new AppError('SERVICE_UNAVAILABLE');
      return { id: parsed.data.id, status: parsed.data.status };
    },
    async create(i) {
      if (
        !z.string().uuid().safeParse(i.orderId).success ||
        !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(i.slug) ||
        !Number.isSafeInteger(i.amountMinor) ||
        i.amountMinor < 1 ||
        i.amountMinor > 100_000_000 ||
        !Number.isSafeInteger(i.expiresAt) ||
        i.expiresAt < Math.floor(Date.now() / 1000) + 1800
      )
        throw new AppError('VALIDATION_ERROR');
      const returnUrl = new URL('/book/' + i.slug, origin);
      const success = new URL(returnUrl);
      success.searchParams.set('deposit', 'returned');
      const cancel = new URL(returnUrl);
      cancel.searchParams.set('deposit', 'cancelled');
      const body = new URLSearchParams({
        mode: 'payment',
        'payment_method_types[0]': 'card',
        'line_items[0][quantity]': '1',
        'line_items[0][price_data][currency]': i.currency.toLowerCase(),
        'line_items[0][price_data][unit_amount]': String(i.amountMinor),
        'line_items[0][price_data][product_data][name]': 'Anticipo de cita BARBETHEUS',
        client_reference_id: i.orderId,
        'metadata[bt_deposit_order]': i.orderId,
        'payment_intent_data[metadata][bt_deposit_order]': i.orderId,
        expires_at: String(i.expiresAt),
        success_url: success.toString(),
        cancel_url: cancel.toString(),
      });
      const s = await checkout(i.accountId, '/checkout/sessions', body, 'bt-deposit-' + i.orderId);
      if (
        s.orderId !== i.orderId ||
        s.amountMinor !== i.amountMinor ||
        s.currency !== i.currency ||
        s.expiresAt !== i.expiresAt ||
        s.status !== 'open' ||
        !s.checkoutUrl
      )
        throw new AppError('SERVICE_UNAVAILABLE');
      return s;
    },
    async retrieve(account, session) {
      if (!sessionId.safeParse(session).success) throw new AppError('VALIDATION_ERROR');
      const s = await checkout(
        account,
        '/checkout/sessions/' + session + '?expand%5B%5D=payment_intent.latest_charge',
      );
      if (s.id !== session) throw new AppError('SERVICE_UNAVAILABLE');
      return refundSnapshot(account, s);
    },
    async expire(account, session) {
      if (!sessionId.safeParse(session).success) throw new AppError('VALIDATION_ERROR');
      const s = await checkout(
        account,
        '/checkout/sessions/' + session + '/expire',
        new URLSearchParams(),
        'bt-expire-' + session,
      );
      if (s.id !== session || s.status !== 'expired' || s.paymentStatus !== 'unpaid')
        throw new AppError('SERVICE_UNAVAILABLE');
      return s;
    },
  };
}

export function depositProviderFromEnv(): DepositRecoveryProvider | null {
  const e = getServerEnv();
  const key = e.STRIPE_CONNECT_SECRET_KEY;
  if (!key || !e.STRIPE_CONNECT_WEBHOOK_SECRET) return null;
  const mode = /^(?:sk|rk)_(test|live)_/.exec(key)?.[1];
  if (!mode || (e.APP_ENV === 'production') !== (mode === 'live'))
    throw new AppError('SERVICE_UNAVAILABLE');
  return createDepositCheckoutProvider({
    secretKey: key,
    appUrl: e.NEXT_PUBLIC_APP_URL,
    livemode: mode === 'live',
  });
}
/**
 * Checkout is currently a Stripe test-mode pilot. Production remains fail-closed
 * until refund/chargeback operations and a real end-to-end pilot have been approved.
 */
export function depositPilotProvider(): DepositCheckoutProvider | null {
  const e = getServerEnv();
  if (!e.FF_STRIPE_DEPOSIT_CHECKOUT || e.APP_ENV === 'production') return null;
  const provider = depositProviderFromEnv();
  return provider && !provider.livemode ? provider : null;
}
const eventEnvelope = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]+$/),
  account: accountId,
  livemode: z.boolean(),
  type: z.string(),
  data: z.object({ object: z.unknown() }),
});
const eventObject = z.object({ id: sessionId, metadata: intentMetadata });
export function parseDepositWebhook(input: {
  raw: string;
  signature: string | null;
  secret: string;
  now?: Date;
}) {
  verifyStripeWebhookSignature({
    rawBody: input.raw,
    signatureHeader: input.signature,
    webhookSecret: input.secret,
    ...(input.now ? { now: input.now } : {}),
  });
  let raw: unknown;
  try {
    raw = JSON.parse(input.raw);
  } catch {
    throw new AppError('VALIDATION_ERROR');
  }
  const e = eventEnvelope.safeParse(raw);
  if (!e.success) throw new AppError('VALIDATION_ERROR');
  if (
    [
      'charge.refunded',
      'refund.created',
      'refund.updated',
      'refund.failed',
      'charge.dispute.created',
      'charge.dispute.updated',
      'charge.dispute.closed',
    ].includes(e.data.type)
  ) {
    const charge = z.object({ payment_intent: paymentId }).safeParse(e.data.data.object);
    return charge.success
      ? {
          kind: 'payment' as const,
          accountId: e.data.account,
          paymentIntentId: charge.data.payment_intent,
          livemode: e.data.livemode,
        }
      : null;
  }
  if (
    ![
      'checkout.session.completed',
      'checkout.session.expired',
      'checkout.session.async_payment_succeeded',
      'checkout.session.async_payment_failed',
    ].includes(e.data.type)
  )
    return null;
  const o = eventObject.safeParse(e.data.data.object);
  if (!o.success) return null; // other applications' connected account checkouts
  return {
    kind: 'checkout' as const,
    accountId: e.data.account,
    sessionId: o.data.id,
    orderId: o.data.metadata.bt_deposit_order,
    livemode: e.data.livemode,
  };
}
