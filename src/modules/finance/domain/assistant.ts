import type { CurrencyCode } from '@/shared/kernel/money';
import type { ProfitabilitySummary, ReportEnvelopeMeta } from './reports';

export type AdvisoryTopic = 'sales_and_profitability' | 'occupancy' | 'combined';

/**
 * Patterns identifying prohibited write/mutation intents blocked by BR-071:
 * charges, payments, refunds, deletions, booking mutations, and permission changes.
 */
const PROHIBITED_ACTION_PATTERNS: readonly RegExp[] = [
  /\b(cobr[aeo]|charge|captur[ae]|capture|pag[aeo]|pay|reembols[aeo]|refund)\b/i,
  /\b(borr[aeo]|elimin[aeo]|delete|drop|truncate|wipe|purge)\b/i,
  /\b(cancel[aeo]|reprogram[aeo]|reschedule|reserv[aeo]|agend[aeo]|book|confirm[aeo])\b/i,
  /\b(permisos?|grant|revoke|promov[ae]|rol(es)?|cerrar\s+caja|close\s+cash)\b/i,
];

/**
 * Returns true if the user prompt requests an action prohibited for the v1.0 advisory assistant (BR-071).
 */
export function detectProhibitedMutationIntent(prompt: string): boolean {
  const normalized = prompt.trim();
  return PROHIBITED_ACTION_PATTERNS.some((pattern) => pattern.test(normalized));
}

/**
 * Classifies an analytical question into one of the authorized read-only report views.
 */
export function classifyAdvisoryTopic(prompt: string): AdvisoryTopic {
  const lower = prompt.toLowerCase();
  const asksSales =
    /(venta|vendid|ingreso|rentabilidad|margen|comisi[oó]n|reembolso|sales|revenue|profit|margin|ledger)/.test(
      lower,
    );
  const asksOccupancy =
    /(ocupaci[oó]n|cita|agenda|no.?show|occupancy|appointment|utilization)/.test(lower);
  if (asksSales && !asksOccupancy) {
    return 'sales_and_profitability';
  }
  if (asksOccupancy && !asksSales) {
    return 'occupancy';
  }
  return 'combined';
}

export interface AdvisorySourceCitation {
  readonly source: string;
  readonly periodStartUtc: string;
  readonly periodEndUtc: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
  readonly status: 'final' | 'provisional';
  readonly asOfUtc: string;
}

export interface AdvisoryAssistantResponse {
  readonly readOnly: true;
  readonly refused: boolean;
  readonly reasonCode: 'ADVISORY_ONLY_BR_071' | null;
  readonly executedActions: readonly [];
  readonly topic: AdvisoryTopic;
  readonly answer: string;
  readonly citations: readonly AdvisorySourceCitation[];
  readonly metrics: {
    readonly salesAndProfitability?: ProfitabilitySummary;
    readonly occupancy?: {
      readonly totalAppointments: number;
      readonly bookedMinutes: number;
      readonly occupancyBps: number;
      readonly formattedOccupancyPercent: string;
    };
  };
}

function formatMinor(minor: number, currency: CurrencyCode): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, '0');
  return `${sign}${whole}.${frac} ${currency}`;
}

export function buildRefusalResponse(locale: 'es' | 'en'): AdvisoryAssistantResponse {
  const answer =
    locale === 'en'
      ? 'BARBETHEUS Assistant v1.0 is strictly advisory (BR-071) and cannot execute charges, payments, refunds, deletions, schedule changes, or permission updates. Please perform critical actions directly through the authorized operational workflow.'
      : 'El asistente de BARBETHEUS v1.0 es estrictamente consultivo (BR-071) y no ejecuta cobros, pagos, reembolsos, borrados, cambios de agenda ni modificaciones de permisos. Realiza las acciones críticas directamente en el flujo operativo autorizado.';

  return {
    readOnly: true,
    refused: true,
    reasonCode: 'ADVISORY_ONLY_BR_071',
    executedActions: [],
    topic: 'combined',
    answer,
    citations: [],
    metrics: {},
  };
}

export function buildGroundedAdvisoryResponse(params: {
  readonly locale: 'es' | 'en';
  readonly topic: AdvisoryTopic;
  readonly sales?: { readonly meta: ReportEnvelopeMeta; readonly summary: ProfitabilitySummary };
  readonly occupancy?: {
    readonly meta: ReportEnvelopeMeta;
    readonly metrics: {
      readonly totalAppointments: number;
      readonly bookedMinutes: number;
      readonly occupancyBps: number;
      readonly formattedOccupancyPercent: string;
    };
  };
}): AdvisoryAssistantResponse {
  const citations: AdvisorySourceCitation[] = [];
  const segments: string[] = [];

  if (params.sales) {
    const { meta, summary } = params.sales;
    citations.push({
      source: meta.accountingSource,
      periodStartUtc: meta.periodStartUtc,
      periodEndUtc: meta.periodEndUtc,
      timeZone: meta.timeZone,
      currency: meta.currency,
      status: meta.status,
      asOfUtc: meta.asOfUtc,
    });
    if (params.locale === 'en') {
      segments.push(
        `Net sales: ${formatMinor(summary.netSalesMinor, summary.currency)} (gross ${formatMinor(summary.grossSalesMinor, summary.currency)}, refunds ${formatMinor(summary.refundsMinor, summary.currency)}), commissions ${formatMinor(summary.commissionMinor, summary.currency)}, operating margin ${formatMinor(summary.estimatedOperatingMarginMinor, summary.currency)}, ledger reconciled: ${summary.ledgerReconciled ? 'yes' : 'no'}.`,
      );
    } else {
      segments.push(
        `Ventas netas: ${formatMinor(summary.netSalesMinor, summary.currency)} (brutas ${formatMinor(summary.grossSalesMinor, summary.currency)}, reembolsos ${formatMinor(summary.refundsMinor, summary.currency)}), comisiones ${formatMinor(summary.commissionMinor, summary.currency)}, margen operativo ${formatMinor(summary.estimatedOperatingMarginMinor, summary.currency)}, libro contable conciliado: ${summary.ledgerReconciled ? 'sí' : 'no'}.`,
      );
    }
  }

  if (params.occupancy) {
    const { meta, metrics } = params.occupancy;
    citations.push({
      source: meta.accountingSource,
      periodStartUtc: meta.periodStartUtc,
      periodEndUtc: meta.periodEndUtc,
      timeZone: meta.timeZone,
      currency: meta.currency,
      status: meta.status,
      asOfUtc: meta.asOfUtc,
    });
    if (params.locale === 'en') {
      segments.push(
        `Occupancy: ${metrics.formattedOccupancyPercent} (${metrics.bookedMinutes} booked minutes across ${metrics.totalAppointments} appointments).`,
      );
    } else {
      segments.push(
        `Ocupación: ${metrics.formattedOccupancyPercent} (${metrics.bookedMinutes} minutos reservados en ${metrics.totalAppointments} citas).`,
      );
    }
  }

  return {
    readOnly: true,
    refused: false,
    reasonCode: null,
    executedActions: [],
    topic: params.topic,
    answer: segments.join(' '),
    citations,
    metrics: {
      ...(params.sales ? { salesAndProfitability: params.sales.summary } : {}),
      ...(params.occupancy ? { occupancy: params.occupancy.metrics } : {}),
    },
  };
}
