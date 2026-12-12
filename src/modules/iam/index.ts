export {
  DEFAULT_REAUTH_WINDOW_MS,
  ROLE_PERMISSION_TEMPLATES,
  SYSTEM_ROLES,
  assertAuthorized,
  assertBranchAccess,
  isBranchScopedRole,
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
  buildClearedSessionCookieHeader,
  buildSessionCookieHeader,
  extractSessionToken,
  generateOpaqueSessionToken,
  hashSessionToken,
  isValidCsrfOrigin,
} from './domain/session';

export { resolveRequestActor } from './application/auth-context';

export {
  PASSWORD_RESET_TTL_MINUTES,
  confirmPasswordReset,
  passwordResetConfirmSchema,
  passwordResetRequestSchema,
  requestPasswordReset,
  type PasswordResetMailer,
} from './application/password-reset-service';

export { SESSION_TTL_SECONDS, deliverSession } from './application/session-delivery';

export {
  logoutSchema,
  revokeSessionByToken,
  type LogoutInput,
} from './application/session-service';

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
  type OnboardingInput,
  type OnboardingResult,
} from './application/onboarding-service';

export {
  listPlatformSupportGrants,
  listPlatformTenants,
  type PlatformSupportGrantSummary,
  type PlatformTenantSummary,
} from './application/superadmin-service';

export {
  MFA_LOCK_MINUTES,
  MFA_MAX_FAILED_ATTEMPTS,
  beginTotpEnrollment,
  confirmTotpEnrollment,
  describeMfaState,
  getMfaStatus,
  reauthSchema,
  reauthenticateWithPassword,
  recoveryCodeSchema,
  regenerateRecoveryCodes,
  totpCodeSchema,
  verifyMfaChallenge,
  verifyRecoveryCode,
  type MfaCommandMeta,
  type MfaLoginState,
  type MfaStatusView,
} from './application/mfa-service';

export {
  clientIpFromHeaders,
  enforceRateLimit,
  type RateLimitRule,
} from './application/rate-limit';
