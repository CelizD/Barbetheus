import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { parseBranchId, type RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import {
  buildSafeCsvExport,
  computeOccupancyBps,
  computeProfitabilitySummary,
  validateReportPeriodAndZone,
  type ProfitabilitySummary,
  type ReportEnvelopeMeta,
} from '../domain/reports';

export const reportQuerySchema = z.object({
  type: z.enum(['sales_and_profitability', 'occupancy']),
  from: z.string().min(10),
  to: z.string().min(10),
  timeZone: z.string().trim().min(2).max(64).default('America/Mexico_City'),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  branchId: z.string().uuid().optional(),
});

export type ReportQueryInput = z.infer<typeof reportQuerySchema>;

export interface SalesAndProfitabilityReport {
  readonly meta: ReportEnvelopeMeta;
  readonly summary: ProfitabilitySummary;
  readonly counts: {
    readonly paidSalesCount: number;
    readonly refundsCount: number;
    readonly commissionCalculationsCount: number;
  };
}

export interface OccupancyReport {
  readonly meta: ReportEnvelopeMeta;
  readonly metrics: {
    readonly totalAppointments: number;
    readonly activeOrCompletedCount: number;
    readonly canceledCount: number;
    readonly noShowCount: number;
    readonly bookedMinutes: number;
    readonly availableMinutes: number;
    readonly occupancyBps: number;
    readonly formattedOccupancyPercent: string;
  };
}

export interface ReportAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

/**
 * Computes Sales & Profitability KPIs directly from the canonical double-entry ledger,
 * POS sales/refunds, and versioned commissions (FR-014, BR-067, BR-068).
 */
export async function getSalesAndProfitabilityReport(
  pool: Pool,
  actor: VerifiedActorContext,
  input: Omit<ReportQueryInput, 'type'>,
  now: Date = new Date(),
): Promise<SalesAndProfitabilityReport> {
  const branchId = input.branchId ? parseBranchId(input.branchId) : undefined;
  assertAuthorized(actor, {
    action: 'report.read',
    tenantId: actor.tenantId,
    ...(branchId ? { branchId } : {}),
  });

  const { startDate, endDate, status } = validateReportPeriodAndZone({
    periodStartUtc: input.from,
    periodEndUtc: input.to,
    timeZone: input.timeZone,
    now,
  });

  const data = await withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(branchId ? { branchId } : {}),
    },
    async (client) => {
      const salesRes = await client.query<{ gross_minor: string; cnt: string }>(
        `SELECT COALESCE(SUM(total_minor), 0)::bigint AS gross_minor,
                COUNT(*)::bigint AS cnt
         FROM sales.sales
         WHERE tenant_id = $1
           AND currency = $2
           AND status IN ('paid', 'partially_refunded', 'refunded')
           AND created_at >= $3 AND created_at < $4
           AND ($5::uuid IS NULL OR branch_id = $5::uuid)`,
        [
          actor.tenantId,
          input.currency,
          startDate.toISOString(),
          endDate.toISOString(),
          branchId ?? null,
        ],
      );

      const refundsRes = await client.query<{ refund_minor: string; cnt: string }>(
        `SELECT COALESCE(SUM(r.amount_minor), 0)::bigint AS refund_minor,
                COUNT(*)::bigint AS cnt
         FROM sales.refunds r
         JOIN sales.sales s ON s.tenant_id = r.tenant_id AND s.id = r.sale_id
         WHERE r.tenant_id = $1
           AND r.currency = $2
           AND r.created_at >= $3 AND r.created_at < $4
           AND ($5::uuid IS NULL OR s.branch_id = $5::uuid)`,
        [
          actor.tenantId,
          input.currency,
          startDate.toISOString(),
          endDate.toISOString(),
          branchId ?? null,
        ],
      );

      const commRes = await client.query<{ comm_minor: string; cnt: string }>(
        `SELECT COALESCE(SUM(commission_minor), 0)::bigint AS comm_minor,
                COUNT(*)::bigint AS cnt
         FROM commission.calculations
         WHERE tenant_id = $1
           AND currency = $2
           AND created_at >= $3 AND created_at < $4`,
        [actor.tenantId, input.currency, startDate.toISOString(), endDate.toISOString()],
      );

      // Canonical double-entry ledger revenue (credits - debits on 4xxx revenue accounts, BR-068)
      const ledgerRes = await client.query<{ net_revenue_minor: string }>(
        `SELECT COALESCE(SUM(
                  CASE WHEN jl.side = 'credit' THEN jl.amount_minor ELSE -jl.amount_minor END
                ), 0)::bigint AS net_revenue_minor
         FROM finance.journal_lines jl
         JOIN finance.journal_entries je
           ON je.tenant_id = jl.tenant_id AND je.id = jl.journal_entry_id
         WHERE jl.tenant_id = $1
           AND jl.currency = $2
           AND jl.account_code LIKE '4%'
           AND je.effective_at >= $3 AND je.effective_at < $4
           AND ($5::uuid IS NULL OR je.branch_id = $5::uuid)`,
        [
          actor.tenantId,
          input.currency,
          startDate.toISOString(),
          endDate.toISOString(),
          branchId ?? null,
        ],
      );

      return {
        grossSalesMinor: Number(salesRes.rows[0]?.gross_minor ?? 0),
        paidSalesCount: Number(salesRes.rows[0]?.cnt ?? 0),
        refundsMinor: Number(refundsRes.rows[0]?.refund_minor ?? 0),
        refundsCount: Number(refundsRes.rows[0]?.cnt ?? 0),
        commissionMinor: Number(commRes.rows[0]?.comm_minor ?? 0),
        commissionCalculationsCount: Number(commRes.rows[0]?.cnt ?? 0),
        netRevenueLedgerMinor: Number(ledgerRes.rows[0]?.net_revenue_minor ?? 0),
      };
    },
  );

  const summary = computeProfitabilitySummary({
    grossSalesMinor: data.grossSalesMinor,
    refundsMinor: data.refundsMinor,
    commissionMinor: data.commissionMinor,
    netRevenueLedgerMinor: data.netRevenueLedgerMinor,
    currency: input.currency as CurrencyCode,
  });

  return {
    meta: {
      reportType: 'sales_and_profitability',
      periodStartUtc: startDate.toISOString(),
      periodEndUtc: endDate.toISOString(),
      timeZone: input.timeZone,
      currency: input.currency as CurrencyCode,
      status,
      asOfUtc: now.toISOString(),
      accountingSource: 'finance.journal_lines + sales.sales + commission.calculations',
    },
    summary,
    counts: {
      paidSalesCount: data.paidSalesCount,
      refundsCount: data.refundsCount,
      commissionCalculationsCount: data.commissionCalculationsCount,
    },
  };
}

