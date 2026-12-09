import { getAppPostgresPool } from '@/adapters/postgres/client';
import {
  assignMembership,
  assignMembershipSchema,
  listMemberships,
  resolveRequestActor,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import { extractRequestContext, jsonError, jsonList, jsonSuccess } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);

  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    const items = await listMemberships(pool, actor);

    return jsonList(items, { nextCursor: null, hasMore: false }, { requestId });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}

export async function POST(request: Request) {
  const { requestId, locale } = extractRequestContext(request);

  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new AppError('VALIDATION_ERROR', {
        details: [{ issue: 'Request body must be valid JSON.' }],
      });
    }

    const parsed = assignMembershipSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new AppError('VALIDATION_ERROR', {
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.join('.'),
          issue: issue.message,
        })),
      });
    }

    const result = await assignMembership(pool, actor, parsed.data, {
      requestId,
      clientIp: request.headers.get('x-forwarded-for'),
    });

    return jsonSuccess(result, { requestId, status: 201 });
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
