import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  getOccupancyReport,
  getSalesAndProfitabilityReport,
  reportQuerySchema,
} from '@/modules/finance';
import { resolveRequestActor } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);

    const parsed = reportQuerySchema.safeParse({
      type: url.searchParams.get('type') ?? undefined,
      from: url.searchParams.get('from') ?? undefined,
      to: url.searchParams.get('to') ?? undefined,
      timeZone: url.searchParams.get('timeZone') ?? undefined,
      currency: url.searchParams.get('currency') ?? undefined,
      branchId: url.searchParams.get('branchId') ?? undefined,
    });

    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const report =
      parsed.data.type === 'sales_and_profitability'
        ? await getSalesAndProfitabilityReport(pool, actor, parsed.data)
        : await getOccupancyReport(pool, actor, parsed.data);

    return jsonSuccess(report, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
