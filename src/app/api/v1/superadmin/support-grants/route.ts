import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  issueSupportGrant,
  issueSupportGrantSchema,
  listPlatformSupportGrants,
  resolveRequestActor,
} from '@/modules/iam';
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
    const grants = await listPlatformSupportGrants(pool, actor);
    return jsonSuccess({ items: grants }, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp')
      throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = issueSupportGrantSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const grant = await issueSupportGrant(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });
    return jsonSuccess(grant, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
