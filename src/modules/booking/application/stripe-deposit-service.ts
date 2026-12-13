import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  assertAuthorized,
  assertInteractiveSession,
  assertStepUp,
  type VerifiedActorContext,
} from '@/modules/iam';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import {
  type DepositCheckoutProvider,
  type DepositRecoveryProvider,
  type DepositSession,
  parseDepositWebhook,
} from '@/adapters/stripe/deposit-checkout';
import { recordAuditEvent } from '@/modules/audit';
import { postDepositReceivedJournal, postDepositRefundedJournal } from '@/modules/finance';
import { replaceBookingWhatsApp } from '@/modules/messaging';
import type { CurrencyCode } from '@/shared/kernel/money';
import { parseTenantId, parseUserId, parseBranchId, type RequestId } from '@/shared/kernel/ids';
import { AppError } from '@/shared/http/errors';

const systemUser = parseUserId('00000000-0000-4000-8000-000000000001');
type OrderState = 'preparing' | 'open' | 'paid' | 'applied' | 'expired' | 'refunded' | 'review';
type Order = {
  id: string;
  tenant_id: string;
  branch_id: string;
  appointment_id: string;
  stripe_account_id: string;
  livemode: boolean;
  currency: CurrencyCode;
  amount_minor: string;
  service_total_minor: string;
  state: OrderState;
  stripe_session_id: string | null;
  stripe_payment_intent_id: string | null;
  expires_at: Date;
  created_at: Date;
  refund_request_id?: string | null;
  refund_requested_at?: Date | null;
  refund_reason?: string | null;
  provider_refund_id?: string | null;
  paid_at: Date | null;
  applied_sale_id: string | null;
  status: string;
  start_at: Date;
};
const fields = 'o.*,a.status,a.start_at';
async function readOrder(client: PoolClient, id: string, lock = false) {
  const result = await client.query<Order>(
    `SELECT ${fields} FROM booking.stripe_deposit_orders o JOIN booking.appointments a ON a.tenant_id=o.tenant_id AND a.id=o.appointment_id WHERE o.id=$1 ${lock ? 'FOR UPDATE OF a,o' : ''}`,
    [id],
  );
  const row = result.rows[0];
  if (!row) throw new AppError('NOT_FOUND');
  return row;
}
function assertMatch(o: Order, s: DepositSession) {
  if (
    s.orderId !== o.id ||
    s.livemode !== o.livemode ||
    (o.stripe_session_id && o.stripe_session_id !== s.id) ||
    (o.stripe_payment_intent_id && o.stripe_payment_intent_id !== s.paymentIntentId) ||
    s.currency !== o.currency ||
    s.amountMinor !== Number(o.amount_minor) ||
    s.expiresAt !== Math.floor(o.expires_at.getTime() / 1000)
  )
    throw new AppError('CONFLICT');
}
async function audit(client: PoolClient, o: Order, state: OrderState, requestId: RequestId) {
  await recordAuditEvent(client, {
    tenantId: parseTenantId(o.tenant_id),
    actorUserId: systemUser,
    action: 'booking.stripe_deposit.' + state,
    targetType: 'appointment',
    targetId: o.appointment_id,
    outcome: 'success',
    requestId,
    clientIp: null,
    metadata: { orderId: o.id, amountMinor: Number(o.amount_minor), currency: o.currency },
  });
}
async function event(client: PoolClient, o: Order, type: string, requestId: RequestId) {
  await client.query(
    'INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id) VALUES($1,$2,$3::jsonb,$4)',
    [
      o.tenant_id,
      type,
      JSON.stringify({ appointmentId: o.appointment_id, branchId: o.branch_id }),
      requestId,
    ],
  );
}
async function changeAppointment(
  client: PoolClient,
  o: Order,
  state: 'confirmed' | 'expired' | 'cancelled',
) {
  await client.query(
    'UPDATE booking.appointments SET status=$3,version=version+1 WHERE tenant_id=$1 AND id=$2',
    [o.tenant_id, o.appointment_id, state],
  );
  await client.query(
    "UPDATE booking.resource_allocations SET status=$3 WHERE tenant_id=$1 AND appointment_id=$2 AND status='confirmed'",
    [o.tenant_id, o.appointment_id, state],
  );
}

