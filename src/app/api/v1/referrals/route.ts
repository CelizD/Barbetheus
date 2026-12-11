import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  listReferralCodes,
  processReferralAction,
  referralActionSchema,
} from '@/modules/crm/application/stamps-and-referrals-service';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const referrals = await listReferralCodes(pool, actor);
    return jsonSuccess({ referrals }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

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
    const parsed = referralActionSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const result = await processReferralAction(pool, actor, parsed.data);
    return jsonSuccess(result, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
