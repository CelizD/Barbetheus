/**
 * Canonical sale and cash session states (MASTER_SPECIFICATION.md §6).
 */
export const SALE_STATUSES = [
  'draft',
  'open',
  'paid',
  'partially_refunded',
  'refunded',
  'voided',
] as const;

export type SaleStatus = (typeof SALE_STATUSES)[number];

export const CASH_SESSION_STATUSES = ['open', 'closing', 'closed', 'reconciled'] as const;

export type CashSessionStatus = (typeof CASH_SESSION_STATUSES)[number];
