import type { Pool, PoolClient } from 'pg';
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
    const matches = (Object.keys(priceIds) as SaasPlanCode[]).filter(
      (code) => priceIds[code] === priceId,
    );
    return matches.length === 1 ? matches[0] : undefined;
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
    readonly expectedLivemode?: boolean;
    readonly requireProviderEnvelope?: boolean;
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
  if (
    envelope.account ||
    (params.expectedLivemode !== undefined &&
      envelope.livemode !== undefined &&
      envelope.livemode !== params.expectedLivemode) ||
    (params.requireProviderEnvelope && (envelope.livemode === undefined || !envelope.created))
  )
    return { outcome: 'ignored_provider_context' };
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
  idempotencyKey?: string,
): Promise<Record<string, unknown>> {
  const doFetch = config.fetchImpl ?? fetch;
  const res = await doFetch(`https://api.stripe.com/v1/${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${config.secretKey}`,
      'content-type': 'application/x-www-form-urlencoded',
      ...(idempotencyKey ? { 'idempotency-key': idempotencyKey } : {}),
    },
    body: new URLSearchParams(form).toString(),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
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

function validStripeUrl(value: string | null, host: string): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      url.hostname === host &&
      !url.username &&
      !url.password &&
      !url.port
    );
  } catch {
    return false;
  }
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

