import { AppError } from '@/shared/http/errors';
import type { VerifiedActorContext } from './rbac';
import { assertInteractiveSession, assertStepUp } from './rbac';

export function isAllowedPlatformUser(userId: string, allowedUserIds: string | undefined): boolean {
  return (allowedUserIds ?? '')
    .split(',')
    .some((id) => id.trim().toLowerCase() === userId.toLowerCase());
}

/** Platform identity is provisioned out of band; tenant role assignment cannot grant this authority. */
export function assertPlatformOperator(
  actor: VerifiedActorContext,
  allowedUserIds: string | undefined,
  mutating: boolean,
): void {
  assertInteractiveSession(actor);
  if (
    actor.role !== 'volantius_support' ||
    actor.customRoleCode ||
    !isAllowedPlatformUser(actor.userId, allowedUserIds)
  ) {
    throw new AppError('FORBIDDEN');
  }
  if (!actor.mfaVerifiedAt) throw new AppError('MFA_REQUIRED');
  if (mutating) {
    assertStepUp(actor);
    if (actor.reauthenticatedAt && actor.reauthenticatedAt.getTime() > Date.now()) {
      throw new AppError('REAUTH_REQUIRED');
    }
  }
}
