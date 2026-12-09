import type { BranchId, TenantId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';

export interface BranchSummary {
  readonly id: BranchId;
  readonly tenantId: TenantId;
  readonly name: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
}

export {
  createBranch,
  createBranchSchema,
  createBusinessHour,
  createBusinessHourSchema,
  createClosure,
  createClosureSchema,
  createResource,
  createResourceSchema,
  deactivateResource,
  listBranches,
  listBusinessHours,
  listClosures,
  listResources,
  type BranchRecord,
  type BusinessHourRecord,
  type ClosureRecord,
  type CoreAuditMeta,
  type CreateBranchInput,
  type CreateBusinessHourInput,
  type CreateClosureInput,
  type CreateResourceInput,
  type ResourceRecord,
} from './application/branch-service';

export {
  contrastRatio,
  relativeLuminance,
  safeBrandingSchema,
  validateSafeBranding,
  type SafeBrandingInput,
} from './domain/branding';

export {
  getPublicPortalCatalog,
  upsertPortalBranding,
  type PublicPortalCatalog,
} from './application/public-portal-service';