/** Only the adapter's authoritative Checkout + expanded PaymentIntent/Charge can change state. */
export async function reconcileDepositSession(
  pool: Pool,
  tenant: string,
  orderId: string,
  provider: DepositCheckoutProvider,
  account: string,
  sessionId: string,
  requestId: RequestId,
) {
  const context = { tenantId: parseTenantId(tenant), userId: systemUser };
  const prior = await withTenantTransaction(pool, context, (c) => readOrder(c, orderId));
  if (
    prior.stripe_account_id !== account ||
    prior.livemode !== provider.livemode ||
    (prior.stripe_session_id && prior.stripe_session_id !== sessionId)
  )
    throw new AppError('CONFLICT');
  const session = await provider.retrieve(account, sessionId);
  assertMatch(prior, session);
  return withTenantTransaction(pool, context, async (c) => {
    // Lock the appointment first (the same order as POS and staff transitions).
    await c.query('SELECT id FROM booking.appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
      tenant,
      prior.appointment_id,
    ]);
    const o = await readOrder(c, orderId, true);
    assertMatch(o, session);
    if (o.state === 'expired' || o.state === 'refunded') return { state: o.state };
    // Review is fail-closed. Only a fully verified refund before application can clear it.
    if (
      o.state === 'review' &&
      !(
        session.paymentVerified &&
        session.paymentIntentId &&
        !session.refundPending &&
        !session.disputed &&
        session.refundedMinor === Number(o.amount_minor) &&
        !o.applied_sale_id &&
        ['pending', 'confirmed'].includes(o.status)
      )
    )
      return { state: o.state };
    if (session.status === 'open' && session.paymentStatus === 'unpaid') {
      if (o.state === 'preparing')
        await c.query(
          "UPDATE booking.stripe_deposit_orders SET state='open',stripe_session_id=$2 WHERE id=$1",
          [o.id, session.id],
        );
      return { state: o.state === 'preparing' ? 'open' : o.state };
    }
    if (
      session.status === 'expired' &&
      session.paymentStatus === 'unpaid' &&
      !o.paid_at &&
      o.status === 'pending'
    ) {
      await c.query(
        "UPDATE booking.stripe_deposit_orders SET state='expired',stripe_session_id=$2 WHERE id=$1",
        [o.id, session.id],
      );
      await changeAppointment(c, o, 'expired');
      await event(c, o, 'appointment.expired', requestId);
      await audit(c, o, 'expired', requestId);
      return { state: 'expired' as const };
    }
    // Card-only checkout. Unknown, partial refunds, chargebacks, and late payments are never
    // represented as confirmed funds. Leave the slot/financial history intact for support.
    const verified = session.paymentVerified && session.paymentIntentId;
    if (!verified) {
      if (session.status === 'complete' && session.paymentStatus === 'paid') {
        await c.query(
          "UPDATE booking.stripe_deposit_orders SET state='review',stripe_session_id=$2 WHERE id=$1",
          [o.id, session.id],
        );
        await audit(c, o, 'review', requestId);
        return { state: 'review' as const };
      }
      return { state: o.state };
    }
    const ctx = {
      tenantId: o.tenant_id,
      branchId: o.branch_id,
      userId: systemUser,
      currency: o.currency,
    };
    const amount = Number(o.amount_minor);
    // Never recognize the same receipt twice, including webhook replay/concurrency.
    if (!o.paid_at) {
      await postDepositReceivedJournal(c, ctx, o.id, amount);
      await c.query(
        'UPDATE booking.stripe_deposit_orders SET stripe_session_id=$2,stripe_payment_intent_id=$3,paid_at=now() WHERE id=$1',
        [o.id, session.id, session.paymentIntentId],
      );
    }
    if (
      !session.disputed &&
      !session.refundPending &&
      session.refundedMinor === amount &&
      !o.applied_sale_id &&
      ['pending', 'confirmed'].includes(o.status)
    ) {
      await postDepositRefundedJournal(c, ctx, o.id, amount);
      await c.query("UPDATE booking.stripe_deposit_orders SET state='refunded' WHERE id=$1", [
        o.id,
      ]);
      await changeAppointment(c, o, 'cancelled');
      await replaceBookingWhatsApp(c, o.tenant_id, o.appointment_id, requestId, 'cancelled');
      await event(c, o, 'appointment.cancelled', requestId);
      await audit(c, o, 'refunded', requestId);
      return { state: 'refunded' as const };
    }
    if (
      session.disputed ||
      session.refundPending ||
      session.refundedMinor !== 0 ||
      (!o.paid_at && (o.status !== 'pending' || o.start_at.getTime() <= Date.now()))
    ) {
      await c.query("UPDATE booking.stripe_deposit_orders SET state='review' WHERE id=$1", [o.id]);
      await audit(c, o, 'review', requestId);
      return { state: 'review' as const };
    }
    if (o.paid_at) return { state: o.state };
    await c.query("UPDATE booking.stripe_deposit_orders SET state='paid' WHERE id=$1", [o.id]);
    await changeAppointment(c, o, 'confirmed');
    await replaceBookingWhatsApp(c, o.tenant_id, o.appointment_id, requestId, 'confirmed');
    await event(c, o, 'appointment.confirmed', requestId);
    await audit(c, o, 'paid', requestId);
    return { state: 'paid' as const };
  });
}

