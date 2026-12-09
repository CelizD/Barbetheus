import type { BranchId, TenantId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';

export interface BranchSummary {
  readonly id: BranchId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
}
