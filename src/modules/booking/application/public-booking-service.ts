import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import type { VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { parseTenantId, parseBranchId, parseUserId, type RequestId } from '@/shared/kernel/ids';
import { verifySlotToken } from '../domain/availability';
import { availabilityQuerySchema, searchAvailability, confirmAppointment } from './booking-service';

const guestUserId = parseUserId('00000000-0000-4000-8000-000000000001');
export const guestBookingSchema = z
  .object({
    slotToken: z.string().min(10).max(4096),
    customerName: z.string().trim().min(2).max(120),
    customerEmail: z.string().trim().email().max(254),
    customerPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{7,25}$/)
      .refine((v) => v.replace(/\D/g, '').length >= 7),
    notifyEmail: z.boolean(),
  })
  .strict();
export async function resolvePublicBookingActor(
  pool: Pool,
  slug: string,
): Promise<VerifiedActorContext> {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'mvp' ||
    !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)
  )
    throw new AppError('NOT_FOUND');
  const row = await withUnscopedAppTransaction(
    pool,
    async (client) =>
      (
        await client.query<{ tenant_id: string; branch_id: string }>(
          'SELECT * FROM core.resolve_mvp_public_booking($1)',
          [slug],
        )
      ).rows[0],
  );
  if (!row) throw new AppError('NOT_FOUND');
  return {
    tenantId: parseTenantId(row.tenant_id),
    branchId: parseBranchId(row.branch_id),
    userId: guestUserId,
    sessionId: 'guest-booking',
    role: 'customer',
    permissions: new Set(['booking.read', 'booking.write']),
  };
}
async function budget(
  pool: Pool,
  actor: VerifiedActorContext,
  ip: string | null,
  operation: 'search' | 'reserve',
) {
  const secret = getServerEnv().TENANT_HASH_SALT;
  const ctx = { tenantId: actor.tenantId, userId: guestUserId };
  const allowed = await withTenantTransaction(pool, ctx, async (client) => {
    // Enforce a tenant-wide cap even when caller-supplied proxy headers are absent or rotate.
    const items = [
      { key: operation + ':all', limit: operation === 'reserve' ? 300 : 3000 },
      {
        key: operation + ':ip:' + (ip?.split(',')[0]?.trim().slice(0, 100) || 'unknown'),
        limit: operation === 'reserve' ? 20 : 300,
      },
    ];
    for (const item of items) {
      const key = createHmac('sha256', secret).update(item.key).digest('hex');
      const res = await client.query(
        `INSERT INTO booking.public_rate_buckets(tenant_id,key_hash,window_start,hits) VALUES($1,$2,date_trunc('hour',now()),1)
        ON CONFLICT(tenant_id,key_hash,window_start) DO UPDATE SET hits=booking.public_rate_buckets.hits+1
        WHERE booking.public_rate_buckets.hits<$3 RETURNING hits`,
        [actor.tenantId, key, item.limit],
      );
      if (res.rowCount !== 1) return false;
    }
    await client.query(
      "DELETE FROM booking.public_rate_buckets WHERE tenant_id=$1 AND window_start<now()-interval '2 days'",
      [actor.tenantId],
    );
    return true;
  });
  if (!allowed) throw new AppError('RATE_LIMITED');
}
export async function publicAvailability(
  pool: Pool,
  slug: string,
  query: { serviceId: string | null; date: string | null; resourceId?: string | undefined },
  ip: string | null,
) {
  const actor = await resolvePublicBookingActor(pool, slug);
  const parsed = availabilityQuerySchema.safeParse({
    ...query,
    branchId: actor.branchId,
    slotIncrementMinutes: 15,
  });
  if (!parsed.success) throw new AppError('VALIDATION_ERROR');
  const offset = Date.parse(parsed.data.date + 'T00:00:00Z') - Date.now();
  if (offset < -172_800_000 || offset > 61 * 86_400_000) throw new AppError('VALIDATION_ERROR');
  await budget(pool, actor, ip, 'search');
  return searchAvailability(pool, actor, parsed.data);
}
export async function reserveGuest(
  pool: Pool,
  slug: string,
  input: z.infer<typeof guestBookingSchema>,
  idempotencyKey: string,
  requestId: RequestId,
  ip: string | null,
) {
  const actor = await resolvePublicBookingActor(pool, slug);
  const token = verifySlotToken(input.slotToken, getServerEnv().TENANT_HASH_SALT, Date.now());
  if (
    !token ||
    token.tenantId !== actor.tenantId ||
    token.branchId !== actor.branchId ||
    Date.parse(token.startAt) > Date.now() + 61 * 86_400_000
  )
    throw new AppError('SLOT_UNAVAILABLE');
  await budget(pool, actor, ip, 'reserve');
  const result = await confirmAppointment(
    pool,
    actor,
    {
      branchId: token.branchId,
      resourceId: token.resourceId,
      serviceId: token.serviceId,
      source: 'public',
      startAt: token.startAt,
      endAt: token.endAt,
      customerName: input.customerName,
      customerEmail: input.customerEmail,
      customerPhone: input.customerPhone,
      notifyEmail: input.notifyEmail,
    },
    {
      requestId,
      idempotencyKey,
      publicSlug: slug,
      expectedServiceVersionId: token.serviceVersionId,
    },
  );
  const { id, startAt, endAt, status } = result.body;
  return { status: result.status, replayed: result.replayed, body: { id, startAt, endAt, status } };
}
