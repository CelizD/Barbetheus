import { getAppPostgresPool } from '@/adapters/postgres/client';
import { ingestStripeWebhook, priceToPlanFrom } from '@/modules/core';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

/** Stripe webhook: authenticated ONLY by the HMAC signature over the raw body (no session). */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!env.STRIPE_WEBHOOK_SECRET) {
      throw new AppError('SERVICE_UNAVAILABLE', {
        details: [{ issue: 'Billing webhook secret is not configured.' }],
      });
    }
    const rawBody = await request.text();
    if (rawBody.length > 512 * 1024) {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Payload too large.' }] });
    }
    const result = await ingestStripeWebhook(getAppPostgresPool(), {
      rawBody,
      signatureHeader: request.headers.get('stripe-signature'),
      webhookSecret: env.STRIPE_WEBHOOK_SECRET,
      expectedLivemode: env.APP_ENV === 'production',
      requireProviderEnvelope: env.APP_ENV === 'production',
      priceToPlan: priceToPlanFrom({
        starter: env.STRIPE_PRICE_STARTER,
        growth: env.STRIPE_PRICE_GROWTH,
        enterprise: env.STRIPE_PRICE_ENTERPRISE,
      }),
    });
    return jsonSuccess(result, { requestId, status: 200 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
