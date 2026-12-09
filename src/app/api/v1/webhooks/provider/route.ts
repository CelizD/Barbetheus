import { getAppPostgresPool } from '@/adapters/postgres/client';
import { ingestSignedWebhook } from '@/modules/messaging';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { parseTenantId } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const webhookSecret = process.env.WEBHOOK_SIGNING_SECRET;
    if (!webhookSecret) {
      throw new AppError('SERVICE_UNAVAILABLE', {
        details: [{ issue: 'Webhook signing secret is not configured.' }],
      });
    }

    const rawTenantId = request.headers.get('x-tenant-id');
    if (!rawTenantId) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'X-Tenant-Id', issue: 'X-Tenant-Id header is required.' }],
      });
    }
    const tenantId = parseTenantId(rawTenantId);

    const rawBody = await request.text();
    const pool = getAppPostgresPool();
    const result = await ingestSignedWebhook(pool, {
      tenantId,
      rawBody,
      signatureHeader: request.headers.get('x-webhook-signature'),
      timestampHeader: request.headers.get('x-webhook-timestamp'),
      webhookSecret,
      requestId,
    });

    return jsonSuccess(result, {
      requestId,
      status: result.duplicate ? 200 : 202,
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
