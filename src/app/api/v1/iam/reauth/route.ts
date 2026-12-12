import { getAppPostgresPool } from '@/adapters/postgres/client';
import { reauthSchema, reauthenticateWithPassword, resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const meta = { requestId, clientIp: request.headers.get('x-forwarded-for') };
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = reauthSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    return jsonSuccess(await reauthenticateWithPassword(pool, actor, parsed.data.password, meta), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
