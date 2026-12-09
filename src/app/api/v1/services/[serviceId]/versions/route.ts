import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createServiceVersion, createServiceVersionSchema } from '@/modules/catalog';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly serviceId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { serviceId } = await context.params;
    if (!uuidSchema.safeParse(serviceId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'serviceId', issue: 'serviceId must be a valid UUID.' }],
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

    const parsed = createServiceVersionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const version = await createServiceVersion(pool, actor, serviceId, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(version, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