/** Start/resume the same provider checkout. Never persist or log a Checkout URL. */
export async function startDepositCheckout(
  pool: Pool,
  tenant: string,
  orderId: string,
  slug: string,
  provider: DepositCheckoutProvider,
  requestId: RequestId,
) {
  const ctx = { tenantId: parseTenantId(tenant), userId: systemUser };
  const o = await withTenantTransaction(pool, ctx, (c) => readOrder(c, orderId));
  if (
    o.livemode !== provider.livemode ||
    !['preparing', 'open'].includes(o.state) ||
    o.status !== 'pending'
  )
    throw new AppError('CONFLICT');
  const session = o.stripe_session_id
    ? await provider.retrieve(o.stripe_account_id, o.stripe_session_id)
    : await provider.create({
        accountId: o.stripe_account_id,
        orderId: o.id,
        slug,
        amountMinor: Number(o.amount_minor),
        currency: o.currency,
        expiresAt: Math.floor(o.expires_at.getTime() / 1000),
      });
  assertMatch(o, session);
  if (session.status !== 'open' || !session.checkoutUrl || session.paymentStatus !== 'unpaid') {
    await reconcileDepositSession(
      pool,
      tenant,
      orderId,
      provider,
      o.stripe_account_id,
      session.id,
      requestId,
    );
    throw new AppError('CONFLICT');
  }
  await withTenantTransaction(pool, ctx, async (c) => {
    await c.query('SELECT id FROM booking.appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
      tenant,
      o.appointment_id,
    ]);
    const current = await readOrder(c, orderId, true);
    assertMatch(current, session);
    if (!['preparing', 'open'].includes(current.state) || current.status !== 'pending')
      throw new AppError('CONFLICT');
    await c.query(
      "UPDATE booking.stripe_deposit_orders SET state='open',stripe_session_id=$2 WHERE id=$1",
      [o.id, session.id],
    );
  });
  return {
    checkoutUrl: session.checkoutUrl,
    expiresAt: session.expiresAt,
    amountMinor: session.amountMinor,
    currency: session.currency,
  };
}

export async function ingestDepositWebhook(
  pool: Pool,
  provider: DepositCheckoutProvider,
  input: { raw: string; signature: string | null; secret: string; requestId: RequestId },
) {
  const event = parseDepositWebhook(input);
  if (!event || event.livemode !== provider.livemode) return { ignored: true };
  const order = await withUnscopedAppTransaction(
    pool,
    async (c) =>
      (
        await c.query<{ tenant_id: string; id: string; session_id?: string }>(
          event.kind === 'checkout'
            ? 'SELECT * FROM booking.resolve_stripe_deposit_order($1,$2,$3)'
            : 'SELECT * FROM booking.resolve_stripe_deposit_payment($1,$2,$3)',
          [
            event.accountId,
            event.kind === 'checkout' ? event.orderId : event.paymentIntentId,
            event.livemode,
          ],
        )
      ).rows[0],
  );
  const sessionId = event.kind === 'checkout' ? event.sessionId : order?.session_id;
  if (!order || !sessionId) return { ignored: true };
  return reconcileDepositSession(
    pool,
    order.tenant_id,
    order.id,
    provider,
    event.accountId,
    sessionId,
    input.requestId,
  );
}

