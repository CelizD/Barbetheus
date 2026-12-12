import { getAppPostgresPool } from '@/adapters/postgres/client';
import { runBillingLifecycle } from '@/modules/core';
import { getServerEnv } from '@/shared/config/env';
import { isAuthorizedCronRequest } from '@/shared/http/cron-auth';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

async function handle(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (!isAuthorizedCronRequest(request, getServerEnv().CRON_SECRET)) {
      throw new AppError('UNAUTHORIZED');
    }
    const summary = await runBillingLifecycle(getAppPostgresPool());
    return jsonSuccess(summary, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function GET(request: Request) {
  return handle(request);
}

export async function POST(request: Request) {
  return handle(request);
}
