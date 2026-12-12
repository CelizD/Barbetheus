import { getAppPostgresPool } from '@/adapters/postgres/client';
import { createResendMessagingAdapter } from '@/adapters/resend/client';
import {
  assertPlatformOperator,
  listPlatformTenants,
  managePlatformTenant,
  platformTenantActionSchema,
  privateTenantSchema,
  provisionPrivateTenant,
  resolveRequestActor,
  type OwnerInvitation,
} from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

function mvpEnabled(): boolean {
  return resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
}

function invitationMailer() {
  const env = getServerEnv();
  if (!env.RESEND_API_KEY || !env.RESEND_FROM_EMAIL) {
    throw new AppError('SERVICE_UNAVAILABLE');
  }
  const adapter = createResendMessagingAdapter({
    apiKey: env.RESEND_API_KEY,
    fromEmail: env.RESEND_FROM_EMAIL,
  });
  return async (invitation: OwnerInvitation): Promise<'sent' | 'failed'> => {
    const link = new URL('/recover', env.NEXT_PUBLIC_APP_URL);
    link.hash = new URLSearchParams({
      token: invitation.token,
      email: invitation.email,
    }).toString();
    try {
      const outcome = await adapter.sendEmail({
        to: invitation.email,
        subject: 'Activa tu acceso a BARBETHEUS',
        textBody: `Configura tu contraseña con este enlace de un solo uso (30 minutos):\n${link}\n\nSi no contrataste BARBETHEUS, ignora el mensaje.`,
        idempotencyKey: `invite-${invitation.tokenHash.slice(0, 32)}`,
      });
      return outcome.outcome === 'sent' ? 'sent' : 'failed';
    } catch {
      return 'failed';
    }
  };
}

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    if (!mvpEnabled()) {
      return jsonSuccess({ items: await listPlatformTenants(pool, actor) }, { requestId });
    }
    const allowedUserIds = process.env.BARBETHEUS_PLATFORM_ADMIN_USER_IDS;
    assertPlatformOperator(actor, allowedUserIds, false);
    const raw = new URL(request.url).searchParams.get('offset') ?? '0';
    if (!/^\d{1,7}$/.test(raw)) throw new AppError('VALIDATION_ERROR');
    const offset = Number(raw);
    const tenants = await listPlatformTenants(pool, actor, {
      manualOnly: true,
      offset,
      allowedUserIds,
    });
    return jsonSuccess(
      { items: tenants.slice(0, 50), nextOffset: tenants.length > 50 ? offset + 50 : null },
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    if (!mvpEnabled()) throw new AppError('NOT_FOUND');
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const allowedUserIds = process.env.BARBETHEUS_PLATFORM_ADMIN_USER_IDS;
    assertPlatformOperator(actor, allowedUserIds, true);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR');
    }
    const meta = { requestId, allowedUserIds };
    if (typeof body === 'object' && body !== null && 'action' in body && body.action === 'create') {
      const input = Object.fromEntries(Object.entries(body).filter(([key]) => key !== 'action'));
      const parsed = privateTenantSchema.safeParse(input);
      if (!parsed.success) throw new AppError('VALIDATION_ERROR');
      const deliver = invitationMailer();
      const result = await provisionPrivateTenant(pool, actor, parsed.data, meta);
      const delivery = await deliver(result.invitation);
      return jsonSuccess(
        {
          tenantId: result.tenantId,
          slug: result.slug,
          ownerUserId: result.ownerUserId,
          branchId: result.branchId,
          validUntil: result.validUntil,
          delivery,
        },
        { requestId, status: 201 },
      );
    }
    const parsed = platformTenantActionSchema.safeParse(body);
    if (!parsed.success) throw new AppError('VALIDATION_ERROR');
    const deliver = parsed.data.action === 'invite' ? invitationMailer() : null;
    const result = await managePlatformTenant(pool, actor, parsed.data, meta);
    const delivery = result.invitation && deliver ? await deliver(result.invitation) : undefined;
    return jsonSuccess(
      { tenantId: result.tenantId, status: result.status, ...(delivery ? { delivery } : {}) },
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
