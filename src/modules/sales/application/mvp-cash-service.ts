import { createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { recordMvpCommission } from '@/modules/commission';
import { postMvpSaleJournal } from '@/modules/finance';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { queueMvpReceipt } from '@/modules/messaging';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import type { z } from 'zod';
import {
  safeMinor,
  type mvpCashOpenSchema,
  type mvpCashCloseSchema,
  type mvpCheckoutSchema,
} from '../domain/mvp-cash';

type Actor = VerifiedActorContext;
type Meta = { requestId: RequestId; idempotencyKey: string };
type Branch = {
  id: string;
  name: string;
  currency: CurrencyCode;
  time_zone: string;
  business_date: string;
};
type Session = {
  id: string;
  status: string;
  currency: CurrencyCode;
  businessDate: string;
  openingFloatMinor: string;
  expectedCashMinor: string | null;
  countedCashMinor: string | null;
  differenceMinor: string | null;
  version: number;
};
type Candidate = {
  id: string;
  customerName: string;
  startAt: Date;
  version: number;
  serviceName: string;
  resourceName: string;
  totalMinor: string;
  currency: CurrencyCode;
  hasEmail: boolean;
  paid: boolean;
};

function authorize(
  actor: Actor,
  action: 'sales.read' | 'sales.write' | 'cash.operate' | 'cash.close',
) {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    actor.apiKeyId ||
    actor.customRoleCode ||
    !['owner', 'receptionist'].includes(actor.role) ||
    (action === 'cash.close' && actor.role !== 'owner')
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action, tenantId: actor.tenantId });
}
const scope = (actor: Actor) => ({ tenantId: actor.tenantId, userId: actor.userId });
async function getBranch(client: PoolClient, actor: Actor, lock = false) {
  const res = await client.query<Branch>(
    `SELECT id,name,currency,time_zone,(clock_timestamp() AT TIME ZONE time_zone)::date::text AS business_date
    FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL ${lock ? 'FOR UPDATE' : ''}`,
    [actor.tenantId],
  );
  const b = res.rows[0];
  if (res.rows.length !== 1 || !b || (actor.branchId && actor.branchId !== b.id))
    throw new AppError('CONFLICT');
  return b;
}
const sessionFields = `id,status,currency,mvp_business_date::text AS "businessDate",opening_float_minor::text AS "openingFloatMinor",
  expected_cash_minor::text AS "expectedCashMinor",counted_cash_minor::text AS "countedCashMinor",difference_minor::text AS "differenceMinor",version`;
async function getSession(client: PoolClient, actor: Actor, b: Branch, id: string) {
  const res = await client.query<Session>(
    `SELECT ${sessionFields} FROM sales.cash_sessions WHERE tenant_id=$1 AND branch_id=$2 AND id=$3 AND mvp_business_date IS NOT NULL FOR UPDATE`,
    [actor.tenantId, b.id, id],
  );
  if (!res.rows[0]) throw new AppError('NOT_FOUND');
  return res.rows[0];
}
async function replay<T>(
  client: PoolClient,
  actor: Actor,
  endpoint: string,
  input: unknown,
  meta: Meta,
  execute: () => Promise<T>,
): Promise<T> {
  if (!/^[A-Za-z0-9_-]{8,128}$/.test(meta.idempotencyKey)) throw new AppError('VALIDATION_ERROR');
  const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const previous = (
    await client.query<{ payload_hash: string; response_body: T }>(
      'SELECT payload_hash,response_body FROM audit.idempotency_keys WHERE tenant_id=$1 AND actor_user_id=$2 AND endpoint=$3 AND idempotency_key=$4',
      [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey],
    )
  ).rows[0];
  if (previous) {
    if (previous.payload_hash !== hash) throw new AppError('IDEMPOTENCY_MISMATCH');
    return previous.response_body;
  }
  const response = await execute();
  await client.query(
    `INSERT INTO audit.idempotency_keys(tenant_id,actor_user_id,endpoint,idempotency_key,payload_hash,response_status,response_body,expires_at)
    VALUES($1,$2,$3,$4,$5,200,$6::jsonb,now()+interval '24 hours')`,
    [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey, hash, JSON.stringify(response)],
  );
  return response;
}

