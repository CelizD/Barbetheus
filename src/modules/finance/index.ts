import type { CurrencyCode } from '@/shared/kernel/money';

export type LedgerEntrySide = 'debit' | 'credit';

export interface JournalLineInput {
  readonly accountCode: string;
  readonly side: LedgerEntrySide;
  readonly amount: number;
  readonly currency: CurrencyCode;
}
