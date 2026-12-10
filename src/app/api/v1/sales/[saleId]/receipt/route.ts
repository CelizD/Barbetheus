import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { generateSaleThermalReceipt } from '@/modules/sales';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ readonly saleId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { saleId } = await context.params;
    if (!uuidSchema.safeParse(saleId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'saleId', issue: 'saleId must be a valid UUID.' }],
      });
    }

    const url = new URL(request.url);
    const widthParam = url.searchParams.get('width');
    const widthMm: 58 | 80 = widthParam === '58' ? 58 : 80;

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const receipt = await generateSaleThermalReceipt(pool, actor, saleId, widthMm);
    return jsonSuccess(receipt, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