type CheckoutIntent = {
  id: string;
  plan_code: SaasPlanCode;
  price_id: string;
  customer_id: string | null;
  expires_at: Date;
  stripe_session_id: string | null;
};
const saasCheckoutSchema = z.object({
  id: z.string().regex(/^cs_(test|live)_[A-Za-z0-9_]+$/),
  object: z.literal('checkout.session'),
  mode: z.literal('subscription'),
  livemode: z.boolean(),
  status: z.enum(['open', 'complete', 'expired']),
  payment_status: z.enum(['paid', 'unpaid', 'no_payment_required']),
  client_reference_id: z.string().uuid(),
  metadata: z.object({ tenant_id: z.string().uuid(), bt_billing_intent: z.string().uuid() }),
  expires_at: z.number().int(),
  subscription: z.string().nullable(),
  url: z.string().nullable(),
});
async function readOrCreateIntent(
  c: PoolClient,
  actor: VerifiedActorContext,
  input: z.infer<typeof checkoutSchema>,
  priceId: string,
) {
  const schema = (
    await c.query<{ present: boolean }>(
      "SELECT to_regclass('core.billing_checkout_intents') IS NOT NULL AS present",
    )
  ).rows[0]?.present;
  if (!schema) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Billing checkout migration is required.' }],
    });
  }
  const sub = (
    await c.query<{
      provider_subscription_id: string | null;
      provider_customer_id: string | null;
      purged_at: Date | null;
      manual_valid_until: Date | null;
    }>(
      'SELECT provider_subscription_id,provider_customer_id,purged_at,manual_valid_until FROM core.saas_subscriptions WHERE tenant_id=$1 FOR UPDATE',
      [actor.tenantId],
    )
  ).rows[0];
  if (!sub || sub.purged_at || sub.manual_valid_until || sub.provider_subscription_id)
    throw new AppError('CONFLICT');
  const prior = (
    await c.query<CheckoutIntent>(
      "SELECT * FROM core.billing_checkout_intents WHERE tenant_id=$1 AND state='pending'",
      [actor.tenantId],
    )
  ).rows[0];
  if (prior) return prior;
  const row = (
    await c.query<CheckoutIntent>(
      "INSERT INTO core.billing_checkout_intents(tenant_id,plan_code,price_id,customer_id,expires_at) VALUES($1,$2,$3,$4,date_trunc('second',now())+interval '45 minutes') RETURNING *",
      [actor.tenantId, input.planCode, priceId, sub.provider_customer_id],
    )
  ).rows[0];
  if (!row) throw new AppError('INTERNAL_ERROR');
  return row;
}
function verifySaasCheckout(
  value: unknown,
  actor: VerifiedActorContext,
  intent: CheckoutIntent,
  config: StripeConfig,
) {
  const parsed = saasCheckoutSchema.safeParse(value);
  if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
  const s = parsed.data;
  if (
    s.livemode !== /^(?:sk|rk)_live_/.test(config.secretKey) ||
    !s.id.startsWith(s.livemode ? 'cs_live_' : 'cs_test_') ||
    s.client_reference_id !== actor.tenantId ||
    s.metadata.tenant_id !== actor.tenantId ||
    s.metadata.bt_billing_intent !== intent.id ||
    s.expires_at !== Math.floor(intent.expires_at.getTime() / 1000) ||
    (intent.stripe_session_id && s.id !== intent.stripe_session_id)
  )
    throw new AppError('SERVICE_UNAVAILABLE');
  return s;
}
async function retrieveSaasCheckout(config: StripeConfig, id: string) {
  if (!/^cs_(test|live)_[A-Za-z0-9_]+$/.test(id)) throw new AppError('SERVICE_UNAVAILABLE');
  const res = await (config.fetchImpl ?? fetch)(
    'https://api.stripe.com/v1/checkout/sessions/' + id,
    {
      headers: { authorization: 'Bearer ' + config.secretKey },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!res.ok) throw new AppError('SERVICE_UNAVAILABLE');
  return res.json() as Promise<unknown>;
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
  const ctx = { tenantId: actor.tenantId, userId: actor.userId };
  let intent = await withTenantTransaction(pool, ctx, (c) =>
    readOrCreateIntent(c, actor, input, priceId),
  );
  let session: z.infer<typeof saasCheckoutSchema> | null = null;
  if (intent.stripe_session_id) {
    session = verifySaasCheckout(
      await retrieveSaasCheckout(config, intent.stripe_session_id),
      actor,
      intent,
      config,
    );
    // An explicit provider-expired unpaid session is the only safe way to permit another attempt.
    if (
      session.status === 'expired' &&
      session.payment_status === 'unpaid' &&
      session.subscription === null
    ) {
      const expired = intent.id;
      intent = await withTenantTransaction(pool, ctx, async (c) => {
        await c.query(
          'SELECT tenant_id FROM core.saas_subscriptions WHERE tenant_id=$1 FOR UPDATE',
          [actor.tenantId],
        );
        await c.query(
          "UPDATE core.billing_checkout_intents SET state='expired' WHERE tenant_id=$1 AND id=$2 AND state='pending'",
          [actor.tenantId, expired],
        );
        return readOrCreateIntent(c, actor, input, priceId);
      });
      session = null;
    }
  }
  if (intent.plan_code !== input.planCode || intent.price_id !== priceId)
    throw new AppError('CONFLICT', {
      details: [
        {
          issue:
            'Another Checkout is pending. Finish it or wait for Stripe to confirm its expiration.',
        },
      ],
    });
  if (!session) {
    if (intent.expires_at.getTime() - Date.now() < 30 * 60_000)
      throw new AppError('CONFLICT', {
        details: [
          {
            issue: 'The original checkout requires provider recovery. No new checkout was created.',
          },
        ],
      });
    const form: Record<string, string> = {
      mode: 'subscription',
      'line_items[0][price]': intent.price_id,
      'line_items[0][quantity]': '1',
      client_reference_id: actor.tenantId,
      'metadata[tenant_id]': actor.tenantId,
      'metadata[bt_billing_intent]': intent.id,
      'subscription_data[metadata][tenant_id]': actor.tenantId,
      expires_at: String(Math.floor(intent.expires_at.getTime() / 1000)),
      success_url: config.appUrl + '/dashboard?billing=success',
      cancel_url: config.appUrl + '/dashboard?billing=cancelled',
    };
    if (intent.customer_id) form.customer = intent.customer_id;
    session = verifySaasCheckout(
      await stripePost(config, 'checkout/sessions', form, 'bt-billing-' + intent.id),
      actor,
      intent,
      config,
    );
    const sid = session.id;
    await withTenantTransaction(pool, ctx, (c) =>
      c.query(
        "UPDATE core.billing_checkout_intents SET stripe_session_id=$2 WHERE id=$1 AND tenant_id=$3 AND state='pending' AND (stripe_session_id IS NULL OR stripe_session_id=$2)",
        [intent.id, sid, actor.tenantId],
      ),
    );
  }
  const url = session.url;
  if (
    session.status !== 'open' ||
    session.payment_status !== 'unpaid' ||
    session.subscription !== null ||
    !validStripeUrl(url, 'checkout.stripe.com')
  )
    throw new AppError('CONFLICT', {
      details: [{ issue: 'Checkout is no longer payable. Wait for provider confirmation.' }],
    });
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
  if (!validStripeUrl(url, 'billing.stripe.com')) {
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Invalid provider response.' }],
    });
  }
  return { url };
}

/** Read-only recovery for missed Stripe Billing events. The tenant/subscription/customer binding
 * comes from the database; only a verified provider invoice can submit a payment transition. */