/**
 * Computes Occupancy KPIs from booking.appointments and active branch resources (FR-014, BR-067).
 */
export async function getOccupancyReport(
  pool: Pool,
  actor: VerifiedActorContext,
  input: Omit<ReportQueryInput, 'type'>,
  now: Date = new Date(),
): Promise<OccupancyReport> {
  const branchId = input.branchId ? parseBranchId(input.branchId) : undefined;
  assertAuthorized(actor, {
    action: 'report.read',
    tenantId: actor.tenantId,
    ...(branchId ? { branchId } : {}),
  });

  const { startDate, endDate, status } = validateReportPeriodAndZone({
    periodStartUtc: input.from,
    periodEndUtc: input.to,
    timeZone: input.timeZone,
    now,
  });

  const data = await withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(branchId ? { branchId } : {}),
    },
    async (client) => {
      const apptRes = await client.query<{
        total_cnt: string;
        active_cnt: string;
        canceled_cnt: string;
        no_show_cnt: string;
        booked_minutes: string;
      }>(
        `SELECT COUNT(*)::bigint AS total_cnt,
                COUNT(*) FILTER (WHERE status IN ('confirmed', 'checked_in', 'in_service', 'completed'))::bigint AS active_cnt,
                COUNT(*) FILTER (WHERE status = 'cancelled')::bigint AS canceled_cnt,
                COUNT(*) FILTER (WHERE status = 'no_show')::bigint AS no_show_cnt,
                COALESCE(SUM(
                  CASE WHEN status IN ('confirmed', 'checked_in', 'in_service', 'completed')
                       THEN EXTRACT(EPOCH FROM (end_at - start_at))::bigint / 60
                       ELSE 0 END
                ), 0)::bigint AS booked_minutes
         FROM booking.appointments
         WHERE tenant_id = $1
           AND start_at >= $2 AND start_at < $3
           AND ($4::uuid IS NULL OR branch_id = $4::uuid)`,
        [actor.tenantId, startDate.toISOString(), endDate.toISOString(), branchId ?? null],
      );

      const resCount = await client.query<{ cnt: string }>(
        `SELECT COUNT(*)::bigint AS cnt
         FROM core.resources
         WHERE tenant_id = $1
           AND active = true
           AND ($2::uuid IS NULL OR branch_id = $2::uuid)`,
        [actor.tenantId, branchId ?? null],
      );

      const daysInPeriod = Math.max(
        1,
        Math.ceil((endDate.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000)),
      );
      const resourceCount = Math.max(1, Number(resCount.rows[0]?.cnt ?? 0));
      // Baseline 8h (480 min) capacity per active resource per day
      const availableMinutes = resourceCount * daysInPeriod * 480;

      return {
        totalAppointments: Number(apptRes.rows[0]?.total_cnt ?? 0),
        activeOrCompletedCount: Number(apptRes.rows[0]?.active_cnt ?? 0),
        canceledCount: Number(apptRes.rows[0]?.canceled_cnt ?? 0),
        noShowCount: Number(apptRes.rows[0]?.no_show_cnt ?? 0),
        bookedMinutes: Number(apptRes.rows[0]?.booked_minutes ?? 0),
        availableMinutes,
      };
    },
  );

  const { occupancyBps, formattedPercent } = computeOccupancyBps(
    data.bookedMinutes,
    data.availableMinutes,
  );

  return {
    meta: {
      reportType: 'occupancy',
      periodStartUtc: startDate.toISOString(),
      periodEndUtc: endDate.toISOString(),
      timeZone: input.timeZone,
      currency: input.currency as CurrencyCode,
      status,
      asOfUtc: now.toISOString(),
      accountingSource: 'booking.appointments + core.resources',
    },
    metrics: {
      ...data,
      occupancyBps,
      formattedOccupancyPercent: formattedPercent,
    },
  };
}

