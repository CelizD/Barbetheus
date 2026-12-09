import { getAppPostgresPool } from '@/adapters/postgres/client';
import { assistantQuerySchema, queryAdvisoryAssistant } from '@/modules/finance';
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

    const parsed = assistantQuerySchema.safeParse({
      ...(typeof body === 'object' && body !== null ? body : {}),
      locale:
        typeof body === 'object' && body !== null && 'locale' in body
          ? (body as { locale?: unknown }).locale
          : locale,
    });
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const result = await queryAdvisoryAssistant(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
