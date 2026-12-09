import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { closeCashSession, closeCashSessionSchema } from '@/modules/sales';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

function parseIfMatchVersion(header: string | null): number | undefined {
  if (!header) return undefined;
  const match = header.trim().match(/^"?v?(\d+)"?$/);
  if (!match?.[1]) return undefined;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly sessionId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { sessionId } = await context.params;
    if (!uuidSchema.safeParse(sessionId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'sessionId', issue: 'sessionId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = closeCashSessionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const ifMatchVersion = parseIfMatchVersion(request.headers.get('if-match'));
    const closed = await closeCashSession(
      pool,
      actor,
      sessionId,
      {
        ...parsed.data,
        ...(ifMatchVersion !== undefined ? { expectedVersion: ifMatchVersion } : {}),
      },
      {
        requestId,
        clientIp: request.headers.get('x-forwarded-for'),
      },
    );

    return jsonSuccess(closed, {
      requestId,
      headers: { ETag: `"v${closed.version}"` },
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
