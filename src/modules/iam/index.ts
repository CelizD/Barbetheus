export {
  API_KEY_SCOPES,
  assertInteractiveSession,
  assertStepUp,
  type ApiKeyScope,
  DEFAULT_REAUTH_WINDOW_MS,
  ROLE_PERMISSION_TEMPLATES,
  SYSTEM_ROLES,
  assertAuthorized,
  evaluateAuthorization,
  requiresMfa,
  requiresRecentReauth,
  type AuthorizationDecision,
  type AuthorizationRequest,
  type SystemRole,
  type VerifiedActorContext,
} from './domain/rbac';

export {
  SESSION_COOKIE_NAME,
  buildSessionCookieHeader,
  extractSessionToken,
  generateOpaqueSessionToken,
  hashSessionToken,
  isValidCsrfOrigin,
} from './domain/session';

export { resolveRequestActor } from './application/auth-context';

export {
  assignMembership,
  assignMembershipSchema,
  listMemberships,
  revokeMembership,
  type AssignMembershipInput,
  type MembershipView,
  type MutationAuditMeta,
} from './application/membership-service';

export {
  issueSupportGrant,
  issueSupportGrantSchema,
  revokeSupportGrant,
  type IssueSupportGrantInput,
} from './application/support-grant-service';

export {
  onboardingSchema,
  provisionTenantOnboarding,
  privateTenantSchema,
  provisionPrivateTenant,
  type OnboardingInput,
  type OnboardingResult,
  type PrivateTenantInput,
  type PrivateTenantResult,
} from './application/onboarding-service';

export {
  listPlatformSupportGrants,
  listPlatformTenants,
  listPlatformTenantAudit,
  type PlatformSupportGrantSummary,
  type PlatformTenantSummary,
} from './application/superadmin-service';

export { isPrivateOrReservedHost } from './domain/security-tokens';
export {
  decryptTotpSecret as decryptSecretAtRest,
  encryptTotpSecret as encryptSecretAtRest,
} from './domain/totp';
export { getMfaEncryptionKey as getSecretsEncryptionKey } from './application/auth-security-service';

export { assertPlatformOperator } from './domain/platform-operator';
export {
  managePlatformTenant,
  platformTenantActionSchema,
} from './application/platform-tenant-service';
export type { OwnerInvitation } from './application/private-invitation';
export { hashStaffPassword, verifyStaffPassword, newPasswordSchema } from './domain/password';
