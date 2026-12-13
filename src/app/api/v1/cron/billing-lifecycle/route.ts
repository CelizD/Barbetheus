import { getAppPostgresPool } from '@/adapters/postgres/client';
import { stripeConfigFromEnv } from '@/adapters/stripe/config';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import {
  dispatchBillingNotifications,
  enqueueBillingReminders,
  purgeExpiredTenants,
  runBillingLifecycle,
  reconcileStripeSubscriptions,
} from '@/modules/core';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { isAuthorizedCronRequest } from '@/shared/http/cron-auth';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

async function handle(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isAuthorizedCronRequest(request, env.CRON_SECRET)) {
      throw new AppError('UNAUTHORIZED');
    }
    if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
      throw new AppError('NOT_FOUND');
    }
    const pool = getAppPostgresPool();
    let reconciliation:
      { checked: number; applied: number; failed: number } | { unavailable: true } | null = null;
    if (env.STRIPE_SECRET_KEY) {
      try {
        const config = stripeConfigFromEnv();
        if (config) reconciliation = await reconcileStripeSubscriptions(pool, config);
      } catch {
        reconciliation = { unavailable: true };
      }
    }
    // Order matters: persist transitions first (their events queue notices), then reminders, then send.
    const lifecycle = await runBillingLifecycle(pool);
    const remindersQueued = await enqueueBillingReminders(pool);
    const emailConfigured = Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL);
    const notifications = emailConfigured
      ? await dispatchBillingNotifications(
          pool,
          createResendMessagingAdapter({
            apiKey: env.RESEND_API_KEY,
            fromEmail: env.RESEND_FROM_EMAIL,
          }),
          { appUrl: env.NEXT_PUBLIC_APP_URL },
        )
      : null;
    // Last: the purge only touches tenants that were already warned and are past retention.
    const purge = await purgeExpiredTenants(pool, { enabled: env.TENANT_PURGE_ENABLED === 'true' });
    return jsonSuccess(
      { ...lifecycle, reconciliation, remindersQueued, emailConfigured, notifications, purge },
      { requestId, status: 200 },
    );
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
