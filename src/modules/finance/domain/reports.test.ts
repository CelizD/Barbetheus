import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import {
  buildSafeCsvExport,
  computeOccupancyBps,
  computeProfitabilitySummary,
  sanitizeCsvCell,
  validateReportPeriodAndZone,
} from './reports';

describe('Phase 12 Reporting Domain (FR-014, BR-067, BR-068, SEC-013)', () => {
  it('validates IANA timezone and computes final vs provisional report status (BR-067)', () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    const finalReport = validateReportPeriodAndZone({
      periodStartUtc: '2026-06-01T00:00:00.000Z',
      periodEndUtc: '2026-06-10T00:00:00.000Z',
      timeZone: 'America/Mexico_City',
      now,
    });
    expect(finalReport.status).toBe('final');

    const provisionalReport = validateReportPeriodAndZone({
      periodStartUtc: '2026-06-01T00:00:00.000Z',
      periodEndUtc: '2026-06-30T00:00:00.000Z',
      timeZone: 'America/Mexico_City',
      now,
    });
    expect(provisionalReport.status).toBe('provisional');

    expect(() =>
      validateReportPeriodAndZone({
        periodStartUtc: '2026-06-01T00:00:00.000Z',
        periodEndUtc: '2026-06-10T00:00:00.000Z',
        timeZone: 'Invalid/Zone',
        now,
      }),
    ).toThrow(AppError);

    expect(() =>
      validateReportPeriodAndZone({
        periodStartUtc: '2026-06-10T00:00:00.000Z',
        periodEndUtc: '2026-06-01T00:00:00.000Z',
        timeZone: 'UTC',
        now,
      }),
    ).toThrow(AppError);
  });

  it('computes exact integer profitability and checks ledger reconciliation (BR-068)', () => {
    const reconciled = computeProfitabilitySummary({
      grossSalesMinor: 100_000,
      refundsMinor: 20_000,
      commissionMinor: 24_000,
      netRevenueLedgerMinor: 80_000,
      currency: 'MXN',
    });
    expect(reconciled.netSalesMinor).toBe(80_000);
    expect(reconciled.estimatedOperatingMarginMinor).toBe(56_000);
    expect(reconciled.marginBps).toBe(7_000);
    expect(reconciled.ledgerReconciled).toBe(true);

    const unreconciled = computeProfitabilitySummary({
      grossSalesMinor: 50_000,
      refundsMinor: 0,
      commissionMinor: 10_000,
      netRevenueLedgerMinor: 49_000,
      currency: 'USD',
    });
    expect(unreconciled.ledgerReconciled).toBe(false);
  });

  it('computes occupancy in integer basis points and formatted percentage', () => {
    expect(computeOccupancyBps(360, 480)).toEqual({
      occupancyBps: 7_500,
      formattedPercent: '75.00%',
    });
    expect(computeOccupancyBps(0, 0)).toEqual({
      occupancyBps: 0,
      formattedPercent: '0.00%',
    });
    expect(() => computeOccupancyBps(-1, 100)).toThrow(AppError);
  });

  it('prevents CSV formula injection and escapes quotes cleanly (SEC-013)', () => {
    expect(sanitizeCsvCell('=CMD|"/C calc"!A0')).toBe('"\'=CMD|""/C calc""!A0"');
    expect(sanitizeCsvCell('+1+2')).toBe("'+1+2");
    expect(sanitizeCsvCell('@SUM(A1:A2)')).toBe("'@SUM(A1:A2)");
    expect(sanitizeCsvCell(null)).toBe('');

    const csv = buildSafeCsvExport(
      ['metric', 'value'],
      [
        ['net_sales_minor', 80_000],
        ['note', '=HYPERLINK("https://evil.example")'],
      ],
    );
    expect(csv).toContain("'=HYPERLINK(");
    expect(csv.endsWith('\r\n')).toBe(true);
  });
});
