import { AppError } from '@/shared/http/errors';
import type { CurrencyCode } from '@/shared/kernel/money';

export type LedgerEntrySide = 'debit' | 'credit';

export interface JournalLineInput {
  readonly accountCode: string;
  readonly side: LedgerEntrySide;
  readonly amountMinor: number;
  readonly currency: CurrencyCode;
}

/**
 * Validates double-entry balance and single-currency invariants (DB-004, DB-005, FIN-003).
 */
export function assertBalancedJournalLines(
  currency: CurrencyCode,
  lines: readonly JournalLineInput[],
): { readonly totalDebitsMinor: number; readonly totalCreditsMinor: number } {
  if (lines.length < 2) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        { field: 'lines', issue: 'A journal entry requires at least two lines (FIN-003).' },
      ],
    });
  }

  let totalDebitsMinor = 0;
  let totalCreditsMinor = 0;

  for (const line of lines) {
    if (line.currency !== currency) {
      throw new AppError('RULE_VIOLATION', {
        details: [
          { field: 'currency', issue: 'All journal lines must match entry currency (DB-004).' },
        ],
      });
    }
    if (!Number.isSafeInteger(line.amountMinor) || line.amountMinor <= 0) {
      throw new AppError('RULE_VIOLATION', {
        details: [
          { field: 'amountMinor', issue: 'Journal line amountMinor must be a positive integer.' },
        ],
      });
    }
    if (line.side === 'debit') {
      totalDebitsMinor += line.amountMinor;
    } else {
      totalCreditsMinor += line.amountMinor;
    }
  }

  if (totalDebitsMinor !== totalCreditsMinor) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'lines',
          issue: `Unbalanced journal entry: debits (${totalDebitsMinor}) !== credits (${totalCreditsMinor}) (FIN-003).`,
        },
      ],
    });
  }

  return { totalDebitsMinor, totalCreditsMinor };
}

/**
 * Builds canonical balanced lines for a paid sale (FINANCIAL_ENGINE.md §4).
 */
export function buildSalePaidJournalLines(input: {
  readonly currency: CurrencyCode;
  readonly paymentMethod: 'cash' | 'card_tokenized' | 'transfer' | 'gift_card' | 'credit';
  readonly netRevenueMinor: number;
  readonly taxMinor: number;
  readonly tipMinor?: number;
}): readonly JournalLineInput[] {
  const tipMinor = input.tipMinor ?? 0;
  const totalCashOrReceivable = input.netRevenueMinor + input.taxMinor + tipMinor;
  const debitAccount =
    input.paymentMethod === 'cash'
      ? 'asset.cash'
      : input.paymentMethod === 'gift_card'
        ? 'liability.gift_card'
        : 'asset.processor_receivable';

  const lines: JournalLineInput[] = [
    {
      accountCode: debitAccount,
      side: 'debit',
      amountMinor: totalCashOrReceivable,
      currency: input.currency,
    },
  ];

  if (input.netRevenueMinor > 0) {
    lines.push({
      accountCode: 'revenue.services_and_products',
      side: 'credit',
      amountMinor: input.netRevenueMinor,
      currency: input.currency,
    });
  }
  if (input.taxMinor > 0) {
    lines.push({
      accountCode: 'liability.tax_payable',
      side: 'credit',
      amountMinor: input.taxMinor,
      currency: input.currency,
    });
  }
  if (tipMinor > 0) {
    lines.push({
      accountCode: 'liability.tips_payable',
      side: 'credit',
      amountMinor: tipMinor,
      currency: input.currency,
    });
  }

  assertBalancedJournalLines(input.currency, lines);
  return lines;
}
