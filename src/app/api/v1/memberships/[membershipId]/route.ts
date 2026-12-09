import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor, revokeMembership } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function DELETE(
  request: Request,
  context: { readonly params: Promise<{ readonly membershipId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);

  try {
    const { membershipId } = await context.params;
    if (!uuidSchema.safeParse(membershipId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'membershipId', issue: 'membershipId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const result = await revokeMembership(pool, actor, membershipId, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
