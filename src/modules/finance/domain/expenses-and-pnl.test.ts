import { describe, expect, it } from 'vitest';
import { summarizeOperatingPnL } from './expenses-and-pnl';

describe('Operating Expenses P&L & Break-Even (Wave 2, FIN-001)', () => {
  it('calculates exact integer net profit, operating margin in bps, and break-even cuts', () => {
    const summary = summarizeOperatingPnL({
      grossRevenueMinor: 1_000_000,
      averageTicketMinor: 35_000,
      expenses: [
        { id: 'e1', category: 'rent', description: 'Renta local', amountMinor: 250_000 },
        { id: 'e2', category: 'supplies', description: 'Navajas y cera', amountMinor: 100_000 },
      ],
    });

    expect(summary.totalExpensesMinor).toBe(350_000);
    expect(summary.netProfitMinor).toBe(650_000);
    expect(summary.operatingMarginBps).toBe(6500);
    expect(summary.breakEvenCutsNeeded).toBe(10);
    expect(summary.isProfitable).toBe(true);

    const zeroRev = summarizeOperatingPnL({
      grossRevenueMinor: 0,
      averageTicketMinor: 0,
      expenses: [],
    });
    expect(zeroRev.operatingMarginBps).toBe(0);
    expect(zeroRev.breakEvenCutsNeeded).toBe(0);

    expect(() =>
      summarizeOperatingPnL({ grossRevenueMinor: -1, averageTicketMinor: 35_000, expenses: [] }),
    ).toThrow();
    expect(() =>
      summarizeOperatingPnL({
        grossRevenueMinor: 100,
        averageTicketMinor: 35_000,
        expenses: [{ id: 'bad', category: 'other', description: 'x', amountMinor: -5 }],
      }),
    ).toThrow();
  });
});
