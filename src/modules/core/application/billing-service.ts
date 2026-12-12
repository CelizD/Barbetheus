import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import {
  mapStripeEvent,
  parseStripeEnvelope,
  verifyStripeSignature,
  type PriceToPlan,
} from '../domain/billing';
import { renderBillingEmail, type BillingNotificationKind } from '../domain/billing-email';
import type { SaasPlanCode } from '../domain/subscription';

export const checkoutSchema = z.object({
  planCode: z.enum(['starter', 'growth', 'enterprise']),
});

export interface StripeConfig {
  readonly secretKey: string;
  readonly priceIds: Readonly<Record<SaasPlanCode, string | undefined>>;
  readonly appUrl: string;
  readonly fetchImpl?: typeof fetch;
}

export function priceToPlanFrom(
  priceIds: Readonly<Record<SaasPlanCode, string | undefined>>,
): PriceToPlan {
  return (priceId) => {
    if (!priceId) return undefined;
    return (Object.keys(priceIds) as SaasPlanCode[]).find((code) => priceIds[code] === priceId);
  };
}

/**
 * Verifies and applies ONE provider webhook. Idempotent per provider event id: replays and
 * out-of-order deliveries are safe (period never moves backwards; terminal states are not
 * reverted by late `payment_failed`). Returns the outcome for observability.
 */
export async function ingestStripeWebhook(
  pool: Pool,
  params: {
    readonly rawBody: string;
    readonly signatureHeader: string | null;
    readonly webhookSecret: string;
    readonly priceToPlan: PriceToPlan;
    readonly nowSeconds?: number;
  },
): Promise<{ readonly outcome: string }> {
  const valid = verifyStripeSignature({
    rawBody: params.rawBody,
    header: params.signatureHeader,
    secret: params.webhookSecret,
    nowSeconds: params.nowSeconds ?? Math.floor(Date.now() / 1000),
  });
  if (!valid) {
    throw new AppError('UNAUTHORIZED');
  }
  const envelope = parseStripeEnvelope(params.rawBody);
  const mapped = mapStripeEvent(envelope, params.priceToPlan);
  if (!mapped) {
    return { outcome: 'ignored_type' };
  }
  const outcome = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ outcome: string }>(
      `SELECT core.billing_apply_event('stripe', $1, $2::jsonb) AS outcome`,
      [envelope.id, JSON.stringify(mapped)],
    );
    return res.rows[0]?.outcome ?? 'unknown';
  });
  return { outcome };
}

async function stripePost(
  config: StripeConfig,
  path: string,
  form: Record<string, string>,
): Promise<Record<string, unknown>> {
  const doFetch = config.fetchImpl ?? fetch;
  const res = await doFetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.secretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(form).toString(),
    redirect: 'error',
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // Provider error bodies can echo request data: only the status is surfaced.
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: `Billing provider rejected the request (${res.status}).` }],
    });
  }
  return json;
}

async function readLink(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<{
  customerId: string | null;
  hasSubscription: boolean;
  status: string | null;
  purged: boolean;
}> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        provider_customer_id: string | null;
        provider_subscription_id: string | null;
        status: string;
        purged_at: Date | null;
      }>(
        `SELECT provider_customer_id, provider_subscription_id, status, purged_at
         FROM core.saas_subscriptions WHERE tenant_id = $1`,
        [actor.tenantId],
      );
      const row = res.rows[0];
      return {
        customerId: row?.provider_customer_id ?? null,
        hasSubscription: Boolean(row?.provider_subscription_id),
        status: row?.status ?? null,
        purged: Boolean(row?.purged_at),
      };
    },
  );
}

/**
 * Creates a hosted Stripe Checkout session for a plan. The tenant id travels as metadata we
 * control; limits/prices are NEVER taken from the client, only the plan code.
 */
