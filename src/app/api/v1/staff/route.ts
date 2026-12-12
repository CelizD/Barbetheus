import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  createBranchStaffAccount,
  createStaffAccountSchema,
  listBranchStaff,
  setStaffActive,
  setStaffActiveSchema,
} from '@/modules/iam/application/staff-auth-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const staff = await listBranchStaff(pool, actor);
    return jsonSuccess({ staff }, { requestId });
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

    const parsed = createStaffAccountSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const created = await createBranchStaffAccount(pool, actor, parsed.data, requestId);
    return jsonSuccess(created, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function PATCH(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR');
    }
    const parsed = setStaffActiveSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    const result = await setStaffActive(pool, actor, parsed.data, requestId);
    return jsonSuccess(result, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
