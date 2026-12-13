import { z } from 'zod';
import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import {
  cancelCustomerAppointment,
  customerHistory,
  issueCustomerCheckin,
  logoutCustomer,
  loginCustomer,
  requestCustomerAccess,
  verifyCustomerAccess,
  submitVerifiedVisitReview,
} from '@/modules/booking/application/customer-portal';
import { newPasswordSchema } from '@/modules/iam';
import { PASSWORD_MAX_LENGTH } from '@/shared/security/password-policy';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
const schema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('request'), email: z.string().trim().email().max(254) }).strict(),
  z
    .object({
      action: z.literal('verify'),
      token: z.string().length(43),
      password: newPasswordSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal('login'),
      email: z.string().trim().email().max(254),
      password: z.string().min(1).max(PASSWORD_MAX_LENGTH),
    })
    .strict(),
  z.object({ action: z.literal('logout') }).strict(),
  z.object({ action: z.literal('cancel'), appointmentId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('checkin'), appointmentId: z.string().uuid() }).strict(),
  z
    .object({
      action: z.literal('review'),
      appointmentId: z.string().uuid(),
      rating: z.number().int().min(1).max(5),
      comment: z.string().trim().max(1000),
    })
    .strict(),
]);
const cookieName = 'bt_customer_session';
const session = (request: Request) =>
  /(?:^|;\s*)bt_customer_session=([A-Za-z0-9_-]{43})(?:;|$)/.exec(
    request.headers.get('cookie') || '',
  )?.[1] || '';
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (!session(request)) throw new AppError('UNAUTHORIZED');
    const { slug } = await context.params;
    return jsonSuccess(await customerHistory(getAppPostgresPool(), slug, session(request)), {
      requestId,
    });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
export async function POST(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const env = getServerEnv();
    const origin = new URL(env.NEXT_PUBLIC_APP_URL);
    if (
      request.headers.get('origin') !== origin.origin ||
      (env.APP_ENV === 'production' && origin.protocol !== 'https:')
    )
      throw new AppError('FORBIDDEN');
    const { slug } = await context.params;
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    const input = parsed.data;
    const pool = getAppPostgresPool();
    const ip = request.headers.get('x-forwarded-for');
    const cookieOptions = {
      path: '/api/v1/public/' + encodeURIComponent(slug) + '/customer',
      httpOnly: true,
      secure: origin.protocol === 'https:',
      sameSite: 'strict' as const,
    };
    if (input.action === 'request') {
      if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) throw new AppError('SERVICE_UNAVAILABLE');
      await requestCustomerAccess(
        pool,
        slug,
        input.email,
        ip,
        createResendMessagingAdapter({
          apiKey: env.RESEND_API_KEY,
          fromEmail: env.RESEND_FROM_EMAIL,
        }),
      );
      return jsonSuccess({ accepted: true }, { requestId, status: 202 });
    }
    if (input.action === 'verify' || input.action === 'login') {
      const token =
        input.action === 'verify'
          ? await verifyCustomerAccess(pool, slug, input.token, input.password, ip)
          : await loginCustomer(pool, slug, input.email, input.password, ip);
      const response = jsonSuccess({ verified: true }, { requestId });
      response.cookies.set(cookieName, token, { ...cookieOptions, maxAge: 8 * 3600 });
      return response;
    }
    if (input.action === 'logout') {
      await logoutCustomer(pool, slug, session(request));
      const response = jsonSuccess({ signedOut: true }, { requestId });
      response.cookies.set(cookieName, '', { ...cookieOptions, maxAge: 0 });
      return response;
    }
    if (!session(request)) throw new AppError('UNAUTHORIZED');
    if (input.action === 'review')
      return jsonSuccess(
        await submitVerifiedVisitReview(pool, slug, session(request), input, requestId),
        { requestId },
      );
    if (input.action === 'cancel') {
      await cancelCustomerAppointment(pool, slug, session(request), input.appointmentId, requestId);
      return jsonSuccess({ status: 'cancelled' }, { requestId });
    }
    return jsonSuccess(
      {
        token: await issueCustomerCheckin(pool, slug, session(request), input.appointmentId),
        expiresInSeconds: 300,
      },
      { requestId },
    );
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