export async function openMvpCash(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof mvpCashOpenSchema>,
  meta: Meta,
) {
  authorize(actor, 'cash.operate');
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const b = await getBranch(client, actor, true);
    return replay(client, actor, 'mvp.cash.open', input, meta, async () => {
      const conflict = await client.query(
        "SELECT id FROM sales.cash_sessions WHERE tenant_id=$1 AND branch_id=$2 AND (status IN ('open','closing') OR mvp_business_date=$3::date)",
        [actor.tenantId, b.id, b.business_date],
      );
      if (conflict.rowCount) throw new AppError('CONFLICT');
      const created = (
        await client.query<Session>(
          `INSERT INTO sales.cash_sessions(tenant_id,branch_id,drawer_code,currency,opening_float_minor,opened_by_user_id,mvp_business_date)
        VALUES($1,$2,'principal',$3,$4,$5,$6::date) RETURNING ${sessionFields}`,
          [
            actor.tenantId,
            b.id,
            b.currency,
            input.openingFloatMinor,
            actor.userId,
            b.business_date,
          ],
        )
      ).rows[0];
      if (!created) throw new AppError('INTERNAL_ERROR');
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.mvp.cash_opened',
        targetType: 'cash_session',
        targetId: created.id,
        outcome: 'success',
        requestId: meta.requestId,
        metadata: {
          openingFloatMinor: input.openingFloatMinor,
          currency: b.currency,
          businessDate: b.business_date,
        },
      });
      return created;
    });
  });
}

export async function closeMvpCash(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof mvpCashCloseSchema>,
  meta: Meta,
) {
  authorize(actor, 'cash.close');
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const b = await getBranch(client, actor, true);
    return replay(client, actor, 'mvp.cash.close:' + input.sessionId, input, meta, async () => {
      const session = await getSession(client, actor, b, input.sessionId);
      if (session.status !== 'open' || session.version !== input.expectedVersion)
        throw new AppError('CONFLICT');
      const movements =
        (
          await client.query<{ total: string }>(
            'SELECT coalesce(sum(amount_minor),0)::text AS total FROM sales.cash_movements WHERE tenant_id=$1 AND cash_session_id=$2',
            [actor.tenantId, session.id],
          )
        ).rows[0]?.total ?? '0';
      const expected = safeMinor(BigInt(session.openingFloatMinor) + BigInt(movements));
      const difference = safeMinor(BigInt(input.countedCashMinor) - BigInt(expected));
      if (difference !== 0 && (!input.reason || input.reason.trim().length < 2))
        throw new AppError('VALIDATION_ERROR', {
          details: [{ issue: 'Cash discrepancy requires a reason.' }],
        });
      const closed = (
        await client.query<Session>(
          `UPDATE sales.cash_sessions SET status='closed',expected_cash_minor=$3,counted_cash_minor=$4,difference_minor=$5,close_reason=$6,closed_by_user_id=$7,closed_at=clock_timestamp(),version=version+1
        WHERE tenant_id=$1 AND id=$2 RETURNING ${sessionFields}`,
          [
            actor.tenantId,
            session.id,
            expected,
            input.countedCashMinor,
            difference,
            input.reason ?? null,
            actor.userId,
          ],
        )
      ).rows[0];
      if (!closed) throw new AppError('INTERNAL_ERROR');
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.mvp.cash_closed',
        targetType: 'cash_session',
        targetId: session.id,
        outcome: 'success',
        requestId: meta.requestId,
        metadata: {
          expected,
          counted: input.countedCashMinor,
          difference,
          currency: session.currency,
        },
      });
      return closed;
    });
  });
}

