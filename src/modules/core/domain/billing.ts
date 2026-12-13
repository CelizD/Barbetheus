import { createHmac, timingSafeEqual } from 'node:crypto';
import { AppError } from '@/shared/http/errors';
import { SAAS_PLAN_CATALOG, type SaasPlanCode } from './subscription';

/** Tolerance for the provider timestamp (replay window), in seconds. */
export const STRIPE_SIGNATURE_TOLERANCE_SECONDS = 300;

/**
 * Verifies a Stripe-style `Stripe-Signature` header (`t=<unix>,v1=<hex>[,v1=<hex>]`) over the RAW
 * body: HMAC-SHA256(secret, `${t}.${body}`). Constant-time compare and bounded timestamp (SEC-005).
 */
export function verifyStripeSignature(params: {
  readonly rawBody: string;
  readonly header: string | null;
  readonly secret: string;
  readonly nowSeconds: number;
}): boolean {
  if (!params.header) return false;
  let timestamp: string | null = null;
  const candidates: string[] = [];
  for (const part of params.header.split(',')) {
    const [key, value] = part.split('=', 2);
    if (key?.trim() === 't' && value) timestamp = value.trim();
    if (key?.trim() === 'v1' && value) candidates.push(value.trim());
  }
  if (!timestamp || !/^\d{1,12}$/.test(timestamp) || candidates.length === 0) return false;
  if (Math.abs(params.nowSeconds - Number(timestamp)) > STRIPE_SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }
  const expected = createHmac('sha256', params.secret)
    .update(`${timestamp}.${params.rawBody}`)
    .digest();
  return candidates.some((hex) => {
    if (!/^[0-9a-f]{64}$/i.test(hex)) return false;
    return timingSafeEqual(expected, Buffer.from(hex, 'hex'));
  });
}

export type BillingEventKind =
  | 'linked'
  | 'payment_succeeded'
  | 'payment_failed'
  | 'subscription_updated'
  | 'subscription_canceled';

export interface BillingEventInput {
  readonly type: BillingEventKind;
  readonly tenantId?: string;
  readonly providerSubscriptionId?: string;
  readonly providerCustomerId?: string;
  readonly planCode?: SaasPlanCode;
  readonly maxBranches?: number;
  readonly maxStaff?: number;
  readonly priceMinor?: number;
  readonly currency?: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly cancelAtPeriodEnd?: boolean;
  readonly providerCreatedAt?: string;
}

export interface StripeEnvelope {
  readonly id: string;
  readonly type: string;
  readonly livemode?: boolean;
  readonly account?: string;
  readonly created?: number;
  readonly data?: { readonly object?: Record<string, unknown> };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
function rec(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function isoFromUnix(value: unknown): string | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? new Date(value * 1000).toISOString()
    : undefined;
}
/** Stripe expands objects to ids or `{id}` depending on the API version. */
function idOf(value: unknown): string | undefined {
  return str(value) ?? str(rec(value)?.id);
}

export function parseStripeEnvelope(rawBody: string): StripeEnvelope {
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
  }
  const obj = rec(json);
  const id = str(obj?.id);
  const type = str(obj?.type);
  if (!obj || !id || !type || id.length > 255) {
    throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Malformed provider event.' }] });
  }
  const dataObject = rec(rec(obj.data)?.object);
  return {
    id,
    type,
    ...(typeof obj.livemode === 'boolean' ? { livemode: obj.livemode } : {}),
    ...(str(obj.account) ? { account: str(obj.account)! } : {}),
    ...(typeof obj.created === 'number' && Number.isSafeInteger(obj.created) && obj.created > 0
      ? { created: obj.created }
      : {}),
    ...(dataObject ? { data: { object: dataObject } } : {}),
  };
}

export type PriceToPlan = (priceId: string | undefined) => SaasPlanCode | undefined;

function planFields(plan: SaasPlanCode | undefined): Partial<BillingEventInput> {
  if (!plan) return {};
  const def = SAAS_PLAN_CATALOG[plan];
  return {
    planCode: plan,
    maxBranches: def.maxBranches,
    maxStaff: def.maxStaff,
    priceMinor: def.monthlyPriceMinor,
    currency: def.currency,
  };
}

