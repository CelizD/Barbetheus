import { AppError } from '@/shared/http/errors';

export type ExpenseCategory = 'rent' | 'supplies' | 'utilities' | 'payroll' | 'marketing' | 'other';

export interface OperatingExpenseItem {
  readonly id: string;
  readonly category: ExpenseCategory;
  readonly description: string;
  readonly amountMinor: number;
}

export interface OperatingPnLSummary {
  readonly grossRevenueMinor: number;
  readonly totalExpensesMinor: number;
  readonly netProfitMinor: number;
  readonly operatingMarginBps: number;
  readonly breakEvenCutsNeeded: number;
  readonly isProfitable: boolean;
}

/**
 * Summarizes operating P&L (Revenue vs. Expenses) and simple break-even cuts
 * using exact integer minor units and basis points (FIN-001, ADR-0004).
 */
export function summarizeOperatingPnL(input: {
  readonly grossRevenueMinor: number;
  readonly expenses: readonly OperatingExpenseItem[];
  readonly averageTicketMinor: number;
}): OperatingPnLSummary {
  if (!Number.isInteger(input.grossRevenueMinor) || input.grossRevenueMinor < 0) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'grossRevenueMinor', issue: 'Must be a non-negative integer.' }],
    });
  }

  let totalExpensesMinor = 0;
  for (const exp of input.expenses) {
    if (!Number.isInteger(exp.amountMinor) || exp.amountMinor < 0) {
      throw new AppError('VALIDATION_ERROR', {
        details: [
          { field: 'amountMinor', issue: 'Expense amount must be a non-negative integer.' },
        ],
      });
    }
    totalExpensesMinor += exp.amountMinor;
  }

  const netProfitMinor = input.grossRevenueMinor - totalExpensesMinor;
  const operatingMarginBps =
    input.grossRevenueMinor > 0
      ? Math.round((netProfitMinor * 10_000) / input.grossRevenueMinor)
      : 0;
  const breakEvenCutsNeeded =
    input.averageTicketMinor > 0 && totalExpensesMinor > 0
      ? Math.ceil(totalExpensesMinor / input.averageTicketMinor)
      : 0;

  return {
    grossRevenueMinor: input.grossRevenueMinor,
    totalExpensesMinor,
    netProfitMinor,
    operatingMarginBps,
    breakEvenCutsNeeded,
    isProfitable: netProfitMinor >= 0,
  };
}
