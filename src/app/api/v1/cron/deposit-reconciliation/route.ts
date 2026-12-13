import { getAppPostgresPool } from '@/adapters/postgres/client';
import { depositProviderFromEnv } from '@/adapters/stripe/deposit-checkout';
import { reconcileDueDeposits } from '@/modules/booking';
import { getServerEnv } from '@/shared/config/env';
import { isAuthorizedCronRequest } from '@/shared/http/cron-auth';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
async function handle(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (!isAuthorizedCronRequest(request, getServerEnv().CRON_SECRET))
      throw new AppError('UNAUTHORIZED');
    const provider = depositProviderFromEnv();
    if (!provider) throw new AppError('SERVICE_UNAVAILABLE');
    return jsonSuccess(await reconcileDueDeposits(getAppPostgresPool(), provider, requestId), {
      requestId,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
export const GET = handle;
export const POST = handle;
