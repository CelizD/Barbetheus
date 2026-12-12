import { getAppPostgresPool } from '@/adapters/postgres/client';
import { resolveRequestActor } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
import { z } from 'zod';
import { addMvpCustomerNote, mvpCustomerNoteSchema } from '@/modules/crm';
export const dynamic = 'force-dynamic';
export async function POST(request: Request, context: { params: Promise<{ customerId: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const id = z
      .string()
      .uuid()
      .safeParse((await context.params).customerId);
    if (!id.success) throw new AppError('VALIDATION_ERROR');
    const parsed = mvpCustomerNoteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success)
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
      });
    const idempotencyKey = request.headers.get('idempotency-key') ?? '';
    return jsonSuccess(
      await addMvpCustomerNote(pool, actor, id.data, parsed.data, { requestId, idempotencyKey }),
      { requestId, status: 201 },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
