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
  getOwnerPortalSettings,
  type OwnerPortalSettings,
  upsertPortalBranding,
  type PublicPortalCatalog,
} from './application/public-portal-service';

export {
  SAAS_PLAN_CATALOG,
  SUSPENSION_PRESERVED_ACTIONS,
  assertSubscriptionAllows,
  classifySubscriptionTransition,
  evaluateSubscriptionGate,
  type SaasPlanCode,
  type SaasPlanDefinition,
  type SaasSubscriptionStatus,
  type SubscriptionGateResult,
  type SubscriptionSnapshot,
  type TenantUsageSnapshot,
} from './domain/subscription';

export {
  assertPlanAllowsOperation,
  checkSubscriptionOperation,
  checkSubscriptionOperationSchema,
  getTenantSubscription,
  upsertSubscriptionSchema,
  upsertTenantSubscription,
  type SubscriptionAuditMeta,
  type SubscriptionView,
  type UpsertSubscriptionInput,
} from './application/subscription-service';

export {
  calculateLeaveDays,
  calculateWorkedMinutes,
  type WorkedDurationInput,
  type WorkedDurationResult,
} from './domain/attendance-and-leave';

export {
  checkoutSchema,
  createCheckoutSession,
  createPortalSession,
  dispatchBillingNotifications,
  enqueueBillingReminders,
  purgeExpiredTenants,
  type TenantPurgeSummary,
  type BillingDispatchSummary,
  type BillingEmailSender,
  ingestStripeWebhook,
  priceToPlanFrom,
  runBillingLifecycle,
  reconcileStripeSubscriptions,
  type StripeConfig,
} from './application/billing-service';
export { TRIAL_DAYS } from './application/subscription-service';

export { renderBillingEmail, type BillingNotificationKind } from './domain/billing-email';

export { mvpSettingsSchema, weeklyHoursSchema } from './domain/mvp-settings';
export { readMvpSettings, writeMvpSettings } from './application/mvp-settings-service';
