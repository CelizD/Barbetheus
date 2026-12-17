import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  getTenantTaxSetting,
  tenantTaxSettingSchema,
  updateTenantTaxSetting,
} from '@/modules/sales';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    return jsonSuccess(await getTenantTaxSetting(pool, actor), { requestId });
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
    const parsed = tenantTaxSettingSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const saved = await updateTenantTaxSetting(pool, actor, parsed.data, { requestId });
    return jsonSuccess(saved, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