export async function createCheckoutSession(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof checkoutSchema>,
  config: StripeConfig | null,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<{ readonly url: string }> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  assertInteractiveSession(actor);
  const priceId = config?.priceIds[input.planCode];
  if (!config || !priceId) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Billing is not configured for this plan.' }],
    });
  }
  const link = await readLink(pool, actor);
  if (link.purged) {
    throw new AppError('CONFLICT', {
      details: [
        { issue: 'This account was purged after its retention window and cannot be reactivated.' },
      ],
    });
  }
  if (link.hasSubscription && link.status !== 'canceled') {
    throw new AppError('CONFLICT', {
      details: [{ issue: 'A billed subscription already exists; use the billing portal.' }],
    });
  }
  const form: Record<string, string> = {
    mode: 'subscription',
    'line_items[0][price]': priceId,
    'line_items[0][quantity]': '1',
    client_reference_id: actor.tenantId,
    'metadata[tenant_id]': actor.tenantId,
    'subscription_data[metadata][tenant_id]': actor.tenantId,
    success_url: `${config.appUrl}/dashboard?billing=success`,
    cancel_url: `${config.appUrl}/dashboard?billing=cancelled`,
  };
  if (link.customerId) form.customer = link.customerId;
  const session = await stripePost(config, 'checkout/sessions', form);
  const url = typeof session.url === 'string' ? session.url : null;
  if (!url || !url.startsWith('https://')) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Invalid provider response.' }],
    });
  }
  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.billing.checkout_started',
        targetType: 'subscription',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { planCode: input.planCode },
      });
    },
  );
  return { url };
}

/** Hosted billing portal (payment method, invoices, plan change, cancellation). */
export async function createPortalSession(
  pool: Pool,
  actor: VerifiedActorContext,
  config: StripeConfig | null,
): Promise<{ readonly url: string }> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  assertInteractiveSession(actor);
  const link = await readLink(pool, actor);
  if (!config || !link.customerId) {
    throw new AppError('CONFLICT', {
      details: [{ issue: 'No billing account is linked yet; start checkout first.' }],
    });
  }
  const session = await stripePost(config, 'billing_portal/sessions', {
    customer: link.customerId,
    return_url: `${config.appUrl}/dashboard`,
  });
  const url = typeof session.url === 'string' ? session.url : null;
  if (!url || !url.startsWith('https://')) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Invalid provider response.' }],
    });
  }
  return { url };
}

/** Cron: persists time-based transitions (expired trials, overdue payments, scheduled cancels). */
export async function runBillingLifecycle(
  pool: Pool,
  now: Date = new Date(),
): Promise<{ readonly suspended: number; readonly canceled: number }> {
  return withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ r: { suspended: number; canceled: number } }>(
      `SELECT core.billing_enforce_lifecycle($1::timestamptz) AS r`,
      [now.toISOString()],
    );
    return res.rows[0]?.r ?? { suspended: 0, canceled: 0 };
  });
}

/** Queues time-based reminders (trial ending, past-due day 3 / final warning). Idempotent. */
export async function enqueueBillingReminders(pool: Pool, now: Date = new Date()): Promise<number> {
  return withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ n: number; w: number }>(
      `SELECT core.billing_enqueue_reminders($1::timestamptz) AS n,
              core.billing_enqueue_purge_warnings($1::timestamptz) AS w`,
      [now.toISOString()],
    );
    return (res.rows[0]?.n ?? 0) + (res.rows[0]?.w ?? 0);
  });
}

export interface BillingEmailSender {
  sendEmail(input: {
    readonly to: string;
    readonly subject: string;
    readonly textBody: string;
    readonly idempotencyKey: string;
  }): Promise<{
    readonly outcome: 'sent' | 'retryable_error' | 'permanent_error';
    readonly errorDetail: string | null;
  }>;
}

export interface BillingDispatchSummary {
  readonly claimed: number;
  readonly sent: number;
  readonly retried: number;
  readonly failed: number;
}

/**
 * Sends due billing notices to each tenant's own owner. Leased across instances, idempotent per
 * notification (provider idempotency key), BR-062 backoff. Errors never carry the address.
 */
