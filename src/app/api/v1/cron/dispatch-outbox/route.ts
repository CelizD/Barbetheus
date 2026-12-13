import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import { depositProviderFromEnv } from '@/adapters/stripe/deposit-checkout';
import { reconcileDueDeposits } from '@/modules/booking';
import { createWhatsAppCloudAdapter } from '@/adapters/whatsapp/client';
import { deliverDueWebhooks, dispatchDueOutbox } from '@/modules/messaging';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { isAuthorizedCronRequest } from '@/shared/http/cron-auth';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

async function handleCronDispatch(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isAuthorizedCronRequest(request, env.CRON_SECRET)) {
      throw new AppError('UNAUTHORIZED');
    }

    const mvpOnly = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
    const pool = getAppPostgresPool();
    const summary = await dispatchDueOutbox(
      pool,
      {
        email: createResendMessagingAdapter({
          apiKey: env.RESEND_API_KEY,
          fromEmail: env.RESEND_FROM_EMAIL,
        }),
        whatsapp: mvpOnly
          ? undefined
          : createWhatsAppCloudAdapter({
              accessToken: env.WHATSAPP_ACCESS_TOKEN,
              phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
            }),
      },
      { requestId, mvpOnly },
    );

    const webhooks = mvpOnly ? null : await deliverDueWebhooks(pool, { requestId });

    // Independent, bounded daily fallback. A provider outage must not prevent message dispatch.
    let depositRecovery:
      | { checked: number; reconciled: number; needsReview: number; failed: number }
      | { unavailable: true }
      | null = null;
    if (!mvpOnly && env.STRIPE_CONNECT_SECRET_KEY && env.STRIPE_CONNECT_WEBHOOK_SECRET) {
      try {
        const provider = depositProviderFromEnv();
        if (provider) depositRecovery = await reconcileDueDeposits(pool, provider, requestId, 2);
      } catch {
        depositRecovery = { unavailable: true };
      }
    }
    return jsonSuccess(
      {
        ...summary,
        webhooks,
        depositRecovery,
        emailConfigured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL),
        whatsappConfigured:
          !mvpOnly && Boolean(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID),
      },
      { requestId, status: 200 },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function GET(request: Request) {
  return handleCronDispatch(request);
}

export async function POST(request: Request) {
  return handleCronDispatch(request);
}
