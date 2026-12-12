import { getAppPostgresPool } from '@/adapters/postgres/client';
import { agendaQuerySchema, readMvpAgenda } from '@/modules/booking';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const q = new URL(request.url).searchParams;
    const parsed = agendaQuerySchema.safeParse({
      date: q.get('date') ?? undefined,
      days: q.has('days') ? Number(q.get('days')) : undefined,
    });
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(await readMvpAgenda(pool, actor, parsed.data), { requestId });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
