import { getAppPostgresPool } from '@/adapters/postgres/client';
import { mvpServiceSchema, listMvpCatalog, saveMvpService } from '@/modules/catalog';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    return jsonSuccess(await listMvpCatalog(pool, actor), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
export async function PUT(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = mvpServiceSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    return jsonSuccess(await saveMvpService(pool, actor, parsed.data, requestId), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
