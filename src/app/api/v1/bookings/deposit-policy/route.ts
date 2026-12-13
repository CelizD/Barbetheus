import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  getBranchDepositPolicy,
  upsertBranchDepositPolicy,
} from '@/modules/booking/application/deposits-service';
import { upsertDepositPolicySchema } from '@/modules/booking/domain/deposits';
import { resolveRequestActor } from '@/modules/iam';
import { uuidSchema } from '@/shared/kernel/ids';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const url = new URL(request.url);
    const branchId = url.searchParams.get('branchId');
    if (!branchId || !uuidSchema.safeParse(branchId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'branchId', issue: 'branchId query parameter is required.' }],
      });
    }
    const policy = await getBranchDepositPolicy(pool, actor, branchId);
    return jsonSuccess(policy, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function PUT(request: Request) {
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

    const parsed = upsertDepositPolicySchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const policy = await upsertBranchDepositPolicy(pool, actor, parsed.data, requestId);
    return jsonSuccess(policy, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
