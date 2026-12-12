import { getAppPostgresPool } from '@/adapters/postgres/client';
import { mvpReportQuerySchema, readMvpReport } from '@/modules/finance';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const params = new URL(request.url).searchParams;
    if (new Set(params.keys()).size !== params.size) throw new AppError('VALIDATION_ERROR');
    const parsed = mvpReportQuerySchema.safeParse(Object.fromEntries(params));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await readMvpReport(pool, actor, parsed.data), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
