import { getAppPostgresPool } from '@/adapters/postgres/client';
import { performRetentionAction, retentionActionSchema } from '@/modules/crm';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = retentionActionSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    return jsonSuccess(await performRetentionAction(pool, actor, parsed.data, requestId, locale), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
