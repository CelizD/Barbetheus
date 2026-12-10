import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { issueFiscalInvoiceSchema, issueSaleFiscalInvoice } from '@/modules/sales';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { uuidSchema } from '@/shared/kernel/ids';

export const dynamic = 'force-dynamic';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ readonly saleId: string }> },
) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { saleId } = await context.params;
    if (!uuidSchema.safeParse(saleId).success) {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ field: 'saleId', issue: 'saleId must be a valid UUID.' }],
      });
    }

    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', { details: [{ issue: 'Invalid JSON body.' }] });
    }

    const parsed = issueFiscalInvoiceSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    }

    const idempotencyKey = request.headers.get('idempotency-key') ?? undefined;
    const invoice = await issueSaleFiscalInvoice(pool, actor, saleId, parsed.data, {
      requestId,
      ...(idempotencyKey ? { idempotencyKey } : {}),
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(invoice, {
      requestId,
      status: invoice.replayed ? 200 : 201,
      headers: invoice.replayed ? { 'X-Idempotent-Replayed': 'true' } : {},
    });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
