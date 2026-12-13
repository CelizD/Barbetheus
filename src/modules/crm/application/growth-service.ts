import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';

const id = z.string().uuid();
const name = z.string().trim().min(2).max(120);
const date = z.string().date();
export const growthActionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('loyalty-settings'),
    enabled: z.boolean(),
    pointsPerVisit: z.number().int().min(1).max(1000),
    rewardPoints: z.number().int().min(1).max(100000),
    rewardName: name,
  }),
  z.object({ action: z.literal('earn'), appointmentId: id }),
  z.object({ action: z.literal('redeem'), customerId: id, operationId: id }),
  z.object({
    action: z.literal('membership-offer'),
    name,
    credits: z.number().int().min(1).max(100),
    priceMinor: z.number().int().min(1).max(100000000),
  }),
  z.object({ action: z.literal('archive-offer'), offerId: id }),
  z.object({ action: z.literal('waitlist-add'), customerId: id, serviceId: id, date }),
  z.object({ action: z.literal('waitlist-cancel'), entryId: id }),
]);
type Action = z.infer<typeof growthActionSchema>;
type Actor = VerifiedActorContext;
function authorize(actor: Actor, write = false) {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner' || actor.customRoleCode) throw new AppError('FORBIDDEN');
  for (const action of [
    'customer.read',
    'booking.read',
    'sales.read',
    'commission.read',
    'inventory.read',
    'report.read',
    'loyalty.manage',
    ...(write ? ['booking.write', 'customer.write'] : []),
  ]) {
    assertAuthorized(actor, { action, tenantId: actor.tenantId });
  }
}
async function branch(c: PoolClient, actor: Actor, branchId?: string) {
  const rows = (
    await c.query<{ id: string; name: string; currency: 'MXN' | 'USD'; timeZone: string }>(
      `SELECT id,name,currency,time_zone AS "timeZone" FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL AND ($2::uuid IS NULL OR id=$2) ORDER BY id LIMIT 2`,
      [actor.tenantId, branchId ?? null],
    )
  ).rows;
  if (rows.length !== 1) throw new AppError(branchId ? 'NOT_FOUND' : 'VALIDATION_ERROR');
  assertAuthorized(actor, {
    action: 'booking.read',
    tenantId: actor.tenantId,
    branchId: parseBranchId(rows[0]!.id),
  });
  return rows[0]!;
}
async function schemaReady(c: PoolClient) {
  const {
    rows: [row],
  } = await c.query<{ ready: boolean }>(
    "SELECT to_regclass('crm.loyalty_program_settings') IS NOT NULL AS ready",
  );
  if (!row?.ready)
    throw new AppError('SERVICE_UNAVAILABLE', {
      details: [{ issue: 'Growth workspace migration is required.' }],
    });
}
export type GrowthDashboard = {
  branch: { id: string; name: string; currency: 'MXN' | 'USD'; timeZone: string };
  alerts: {
    appointments: number;
    cancellations: number;
    inventory: number;
    openSales: number;
    billing: string | null;
  };
  retention: {
    enabled: boolean;
    recurrent: number;
    recovered: number;
    inactive: number;
    due: number;
  };
  loyalty: {
    enabled: boolean;
    pointsPerVisit: number;
    rewardPoints: number;
    rewardName: string;
  } | null;
  customers: { id: string; name: string; points: number }[];
  eligibleVisits: { id: string; customer: string; startAt: string }[];
  services: { id: string; name: string }[];
  waitlist: {
    id: string;
    customer: string;
    service: string;
    date: string;
    cancellations: number;
  }[];
  offers: {
    id: string;
    name: string;
    credits: number;
    priceMinor: string;
    currency: 'MXN' | 'USD';
  }[];
  memberships: { id: string; customer: string; name: string; remaining: number; status: string }[];
  reviews: { id: string; rating: number; comment: string; createdAt: string }[];
  margin: {
    dimension: 'barber' | 'service';
    name: string;
    currency: 'MXN' | 'USD';
    revenue: string;
    commission: string;
  }[];
  excludedSales: number;
};

