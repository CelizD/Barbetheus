import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  listActiveSessions,
  revokeSessionById,
} from '@/modules/iam/application/wave4-security-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

const revokeSchema = z.object({ sessionId: z.string().uuid() });

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const sessions = await listActiveSessions(pool, actor);
    return jsonSuccess({ sessions }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function DELETE(request: Request) {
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
    const parsed = revokeSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const result = await revokeSessionById(pool, actor, parsed.data.sessionId);
    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
