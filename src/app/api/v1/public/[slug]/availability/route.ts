import { getAppPostgresPool } from '@/adapters/postgres/client';
import { publicAvailability } from '@/modules/booking';
import { extractRequestContext, jsonError, jsonSuccess } from '@/shared/http/response';
export const dynamic = 'force-dynamic';
export async function GET(request: Request, context: { params: Promise<{ slug: string }> }) {
  const { requestId, locale } = extractRequestContext(request);
  try {
    const { slug } = await context.params;
    const q = new URL(request.url).searchParams;
    const slots = await publicAvailability(
      getAppPostgresPool(),
      slug,
      {
        serviceId: q.get('serviceId'),
        branchId: q.get('branchId') || undefined,
        date: q.get('date'),
        resourceId: q.get('resourceId') || undefined,
      },
      request.headers.get('x-forwarded-for'),
    );
    return jsonSuccess({ slots }, { requestId });
  } catch (e) {
    return jsonError(e, { requestId, locale });
  }
}
