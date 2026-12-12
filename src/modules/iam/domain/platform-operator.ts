import { AppError } from '@/shared/http/errors';
import type { VerifiedActorContext } from './rbac';
import { assertInteractiveSession, assertStepUp } from './rbac';

/** Platform identity is provisioned out of band; tenant role assignment cannot grant this authority. */
export function assertPlatformOperator(
  actor: VerifiedActorContext,
  allowedUserIds: string | undefined,
  mutating: boolean,
): void {
  const allowed = new Set((allowedUserIds ?? '').split(',').map((id) => id.trim().toLowerCase()));
  assertInteractiveSession(actor);
  if (
    actor.role !== 'volantius_support' ||
    actor.customRoleCode ||
    !allowed.has(actor.userId.toLowerCase())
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
