import { getAppPostgresPool } from '@/adapters/postgres/client';
import { onboardingSchema, provisionTenantOnboarding } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError } from '@/shared/http/response';
import { jsonSessionSuccess } from '@/shared/http/session-transport';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
      throw new AppError('NOT_FOUND');
    }
    const pool = getAppPostgresPool();

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = onboardingSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const provisioned = await provisionTenantOnboarding(pool, parsed.data, { requestId });
    return jsonSessionSuccess(request, provisioned, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
