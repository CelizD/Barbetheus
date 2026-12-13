import { getAppPostgresPool } from '@/adapters/postgres/client';
import { depositProviderFromEnv } from '@/adapters/stripe/deposit-checkout';
import { ingestDepositWebhook } from '@/modules/booking';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const provider = depositProviderFromEnv();
    const secret = getServerEnv().STRIPE_CONNECT_WEBHOOK_SECRET;
    if (!provider || !secret) throw new AppError('SERVICE_UNAVAILABLE');
    const raw = await request.text();
    if (raw.length > 512 * 1024) throw new AppError('VALIDATION_ERROR');
    return jsonSuccess(
      await ingestDepositWebhook(getAppPostgresPool(), provider, {
        raw,
        signature: request.headers.get('stripe-signature'),
        secret,
        requestId,
      }),
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
