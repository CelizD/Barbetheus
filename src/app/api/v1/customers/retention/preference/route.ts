import { getAppPostgresPool } from '@/adapters/postgres/client';
import { setRetentionPreference, retentionPreferenceSchema } from '@/modules/crm';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function PUT(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = retentionPreferenceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    return jsonSuccess(await setRetentionPreference(pool, actor, parsed.data, requestId), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