/**
 * Generates an audited, formula-injection-safe CSV export requiring `report.export` + MFA (SEC-005, SEC-013).
 */
export async function exportReportCsv(
  pool: Pool,
  actor: VerifiedActorContext,
  input: ReportQueryInput,
  meta: ReportAuditMeta,
  now: Date = new Date(),
): Promise<{
  readonly filename: string;
  readonly contentType: 'text/csv; charset=utf-8';
  readonly csv: string;
  readonly meta: ReportEnvelopeMeta;
}> {
  const branchId = input.branchId ? parseBranchId(input.branchId) : undefined;
  // SEC-005: report.export requires MFA!
  assertAuthorized(actor, {
    action: 'report.export',
    tenantId: actor.tenantId,
    ...(branchId ? { branchId } : {}),
  });

  let reportMeta: ReportEnvelopeMeta;
  let csv: string;

  if (input.type === 'sales_and_profitability') {
    const report = await getSalesAndProfitabilityReport(pool, actor, input, now);
    reportMeta = report.meta;
    csv = buildSafeCsvExport(
      ['metric', 'value', 'currency', 'period_start_utc', 'period_end_utc', 'time_zone', 'status'],
      [
        [
          'gross_sales_minor',
          report.summary.grossSalesMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'refunds_minor',
          report.summary.refundsMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'net_sales_minor',
          report.summary.netSalesMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'commission_minor',
          report.summary.commissionMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'estimated_operating_margin_minor',
          report.summary.estimatedOperatingMarginMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'net_revenue_ledger_minor',
          report.summary.netRevenueLedgerMinor,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'ledger_reconciled',
          report.summary.ledgerReconciled,
          report.meta.currency,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
      ],
    );
  } else {
    const report = await getOccupancyReport(pool, actor, input, now);
    reportMeta = report.meta;
    csv = buildSafeCsvExport(
      ['metric', 'value', 'period_start_utc', 'period_end_utc', 'time_zone', 'status'],
      [
        [
          'total_appointments',
          report.metrics.totalAppointments,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'active_or_completed',
          report.metrics.activeOrCompletedCount,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'canceled',
          report.metrics.canceledCount,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'no_show',
          report.metrics.noShowCount,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'booked_minutes',
          report.metrics.bookedMinutes,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
        [
          'occupancy_bps',
          report.metrics.occupancyBps,
          report.meta.periodStartUtc,
          report.meta.periodEndUtc,
          report.meta.timeZone,
          report.meta.status,
        ],
      ],
    );
  }

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId, ...(branchId ? { branchId } : {}) },
    async (client) => {
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        ...(branchId ? { branchId } : {}),
        actorUserId: actor.userId,
        action: 'report.exported',
        targetType: 'report',
        targetId: input.type,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          reportType: input.type,
          periodStartUtc: reportMeta.periodStartUtc,
          periodEndUtc: reportMeta.periodEndUtc,
          timeZone: reportMeta.timeZone,
          currency: reportMeta.currency,
        },
      });
    },
  );

  return {
    filename: `barbetheus-${input.type}-${now.toISOString().slice(0, 10)}.csv`,
    contentType: 'text/csv; charset=utf-8',
    csv,
    meta: reportMeta,
  };
}
