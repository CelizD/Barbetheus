import type { Money } from '@/shared/kernel/money';

export type CatalogItemType = 'service' | 'product';

export interface VersionedPriceSnapshot {
  readonly priceVersionId: string;
  readonly unitPrice: Money;
  readonly validFromUtc: string;
}

export {
  assignResourceSkill,
  createService,
  createServiceSchema,
  createServiceVersion,
  createServiceVersionSchema,
  listServices,
  type CatalogAuditMeta,
  type CreateServiceInput,
  type CreateServiceVersionInput,
  type ServiceVersionView,
  type ServiceView,
} from './application/service-catalog-service';
