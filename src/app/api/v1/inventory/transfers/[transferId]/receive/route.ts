import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { receiveTransfer } from '@/modules/inventory';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly transferId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { transferId } = await context.params;
    if (!uuidSchema.safeParse(transferId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'transferId', issue: 'transferId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const result = await receiveTransfer(pool, actor, transferId, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