const candidateSql = `SELECT a.id,a.customer_name AS "customerName",a.start_at AS "startAt",a.version,i.service_name AS "serviceName",r.name AS "resourceName",
  i.price_minor::text AS "totalMinor",i.currency,(c.id IS NOT NULL AND c.email IS NOT NULL) AS "hasEmail",
  EXISTS(SELECT 1 FROM sales.sales s WHERE s.tenant_id=a.tenant_id AND s.appointment_id=a.id) AS paid
  FROM booking.appointments a JOIN booking.appointment_items i ON i.tenant_id=a.tenant_id AND i.appointment_id=a.id
  JOIN core.resources r ON r.tenant_id=i.tenant_id AND r.id=i.resource_id
  LEFT JOIN crm.customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id AND c.status='active' AND c.deleted_at IS NULL
  WHERE a.tenant_id=$1 AND a.branch_id=$2 AND a.status='completed'
  AND (SELECT count(*) FROM booking.appointment_items x WHERE x.tenant_id=a.tenant_id AND x.appointment_id=a.id)=1`;

export async function readMvpCash(pool: Pool, actor: Actor, appointmentId?: string) {
  authorize(actor, 'sales.read');
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const b = await getBranch(client, actor);
    const sessions = (
      await client.query<Session>(
        `SELECT ${sessionFields} FROM sales.cash_sessions WHERE tenant_id=$1 AND branch_id=$2 AND mvp_business_date IS NOT NULL
      ORDER BY (status='open') DESC,mvp_business_date DESC LIMIT 7`,
        [actor.tenantId, b.id],
      )
    ).rows;
    const active =
      sessions.find((row) => row.status === 'open') ??
      sessions.find((row) => row.businessDate === b.business_date) ??
      null;
    const expectedOpenCashMinor =
      active?.status === 'open'
        ? ((
            await client.query<{ total: string }>(
              'SELECT ($3::bigint+coalesce(sum(amount_minor),0))::text AS total FROM sales.cash_movements WHERE tenant_id=$1 AND cash_session_id=$2',
              [actor.tenantId, active.id, active.openingFloatMinor],
            )
          ).rows[0]?.total ?? null)
        : null;
    const payments = active
      ? (
          await client.query(
            `SELECT p.method,coalesce(sum(p.amount_minor),0)::text AS "serviceMinor",coalesce(sum(p.tip_minor),0)::text AS "tipMinor",count(*)::int AS count
      FROM sales.payments p JOIN sales.sales s ON s.tenant_id=p.tenant_id AND s.id=p.sale_id
      WHERE p.tenant_id=$1 AND p.cash_session_id=$2 AND p.status='captured' AND s.mvp_checkout GROUP BY p.method ORDER BY p.method`,
            [actor.tenantId, active.id],
          )
        ).rows
      : [];
    const candidates = (
      await client.query<Candidate>(
        candidateSql +
          ` AND NOT EXISTS(SELECT 1 FROM sales.sales s WHERE s.tenant_id=a.tenant_id AND s.appointment_id=a.id)
      ORDER BY a.start_at DESC LIMIT 100`,
        [actor.tenantId, b.id],
      )
    ).rows;
    const selected = appointmentId
      ? ((
          await client.query<Candidate>(candidateSql + ' AND a.id=$3', [
            actor.tenantId,
            b.id,
            appointmentId,
          ])
        ).rows[0] ?? null)
      : null;
    if (appointmentId && !selected) throw new AppError('NOT_FOUND');
    const selectedTicket = selected?.paid
      ? ((
          await client.query(
            `SELECT s.id AS "saleId",s.appointment_id AS "appointmentId",s.currency,s.total_minor::text AS "totalMinor",
      s.tip_minor::text AS "tipMinor",(s.total_minor+s.tip_minor)::text AS "collectedMinor",p.method,
      EXISTS(SELECT 1 FROM messaging.messages m WHERE m.tenant_id=s.tenant_id AND m.dedup_key='mvp-receipt:'||s.id::text) AS "receiptQueued"
      FROM sales.sales s JOIN sales.payments p ON p.tenant_id=s.tenant_id AND p.sale_id=s.id AND p.status='captured'
      WHERE s.tenant_id=$1 AND s.appointment_id=$2 AND s.mvp_checkout`,
            [actor.tenantId, selected.id],
          )
        ).rows[0] ?? null)
      : null;
    return {
      businessDate: b.business_date,
      timeZone: b.time_zone,
      currency: b.currency,
      role: actor.role,
      active,
      sessions,
      payments,
      candidates,
      selected,
      selectedTicket,
      expectedOpenCashMinor,
    };
  });
}

