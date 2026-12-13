import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import type { DepositCheckoutProvider } from '@/adapters/stripe/deposit-checkout';
import { reconcileDepositSession } from '@/modules/booking';
import { recordAuditEvent } from '@/modules/audit';
import { postDepositSaleJournal } from '@/modules/finance';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import { calculateSaleTotals } from '../domain/calculator';

export const depositSaleSchema = z
  .object({ appointmentId: z.string().uuid(), taxRateBps: z.number().int().min(0).max(10_000) })
  .strict();
type DepositSaleInput = z.infer<typeof depositSaleSchema>;
type Deposit = {
  id: string;
  appointment_id: string;
  branch_id: string;
  state: string;
  currency: CurrencyCode;
  stripe_account_id: string;
  stripe_session_id: string | null;
  livemode: boolean;
  amount_minor: string;
  service_total_minor: string;
  applied_sale_id: string | null;
  appointment_status: string;
  customer_id: string | null;
};
function authorize(actor: VerifiedActorContext, branchId: string) {
  assertInteractiveSession(actor);
  assertAuthorized(actor, {
    action: 'sales.write',
    tenantId: actor.tenantId,
    branchId: parseBranchId(branchId),
  });
}
/** POS accepts only an existing, provider-verified order; never accepts an amount or a payment id from the browser. */
export async function createDepositSale(
  pool: Pool,
  actor: VerifiedActorContext,
  input: DepositSaleInput,
  provider: DepositCheckoutProvider | null,
  requestId: RequestId,
) {
  const context = { tenantId: actor.tenantId, userId: actor.userId };
  const select = `SELECT o.*,a.status AS appointment_status,a.customer_id
    FROM booking.stripe_deposit_orders o JOIN booking.appointments a ON a.tenant_id=o.tenant_id AND a.id=o.appointment_id
    WHERE o.tenant_id=$1 AND o.appointment_id=$2`;
  assertInteractiveSession(actor);
  assertAuthorized(actor, { action: 'sales.write', tenantId: actor.tenantId });
  const before = await withTenantTransaction(
    pool,
    context,
    async (c) => (await c.query<Deposit>(select, [actor.tenantId, input.appointmentId])).rows[0],
  );
  if (!before) throw new AppError('NOT_FOUND');
  authorize(actor, before.branch_id);
  if (!provider || !before.stripe_session_id || before.livemode !== provider.livemode)
    throw new AppError('SERVICE_UNAVAILABLE');
  if (!['paid', 'applied'].includes(before.state)) throw new AppError('RULE_VIOLATION');
  const verified = await reconcileDepositSession(
    pool,
    actor.tenantId,
    before.id,
    provider,
    before.stripe_account_id,
    before.stripe_session_id,
    requestId,
  );
  if (!['paid', 'applied'].includes(verified.state)) throw new AppError('CONFLICT');

  return withTenantTransaction(pool, context, async (c) => {
    await c.query('SELECT id FROM booking.appointments WHERE tenant_id=$1 AND id=$2 FOR UPDATE', [
      actor.tenantId,
      input.appointmentId,
    ]);
    const order = (
      await c.query<Deposit>(select + ' FOR UPDATE OF o,a', [actor.tenantId, input.appointmentId])
    ).rows[0];
    if (!order) throw new AppError('NOT_FOUND');
    authorize(actor, order.branch_id);
    if (order.state === 'applied' && order.applied_sale_id) {
      const sale = (
        await c.query<{
          id: string;
          total_minor: string;
          paid_minor: string;
          status: string;
          tax_rate_bps: number;
        }>(
          'SELECT s.id,s.total_minor::text,s.paid_minor::text,s.status,l.tax_rate_bps FROM sales.sales s JOIN sales.sale_lines l ON l.tenant_id=s.tenant_id AND l.sale_id=s.id WHERE s.id=$1 AND s.tenant_id=$2',
          [order.applied_sale_id, actor.tenantId],
        )
      ).rows[0];
      if (!sale || sale.tax_rate_bps !== input.taxRateBps)
        throw new AppError('IDEMPOTENCY_MISMATCH');
      return {
        id: sale.id,
        status: sale.status,
        totalMinor: Number(sale.total_minor),
        paidMinor: Number(sale.paid_minor),
        remainingMinor: Number(sale.total_minor) - Number(sale.paid_minor),
        replayed: true,
      };
    }
    if (
      order.state !== 'paid' ||
      order.applied_sale_id ||
      !['checked_in', 'in_service', 'completed'].includes(order.appointment_status)
    )
      throw new AppError('RULE_VIOLATION');
    if (
      (
        await c.query(
          'SELECT id FROM sales.sales WHERE tenant_id=$1 AND appointment_id=$2 LIMIT 1',
          [actor.tenantId, input.appointmentId],
        )
      ).rowCount
    )
      throw new AppError('CONFLICT');
    const items = (
      await c.query<{
        service_version_id: string;
        resource_id: string;
        service_name: string;
        price_minor: string;
        currency: CurrencyCode;
      }>(
        'SELECT service_version_id,resource_id,service_name,price_minor::text,currency FROM booking.appointment_items WHERE tenant_id=$1 AND appointment_id=$2',
        [actor.tenantId, input.appointmentId],
      )
    ).rows;
    if (
      items.length !== 1 ||
      !items[0] ||
      items[0].currency !== order.currency ||
      Number(items[0].price_minor) !== Number(order.service_total_minor)
    )
      throw new AppError('RULE_VIOLATION');
    const item = items[0];
    const totals = calculateSaleTotals({
      currency: order.currency,
      lines: [
        {
          itemType: 'service',
          serviceVersionId: item.service_version_id,
          providerResourceId: item.resource_id,
          description: item.service_name,
          quantity: 1,
          unitPriceMinor: Number(item.price_minor),
          taxRateBps: input.taxRateBps,
          taxMode: 'inclusive',
        },
      ],
    });
    const paid = Number(order.amount_minor);
    if (
      paid <= 0 ||
      paid > totals.totalMinor ||
      totals.totalMinor !== Number(order.service_total_minor)
    )
      throw new AppError('RULE_VIOLATION');
    const status = paid === totals.totalMinor ? 'paid' : 'open';
    const saleId = (
      await c.query<{ id: string }>(
        `INSERT INTO sales.sales(tenant_id,branch_id,appointment_id,customer_id,deposit_order_id,status,currency,subtotal_minor,discount_minor,tax_minor,total_minor,paid_minor,created_by_user_id,paid_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,CASE WHEN $6='paid' THEN now() ELSE NULL END) RETURNING id`,
        [
          actor.tenantId,
          order.branch_id,
          input.appointmentId,
          order.customer_id,
          order.id,
          status,
          order.currency,
          totals.subtotalMinor,
          totals.discountMinor,
          totals.taxMinor,
          totals.totalMinor,
          paid,
          actor.userId,
        ],
      )
    ).rows[0]?.id;
    if (!saleId) throw new AppError('INTERNAL_ERROR');
    const l = totals.lines[0]!;
    await c.query(
      `INSERT INTO sales.sale_lines(tenant_id,sale_id,item_type,service_version_id,provider_resource_id,description,quantity,unit_price_minor,gross_minor,line_discount_minor,order_discount_share_minor,tax_rate_bps,tax_mode,tax_minor,line_total_minor,currency)
      VALUES($1,$2,'service',$3,$4,$5,1,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [
        actor.tenantId,
        saleId,
        l.serviceVersionId,
        l.providerResourceId,
        l.description,
        l.unitPriceMinor,
        l.grossMinor,
        l.lineDiscountMinor,
        l.orderDiscountShareMinor,
        l.taxRateBps,
        l.taxMode,
        l.taxMinor,
        l.lineTotalMinor,
        order.currency,
      ],
    );
    const payId = (
      await c.query<{ id: string }>(
        `INSERT INTO sales.payments(tenant_id,sale_id,method,amount_minor,currency,status,provider_ref,idempotency_key,created_by_user_id)
      VALUES($1,$2,'deposit_credit',$3,$4,'captured',$5,$5,$6) RETURNING id`,
        [actor.tenantId, saleId, paid, order.currency, 'deposit-credit:' + order.id, actor.userId],
      )
    ).rows[0]?.id;
    if (!payId) throw new AppError('INTERNAL_ERROR');
    await c.query(
      "UPDATE booking.stripe_deposit_orders SET state='applied',applied_sale_id=$2,applied_payment_id=$3 WHERE id=$1",
      [order.id, saleId, payId],
    );
    if (status === 'paid') {
      await postDepositSaleJournal(
        c,
        {
          tenantId: actor.tenantId,
          branchId: order.branch_id,
          userId: actor.userId,
          currency: order.currency,
        },
        saleId,
        totals.totalMinor,
        totals.taxMinor,
        0,
      );
      await c.query(
        "INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id) VALUES($1,'sale.paid',$2::jsonb,$3)",
        [
          actor.tenantId,
          JSON.stringify({ saleId, totalMinor: totals.totalMinor, currency: order.currency }),
          requestId,
        ],
      );
    }
    await recordAuditEvent(c, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'sales.deposit_credit.applied',
      targetType: 'sale',
      targetId: saleId,
      outcome: 'success',
      requestId,
      clientIp: null,
      metadata: { appointmentId: input.appointmentId, orderId: order.id, amountMinor: paid },
    });
    return {
      id: saleId,
      status,
      totalMinor: totals.totalMinor,
      paidMinor: paid,
      remainingMinor: totals.totalMinor - paid,
      replayed: false,
    };
  });
}
