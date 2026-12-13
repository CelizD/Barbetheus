import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { stripeConnectFromEnv } from '@/adapters/stripe/connect';
import {
  getConnectStatus,
  startConnectOnboarding,
} from '@/modules/booking/application/stripe-connect-service';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    return jsonSuccess(await getConnectStatus(pool, actor, stripeConnectFromEnv()), { requestId });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const parsed = z
      .object({ country: z.enum(['MX', 'US']) })
      .strict()
      .safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await startConnectOnboarding(
        pool,
        actor,
        parsed.data.country,
        stripeConnectFromEnv(),
        requestId,
      ),
      { requestId, status: 201 },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
