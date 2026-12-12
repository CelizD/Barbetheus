import { timingSafeEqual } from 'node:crypto';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import { createWhatsAppCloudAdapter } from '@/adapters/whatsapp/client';
import { dispatchOutboxBatch } from '@/modules/messaging';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

function isAuthorizedCronRequest(request: Request, expectedSecret: string | undefined): boolean {
  if (!expectedSecret || expectedSecret.length < 16) {
    return false;
  }
  const authHeader = request.headers.get('authorization');
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return false;
  }
  const provided = authHeader.slice('Bearer '.length);
  const expectedBuf = Buffer.from(expectedSecret, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    return false;
  }
  return timingSafeEqual(expectedBuf, providedBuf);
}

async function handleCronDispatch(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isAuthorizedCronRequest(request, env.CRON_SECRET)) {
      throw new AppError('UNAUTHORIZED');
    }

    const pool = getAppPostgresPool();
    const resend = createResendMessagingAdapter({
      apiKey: env.RESEND_API_KEY,
      fromEmail: env.RESEND_FROM_EMAIL,
    });
    const whatsapp = createWhatsAppCloudAdapter({
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    });

    const summary = await dispatchOutboxBatch(pool, {
      email: {
        configured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL),
        sendEmail: (input) => resend.sendEmail(input),
      },
      whatsapp: {
        configured: Boolean(env.WHATSAPP_ACCESS_TOKEN && env.WHATSAPP_PHONE_NUMBER_ID),
        sendTemplateMessage: (input) => whatsapp.sendTemplateMessage(input),
      },
    });

    return jsonSuccess({ ...summary, processedCount: summary.claimed }, { requestId, status: 200 });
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
