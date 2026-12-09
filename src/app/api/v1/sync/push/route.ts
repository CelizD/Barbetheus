import { getAppPostgresPool } from '@/adapters/postgres/client';
import { pushSyncBatch, syncPushBatchSchema } from '@/modules/audit';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = syncPushBatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const result = await pushSyncBatch(pool, actor, parsed.data.commands, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, { requestId, status: 200 });
  } catch (error) {
    const response = jsonError(error, { requestId, locale });
    if (
      error instanceof AppError &&
      (error.code === 'UNAUTHORIZED' || error.code === 'FORBIDDEN')
    ) {
      response.headers.set('X-Sync-Purge-Required', 'true');
    }
    return response;
  }
}
