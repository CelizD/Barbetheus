import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { z } from 'zod';
import { readMvpCash } from '@/modules/sales';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const id = z
      .string()
      .uuid()
      .optional()
      .safeParse(new URL(request.url).searchParams.get('appointmentId') ?? undefined);
    if (!id.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await readMvpCash(pool, actor, id.data), { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
