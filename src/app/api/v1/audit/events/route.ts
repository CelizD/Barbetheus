import { getAppPostgresPool } from '@/adapters/postgres/client';
import { listAuditEvents } from '@/modules/audit';
import { assertAuthorized, resolveRequestActor } from '@/modules/iam';
import { extractRequestContext, jsonError, jsonList } from '@/shared/http/response';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const { requestId, locale } = extractRequestContext(request);

  try {
    const pool = getAppPostgresPool();
    const actor = await resolveRequestActor(pool, request);
    assertAuthorized(actor, { action: 'audit.read', tenantId: actor.tenantId });

    const url = new URL(request.url);
    const limitParam = url.searchParams.get('limit');
    const parsedLimit = limitParam ? Number.parseInt(limitParam, 10) : 25;
    const limit = Number.isFinite(parsedLimit) ? parsedLimit : 25;
    const cursor = url.searchParams.get('cursor');

    const result = await listAuditEvents(
      pool,
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...(actor.branchId ? { branchId: actor.branchId } : {}),
      },
      { limit, cursor },
    );

    return jsonList(
      result.items,
      { nextCursor: result.nextCursor, hasMore: result.hasMore },
      { requestId },
    );
  } catch (error) {
    return jsonError(error, { requestId, locale });
  }
}
