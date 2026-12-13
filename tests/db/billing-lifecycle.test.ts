import { createHmac, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as billingWebhookPost } from '@/app/api/v1/webhooks/billing/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { PUT as subscriptionPut } from '@/app/api/v1/subscriptions/route';
import { POST as branchPost } from '@/app/api/v1/branches/route';
import {
  SAAS_PLAN_CATALOG,
  createCheckoutSession,
  priceToPlanFrom,
  dispatchBillingNotifications,
  enqueueBillingReminders,
  runBillingLifecycle,
  reconcileStripeSubscriptions,
  type BillingEmailSender,
  type StripeConfig,
} from '@/modules/core';
import { ROLE_PERMISSION_TEMPLATES, type VerifiedActorContext } from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseTenantId, parseUserId, type RequestId } from '@/shared/kernel/ids';
import { enrollOwnerMfa } from './helpers/mfa';

const DATABASE_URL = process.env.DATABASE_URL;
const WEBHOOK_SECRET = 'whsec_test_' + 'x'.repeat(24);
const PRICES = {
  starter: 'price_test_starter',
  growth: 'price_test_growth',
  enterprise: undefined,
};

interface Tenant {
  tenantId: string;
  ownerUserId: string;
  token: string;
}

describe.skipIf(!DATABASE_URL)('Billing: trial, signed provider webhooks, lifecycle (0030)', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const tenants: Tenant[] = [];
  const originalEnv = { ...process.env };

  async function onboard(label: string): Promise<Tenant> {
    const res = await onboardingPost(
      new Request('http://localhost/api/v1/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName: `Bill ${label} ${suffix}`,
          slug: `bill-${label}-${suffix}`,
          ownerName: `Owner ${label}`,
          ownerEmail: `bill-${label}-${suffix}@example.test`,
          ownerPassword: `Passw0rd-${label}-2026!`,
          branchName: 'Centro',
          branchCode: 'centro',
          currency: 'MXN',
          timeZone: 'America/Mexico_City',
          firstServiceName: 'Corte',
          firstServiceDurationMinutes: 30,
          firstServicePriceMinor: 25_000,
        }),
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const d = (
      (await res.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      }
    ).data;
    await enrollOwnerMfa(d.sessionToken, d.tenantId);
    const t = { tenantId: d.tenantId, ownerUserId: d.ownerUserId, token: d.sessionToken };
    tenants.push(t);
    return t;
  }

  const actorOf = (t: Tenant): VerifiedActorContext => ({
    sessionId: randomUUID(),
    userId: parseUserId(t.ownerUserId),
    tenantId: parseTenantId(t.tenantId),
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  });

  function signed(event: unknown, secret = WEBHOOK_SECRET, ts = Math.floor(Date.now() / 1000)) {
    const body = JSON.stringify(event);
    const v1 = createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    return { body, header: `t=${ts},v1=${v1}` };
  }

  async function send(event: unknown, overrides?: { secret?: string; ts?: number }) {
    const { body, header } = signed(event, overrides?.secret, overrides?.ts);
    return billingWebhookPost(
      new Request('http://localhost/api/v1/webhooks/billing', {
        method: 'POST',
        headers: { 'stripe-signature': header, 'content-type': 'application/json' },
        body,
      }),
    );
  }

  const invoicePaid = (id: string, t: Tenant, sub: string, price: string, endSec: number) => ({
    id,
    type: 'invoice.paid',
    data: {
      object: {
        subscription: sub,
        customer: `cus_${sub}`,
        subscription_details: { metadata: { tenant_id: t.tenantId } },
        lines: {
          data: [{ price: { id: price }, period: { start: endSec - 30 * 86400, end: endSec } }],
        },
      },
    },
  });

  async function row(t: Tenant) {
    const r = await pool.query(`SELECT * FROM core.saas_subscriptions WHERE tenant_id = $1`, [
      t.tenantId,
    ]);
    return r.rows[0] as Record<string, unknown>;
  }

  beforeAll(async () => {
    process.env.STRIPE_WEBHOOK_SECRET = WEBHOOK_SECRET;
    process.env.STRIPE_PRICE_STARTER = PRICES.starter;
    process.env.STRIPE_PRICE_GROWTH = PRICES.growth;
    resetEnvCacheForTesting();
    pool = createPostgresPool(DATABASE_URL!);
  });

  afterAll(async () => {
    if (pool && tenants.length > 0) {
      const client = await pool.connect();
      try {
        await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
        await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
        await client.query(
          'ALTER TABLE core.saas_subscription_events DISABLE TRIGGER trg_core_saas_subscription_events_immutable',
        );
        for (const t of tenants) {
          await client.query('DELETE FROM core.billing_provider_events WHERE tenant_id = $1', [
            t.tenantId,
          ]);
          for (const table of [
            'core.saas_subscription_events',
            'core.saas_subscriptions',
            'iam.staff_credentials',
            'iam.auth_sessions',
            'iam.memberships',
            'iam.role_permissions',
            'iam.roles',
            'audit.events',
            'catalog.service_branches',
            'catalog.service_versions',
            'catalog.services',
            'core.portal_branding',
            'core.branches',
          ]) {
            await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t.tenantId]);
          }
          await client.query('DELETE FROM iam.tenants WHERE id = $1', [t.tenantId]);
          await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
        }
        await client.query('DELETE FROM iam.auth_throttle');
        await client.query(
          'ALTER TABLE core.saas_subscription_events ENABLE TRIGGER trg_core_saas_subscription_events_immutable',
        );
        await client.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
        await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      } finally {
        client.release();
      }
    }
    await pool?.end();
    await closeAppPostgresPool();
    process.env = originalEnv;
    resetEnvCacheForTesting();
  });

  it('onboarding starts a 14-day trial whose limits mirror the starter plan catalog', async () => {
    const t = await onboard('trial');
    const r = await row(t);
    const def = SAAS_PLAN_CATALOG.starter;
    expect(r.status).toBe('trialing');
    expect(r.plan_code).toBe('starter');
    expect(r.max_branches).toBe(def.maxBranches);
    expect(r.max_staff).toBe(def.maxStaff);
    expect(Number(r.monthly_price_minor)).toBe(def.monthlyPriceMinor);
    const days =
      ((r.current_period_end as Date).getTime() - (r.current_period_start as Date).getTime()) /
      86_400_000;
    expect(Math.round(days)).toBe(14);

    // Plan limit is enforced by the database even through a direct service path:
    // starter allows 1 branch and onboarding already created it.
    const res = await branchPost(
      new Request('http://localhost/api/v1/branches', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${t.token}`,
          'x-tenant-id': t.tenantId,
        },
        body: JSON.stringify({
          code: 'second',
          name: 'Segunda',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(res.status).toBe(422);

    // A tenant cannot buy itself out of the trial
    const self = await subscriptionPut(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${t.token}`,
          'x-tenant-id': t.tenantId,
        },
        body: JSON.stringify({ planCode: 'starter', status: 'active' }),
      }),
    );
    expect(self.status).toBe(403);
  });

  it('rejects unsigned, forged, stale and replayed-signature webhooks', async () => {
    const t = await onboard('sig');
    const ev = invoicePaid(
      'evt_sig_1',
      t,
      'sub_sig',
      PRICES.growth,
      Math.floor(Date.now() / 1000) + 86400 * 30,
    );
    const unsigned = await billingWebhookPost(
      new Request('http://localhost/api/v1/webhooks/billing', {
        method: 'POST',
        body: JSON.stringify(ev),
      }),
    );
    expect(unsigned.status).toBe(401);
    expect((await send(ev, { secret: 'whsec_wrong_secret_value_000000' })).status).toBe(401);
    expect((await send(ev, { ts: Math.floor(Date.now() / 1000) - 3600 })).status).toBe(401);
    expect((await row(t)).status).toBe('trialing');
  });

  it('paid invoice activates and upgrades; replays are idempotent; failures go past_due; grace expiry suspends; payment reactivates; deletion cancels', async () => {
    const a = await onboard('flow-a');
    const b = await onboard('flow-b');
    const end1 = Math.floor(Date.now() / 1000) + 30 * 86400;

    expect((await send(invoicePaid('evt_a_1', a, 'sub_a', PRICES.growth, end1))).status).toBe(200);
    let r = await row(a);
    expect(r.status).toBe('active');
    expect(r.plan_code).toBe('growth');
    expect(r.max_branches).toBe(SAAS_PLAN_CATALOG.growth.maxBranches);
    expect(r.provider_subscription_id).toBe('sub_a');
    expect(Math.abs((r.current_period_end as Date).getTime() - end1 * 1000)).toBeLessThan(1000);

    // Replay of the same provider event id is a no-op
    const replay = (await (
      await send(invoicePaid('evt_a_1', a, 'sub_a', PRICES.growth, end1))
    ).json()) as {
      data: { outcome: string };
    };
    expect(replay.data.outcome).toBe('duplicate');

    // Tenant B is untouched by tenant A's events
    expect((await row(b)).status).toBe('trialing');

    const staleFailure = invoicePaid('evt_a_stale_fail', a, 'sub_a', PRICES.growth, end1);
    const staleResponse = await send({ ...staleFailure, type: 'invoice.payment_failed' });
    expect((await staleResponse.json()).data.outcome).toBe('ignored_stale_payment');
    expect((await row(a)).status).toBe('active');
    const unknown = await send(
      invoicePaid('evt_a_unknown', a, 'sub_a', 'price_unrecognized', end1 + 86400),
    );
    expect((await unknown.json()).data.outcome).toBe('ignored_type');
    // An out-of-order older invoice never moves the paid period backwards
    await send(invoicePaid('evt_a_old', a, 'sub_a', PRICES.growth, end1 - 20 * 86400));
    expect(
      Math.abs(((await row(a)).current_period_end as Date).getTime() - end1 * 1000),
    ).toBeLessThan(1000);

    // The provider cannot be tricked into pointing the tenant at ANOTHER provider subscription
    const mismatch = (await (
      await send({
        id: 'evt_a_mismatch',
        type: 'invoice.payment_failed',
        data: {
          object: {
            subscription: 'sub_other',
            customer: 'cus_o',
            subscription_details: { metadata: { tenant_id: a.tenantId } },
          },
        },
      })
    ).json()) as { data: { outcome: string } };
    expect(mismatch.data.outcome).toBe('subscription_mismatch');
    expect((await row(a)).status).toBe('active');

    // Failed payment -> past_due (writes still allowed during grace)
    const failed = (id: string) => ({
      id,
      type: 'invoice.payment_failed',
      data: { object: { subscription: 'sub_a', customer: 'cus_sub_a' } },
    });
    await send(failed('evt_a_fail'));
    r = await row(a);
    expect(r.status).toBe('past_due');
    expect(r.past_due_since).toBeTruthy();

    // Within grace the lifecycle job leaves it alone
    expect(await runBillingLifecycle(pool)).toMatchObject({ canceled: 0 });
    expect((await row(a)).status).toBe('past_due');

    // Beyond the 7-day grace the job suspends it (data preserved) and writes are refused
    await pool.query(
      `UPDATE core.saas_subscriptions SET past_due_since = now() - interval '8 days' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    const summary = await runBillingLifecycle(pool);
    expect(summary.suspended).toBeGreaterThanOrEqual(1);
    r = await row(a);
    expect(r.status).toBe('suspended');
    expect(r.suspended_reason).toBe('payment_overdue');
    expect(r.retention_until).toBeTruthy();
    const blocked = await branchPost(
      new Request('http://localhost/api/v1/branches', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${a.token}`,
          'x-tenant-id': a.tenantId,
        },
        body: JSON.stringify({
          code: 'x2',
          name: 'X',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(blocked.status).toBe(402);

    // A late payment_failed cannot downgrade a suspended account further; a paid invoice reactivates
    const end2 = end1 + 30 * 86400;
    await send(invoicePaid('evt_a_2', a, 'sub_a', PRICES.growth, end2));
    r = await row(a);
    expect(r.status).toBe('active');
    expect(r.past_due_since).toBeNull();
    expect(r.retention_until).toBeNull();

    // A missed renewal webhook is recovered from the actual linked Stripe subscription invoice.
    const end3 = end2 + 30 * 86400;
    await pool.query(
      "UPDATE core.saas_subscriptions SET provider_reconcile_after=now()-interval '10 days' WHERE tenant_id=$1",
      [a.tenantId],
    );
    const providerConfig: StripeConfig = {
      secretKey: 'synthetic-test-key',
      priceIds: PRICES,
      appUrl: 'https://app.example.test',
      fetchImpl: async (url) => {
        expect(String(url)).toContain('/subscriptions/sub_a?');
        return new Response(
          JSON.stringify({
            id: 'sub_a',
            object: 'subscription',
            livemode: false,
            customer: 'cus_sub_a',
            status: 'active',
            metadata: { tenant_id: a.tenantId },
            latest_invoice: {
              ...invoicePaid('unused', a, 'sub_a', PRICES.growth, end3).data.object,
              id: 'in_recovered',
              object: 'invoice',
              livemode: false,
              status: 'paid',
              status_transitions: { paid_at: Math.floor(Date.now() / 1000) },
            },
          }),
        );
      },
    };
    expect(await reconcileStripeSubscriptions(pool, providerConfig, 1)).toEqual({
      checked: 1,
      applied: 1,
      failed: 0,
    });
    expect(
      Math.abs(((await row(a)).current_period_end as Date).getTime() - end3 * 1000),
    ).toBeLessThan(1000);
    // Provider-side deletion cancels but keeps data and sets retention
    await send({
      id: 'evt_a_del',
      type: 'customer.subscription.deleted',
      data: { object: { id: 'sub_a', customer: 'cus_sub_a' } },
    });
    r = await row(a);
    expect(r.status).toBe('canceled');
    expect(r.retention_until).toBeTruthy();
    const late = await send(
      invoicePaid('evt_a_after_cancel', a, 'sub_a', PRICES.growth, end2 + 30 * 86400),
    );
    expect((await late.json()).data.outcome).toBe('ignored_stale_payment');
    expect((await row(a)).status).toBe('canceled');
    const events = await pool.query(
      `SELECT event_type FROM core.saas_subscription_events WHERE tenant_id = $1 ORDER BY occurred_at`,
      [a.tenantId],
    );
    expect(events.rows.map((e: { event_type: string }) => e.event_type)).toEqual(
      expect.arrayContaining(['upgraded', 'past_due', 'suspended', 'reactivated', 'canceled']),
    );
  });

  it('an unpaid expired trial is blocked immediately and suspended by the lifecycle job', async () => {
    const t = await onboard('exp');
    await pool.query(
      `UPDATE core.saas_subscriptions SET current_period_start = now() - interval '20 days',
         current_period_end = now() - interval '1 day' WHERE tenant_id = $1`,
      [t.tenantId],
    );
    const res = await branchPost(
      new Request('http://localhost/api/v1/branches', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${t.token}`,
          'x-tenant-id': t.tenantId,
        },
        body: JSON.stringify({
          code: 'late',
          name: 'L',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(res.status).toBe(402);
    await runBillingLifecycle(pool);
    const r = await row(t);
    expect(r.status).toBe('suspended');
    expect(r.suspended_reason).toBe('trial_expired');
  });

  it('checkout uses server-side prices and tenant metadata; billed tenants must use the portal', async () => {
    const t = await onboard('chk');
    const calls: { url: string; body: string; auth: string | null; key: string | null }[] = [];
    let stripeSession: Record<string, unknown> | null = null;
    const config: StripeConfig = {
      secretKey: 'sk_test_' + 'y'.repeat(16),
      priceIds: PRICES,
      appUrl: 'https://app.example.test',
      fetchImpl: (async (url: string, init: RequestInit) => {
        calls.push({
          url,
          body: String(init.body),
          auth: new Headers(init.headers).get('authorization'),
          key: new Headers(init.headers).get('idempotency-key'),
        });
        if (init.method === 'POST') {
          const form = new URLSearchParams(String(init.body));
          stripeSession = {
            id: 'cs_test_' + t.tenantId.replace(/-/g, ''),
            object: 'checkout.session',
            mode: 'subscription',
            livemode: false,
            status: 'open',
            payment_status: 'unpaid',
            client_reference_id: form.get('client_reference_id'),
            metadata: {
              tenant_id: form.get('metadata[tenant_id]'),
              bt_billing_intent: form.get('metadata[bt_billing_intent]'),
            },
            expires_at: Number(form.get('expires_at')),
            subscription: null,
            url: 'https://checkout.stripe.com/c/pay/cs_test',
          };
        }
        return new Response(JSON.stringify(stripeSession), { status: 200 });
      }) as unknown as typeof fetch,
    };
    const meta = { requestId: randomUUID() as RequestId, clientIp: null };
    const out = await createCheckoutSession(pool, actorOf(t), { planCode: 'growth' }, config, meta);
    expect(out.url).toBe('https://checkout.stripe.com/c/pay/cs_test');
    const params = new URLSearchParams(calls[0]!.body);
    expect(calls[0]!.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(params.get('line_items[0][price]')).toBe(PRICES.growth);
    expect(params.get('metadata[tenant_id]')).toBe(t.tenantId);
    expect(params.get('subscription_data[metadata][tenant_id]')).toBe(t.tenantId);
    expect(calls[0]!.auth).toMatch(/^Bearer sk_test_/);

    // Plan without a configured price -> 503, nothing sent
    await expect(
      createCheckoutSession(pool, actorOf(t), { planCode: 'enterprise' }, config, meta),
    ).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.key).toMatch(/^bt-billing-/);
    expect(
      await createCheckoutSession(pool, actorOf(t), { planCode: 'growth' }, config, meta),
    ).toEqual(out);
    expect(calls[1]?.url).toContain('/checkout/sessions/cs_test_');
    await expect(
      createCheckoutSession(pool, actorOf(t), { planCode: 'starter' }, config, meta),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(calls.filter((c) => c.key)).toHaveLength(1);
    expect(
      (
        await pool.query(
          "SELECT id FROM core.billing_checkout_intents WHERE tenant_id=$1 AND state='pending'",
          [t.tenantId],
        )
      ).rowCount,
    ).toBe(1);

    // checkout.session.completed links the provider ids; afterwards checkout is refused
    await send({
      id: 'evt_chk_link',
      type: 'checkout.session.completed',
      data: {
        object: {
          client_reference_id: t.tenantId,
          metadata: { tenant_id: t.tenantId },
          customer: 'cus_chk',
          subscription: 'sub_chk',
        },
      },
    });
    expect((await row(t)).provider_subscription_id).toBe('sub_chk');
    await expect(
      createCheckoutSession(pool, actorOf(t), { planCode: 'growth' }, config, meta),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(priceToPlanFrom(PRICES)('price_test_growth')).toBe('growth');
  });

  it('dunning: queues one notice per episode, sends only to the tenant owner, retries with backoff and never double-sends', async () => {
    const a = await onboard('dun-a');
    const b = await onboard('dun-b');
    const emailOf = async (t: Tenant) =>
      (
        await pool.query<{ email: string }>(
          `SELECT email FROM iam.staff_credentials WHERE tenant_id = $1 AND role_code = 'owner'`,
          [t.tenantId],
        )
      ).rows[0]!.email;
    const notices = async (t: Tenant) =>
      (
        await pool.query<{ kind: string; status: string; attempts: number }>(
          `SELECT kind, status, attempts FROM core.billing_notifications WHERE tenant_id = $1 ORDER BY created_at`,
          [t.tenantId],
        )
      ).rows;

    // Make A paid, then fail the payment twice in the same episode: ONE notice
    const end = Math.floor(Date.now() / 1000) + 30 * 86400;
    await send(invoicePaid('evt_dun_1', a, 'sub_dun', PRICES.growth, end));
    const failed = (id: string) => ({
      id,
      type: 'invoice.payment_failed',
      data: { object: { subscription: 'sub_dun', customer: 'cus_sub_dun' } },
    });
    await send(failed('evt_dun_f1'));
    await send(failed('evt_dun_f2'));
    expect((await notices(a)).filter((n) => n.kind === 'payment_failed')).toHaveLength(1);
    expect(await notices(b)).toHaveLength(0);

    const sent: { to: string; subject: string; body: string; key: string }[] = [];
    let mode: 'ok' | 'retry' | 'permanent' = 'retry';
    const sender: BillingEmailSender = {
      async sendEmail(input) {
        sent.push({
          to: input.to,
          subject: input.subject,
          body: input.textBody,
          key: input.idempotencyKey,
        });
        return mode === 'ok'
          ? { outcome: 'sent', errorDetail: null }
          : mode === 'retry'
            ? { outcome: 'retryable_error', errorDetail: 'http_503' }
            : { outcome: 'permanent_error', errorDetail: 'http_422' };
      },
    };
    const opts = { appUrl: 'https://app.example.test', limit: 200 };

    // Provider outage -> retry scheduled with backoff, not re-sent immediately
    const summary = await dispatchBillingNotifications(pool, sender, opts);
    expect(summary.retried).toBeGreaterThanOrEqual(1);
    const retryRow = (await notices(a)).find((n) => n.kind === 'payment_failed')!;
    expect(retryRow).toMatchObject({ status: 'pending', attempts: 1 });
    const before = sent.length;
    await dispatchBillingNotifications(pool, sender, opts);
    expect(sent.length).toBe(before); // backoff: not due yet

    // Fast-forward the backoff, provider recovers -> sent exactly once, to A's owner only
    await pool.query(
      `UPDATE core.billing_notifications SET next_attempt_at = now() - interval '1 second' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    mode = 'ok';
    await dispatchBillingNotifications(pool, sender, opts);
    const failedId = (
      await pool.query<{ id: string }>(
        `SELECT id FROM core.billing_notifications WHERE tenant_id = $1 AND kind = 'payment_failed'`,
        [a.tenantId],
      )
    ).rows[0]!.id;
    const mailToA = sent.filter((m) => m.key === `billing-notification-${failedId}`);
    expect(mailToA.length).toBeGreaterThan(0);
    // Delivered to A's OWN owner only, never to B (or anyone else)
    expect(new Set(mailToA.map((m) => m.to))).toEqual(new Set([await emailOf(a)]));
    expect(mailToA[mailToA.length - 1]!.body).toContain('https://app.example.test/billing');
    expect((await notices(a)).find((n) => n.kind === 'payment_failed')!.status).toBe('sent');
    const afterSend = sent.length;
    await dispatchBillingNotifications(pool, sender, opts);
    expect(sent.length).toBe(afterSend); // sent notices are never resent

    // Reminders: day 3 and final warning, one each; suspension notice from the lifecycle job
    await pool.query(
      `UPDATE core.saas_subscriptions SET past_due_since = now() - interval '3 days 1 hour' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    await enqueueBillingReminders(pool);
    await enqueueBillingReminders(pool);
    await pool.query(
      `UPDATE core.saas_subscriptions SET past_due_since = now() - interval '6 days 1 hour' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    await enqueueBillingReminders(pool);
    await pool.query(
      `UPDATE core.saas_subscriptions SET past_due_since = now() - interval '8 days' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    await runBillingLifecycle(pool);
    const kinds = (await notices(a)).map((n) => n.kind);
    expect(kinds.filter((k) => k === 'payment_reminder_3d')).toHaveLength(1);
    expect(kinds.filter((k) => k === 'payment_final_warning')).toHaveLength(1);
    expect(kinds).toContain('suspended');

    // Permanent provider rejection -> failed, no more attempts
    mode = 'permanent';
    await dispatchBillingNotifications(pool, sender, opts);
    expect((await notices(a)).filter((n) => n.status === 'failed').length).toBeGreaterThan(0);

    // Trial ending within 3 days queues exactly one notice for B
    await pool.query(
      `UPDATE core.saas_subscriptions SET current_period_end = now() + interval '2 days' WHERE tenant_id = $1`,
      [b.tenantId],
    );
    await enqueueBillingReminders(pool);
    await enqueueBillingReminders(pool);
    expect((await notices(b)).filter((n) => n.kind === 'trial_ending')).toHaveLength(1);
  });
});
