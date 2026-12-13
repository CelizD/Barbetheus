import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  getGrowthDashboard,
  growthActionSchema,
  mutateGrowth,
} from '@/modules/crm/application/growth-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
const branch = z.string().uuid();
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const q = new URL(request.url).searchParams;
    const input = z
      .object({ branchId: branch.optional(), query: z.string().trim().max(120).default('') })
      .safeParse({ branchId: q.get('branchId') ?? undefined, query: '' });
    if (!input.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await getGrowthDashboard(pool, actor, input.data.branchId, input.data.query),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const payload = await request.json().catch(() => null);
    const search = z
      .object({ branchId: branch.optional(), query: z.string().trim().max(120) })
      .strict()
      .safeParse(payload);
    if (search.success)
      return jsonSuccess(
        await getGrowthDashboard(pool, actor, search.data.branchId, search.data.query),
        { requestId },
      );
    const input = z
      .object({ branchId: branch, operation: growthActionSchema })
      .strict()
      .safeParse(payload);
    if (!input.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await mutateGrowth(pool, actor, input.data.branchId, input.data.operation, requestId),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
