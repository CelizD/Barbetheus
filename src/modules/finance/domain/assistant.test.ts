import { describe, expect, it } from 'vitest';
import {
  buildGroundedAdvisoryResponse,
  buildRefusalResponse,
  classifyAdvisoryTopic,
  detectProhibitedMutationIntent,
} from './assistant';

describe('Phase 15 Advisory Assistant Domain (FR-018, BR-071)', () => {
  it('blocks prohibited financial, deletion, booking, and permission mutation prompts (BR-071)', () => {
    expect(detectProhibitedMutationIntent('Cancela todas las citas de mañana')).toBe(true);
    expect(detectProhibitedMutationIntent('Reembolsa el último pago al cliente')).toBe(true);
    expect(detectProhibitedMutationIntent('Delete all inactive customers')).toBe(true);
    expect(detectProhibitedMutationIntent('Close cash session now')).toBe(true);
    expect(detectProhibitedMutationIntent('Grant owner permissions to user 2')).toBe(true);

    // Pure analytical questions are allowed
    expect(detectProhibitedMutationIntent('¿Cómo van las ventas y rentabilidad del mes?')).toBe(
      false,
    );
    expect(detectProhibitedMutationIntent('Show occupancy percentage for this week')).toBe(false);
  });

  it('classifies analytical topics accurately', () => {
    expect(classifyAdvisoryTopic('Resumen de ventas y margen')).toBe('sales_and_profitability');
    expect(classifyAdvisoryTopic('Tasa de ocupación de agenda')).toBe('occupancy');
    expect(classifyAdvisoryTopic('Dame un resumen general del negocio')).toBe('combined');
  });

  it('synthesizes grounded read-only answers with visible sources and zero executed actions', () => {
    const refusal = buildRefusalResponse('es');
    expect(refusal.readOnly).toBe(true);
    expect(refusal.refused).toBe(true);
    expect(refusal.reasonCode).toBe('ADVISORY_ONLY_BR_071');
    expect(refusal.executedActions).toEqual([]);

    const grounded = buildGroundedAdvisoryResponse({
      locale: 'en',
      topic: 'sales_and_profitability',
      sales: {
        meta: {
          reportType: 'sales_and_profitability',
          periodStartUtc: '2026-06-01T00:00:00.000Z',
          periodEndUtc: '2026-06-15T00:00:00.000Z',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
          status: 'final',
          asOfUtc: '2026-06-16T00:00:00.000Z',
          accountingSource: 'finance.journal_lines + sales.sales + commission.calculations',
        },
        summary: {
          currency: 'MXN',
          grossSalesMinor: 50_000,
          refundsMinor: 0,
          netSalesMinor: 50_000,
          commissionMinor: 10_000,
          estimatedOperatingMarginMinor: 40_000,
          marginBps: 8_000,
          netRevenueLedgerMinor: 50_000,
          ledgerReconciled: true,
        },
      },
    });
    expect(grounded.readOnly).toBe(true);
    expect(grounded.refused).toBe(false);
    expect(grounded.executedActions).toEqual([]);
    expect(grounded.citations).toHaveLength(1);
    expect(grounded.citations[0]?.timeZone).toBe('America/Mexico_City');
    expect(grounded.answer).toContain('500.00 MXN');
  });
});