export const depositRecoverySchema = z.object({ appointmentId: z.string().uuid() }).strict();
export const depositRefundSchema = z
  .object({
    appointmentId: z.string().uuid(),
    reason: z.enum(['customer_request', 'shop_cancellation', 'duplicate']),
    confirmed: z.literal(true),
  })
  .strict();

async function ownerOrder(
  pool: Pool,
  actor: VerifiedActorContext,
  appointmentId: string,
  refund = false,
) {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner' || actor.customRoleCode) throw new AppError('FORBIDDEN');
  assertAuthorized(actor, {
    action: refund ? 'sales.refund' : 'booking.write',
    tenantId: actor.tenantId,
  });
  if (refund) assertStepUp(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const order = (
        await c.query<Order>(
          `SELECT ${fields} FROM booking.stripe_deposit_orders o JOIN booking.appointments a ON a.tenant_id=o.tenant_id AND a.id=o.appointment_id WHERE o.tenant_id=$1 AND o.appointment_id=$2`,
          [actor.tenantId, appointmentId],
        )
      ).rows[0];
      if (!order) throw new AppError('NOT_FOUND');
      assertAuthorized(actor, {
        action: refund ? 'sales.refund' : 'booking.write',
        tenantId: actor.tenantId,
        branchId: parseBranchId(order.branch_id),
      });
      return order;
    },
  );
}
/** Recover known or orphaned Checkout without creating another Checkout or blindly releasing a slot. */
export async function recoverDepositOrder(
  pool: Pool,
  tenant: string,
  orderId: string,
  provider: DepositRecoveryProvider,
  requestId: RequestId,
) {
  const ctx = { tenantId: parseTenantId(tenant), userId: systemUser };
  const order = await withTenantTransaction(pool, ctx, (c) => readOrder(c, orderId));
  if (order.livemode !== provider.livemode) throw new AppError('SERVICE_UNAVAILABLE');
  if (['refunded', 'expired'].includes(order.state)) return { state: order.state };
  const sid =
    order.stripe_session_id ??
    (await provider.findCheckout(
      order.stripe_account_id,
      order.id,
      Math.floor(order.created_at.getTime() / 1000),
      Math.floor(order.expires_at.getTime() / 1000),
    ));
  if (!sid) return { state: order.state, needsProviderReview: true };
  return reconcileDepositSession(
    pool,
    tenant,
    order.id,
    provider,
    order.stripe_account_id,
    sid,
    requestId,
  );
}
export async function recoverOwnerDeposit(
  pool: Pool,
  actor: VerifiedActorContext,
  appointmentId: string,
  provider: DepositRecoveryProvider | null,
  requestId: RequestId,
) {
  const order = await ownerOrder(pool, actor, appointmentId);
  if (!provider) throw new AppError('SERVICE_UNAVAILABLE');
  return recoverDepositOrder(pool, actor.tenantId, order.id, provider, requestId);
}
/** Explicit owner-approved full refund, test-mode only. Freeze POS before the external request.
 * A retry uses the same persisted request within the provider idempotency window; the worker never sends money. */
