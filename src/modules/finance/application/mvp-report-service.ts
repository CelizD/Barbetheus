import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import {
  summarizeMvpReportSales,
  type MvpReport,
  type MvpReportQuery,
  type MvpReportSale,
} from '../domain/mvp-reports';

/**
 * FR-014 / BR-067-068. One statement snapshot for all financial and appointment facts.
 * No caller-supplied tenant, branch, currency or timezone. No customer PII leaves the database.
 */
export async function readMvpReport(
  pool: Pool,
  actor: VerifiedActorContext,
  input: MvpReportQuery,
): Promise<MvpReport> {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    actor.role !== 'owner' ||
    actor.apiKeyId ||
    actor.customRoleCode
  )
    throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'report.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const branches = await client.query<{ id: string; time_zone: string }>(
        "SELECT id,time_zone FROM core.branches WHERE tenant_id=$1 AND status='active' AND deleted_at IS NULL FOR SHARE",
        [actor.tenantId],
      );
      const branch = branches.rows[0];
      if (branches.rows.length !== 1 || !branch || (actor.branchId && actor.branchId !== branch.id))
        throw new AppError('CONFLICT');

      const result = await client.query<{
        date: string;
        localStart: string;
        localEndExclusive: string;
        periodStartUtc: Date;
        periodEndUtc: Date;
        asOfUtc: Date;
        appointments: MvpReport['appointments'];
        sales: MvpReportSale[];
      }>(
        `WITH reference AS (
          SELECT coalesce($3::date,(statement_timestamp() AT TIME ZONE $5::text)::date) AS day
        ), calendar AS (
          SELECT day,
            CASE $4 WHEN 'week' THEN date_trunc('week', day::timestamp)::date
              WHEN 'month' THEN date_trunc('month', day::timestamp)::date ELSE day END AS first_day
          FROM reference
        ), local_bounds AS (
          SELECT day,first_day,
            (first_day + CASE $4 WHEN 'week' THEN interval '7 days'
              WHEN 'month' THEN interval '1 month' ELSE interval '1 day' END)::date AS last_day
          FROM calendar
        ), bounds AS (
          SELECT *,first_day::timestamp AT TIME ZONE $5::text AS start_utc,
            last_day::timestamp AT TIME ZONE $5::text AS end_utc FROM local_bounds
        ), appointments AS (
          SELECT a.status,a.customer_id,(a.start_at AT TIME ZONE $5::text)::date AS day
          FROM booking.appointments a CROSS JOIN bounds b
          WHERE a.tenant_id=$1 AND a.branch_id=$2 AND a.start_at>=b.start_utc AND a.start_at<b.end_utc
        ), paid AS (
          SELECT s.* FROM sales.sales s CROSS JOIN bounds b
          WHERE s.tenant_id=$1 AND s.branch_id=$2 AND s.mvp_checkout
            AND coalesce(s.paid_at,s.created_at)>=b.start_utc AND coalesce(s.paid_at,s.created_at)<b.end_utc
          ORDER BY s.paid_at,s.id LIMIT 10001
        ), facts AS (
          SELECT s.id,s.paid_at,s.currency,s.total_minor::text AS "totalMinor",
            s.tip_minor::text AS "tipMinor",c.commission_minor::text AS "commissionMinor",
            p.method,v.service_id AS "serviceId",l.description AS "serviceName",
            l.provider_resource_id AS "resourceId",r.name AS "barberName",
            coalesce(
              count(*) OVER (PARTITION BY s.id)=1
              AND s.status='paid' AND s.paid_at IS NOT NULL AND s.paid_minor=s.total_minor
              AND s.refunded_minor=0 AND s.total_minor>0 AND s.tip_minor>=0
              AND l.item_type='service' AND l.quantity=1 AND l.line_total_minor=s.total_minor
              AND l.currency=s.currency AND v.service_id IS NOT NULL AND r.branch_id=s.branch_id
              AND p.status='captured' AND p.method IN ('cash','card_tokenized','transfer')
              AND p.amount_minor=s.total_minor AND p.tip_minor=s.tip_minor
              AND p.currency=s.currency AND p.cash_session_id=s.cash_session_id
              AND c.mvp_calculation AND c.status='pending' AND c.sale_line_id=l.id
              AND c.beneficiary_resource_id=l.provider_resource_id AND c.currency=s.currency
              AND c.share_bps=10000 AND c.base_minor=s.total_minor
              AND pv.formula_type='percentage' AND pv.base_type='gross' AND pv.currency=s.currency
              AND c.commission_minor=round(s.total_minor::numeric*pv.rate_bps/10000)
              AND j.entries=1 AND j.currency_ok AND j.debits=s.total_minor::numeric+s.tip_minor
              AND j.credits=j.debits AND j.revenue=s.total_minor AND j.tips=s.tip_minor
              AND j.asset_debit=j.debits
              AND (CASE WHEN p.method='cash' THEN m.movements=1 AND m.amount=s.total_minor::numeric+s.tip_minor
                AND m.valid ELSE m.movements=0 END),false) AS valid
          FROM paid s
          LEFT JOIN sales.sale_lines l ON l.tenant_id=s.tenant_id AND l.sale_id=s.id
          LEFT JOIN catalog.service_versions v ON v.tenant_id=l.tenant_id AND v.id=l.service_version_id
          LEFT JOIN core.resources r ON r.tenant_id=l.tenant_id AND r.id=l.provider_resource_id
          LEFT JOIN sales.payments p ON p.tenant_id=s.tenant_id AND p.sale_id=s.id
          LEFT JOIN commission.calculations c ON c.tenant_id=s.tenant_id AND c.sale_id=s.id
          LEFT JOIN commission.plan_versions pv ON pv.tenant_id=c.tenant_id AND pv.id=c.plan_version_id
          LEFT JOIN LATERAL (
            SELECT count(DISTINCT e.id) AS entries,
              bool_and(e.currency=s.currency AND e.branch_id=s.branch_id AND jl.currency=s.currency) AS currency_ok,
              coalesce(sum(jl.amount_minor) FILTER(WHERE jl.side='debit'),0) AS debits,
              coalesce(sum(jl.amount_minor) FILTER(WHERE jl.side='credit'),0) AS credits,
              coalesce(sum(jl.amount_minor) FILTER(WHERE jl.side='credit' AND jl.account_code='revenue.services_and_products'),0) AS revenue,
              coalesce(sum(jl.amount_minor) FILTER(WHERE jl.side='credit' AND jl.account_code='liability.tips_payable'),0) AS tips,
              coalesce(sum(jl.amount_minor) FILTER(WHERE jl.side='debit' AND jl.account_code=
                CASE p.method WHEN 'cash' THEN 'asset.cash' WHEN 'transfer' THEN 'asset.bank'
                  ELSE 'asset.processor_receivable' END),0) AS asset_debit
            FROM finance.journal_entries e LEFT JOIN finance.journal_lines jl
              ON jl.tenant_id=e.tenant_id AND jl.journal_entry_id=e.id
            WHERE e.tenant_id=s.tenant_id AND e.source_type='sale.paid' AND e.source_id=s.id::text
          ) j ON true
          LEFT JOIN LATERAL (
            SELECT count(*) AS movements,coalesce(sum(cm.amount_minor),0) AS amount,
              bool_and(cm.currency=s.currency AND cm.cash_session_id=s.cash_session_id
                AND cm.movement_type='sale_cash') AS valid
            FROM sales.cash_movements cm WHERE cm.tenant_id=s.tenant_id
              AND cm.reference_type='payment' AND cm.reference_id=p.id::text
          ) m ON true
          ORDER BY s.paid_at,s.id LIMIT 10001
        )
        SELECT b.day::text AS date,b.first_day::text AS "localStart",
          b.last_day::text AS "localEndExclusive",b.start_utc AS "periodStartUtc",
          b.end_utc AS "periodEndUtc",statement_timestamp() AS "asOfUtc",
          (SELECT jsonb_build_object(
            'total',count(*)::int,
            'completed',count(*) FILTER(WHERE status='completed')::int,
            'clientsAttended',count(DISTINCT customer_id) FILTER(WHERE status='completed')::int,
            'completedWithoutClient',count(*) FILTER(WHERE status='completed' AND customer_id IS NULL)::int,
            'statuses',coalesce((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.status)
              FROM (SELECT status,count(*)::int AS count FROM appointments GROUP BY status) z),'[]'::jsonb),
            'daily',coalesce((SELECT jsonb_agg(to_jsonb(z) ORDER BY z.date)
              FROM (SELECT day::text AS date,count(*)::int AS count FROM appointments GROUP BY day) z),'[]'::jsonb)
          ) FROM appointments) AS appointments,
          coalesce((SELECT jsonb_agg(to_jsonb(f)-'id'-'paid_at' ORDER BY f.paid_at,f.id)
            FROM facts f),'[]'::jsonb) AS sales
        FROM bounds b`,
        [actor.tenantId, branch.id, input.date ?? null, input.period, branch.time_zone],
      );
      const row = result.rows[0];
      if (!row) throw new AppError('INTERNAL_ERROR');
      return {
        period: input.period,
        date: row.date,
        localStart: row.localStart,
        localEndExclusive: row.localEndExclusive,
        periodStartUtc: row.periodStartUtc.toISOString(),
        periodEndUtc: row.periodEndUtc.toISOString(),
        asOfUtc: row.asOfUtc.toISOString(),
        timeZone: branch.time_zone,
        status: 'snapshot',
        appointments: row.appointments,
        financial: summarizeMvpReportSales(row.sales),
        reconciled: true,
      };
    },
  );
}
