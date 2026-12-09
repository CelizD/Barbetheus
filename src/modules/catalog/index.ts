import type { Money } from '@/shared/kernel/money';

export type CatalogItemType = 'service' | 'product';

export interface VersionedPriceSnapshot {
  readonly priceVersionId: string;
  readonly unitPrice: Money;
  readonly validFromUtc: string;
}