export async function requestDepositRefund(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof depositRefundSchema>,
  provider: DepositRecoveryProvider | null,
  requestId: RequestId,
) {
  const order = await ownerOrder(pool, actor, input.appointmentId, true);
  if (!provider || provider.livemode || order.livemode || !order.stripe_session_id)
    throw new AppError('SERVICE_UNAVAILABLE');
  if (order.state === 'refunded') return { state: 'refunded' as const };
  if (
    order.applied_sale_id ||
    !['confirmed', 'pending'].includes(order.status) ||
    !order.paid_at ||
    !['paid', 'review'].includes(order.state) ||
    (order.state === 'review' && !order.refund_request_id)
  )
    throw new AppError('RULE_VIOLATION');
  const session = await provider.retrieve(order.stripe_account_id, order.stripe_session_id);
  assertMatch(order, session);
  if (!session.paymentVerified || !session.paymentIntentId) throw new AppError('CONFLICT');
  if (session.refundPending || session.refundedMinor !== 0 || session.disputed) {
    return recoverDepositOrder(pool, actor.tenantId, order.id, provider, requestId);
  }
  const ctx = { tenantId: actor.tenantId, userId: actor.userId };
  const intent = await withTenantTransaction(pool, ctx, async (c) => {
    await c.query('SELECT id FROM booking.appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
      actor.tenantId,
      order.appointment_id,
    ]);
    const current = await readOrder(c, order.id, true);
    assertMatch(current, session);
    if (current.state === 'refunded') return null;
    if (
      current.applied_sale_id ||
      !current.paid_at ||
      !['confirmed', 'pending'].includes(current.status)
    )
      throw new AppError('RULE_VIOLATION');
    if (current.refund_request_id) {
      if (
        current.refund_reason !== input.reason ||
        !current.refund_requested_at ||
        Date.now() - current.refund_requested_at.getTime() > 23 * 3600_000 ||
        current.provider_refund_id
      )
        throw new AppError('CONFLICT');
      return current.refund_request_id;
    }
    if (current.state !== 'paid') throw new AppError('RULE_VIOLATION');
    const id = randomUUID();
    await c.query(
      "UPDATE booking.stripe_deposit_orders SET state='review',refund_request_id=$2,refund_requested_at=now(),refund_requested_by=$3,refund_reason=$4,reconcile_after=now() WHERE id=$1",
      [order.id, id, actor.userId, input.reason],
    );
    await recordAuditEvent(c, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'booking.stripe_deposit.refund_requested',
      targetType: 'appointment',
      targetId: order.appointment_id,
      outcome: 'success',
      requestId,
      clientIp: null,
      metadata: {
        orderId: order.id,
        reason: input.reason,
        amountMinor: Number(order.amount_minor),
        currency: order.currency,
      },
    });
    return id;
  });
  if (!intent) return { state: 'refunded' as const };
  // No automatic replacement refund after an ambiguous or rejected provider response.
  const receipt = await provider.refundFull({
    accountId: order.stripe_account_id,
    orderId: order.id,
    requestId: intent,
    paymentIntentId: session.paymentIntentId,
    currency: order.currency,
    amountMinor: Number(order.amount_minor),
  });
  await withTenantTransaction(pool, ctx, (c) =>
    c.query(
      'UPDATE booking.stripe_deposit_orders SET provider_refund_id=$2,reconcile_after=now() WHERE id=$1 AND refund_request_id=$3 AND (provider_refund_id IS NULL OR provider_refund_id=$2)',
      [order.id, receipt.id, intent],
    ),
  );
  return recoverDepositOrder(pool, actor.tenantId, order.id, provider, requestId);
}

/** Bounded, tenant-isolated provider polling; no automatic refund or new charge. */
export async function reconcileDueDeposits(
  pool: Pool,
  provider: DepositRecoveryProvider,
  requestId: RequestId,
  limit = 4,
) {
  const due = await withUnscopedAppTransaction(
    pool,
    async (c) =>
      (
        await c.query<{ tenant_id: string; id: string }>(
          'SELECT * FROM booking.claim_due_stripe_deposits($1,$2)',
          [provider.livemode, Math.max(1, Math.min(4, limit))],
        )
      ).rows,
  );
  const results = await Promise.allSettled(
    due.map((o) => recoverDepositOrder(pool, o.tenant_id, o.id, provider, requestId)),
  );
  return {
    checked: results.length,
    reconciled: results.filter((r) => r.status === 'fulfilled').length,
    needsReview: results.filter(
      (r) =>
        r.status === 'fulfilled' &&
        (r.value.state === 'review' ||
          ('needsProviderReview' in r.value && r.value.needsProviderReview)),
    ).length,
    failed: results.filter((r) => r.status === 'rejected').length,
  };
}
