import { getAppPostgresPool } from '@/adapters/postgres/client';
import { onboardingSchema, provisionTenantOnboarding } from '@/modules/iam';
import {
  ONBOARDING_LIMITS,
  clientIpFromHeaders,
  enforceRateLimit,
} from '@/modules/iam/application/rate-limit';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();

    // Public endpoint: throttle tenant creation per IP and globally (anti-spam, SEC-010).
    const clientIp = clientIpFromHeaders(request.headers);
    if (clientIp) {
      await enforceRateLimit(pool, {
        scope: 'onboarding:ip',
        subject: clientIp,
        ...ONBOARDING_LIMITS.perIp,
      });
    }
    await enforceRateLimit(pool, {
      scope: 'onboarding:global',
      subject: 'all',
      ...ONBOARDING_LIMITS.global,
    });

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
    return jsonSuccess(provisioned, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
