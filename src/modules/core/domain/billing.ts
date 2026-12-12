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
}

export interface StripeEnvelope {
  readonly id: string;
  readonly type: string;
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
  return { id, type, ...(dataObject ? { data: { object: dataObject } } : {}) };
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
  if (!o) return null;

  switch (event.type) {
    case 'checkout.session.completed': {
      const tenantId = tenantFrom(rec(o.metadata), { tenant_id: o.client_reference_id });
      const providerSubscriptionId = idOf(o.subscription);
      if (!tenantId || !providerSubscriptionId) return null;
      const providerCustomerId = idOf(o.customer);
      return {
        type: 'linked',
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
      const lines = o.lines as { data?: unknown[] } | undefined;
      const line = rec(lines?.data?.[0]);
      const period = rec(line?.period);
      const priceId =
        idOf(rec(line?.price)?.id) ?? str(rec(rec(line?.pricing)?.price_details)?.price);
      const plan = event.type === 'invoice.paid' ? priceToPlan(priceId) : undefined;
      const periodStart = isoFromUnix(period?.start);
      const periodEnd = isoFromUnix(period?.end);
      return {
        type: event.type === 'invoice.paid' ? 'payment_succeeded' : 'payment_failed',
        ...(tenantId ? { tenantId } : {}),
        providerSubscriptionId,
        ...(providerCustomerId ? { providerCustomerId } : {}),
        ...(event.type === 'invoice.paid' && periodStart ? { periodStart } : {}),
        ...(event.type === 'invoice.paid' && periodEnd ? { periodEnd } : {}),
        ...planFields(plan),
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
          ...(tenantId ? { tenantId } : {}),
          providerSubscriptionId,
          ...(providerCustomerId ? { providerCustomerId } : {}),
        };
      }
      const item = rec((rec(o.items)?.data as unknown[] | undefined)?.[0]);
      const plan = priceToPlan(idOf(rec(item?.price)?.id));
      return {
        type: 'subscription_updated',
        ...(tenantId ? { tenantId } : {}),
        providerSubscriptionId,
        ...(providerCustomerId ? { providerCustomerId } : {}),
        cancelAtPeriodEnd: o.cancel_at_period_end === true,
        ...planFields(plan),
      };
    }
    default:
      return null;
  }
}