export async function checkoutMvpAppointment(
  pool: Pool,
  actor: Actor,
  input: z.infer<typeof mvpCheckoutSchema>,
  meta: Meta,
) {
  authorize(actor, 'sales.write');
  authorize(actor, 'cash.operate');
  return withTenantTransaction(pool, scope(actor), async (client) => {
    const b = await getBranch(client, actor, true);
    return replay(client, actor, 'mvp.checkout:' + input.appointmentId, input, meta, async () => {
      const session = await getSession(client, actor, b, input.cashSessionId);
      if (
        session.status !== 'open' ||
        session.businessDate !== b.business_date ||
        session.currency !== b.currency
      )
        throw new AppError('CONFLICT');
      // Lock the frozen appointment. No caller-supplied price, customer, currency, or commission.
      const apt = (
        await client.query<{
          id: string;
          version: number;
          status: string;
          customer_id: string | null;
          start_at: Date;
        }>(
          'SELECT id,version,status,customer_id,start_at FROM booking.appointments WHERE tenant_id=$1 AND branch_id=$2 AND id=$3 FOR UPDATE',
          [actor.tenantId, b.id, input.appointmentId],
        )
      ).rows[0];
      if (!apt) throw new AppError('NOT_FOUND');
      if (
        apt.status !== 'completed' ||
        apt.version !== input.expectedAppointmentVersion ||
        apt.start_at.getTime() > Date.now()
      )
        throw new AppError('CONFLICT');
      if (
        (
          await client.query(
            'SELECT id FROM sales.sales WHERE tenant_id=$1 AND appointment_id=$2',
            [actor.tenantId, apt.id],
          )
        ).rowCount
      )
        throw new AppError('CONFLICT');
      const items = await client.query<{
        service_version_id: string;
        resource_id: string;
        service_name: string;
        price_minor: string;
        currency: CurrencyCode;
      }>(
        `SELECT i.service_version_id,i.resource_id,i.service_name,i.price_minor::text,i.currency FROM booking.appointment_items i
         JOIN core.resources r ON r.tenant_id=i.tenant_id AND r.id=i.resource_id AND r.branch_id=$3
         WHERE i.tenant_id=$1 AND i.appointment_id=$2`,
        [actor.tenantId, apt.id, b.id],
      );
      const line = items.rows[0];
      if (items.rows.length !== 1 || !line) throw new AppError('RULE_VIOLATION');
      const total = safeMinor(line.price_minor);
      if (
        total <= 0 ||
        total !== input.expectedTotalMinor ||
        line.currency !== b.currency ||
        total > 1_000_000_000_000
      )
        throw new AppError('RULE_VIOLATION');
      const collected = safeMinor(BigInt(total) + BigInt(input.tipMinor));
      const customer = apt.customer_id
        ? (
            await client.query<{ id: string; email: string | null }>(
              "SELECT id,email FROM crm.customers WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL",
              [actor.tenantId, apt.customer_id],
            )
          ).rows[0]
        : undefined;
      if (input.emailReceipt && !customer?.email)
        throw new AppError('RULE_VIOLATION', {
          details: [{ issue: 'Receipt requires a current customer email and explicit consent.' }],
        });
      const sale = (
        await client.query<{ id: string }>(
          `INSERT INTO sales.sales(tenant_id,branch_id,customer_id,appointment_id,cash_session_id,status,currency,subtotal_minor,total_minor,paid_minor,tip_minor,created_by_user_id,paid_at,mvp_checkout)
        VALUES($1,$2,$3,$4,$5,'paid',$6,$7,$7,$7,$8,$9,clock_timestamp(),true) RETURNING id`,
          [
            actor.tenantId,
            b.id,
            customer?.id ?? null,
            apt.id,
            session.id,
            b.currency,
            total,
            input.tipMinor,
            actor.userId,
          ],
        )
      ).rows[0];
      if (!sale) throw new AppError('INTERNAL_ERROR');
      const detail = (
        await client.query<{ id: string }>(
          `INSERT INTO sales.sale_lines(tenant_id,sale_id,item_type,service_version_id,provider_resource_id,description,quantity,unit_price_minor,gross_minor,line_total_minor,currency)
        VALUES($1,$2,'service',$3,$4,$5,1,$6,$6,$6,$7) RETURNING id`,
          [
            actor.tenantId,
            sale.id,
            line.service_version_id,
            line.resource_id,
            line.service_name,
            total,
            b.currency,
          ],
        )
      ).rows[0];
      if (!detail) throw new AppError('INTERNAL_ERROR');
      const method = input.method === 'card' ? 'card_tokenized' : input.method;
      const payment = (
        await client.query<{ id: string }>(
          `INSERT INTO sales.payments(tenant_id,sale_id,cash_session_id,method,amount_minor,tip_minor,currency,status,idempotency_key,created_by_user_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,'captured',$8,$9) RETURNING id`,
          [
            actor.tenantId,
            sale.id,
            session.id,
            method,
            total,
            input.tipMinor,
            b.currency,
            'mvp-pay:' + sale.id,
            actor.userId,
          ],
        )
      ).rows[0];
      if (!payment) throw new AppError('INTERNAL_ERROR');
      if (method === 'cash')
        await client.query(
          `INSERT INTO sales.cash_movements(tenant_id,cash_session_id,movement_type,amount_minor,currency,reason,reference_type,reference_id,idempotency_key,created_by_user_id)
        VALUES($1,$2,'sale_cash',$3,$4,'Cobro de cita MVP','payment',$5,$6,$7)`,
          [
            actor.tenantId,
            session.id,
            collected,
            b.currency,
            payment.id,
            'mvp-cash:' + sale.id,
            actor.userId,
          ],
        );
      const commission = await recordMvpCommission(client, actor, {
        saleId: sale.id,
        saleLineId: detail.id,
        resourceId: line.resource_id,
        currency: b.currency,
        baseMinor: total,
        tipMinor: input.tipMinor,
      });
      await postMvpSaleJournal(client, actor, {
        branchId: b.id,
        saleId: sale.id,
        method,
        currency: b.currency,
        totalMinor: total,
        tipMinor: input.tipMinor,
      });
      if (input.emailReceipt && customer?.email)
        await queueMvpReceipt(client, actor.tenantId, {
          saleId: sale.id,
          appointmentId: apt.id,
          customerId: customer.id,
          email: customer.email,
          branchName: b.name,
          serviceName: line.service_name,
          currency: b.currency,
          totalMinor: total,
          tipMinor: input.tipMinor,
          method: input.method,
          requestId: meta.requestId,
        });
      await client.query(
        "INSERT INTO audit.outbox_events(tenant_id,event_type,payload,request_id) VALUES($1,'sale.paid',$2::jsonb,$3)",
        [
          actor.tenantId,
          JSON.stringify({ saleId: sale.id, totalMinor: total, currency: b.currency }),
          meta.requestId,
        ],
      );
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'sales.mvp.checkout',
        targetType: 'sale',
        targetId: sale.id,
        outcome: 'success',
        requestId: meta.requestId,
        metadata: {
          appointmentId: apt.id,
          method,
          totalMinor: total,
          tipMinor: input.tipMinor,
          commissionMinor: commission,
          currency: b.currency,
        },
      });
      return {
        saleId: sale.id,
        appointmentId: apt.id,
        currency: b.currency,
        totalMinor: total,
        tipMinor: input.tipMinor,
        collectedMinor: collected,
        method: input.method,
        receiptQueued: input.emailReceipt,
      };
    });
  });
}
