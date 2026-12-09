import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';
import { isValidIanaTimeZone } from '@/shared/kernel/time';

export type ReportType = 'sales_and_profitability' | 'occupancy';
export type ReportStatus = 'final' | 'provisional';

/**
 * Mandatory metadata envelope on every report (BR-067).
 */
export interface ReportEnvelopeMeta {
  readonly reportType: ReportType;
  readonly periodStartUtc: string;
  readonly periodEndUtc: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
  readonly status: ReportStatus;
  readonly asOfUtc: string;
  readonly accountingSource: string;
}

export interface ProfitabilityInput {
  readonly grossSalesMinor: number;
  readonly refundsMinor: number;
  readonly commissionMinor: number;
  readonly netRevenueLedgerMinor: number;
  readonly currency: CurrencyCode;
}

export interface ProfitabilitySummary {
  readonly currency: CurrencyCode;
  readonly grossSalesMinor: number;
  readonly refundsMinor: number;
  readonly netSalesMinor: number;
  readonly commissionMinor: number;
  readonly estimatedOperatingMarginMinor: number;
  readonly marginBps: number;
  readonly netRevenueLedgerMinor: number;
  readonly ledgerReconciled: boolean;
}

/**
 * Validates report period and explicit IANA timezone (FR-014, BR-067).
 */
export function validateReportPeriodAndZone(params: {
  readonly periodStartUtc: string;
  readonly periodEndUtc: string;
  readonly timeZone: string;
  readonly now?: Date;
}): {
  readonly startDate: Date;
  readonly endDate: Date;
  readonly status: ReportStatus;
} {
  if (!isValidIanaTimeZone(params.timeZone)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'timeZone', issue: `Invalid IANA time zone: ${params.timeZone}` }],
    });
  }

  const startDate = new Date(params.periodStartUtc);
  const endDate = new Date(params.periodEndUtc);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'period', issue: 'Invalid ISO-8601 UTC period timestamps.' }],
    });
  }
  if (endDate.getTime() <= startDate.getTime()) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'to', issue: 'periodEndUtc must be strictly after periodStartUtc.' }],
    });
  }

  const nowMs = (params.now ?? new Date()).getTime();
  const status: ReportStatus = endDate.getTime() <= nowMs ? 'final' : 'provisional';
  return { startDate, endDate, status };
}

/**
 * Computes exact integer-only profitability KPIs and verifies reconciliation against
 * the double-entry ledger (FR-014, BR-068). Zero floating-point money calculations.
 */
export function computeProfitabilitySummary(input: ProfitabilityInput): ProfitabilitySummary {
  for (const [field, val] of Object.entries({
    grossSalesMinor: input.grossSalesMinor,
    refundsMinor: input.refundsMinor,
    commissionMinor: input.commissionMinor,
    netRevenueLedgerMinor: input.netRevenueLedgerMinor,
  })) {
    if (!Number.isSafeInteger(val)) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field, issue: `${field} must be a safe integer in minor units.` }],
      });
    }
  }

  const netSalesMinor = input.grossSalesMinor - input.refundsMinor;
  const estimatedOperatingMarginMinor = netSalesMinor - input.commissionMinor;
  const marginBps =
    netSalesMinor > 0 ? Math.round((estimatedOperatingMarginMinor * 10_000) / netSalesMinor) : 0;

  return {
    currency: input.currency,
    grossSalesMinor: input.grossSalesMinor,
    refundsMinor: input.refundsMinor,
    netSalesMinor,
    commissionMinor: input.commissionMinor,
    estimatedOperatingMarginMinor,
    marginBps,
    netRevenueLedgerMinor: input.netRevenueLedgerMinor,
    ledgerReconciled: netSalesMinor === input.netRevenueLedgerMinor,
  };
}

/**
 * Computes integer basis-points occupancy (0..10000) without floating-point drift.
 */
export function computeOccupancyBps(
  bookedMinutes: number,
  availableMinutes: number,
): { readonly occupancyBps: number; readonly formattedPercent: string } {
  if (!Number.isSafeInteger(bookedMinutes) || bookedMinutes < 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'bookedMinutes', issue: 'bookedMinutes must be a non-negative integer.' }],
    });
  }
  if (!Number.isSafeInteger(availableMinutes) || availableMinutes < 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'availableMinutes', issue: 'availableMinutes must be a non-negative integer.' },
      ],
    });
  }

  const bps =
    availableMinutes > 0
      ? Math.min(10_000, Math.round((bookedMinutes * 10_000) / availableMinutes))
      : 0;
  const whole = Math.floor(bps / 100);
  const frac = String(bps % 100).padStart(2, '0');
  return {
    occupancyBps: bps,
    formattedPercent: `${whole}.${frac}%`,
  };
}

const FORMULA_INJECTION_PREFIX = /^[=+\-@\t\r]/;

/**
 * Neutralizes spreadsheet formula injection (SEC-013) and applies RFC-4180 CSV quoting.
 */
export function sanitizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) {
    return '';
  }
  let text = String(value);
  if (FORMULA_INJECTION_PREFIX.test(text)) {
    text = `'${text}`;
  }
  if (/[",\n\r]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

/**
 * Builds a formula-injection-safe CSV document with UTF-8 headers and rows.
 */
export function buildSafeCsvExport(
  headers: readonly string[],
  rows: readonly (readonly (string | number | boolean | null | undefined)[])[],
): string {
  const lines = [
    headers.map((h) => sanitizeCsvCell(h)).join(','),
    ...rows.map((row) => row.map((cell) => sanitizeCsvCell(cell)).join(',')),
  ];
  return `${lines.join('\r\n')}\r\n`;
}
