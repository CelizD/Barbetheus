import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);

  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    return jsonSuccess(
      {
        sessionId: actor.sessionId,
        userId: actor.userId,
        tenantId: actor.tenantId,
        branchId: actor.branchId ?? null,
        role: actor.role,
        permissions: [...actor.permissions].sort(),
        mfaVerified: Boolean(actor.mfaVerifiedAt),
        reauthenticatedAt: actor.reauthenticatedAt ? actor.reauthenticatedAt.toISOString() : null,
      },
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