export async function getGrowthDashboard(
  pool: Pool,
  actor: Actor,
  branchId?: string,
  query = '',
): Promise<GrowthDashboard> {
  authorize(actor);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      await schemaReady(c);
      const b = await branch(c, actor, branchId);
      const args = [actor.tenantId, b.id];
      const {
        rows: [data],
      } = await c.query<Omit<GrowthDashboard, 'branch'>>(
        `
      WITH all_visits AS (
        SELECT a.customer_id,a.branch_id,a.start_at AS last_at,
          coalesce(c.retention_interval_days,s.interval_days) AS days,b.time_zone,
          count(*) OVER (PARTITION BY a.customer_id)::int AS n,
          row_number() OVER(PARTITION BY a.customer_id ORDER BY a.start_at DESC,a.id DESC) AS visit_rank
        FROM booking.appointments a JOIN crm.customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id
        JOIN crm.retention_settings s ON s.tenant_id=a.tenant_id AND s.enabled
        JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id
        WHERE a.tenant_id=$1 AND a.status='completed' AND a.end_at<=now() AND c.status='active' AND c.deleted_at IS NULL
          AND EXISTS(SELECT 1 FROM booking.appointment_items i JOIN crm.retention_services r ON r.tenant_id=i.tenant_id AND r.service_id=i.service_id WHERE i.tenant_id=a.tenant_id AND i.appointment_id=a.id)
      ), visits AS (
        SELECT * FROM all_visits WHERE visit_rank=1 AND branch_id=$2
      ), retention AS (
        SELECT EXISTS(SELECT 1 FROM crm.retention_settings WHERE tenant_id=$1 AND enabled) AS enabled,
          count(*) FILTER(WHERE n>=2)::int AS recurrent,
          count(*) FILTER(WHERE EXISTS(SELECT 1 FROM crm.retention_followups f WHERE f.tenant_id=$1 AND f.customer_id=visits.customer_id AND f.state='contacted' AND f.updated_at<visits.last_at))::int AS recovered,
          count(*) FILTER(WHERE (now() AT TIME ZONE time_zone)::date-(last_at AT TIME ZONE time_zone)::date>=2*days AND NOT EXISTS(SELECT 1 FROM booking.appointments a WHERE a.tenant_id=$1 AND a.customer_id=visits.customer_id AND (a.status IN ('checked_in','in_service') OR (a.status IN ('pending','confirmed') AND a.end_at>=now()))))::int AS inactive,
          count(*) FILTER(WHERE (now() AT TIME ZONE time_zone)::date-(last_at AT TIME ZONE time_zone)::date>=days AND NOT EXISTS(SELECT 1 FROM booking.appointments a WHERE a.tenant_id=$1 AND a.customer_id=visits.customer_id AND (a.status IN ('checked_in','in_service') OR (a.status IN ('pending','confirmed') AND a.end_at>=now()))))::int AS due
        FROM visits
      ), facts AS (
        SELECT l.description,coalesce(r.name,'—') AS barber,l.currency,l.line_total_minor-l.tax_minor AS revenue,
          coalesce((SELECT sum(cc.commission_minor) FROM commission.calculations cc WHERE cc.tenant_id=l.tenant_id AND cc.sale_id=l.sale_id AND cc.sale_line_id=l.id AND cc.status<>'reversed'),0) AS commission
        FROM sales.sales s JOIN sales.sale_lines l ON l.tenant_id=s.tenant_id AND l.sale_id=s.id
        LEFT JOIN core.resources r ON r.tenant_id=l.tenant_id AND r.id=l.provider_resource_id
        WHERE s.tenant_id=$1 AND s.branch_id=$2 AND s.status='paid' AND s.refunded_minor=0 AND s.paid_at>=now()-interval '30 days' AND l.item_type='service'
      ), margins AS (
        SELECT 'service' AS dimension,description AS name,currency,sum(revenue)::text AS revenue,sum(commission)::text AS commission FROM facts GROUP BY description,currency
        UNION ALL SELECT 'barber',barber,currency,sum(revenue)::text,sum(commission)::text FROM facts GROUP BY barber,currency
      )
      SELECT
      jsonb_build_object(
        'appointments',(SELECT count(*) FROM booking.appointments WHERE tenant_id=$1 AND branch_id=$2 AND status='pending' AND end_at>=now()),
        'cancellations',(SELECT count(*) FROM booking.appointments WHERE tenant_id=$1 AND branch_id=$2 AND status='cancelled' AND start_at>=now()),
        'inventory',(SELECT count(*) FROM (SELECT i.id FROM inventory.stock_items i JOIN inventory.stock_movements m ON m.tenant_id=i.tenant_id AND m.stock_item_id=i.id JOIN inventory.locations l ON l.tenant_id=m.tenant_id AND l.id=m.location_id WHERE i.tenant_id=$1 AND l.branch_id=$2 AND l.status='active' AND i.active GROUP BY i.id,i.reorder_point HAVING sum(m.quantity_delta)<=i.reorder_point) q),
        'openSales',(SELECT count(*) FROM sales.sales WHERE tenant_id=$1 AND branch_id=$2 AND status='open'),
        'billing',(SELECT core.tenant_effective_subscription_status($1))
      ) AS alerts,
      (SELECT to_jsonb(retention) FROM retention) AS retention,
      (SELECT jsonb_build_object('enabled',enabled,'pointsPerVisit',points_per_visit,'rewardPoints',reward_points,'rewardName',reward_name) FROM crm.loyalty_program_settings WHERE tenant_id=$1) AS loyalty,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT c.id,c.full_name AS name,coalesce(a.points_balance,0) AS points FROM crm.customers c LEFT JOIN crm.loyalty_accounts a ON a.tenant_id=c.tenant_id AND a.customer_id=c.id WHERE c.tenant_id=$1 AND c.status='active' AND c.deleted_at IS NULL AND ($3='' OR position(lower($3) in lower(c.full_name))>0) ORDER BY c.full_name,c.id LIMIT 100) q) AS customers,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT a.id,c.full_name AS customer,a.start_at AS "startAt" FROM booking.appointments a JOIN crm.customers c ON c.tenant_id=a.tenant_id AND c.id=a.customer_id WHERE a.tenant_id=$1 AND a.branch_id=$2 AND a.status='completed' AND a.end_at<=now() AND c.status='active' AND c.deleted_at IS NULL AND NOT EXISTS(SELECT 1 FROM crm.loyalty_transactions t WHERE t.tenant_id=a.tenant_id AND t.idempotency_key='growth-visit:'||a.id::text) ORDER BY a.start_at DESC LIMIT 100) q) AS "eligibleVisits",
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT s.id,s.name FROM catalog.services s JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id WHERE s.tenant_id=$1 AND sb.branch_id=$2 AND sb.enabled AND s.status='published' AND s.deleted_at IS NULL ORDER BY s.name LIMIT 100) q) AS services,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT w.id,coalesce(c.full_name,w.customer_name) AS customer,s.name AS service,w.preferred_date::text AS date,
        (SELECT count(DISTINCT a.id)::int FROM booking.appointments a JOIN booking.appointment_items i ON i.tenant_id=a.tenant_id AND i.appointment_id=a.id JOIN core.branches b ON b.tenant_id=a.tenant_id AND b.id=a.branch_id WHERE a.tenant_id=w.tenant_id AND a.branch_id=w.branch_id AND i.service_id=w.service_id AND a.status='cancelled' AND a.start_at>=now() AND (a.start_at AT TIME ZONE b.time_zone)::date=w.preferred_date) AS cancellations
        FROM booking.waitlist_entries w JOIN catalog.services s ON s.tenant_id=w.tenant_id AND s.id=w.service_id LEFT JOIN crm.customers c ON c.tenant_id=w.tenant_id AND c.id=w.customer_id WHERE w.tenant_id=$1 AND w.branch_id=$2 AND w.status='waiting' AND w.preferred_date>=(now() AT TIME ZONE (SELECT time_zone FROM core.branches WHERE tenant_id=$1 AND id=$2))::date AND (w.customer_id IS NULL OR (c.status='active' AND c.deleted_at IS NULL)) ORDER BY w.preferred_date,w.created_at LIMIT 100) q) AS waitlist,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT id,name,monthly_credits AS credits,price_minor::text AS "priceMinor",currency FROM crm.membership_offers WHERE tenant_id=$1 AND active ORDER BY name LIMIT 100) q) AS offers,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT m.id,c.full_name AS customer,m.plan_name AS name,m.remaining_credits AS remaining,m.status FROM crm.client_memberships m JOIN crm.customers c ON c.tenant_id=m.tenant_id AND c.id=m.customer_id WHERE m.tenant_id=$1 AND c.status='active' AND c.deleted_at IS NULL ORDER BY m.created_at DESC LIMIT 100) q) AS memberships,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT id,rating,comment,created_at AS "createdAt" FROM booking.post_visit_reviews WHERE tenant_id=$1 AND branch_id=$2 AND verified_customer ORDER BY created_at DESC LIMIT 100) q) AS reviews,
      (SELECT coalesce(jsonb_agg(to_jsonb(q)),'[]'::jsonb) FROM (SELECT * FROM margins ORDER BY dimension,name,currency LIMIT 200) q) AS margin,
      (SELECT count(*)::int FROM sales.sales WHERE tenant_id=$1 AND branch_id=$2 AND status IN ('partially_refunded','refunded') AND paid_at>=now()-interval '30 days') AS "excludedSales"
    `,
        [...args, query],
      );
      if (!data) throw new AppError('INTERNAL_ERROR');
      return { branch: b, ...data };
    },
  );
}

