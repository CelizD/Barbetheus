import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  endImpersonationSession,
  listImpersonationSessions,
  startImpersonationSession,
} from '@/modules/iam/application/wave6-iam-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

const impersonateSchema = z.object({
  targetTenantId: z.string().uuid(),
  reason: z.string().trim().min(5).max(240),
  durationMinutes: z.number().int().min(5).max(60).optional(),
});

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const items = await listImpersonationSessions(pool, actor);
    return jsonSuccess({ items }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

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
    const parsed = impersonateSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const session = await startImpersonationSession(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess({ session }, { requestId, status: 201 });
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
    const parsed = z.object({ sessionId: z.string().uuid() }).safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const session = await endImpersonationSession(pool, actor, parsed.data.sessionId, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess({ session }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
