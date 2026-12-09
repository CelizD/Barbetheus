import { getAppPostgresPool } from '@/adapters/postgres/client';
import { exportCustomerData } from '@/modules/crm';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly customerId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { customerId } = await context.params;
    if (!uuidSchema.safeParse(customerId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'customerId', issue: 'customerId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const bundle = await exportCustomerData(pool, actor, customerId, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(bundle, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