function tenantFrom(...sources: (Record<string, unknown> | undefined)[]): string | undefined {
  for (const s of sources) {
    const candidate = str(s?.tenant_id);
    if (candidate && UUID.test(candidate)) return candidate.toLowerCase();
  }
  return undefined;
}

/**
 * Maps a verified Stripe event to the provider-neutral input of `core.billing_apply_event`.
 * Returns null for event types we deliberately ignore. Plan limits always come from OUR catalog,
 * never from provider payloads (the price id is only used to pick the catalog plan).
 */
export function mapStripeEvent(
  event: StripeEnvelope,
  priceToPlan: PriceToPlan,
): BillingEventInput | null {
  const o = event.data?.object;
  if (!o || event.account) return null;
  const created = isoFromUnix(event.created);
  const timestamp = created ? { providerCreatedAt: created } : {};

  switch (event.type) {
    case 'checkout.session.completed': {
      const tenantId = tenantFrom(rec(o.metadata), { tenant_id: o.client_reference_id });
      const providerSubscriptionId = idOf(o.subscription);
      if (
        !tenantId ||
        !providerSubscriptionId ||
        (o.mode !== undefined && o.mode !== 'subscription')
      )
        return null;
      const providerCustomerId = idOf(o.customer);
      return {
        type: 'linked',
        ...timestamp,
        tenantId,
        providerSubscriptionId,
        ...(providerCustomerId ? { providerCustomerId } : {}),
      };
    }
    case 'invoice.paid':
    case 'invoice.payment_failed': {
      const parentDetails = rec(rec(o.parent)?.subscription_details);
      const providerSubscriptionId = idOf(o.subscription) ?? idOf(parentDetails?.subscription);
      if (!providerSubscriptionId) return null;
      const tenantId = tenantFrom(
        rec(rec(o.subscription_details)?.metadata),
        rec(parentDetails?.metadata),
      );
      const providerCustomerId = idOf(o.customer);
      const lines = rec(o.lines);
      const candidates = Array.isArray(lines?.data)
        ? lines.data.flatMap((value) => {
            const line = rec(value);
            if (!line) return [];
            const details = rec(rec(line.parent)?.subscription_item_details);
            if (line.proration === true || details?.proration === true) return [];
            const priceId =
              idOf(rec(line.price)?.id) ?? idOf(rec(rec(line.pricing)?.price_details)?.price);
            const plan = priceToPlan(priceId);
            const period = rec(line.period);
            const periodStart = isoFromUnix(period?.start),
              periodEnd = isoFromUnix(period?.end);
            return plan && periodStart && periodEnd && periodEnd > periodStart
              ? [{ plan, periodStart, periodEnd }]
              : [];
          })
        : [];
      const paid = event.type === 'invoice.paid';
      // Only a mapped recurring plan with a complete paid billing period can grant access.
      if (
        paid &&
        ((o.status !== undefined && o.status !== 'paid') ||
          lines?.has_more === true ||
          candidates.length !== 1)
      )
        return null;
      const line = candidates.length === 1 ? candidates[0] : undefined;
      return {
        type: paid ? 'payment_succeeded' : 'payment_failed',
        ...timestamp,
        ...(tenantId ? { tenantId } : {}),
        providerSubscriptionId,
        ...(providerCustomerId ? { providerCustomerId } : {}),
        ...(line ? { periodStart: line.periodStart, periodEnd: line.periodEnd } : {}),
        ...planFields(paid ? line?.plan : undefined),
      };
    }
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted': {
      const providerSubscriptionId = str(o.id);
      if (!providerSubscriptionId) return null;
      const tenantId = tenantFrom(rec(o.metadata));
      const providerCustomerId = idOf(o.customer);
      if (event.type === 'customer.subscription.deleted') {
        return {
          type: 'subscription_canceled',
          ...timestamp,
          ...(tenantId ? { tenantId } : {}),
          providerSubscriptionId,
          ...(providerCustomerId ? { providerCustomerId } : {}),
        };
      }
      return {
        type: 'subscription_updated',
        ...timestamp,
        ...(tenantId ? { tenantId } : {}),
        providerSubscriptionId,
        ...(providerCustomerId ? { providerCustomerId } : {}),
        cancelAtPeriodEnd: o.cancel_at_period_end === true,
      };
    }
    default:
      return null;
  }
}
