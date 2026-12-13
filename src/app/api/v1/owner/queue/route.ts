import { getAppPostgresPool } from '@/adapters/postgres/client';
import { readLiveQueue } from '@/modules/booking/application/live-queue';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const q = new URL(request.url).searchParams;
    const slug = q.get('slug');
    const branchId = q.get('branchId');
    if (
      !slug ||
      !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug) ||
      !branchId ||
      !uuidSchema.safeParse(branchId).success
    )
      throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await readLiveQueue(pool, actor, slug, branchId), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
