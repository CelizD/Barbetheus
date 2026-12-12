import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import {
  clientIpFromHeaders,
  isValidCsrfOrigin,
  passwordResetRequestSchema,
  requestPasswordReset,
} from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

/** Always answers 202 with the same body, whether or not the email has an account. */
export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    if (!isValidCsrfOrigin(request, env.NEXT_PUBLIC_APP_URL)) {
      throw new AppError('FORBIDDEN', {
        details: [{ field: 'origin', issue: 'Invalid or missing CSRF origin.' }],
      });
    }
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = passwordResetRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const resend = createResendMessagingAdapter({
      apiKey: env.RESEND_API_KEY,
      fromEmail: env.RESEND_FROM_EMAIL,
    });
    await requestPasswordReset(
      getAppPostgresPool(),
      parsed.data,
      {
        mailer: {
          configured: Boolean(env.RESEND_API_KEY && env.RESEND_FROM_EMAIL),
          send: (input) => resend.sendEmail(input),
        },
        appUrl: env.NEXT_PUBLIC_APP_URL,
        locale,
      },
      { requestId, clientIp: clientIpFromHeaders(request.headers) },
    );
    return jsonSuccess({ accepted: true }, { requestId, status: 202 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
