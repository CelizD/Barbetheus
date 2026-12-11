import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import {
  createOutboundWebhook,
  listOutboundWebhooks,
  outboundWebhookSchema,
} from '@/modules/iam/application/wave4-security-service';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const webhooks = await listOutboundWebhooks(pool, actor);
    return jsonSuccess({ webhooks }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }
    const parsed = outboundWebhookSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }
    const webhook = await createOutboundWebhook(pool, actor, parsed.data);
    return jsonSuccess(webhook, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