export async function reconcileStripeSubscriptions(pool: Pool, config: StripeConfig, limit = 10) {
  const due = await withUnscopedAppTransaction(
    pool,
    async (c) =>
      (
        await c.query<{ tenant_id: string; subscription_id: string; customer_id: string | null }>(
          'SELECT * FROM core.claim_due_stripe_subscriptions($1)',
          [Math.max(1, Math.min(10, limit))],
        )
      ).rows,
  );
  const live = /^(?:sk|rk)_live_/.test(config.secretKey);
  const mapping = priceToPlanFrom(config.priceIds);
  const results = await Promise.allSettled(
    due.map(async (row) => {
      if (!/^sub_[A-Za-z0-9_]+$/.test(row.subscription_id))
        throw new AppError('SERVICE_UNAVAILABLE');
      const r = await (config.fetchImpl ?? fetch)(
        'https://api.stripe.com/v1/subscriptions/' +
          row.subscription_id +
          '?expand%5B%5D=latest_invoice',
        {
          headers: { authorization: 'Bearer ' + config.secretKey },
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
      if (!r.ok) throw new AppError('SERVICE_UNAVAILABLE');
      const parsed = z
        .object({
          id: z.string(),
          object: z.literal('subscription'),
          livemode: z.boolean(),
          customer: z.string(),
          status: z.string(),
          metadata: z.record(z.string(), z.string()),
          latest_invoice: z.unknown(),
          canceled_at: z.number().nullable().optional(),
        })
        .safeParse(await r.json());
      if (!parsed.success) throw new AppError('SERVICE_UNAVAILABLE');
      const sub = parsed.data;
      if (
        sub.id !== row.subscription_id ||
        sub.livemode !== live ||
        (row.customer_id && sub.customer !== row.customer_id) ||
        sub.metadata.tenant_id !== row.tenant_id
      )
        throw new AppError('CONFLICT');
      let eventId: string;
      let mapped;
      if (sub.status === 'canceled' || sub.status === 'incomplete_expired') {
        if (!sub.canceled_at) return 'ignored';
        eventId = 'reconcile-sub-' + sub.id + '-' + sub.canceled_at;
        mapped = mapStripeEvent(
          {
            id: eventId,
            type: 'customer.subscription.deleted',
            created: sub.canceled_at,
            data: { object: sub },
          },
          mapping,
        );
      } else {
        const invoice = z
          .object({
            id: z.string().regex(/^in_[A-Za-z0-9_]+$/),
            object: z.literal('invoice'),
            livemode: z.boolean(),
            customer: z.string(),
            status: z.string(),
            attempted: z.boolean().optional(),
            status_transitions: z.object({ paid_at: z.number().nullable() }).optional(),
          })
          .passthrough()
          .safeParse(sub.latest_invoice);
        if (!invoice.success) return 'ignored';
        const v = invoice.data;
        if (v.customer !== sub.customer || v.livemode !== live) throw new AppError('CONFLICT');
        const paid = v.status === 'paid';
        if (
          !paid &&
          !(
            v.status === 'open' &&
            v.attempted === true &&
            ['past_due', 'unpaid'].includes(sub.status)
          )
        )
          return 'ignored';
        if (paid && !v.status_transitions?.paid_at) return 'ignored';
        eventId = 'reconcile-invoice-' + v.id + (paid ? '-paid' : '-failed');
        mapped = mapStripeEvent(
          {
            id: eventId,
            type: paid ? 'invoice.paid' : 'invoice.payment_failed',
            ...(paid ? { created: v.status_transitions!.paid_at! } : {}),
            data: { object: v },
          },
          mapping,
        );
        if (!mapped?.periodEnd || mapped.providerSubscriptionId !== sub.id) return 'ignored';
      }
      if (!mapped || mapped.providerSubscriptionId !== row.subscription_id) return 'ignored';
      return withUnscopedAppTransaction(
        pool,
        async (c) =>
          (
            await c.query<{ outcome: string }>(
              'SELECT core.billing_apply_event($1,$2,$3::jsonb) AS outcome',
              [
                'stripe',
                eventId,
                JSON.stringify({
                  ...mapped,
                  tenantId: row.tenant_id,
                  providerCustomerId: sub.customer,
                }),
              ],
            )
          ).rows[0]?.outcome ?? 'unknown',
      );
    }),
  );
  return {
    checked: due.length,
    applied: results.filter(
      (r) => r.status === 'fulfilled' && ['applied', 'linked', 'updated'].includes(r.value),
    ).length,
    failed: results.filter((r) => r.status === 'rejected').length,
  };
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
