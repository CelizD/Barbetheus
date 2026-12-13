import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { redeemCustomerCheckin } from '@/modules/booking/application/customer-portal';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (request.headers.get('origin') !== new URL(getServerEnv().NEXT_PUBLIC_APP_URL).origin)
      throw new AppError('FORBIDDEN');
    const { slug } = await context.params;
    const parsed = z
      .object({ branchId: z.string().uuid(), token: z.string().length(43) })
      .strict()
      .safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await redeemCustomerCheckin(
        getAppPostgresPool(),
        slug,
        parsed.data.branchId,
        parsed.data.token,
        request.headers.get('x-forwarded-for'),
        requestId,
      ),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
