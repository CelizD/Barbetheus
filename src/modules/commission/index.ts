/**
 * Canonical commission states (MASTER_SPECIFICATION.md §6).
 */
export const COMMISSION_STATUSES = ['pending', 'approved', 'payable', 'paid', 'reversed'] as const;

export type CommissionStatus = (typeof COMMISSION_STATUSES)[number];