export async function dispatchBillingNotifications(
  pool: Pool,
  sender: BillingEmailSender,
  options: { readonly appUrl: string; readonly limit?: number },
): Promise<BillingDispatchSummary> {
  const claimed = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{
      id: string;
      tenant_id: string;
      kind: BillingNotificationKind;
      attempts: number;
      owner_email: string | null;
      tenant_name: string;
      period_end: Date | null;
      retention_until: Date | null;
    }>(`SELECT * FROM core.claim_billing_notifications($1)`, [options.limit ?? 50]);
    return res.rows;
  });

  let sent = 0;
  let retried = 0;
  let failed = 0;
  for (const n of claimed) {
    let outcome: 'sent' | 'retry' | 'failed';
    let error: string | null = null;
    if (!n.owner_email) {
      outcome = 'failed';
      error = 'no_owner_email';
    } else {
      const email = renderBillingEmail(n.kind, {
        tenantName: n.tenant_name,
        billingUrl: `${options.appUrl.replace(/\/$/, '')}/billing`,
        periodEnd: n.period_end,
        retentionUntil: n.retention_until,
      });
      try {
        const result = await sender.sendEmail({
          to: n.owner_email,
          subject: email.subject,
          textBody: email.textBody,
          idempotencyKey: `billing-notification-${n.id}`,
        });
        outcome =
          result.outcome === 'sent'
            ? 'sent'
            : result.outcome === 'retryable_error'
              ? 'retry'
              : 'failed';
        error = result.outcome === 'sent' ? null : (result.errorDetail ?? result.outcome);
      } catch (e) {
        outcome = 'retry';
        error = e instanceof AppError ? e.code : 'send_exception';
      }
    }
    await withUnscopedAppTransaction(pool, async (client) => {
      await client.query(`SELECT core.settle_billing_notification($1, $2, $3)`, [
        n.id,
        outcome,
        error,
      ]);
    });
    if (outcome === 'sent') sent += 1;
    else if (outcome === 'retry') retried += 1;
    else failed += 1;
  }
  return { claimed: claimed.length, sent, retried, failed };
}

export interface TenantPurgeSummary {
  readonly dryRun: boolean;
  readonly candidates: number;
  readonly purged: number;
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Erases personal data of tenants whose retention window elapsed. IRREVERSIBLE, so it only runs
 * when explicitly enabled; otherwise it just reports how many tenants are due (dry run).
 * Each tenant is purged in its own transaction; the SQL function re-checks every precondition.
 */
export async function purgeExpiredTenants(
  pool: Pool,
  options: { readonly enabled: boolean; readonly now?: Date; readonly limit?: number },
): Promise<TenantPurgeSummary> {
  const now = (options.now ?? new Date()).toISOString();
  const candidates = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ tenant_id: string }>(
      `SELECT tenant_id FROM core.billing_purge_candidates($1::timestamptz, $2)`,
      [now, options.limit ?? 10],
    );
    return res.rows.map((r) => r.tenant_id);
  });
  if (!options.enabled) {
    return { dryRun: true, candidates: candidates.length, purged: 0, skipped: 0, failed: 0 };
  }
  let purged = 0;
  let skipped = 0;
  let failed = 0;
  for (const tenantId of candidates) {
    try {
      const result = await withUnscopedAppTransaction(pool, async (client) => {
        const res = await client.query<{ r: { purged?: boolean } }>(
          `SELECT core.purge_tenant_personal_data($1::uuid, $2::timestamptz) AS r`,
          [tenantId, now],
        );
        return res.rows[0]?.r ?? {};
      });
      if (result.purged) purged += 1;
      else skipped += 1;
    } catch {
      // One tenant failing (rolled back atomically) must not stop the batch; it is retried next run.
      failed += 1;
    }
  }
  return { dryRun: false, candidates: candidates.length, purged, skipped, failed };
}
