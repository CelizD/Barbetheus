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
  branchId?: string,
): Promise<VerifiedActorContext> {
  const mvp = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
  if (
    !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug) ||
    (!mvp && !z.string().uuid().safeParse(branchId).success)
  )
    throw new AppError('NOT_FOUND');
  const row = await withUnscopedAppTransaction(
    pool,
    async (client) =>
      (
        await client.query<{ tenant_id: string; branch_id: string }>(
          mvp
            ? 'SELECT * FROM core.resolve_mvp_public_booking($1)'
            : 'SELECT * FROM core.resolve_legacy_public_booking($1,$2)',
          mvp ? [slug] : [slug, branchId],
        )
      ).rows[0],
  );
  if (!row || (branchId && branchId !== row.branch_id)) throw new AppError('NOT_FOUND');
  return {
    tenantId: parseTenantId(row.tenant_id),
    branchId: parseBranchId(row.branch_id),
    userId: guestUserId,
    sessionId: 'guest-booking',
    role: 'customer',
    permissions: new Set(['booking.read', 'booking.write']),
  };
}
export async function listLegacyPublicBookingBranches(
  pool: Pool,
  slug: string,
): Promise<readonly string[]> {
  if (
    resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) !== 'legacy' ||
    !/^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug)
  )
    return [];
  try {
    return await withUnscopedAppTransaction(pool, async (client) => {
      const res = await client.query<{ branch_id: string }>(
        'SELECT branch_id FROM core.resolve_legacy_public_booking($1,NULL)',
        [slug],
      );
      return res.rows.map((row) => row.branch_id);
    });
  } catch (error) {
    // During an application-first rollout the catalog still works; without the migration
    // the public booking system remains closed. Do not swallow other database errors.
    if ((error as { code?: string }).code === '42883') return [];
    throw error;
  }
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
  query: {
    serviceId: string | null;
    date: string | null;
    resourceId?: string | undefined;
    branchId?: string | undefined;
  },
  ip: string | null,
) {
  const actor = await resolvePublicBookingActor(pool, slug, query.branchId);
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
  const token = verifySlotToken(input.slotToken, getServerEnv().TENANT_HASH_SALT, Date.now());
  if (!token) throw new AppError('SLOT_UNAVAILABLE');
  const actor = await resolvePublicBookingActor(pool, slug, token.branchId);
  if (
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