export async function mutateGrowth(
  pool: Pool,
  actor: Actor,
  branchId: string,
  input: Action,
  requestId: RequestId,
) {
  authorize(actor, true);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      await schemaReady(c);
      const b = await branch(c, actor, branchId);
      const t = actor.tenantId;
      let target: string = t;
      if (input.action === 'loyalty-settings') {
        await c.query(
          `INSERT INTO crm.loyalty_program_settings(tenant_id,enabled,points_per_visit,reward_points,reward_name) VALUES($1,$2,$3,$4,$5)
        ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,points_per_visit=excluded.points_per_visit,reward_points=excluded.reward_points,reward_name=excluded.reward_name,updated_at=now()`,
          [t, input.enabled, input.pointsPerVisit, input.rewardPoints, input.rewardName],
        );
      } else if (input.action === 'membership-offer') {
        const { rows } = await c.query<{ id: string }>(
          `INSERT INTO crm.membership_offers(tenant_id,name,monthly_credits,price_minor,currency) VALUES($1,$2,$3,$4,$5) ON CONFLICT(tenant_id,name) DO NOTHING RETURNING id`,
          [t, input.name, input.credits, input.priceMinor, b.currency],
        );
        if (!rows[0]) throw new AppError('CONFLICT');
        target = rows[0].id;
      } else if (input.action === 'archive-offer') {
        const res = await c.query(
          'UPDATE crm.membership_offers SET active=false WHERE tenant_id=$1 AND id=$2 AND active RETURNING id',
          [t, input.offerId],
        );
        if (!res.rowCount) throw new AppError('NOT_FOUND');
        target = input.offerId;
      } else if (input.action === 'waitlist-add') {
        const res = await c.query<{ id: string }>(
          `INSERT INTO booking.waitlist_entries(tenant_id,branch_id,service_id,customer_id,customer_name,contact_masked,preferred_date)
        SELECT $1,$2,$3,c.id,'CRM customer','CRM',$5::date FROM crm.customers c
        JOIN catalog.services s ON s.tenant_id=c.tenant_id AND s.id=$3
        JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=$2 AND sb.enabled
        WHERE c.tenant_id=$1 AND c.id=$4 AND c.status='active' AND c.deleted_at IS NULL AND s.status='published' AND s.deleted_at IS NULL
        AND $5::date BETWEEN (now() AT TIME ZONE $6)::date AND (now() AT TIME ZONE $6)::date+365
        ON CONFLICT DO NOTHING RETURNING id`,
          [t, b.id, input.serviceId, input.customerId, input.date, b.timeZone],
        );
        if (!res.rows[0]) throw new AppError('CONFLICT');
        target = res.rows[0].id;
      } else if (input.action === 'waitlist-cancel') {
        const res = await c.query(
          `UPDATE booking.waitlist_entries SET status='cancelled' WHERE tenant_id=$1 AND branch_id=$2 AND id=$3 AND status='waiting'`,
          [t, b.id, input.entryId],
        );
        if (!res.rowCount) throw new AppError('NOT_FOUND');
        target = input.entryId;
      } else {
        const {
          rows: [settings],
        } = await c.query<{
          enabled: boolean;
          points_per_visit: number;
          reward_points: number;
          reward_name: string;
        }>(
          `SELECT enabled,points_per_visit,reward_points,reward_name FROM crm.loyalty_program_settings WHERE tenant_id=$1 FOR UPDATE`,
          [t],
        );
        if (!settings?.enabled) throw new AppError('RULE_VIOLATION');
        const earn = input.action === 'earn';
        const key = earn
          ? 'growth-visit:' + input.appointmentId
          : 'growth-redeem:' + input.operationId;
        let customerId: string;
        if (earn) {
          const appt = await c.query<{ customer_id: string }>(
            `SELECT customer_id FROM booking.appointments WHERE tenant_id=$1 AND branch_id=$2 AND id=$3 AND status='completed' AND start_at<=now() FOR UPDATE`,
            [t, b.id, input.appointmentId],
          );
          if (!appt.rows[0]?.customer_id) throw new AppError('NOT_FOUND');
          customerId = appt.rows[0].customer_id;
        } else customerId = input.customerId;
        const prior = await c.query<{ customer_id: string }>(
          `SELECT customer_id FROM crm.loyalty_transactions WHERE tenant_id=$1 AND idempotency_key=$2`,
          [t, key],
        );
        if (prior.rows[0]) {
          if (prior.rows[0].customer_id !== customerId) throw new AppError('CONFLICT');
          return { saved: true };
        }
        const customer = await c.query(
          `SELECT id FROM crm.customers WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL FOR UPDATE`,
          [t, customerId],
        );
        if (!customer.rowCount) throw new AppError('NOT_FOUND');
        await c.query(
          `INSERT INTO crm.loyalty_accounts(tenant_id,customer_id,points_balance) VALUES($1,$2,0) ON CONFLICT(tenant_id,customer_id) DO NOTHING`,
          [t, customerId],
        );
        const delta = earn ? settings.points_per_visit : -settings.reward_points;
        const acct = await c.query(
          `UPDATE crm.loyalty_accounts SET points_balance=points_balance+$3 WHERE tenant_id=$1 AND customer_id=$2 AND points_balance+$3>=0 RETURNING points_balance`,
          [t, customerId, delta],
        );
        if (!acct.rowCount) throw new AppError('RULE_VIOLATION');
        await c.query(
          `INSERT INTO crm.loyalty_transactions(tenant_id,customer_id,tx_type,points_delta,idempotency_key,reason,reference_type,reference_id,created_by_user_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            t,
            customerId,
            earn ? 'earn' : 'redeem',
            delta,
            key,
            earn ? 'Completed visit' : settings.reward_name,
            earn ? 'appointment' : 'manual_reward',
            earn ? input.appointmentId : input.operationId,
            actor.userId,
          ],
        );
        target = customerId;
      }
      await recordAuditEvent(c, {
        tenantId: t,
        actorUserId: actor.userId,
        action: 'growth.' + input.action,
        targetType: 'owner_growth',
        targetId: target,
        outcome: 'success',
        requestId,
        metadata: { branchId: b.id },
      });
      return { saved: true };
    },
  );
}
