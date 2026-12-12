import { after } from 'next/server';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import { clientIpFromHeaders } from '@/modules/iam/application/auth-security-service';
import {
  processRecoveryAction,
  recoveryRequestSchema,
  type RecoveryEmail,
} from '@/modules/iam/application/wave4-security-service';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { jsonSessionSuccess } from '@/shared/http/session-transport';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { getLogger } from '@/shared/observability';

export const dynamic = 'force-dynamic';

async function sendRecoveryEmail(email: RecoveryEmail, requestId: string): Promise<void> {
  const env = getServerEnv();
  const logger = getLogger();
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    // Never throw/branch visibly: the caller must not learn whether the e-mail exists.
    logger.warn('recovery.email.skipped_unconfigured', { requestId });
    return;
  }
  const adapter = createResendMessagingAdapter({
    apiKey: env.RESEND_API_KEY,
    fromEmail: env.RESEND_FROM_EMAIL,
  });
  const result = await adapter.sendEmail({
    to: email.to,
    subject: email.subject,
    textBody: email.textBody,
    idempotencyKey: email.idempotencyKey,
  });
  if (result.outcome !== 'sent') {
    logger.error('recovery.email.failed', { requestId, context: { outcome: result.outcome } });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = recoveryRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const pool = getAppPostgresPool();
    const env = getServerEnv();
    const result = await processRecoveryAction(pool, parsed.data, {
      clientIp: clientIpFromHeaders(request.headers),
      appUrl: env.NEXT_PUBLIC_APP_URL,
      locale,
    });

    if (result.kind === 'accepted' && result.deliver) {
      const deliver = result.deliver;
      const run = () =>
        deliver((email) => sendRecoveryEmail(email, requestId)).catch((error: unknown) => {
          getLogger().error('recovery.email.exception', {
            requestId,
            context: { message: error instanceof Error ? error.message : 'unknown' },
          });
        });
      try {
        after(run); // sent after the response so latency is identical for known/unknown e-mails
      } catch {
        void run(); // outside a Next request scope (unit/DB tests)
      }
    }
    const resultBody = result.body as { readonly sessionToken?: string };
    if (typeof resultBody.sessionToken === 'string') {
      // Magic-link sign-in: the session goes into the HttpOnly cookie, not into the JSON body.
      return jsonSessionSuccess(
        request,
        result.body as typeof result.body & { sessionToken: string },
        { requestId },
      );
    }
    return jsonSuccess(result.body, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
