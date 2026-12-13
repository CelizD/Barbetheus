import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as subscriptionGet } from '@/app/api/v1/subscriptions/route';
import {
  provisionTenantOnboarding,
  ROLE_PERMISSION_TEMPLATES,
  type VerifiedActorContext,
} from '@/modules/iam';
import { createBranchStaffAccount } from '@/modules/iam/application/staff-auth-service';
import { createBranch } from '@/modules/core';
import {
  listLegacyPublicBookingBranches,
  publicAvailability,
  reserveGuest,
  transitionAppointmentStatus,
} from '@/modules/booking';
import {
  readBookingSetup,
  writeBookingSetup,
} from '@/modules/booking/application/legacy-booking-setup';
import {
  getBranchDepositPolicy,
  upsertBranchDepositPolicy,
} from '@/modules/booking/application/deposits-service';
import { readLiveQueue } from '@/modules/booking/application/live-queue';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseTenantId, parseUserId, parseBranchId, createRequestId } from '@/shared/kernel/ids';
import { enrollOwnerMfa } from './helpers/mfa';

const databaseUrl = process.env.DATABASE_URL;
const disposable = databaseUrl && new URL(databaseUrl).pathname === '/barbetheus_ci';
describe.skipIf(!disposable)('Legacy real public booking and queue isolation', () => {
  let pool: Pool;
  const previousProfile = process.env.BARBETHEUS_PRODUCT_PROFILE;
  beforeAll(() => {
    process.env.BARBETHEUS_PRODUCT_PROFILE = 'legacy';
    resetEnvCacheForTesting();
    pool = createPostgresPool(databaseUrl!);
  });
  afterAll(async () => {
    await pool?.end();
    await closeAppPostgresPool();
    if (previousProfile === undefined) delete process.env.BARBETHEUS_PRODUCT_PROFILE;
    else process.env.BARBETHEUS_PRODUCT_PROFILE = previousProfile;
    resetEnvCacheForTesting();
  });
  async function provision() {
    const unique = randomUUID();
    const t = await provisionTenantOnboarding(
      pool,
      {
        businessName: 'Synthetic booking business',
        slug: 'test-booking-' + unique.slice(0, 12),
        planCode: 'growth',
        ownerName: 'Synthetic owner',
        branchName: 'Synthetic location',
        branchCode: 'main',
        timeZone: 'America/Tijuana',
        currency: 'MXN',
        firstServiceName: 'Synthetic service',
        firstServiceDurationMinutes: 30,
        firstServicePriceMinor: 35000,
      },
      { requestId: createRequestId() },
    );
    const actor: VerifiedActorContext = {
      sessionId: randomUUID(),
      tenantId: parseTenantId(t.tenantId),
      userId: parseUserId(t.ownerUserId),
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };
    return { t, actor };
  }
  it('requires real opt-in, only permits configured branch, creates collision-safe appointments and shows anonymous queue', async () => {
    const { t, actor } = await provision();
    const other = await provision();
    const requestId = createRequestId();
    const meta = { requestId };
    const headers = { Authorization: 'Bearer ' + t.sessionToken, 'X-Tenant-Id': t.tenantId };
    const billingRequest = () => new Request('http://localhost/api/v1/subscriptions', { headers });
    const denied = await subscriptionGet(billingRequest());
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: 'MFA_REQUIRED' } });
    await enrollOwnerMfa(t.sessionToken, t.tenantId);
    expect((await subscriptionGet(billingRequest())).status).toBe(200);
    expect(await listLegacyPublicBookingBranches(pool, t.slug)).toEqual([]);
    const policy = await getBranchDepositPolicy(pool, actor, t.branchId);
    expect(policy).toMatchObject({ configured: false, enabled: true });
    const second = await createBranch(
      pool,
      actor,
      {
        code: 'second',
        name: 'Second synthetic location',
        timeZone: 'America/Tijuana',
        currency: 'MXN',
      },
      meta,
    );
    await expect(getBranchDepositPolicy(pool, actor, other.t.branchId)).rejects.toThrow(
      'NOT_FOUND',
    );
    // A historical no-deposit row is not public booking consent.
    await pool.query(
      'INSERT INTO booking.deposit_policies(tenant_id,branch_id,enabled) VALUES($1,$2,false)',
      [t.tenantId, t.branchId],
    );
    expect(await listLegacyPublicBookingBranches(pool, t.slug)).toEqual([]);
    expect(await getBranchDepositPolicy(pool, actor, t.branchId)).toMatchObject({
      configured: true,
      enabled: false,
      publicBookingEnabled: false,
    });
    const disabled = { ...policy, branchId: t.branchId, enabled: false };
    await upsertBranchDepositPolicy(pool, actor, disabled, requestId);
    expect(await listLegacyPublicBookingBranches(pool, t.slug)).toEqual([t.branchId]);
    const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const dayOfWeek = new Date(date + 'T00:00:00Z').getUTCDay();
    const query = { serviceId: t.serviceId, date, branchId: t.branchId };
    await expect(
      publicAvailability(pool, t.slug, { ...query, branchId: second.id }, null),
    ).rejects.toThrow('NOT_FOUND');
    await expect(
      publicAvailability(pool, t.slug, { ...query, branchId: other.t.branchId }, null),
    ).rejects.toThrow('NOT_FOUND');
    expect(await publicAvailability(pool, t.slug, query, null)).toEqual([]);
    await createBranchStaffAccount(
      pool,
      actor,
      {
        branchId: t.branchId,
        displayName: 'Synthetic barber',
        email: randomUUID() + '@example.test',
        password: 'Test!' + randomUUID(),
        roleCode: 'barber',
        chairLabel: 'Test chair',
        specialization: 'Synthetic services',
      },
      requestId,
    );
    const config = await readBookingSetup(pool, actor, t.branchId);
    expect(config.barbers).toHaveLength(1);
    const resourceId = config.barbers[0]!.id;
    const hours = [{ dayOfWeek, startTime: '09:00', endTime: '17:00' }];
    await writeBookingSetup(
      pool,
      actor,
      t.branchId,
      { action: 'hours', resourceId: null, hours },
      requestId,
    );
    await writeBookingSetup(
      pool,
      actor,
      t.branchId,
      { action: 'hours', resourceId, hours },
      requestId,
    );
    await writeBookingSetup(
      pool,
      actor,
      t.branchId,
      { action: 'skills', resourceIds: [resourceId], serviceId: t.serviceId },
      requestId,
    );
    await expect(readBookingSetup(pool, other.actor, t.branchId)).rejects.toThrow('NOT_FOUND');
    const slots = await publicAvailability(pool, t.slug, query, null);
    expect(slots.length).toBeGreaterThan(1);
    const guest = {
      slotToken: slots[0]!.slotToken,
      customerName: 'Synthetic guest',
      customerEmail: randomUUID() + '@example.test',
      customerPhone: '5550000123',
      notifyEmail: false,
    };
    // Changing policy after a slot was issued must prevent an unpaid booking.
    await upsertBranchDepositPolicy(pool, actor, { ...disabled, enabled: true }, requestId);
    await expect(reserveGuest(pool, t.slug, guest, randomUUID(), requestId, null)).rejects.toThrow(
      'NOT_FOUND',
    );
    await upsertBranchDepositPolicy(pool, actor, disabled, requestId);
    const attempts = await Promise.allSettled(
      [1, 2].map(() => reserveGuest(pool, t.slug, guest, randomUUID(), requestId, null)),
    );
    const result = attempts.find((r) => r.status === 'fulfilled');
    expect(attempts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    if (!result || result.status !== 'fulfilled') throw new Error('Expected confirmed reservation');
    expect(result.value.body.status).toBe('confirmed');
    expect((await readLiveQueue(pool, actor, t.slug, t.branchId)).turns).toEqual([]);
    await transitionAppointmentStatus(pool, actor, result.value.body.id, 'checked_in', meta);
    expect((await readLiveQueue(pool, actor, t.slug, t.branchId)).turns).toEqual([
      {
        folio: result.value.body.id.slice(-8).toUpperCase(),
        status: 'checked_in',
        startAt: result.value.body.startAt,
      },
    ]);
    await expect(readLiveQueue(pool, other.actor, t.slug, t.branchId)).rejects.toThrow('NOT_FOUND');
    const receptionist = {
      ...actor,
      role: 'receptionist' as const,
      branchId: parseBranchId(second.id),
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.receptionist),
    };
    await expect(readLiveQueue(pool, receptionist, t.slug, t.branchId)).rejects.toThrow(
      'FORBIDDEN',
    );
    await expect(
      upsertBranchDepositPolicy(pool, receptionist, disabled, requestId),
    ).rejects.toThrow('FORBIDDEN');
  });
});
