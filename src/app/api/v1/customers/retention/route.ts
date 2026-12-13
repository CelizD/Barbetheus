import { getAppPostgresPool } from '@/adapters/postgres/client';
import { getRetentionDashboard, retentionQuerySchema } from '@/modules/crm';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = retentionQuerySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await getRetentionDashboard(pool, actor, parsed.data), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
