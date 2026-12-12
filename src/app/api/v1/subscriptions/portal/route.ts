import { getAppPostgresPool } from '@/adapters/postgres/client';
import { stripeConfigFromEnv } from '@/adapters/stripe/config';
import { createPortalSession } from '@/modules/core';
import { resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const session = await createPortalSession(pool, actor, stripeConfigFromEnv());
    return jsonSuccess(session, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
