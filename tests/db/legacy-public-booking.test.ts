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
} from '@/modules/booking';
import {
  readBookingSetup,
  writeBookingSetup,
} from '@/modules/booking/application/legacy-booking-setup';
import {
  getBranchDepositPolicy,
  upsertBranchDepositPolicy,
} from '@/modules/booking/application/deposits-service';
import {
  requestCustomerAccess,
  verifyCustomerAccess,
  loginCustomer,
  customerHistory,
  issueCustomerCheckin,
  redeemCustomerCheckin,
  cancelCustomerAppointment,
  logoutCustomer,
} from '@/modules/booking/application/customer-portal';
import { withUnscopedAppTransaction } from '@/adapters/postgres/tenant-context';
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
    // Email service is substituted only in tests, never in runtime.
    let link = '';
    const password = 'Synthetic!' + randomUUID();
    const sender = {
      sendEmail: async (input: { textBody: string }) => {
        link = input.textBody.split('\n').at(-1)!;
        return {
          outcome: 'sent' as const,
          providerMessageId: 'test-provider-id',
          errorDetail: null,
        };
      },
    };
    await requestCustomerAccess(pool, t.slug, guest.customerEmail, null, sender);
    const challenge = link;
    const session = await verifyCustomerAccess(pool, t.slug, challenge, password, null);
    await expect(verifyCustomerAccess(pool, t.slug, challenge, password, null)).rejects.toThrow(
      'UNAUTHORIZED',
    );
    await expect(
      loginCustomer(pool, t.slug, guest.customerEmail, 'bad-password', null),
    ).rejects.toThrow('UNAUTHORIZED');
    const passwordSession = await loginCustomer(pool, t.slug, guest.customerEmail, password, null);
    expect(await customerHistory(pool, t.slug, passwordSession)).toMatchObject([
      { id: result.value.body.id },
    ]);
    await expect(
      loginCustomer(pool, other.t.slug, guest.customerEmail, password, null),
    ).rejects.toThrow('UNAUTHORIZED');
    await expect(customerHistory(pool, other.t.slug, session)).rejects.toThrow('UNAUTHORIZED');
    expect(await customerHistory(pool, t.slug, session)).toMatchObject([
      { id: result.value.body.id, status: 'confirmed', canCancel: true, canCheckIn: false },
    ]);
    expect(
      await withUnscopedAppTransaction(
        pool,
        async (c) => (await c.query('SELECT * FROM booking.customer_portal_access')).rows,
      ),
    ).toEqual([]);
    // A different verified email must not expose or mutate the guest appointment.
    await requestCustomerAccess(pool, t.slug, randomUUID() + '@example.test', null, sender);
    const unrelated = await verifyCustomerAccess(pool, t.slug, link, password, null);
    expect(await customerHistory(pool, t.slug, unrelated)).toEqual([]);
    await expect(
      cancelCustomerAppointment(pool, t.slug, unrelated, result.value.body.id, requestId),
    ).rejects.toThrow('RULE_VIOLATION');
    await expect(issueCustomerCheckin(pool, t.slug, session, result.value.body.id)).rejects.toThrow(
      'RULE_VIOLATION',
    );
    // Move a synthetic booking into the arrival window for the disposable database only.
    await pool.query(
      "UPDATE booking.appointments SET start_at=now()+interval '5 minutes',end_at=now()+interval '35 minutes' WHERE id=$1",
      [result.value.body.id],
    );
    const code = await issueCustomerCheckin(pool, t.slug, session, result.value.body.id);
    await expect(
      redeemCustomerCheckin(pool, t.slug, second.id, code, null, requestId),
    ).rejects.toThrow('RULE_VIOLATION');
    await expect(
      redeemCustomerCheckin(pool, other.t.slug, other.t.branchId, code, null, requestId),
    ).rejects.toThrow('UNAUTHORIZED');
    expect(await redeemCustomerCheckin(pool, t.slug, t.branchId, code, null, requestId)).toEqual({
      folio: result.value.body.id.slice(-8).toUpperCase(),
    });
    await expect(
      redeemCustomerCheckin(pool, t.slug, t.branchId, code, null, requestId),
    ).rejects.toThrow('UNAUTHORIZED');
    expect(await customerHistory(pool, t.slug, session)).toMatchObject([
      { status: 'checked_in', canCheckIn: false },
    ]);
    const secondSlot = (await publicAvailability(pool, t.slug, query, null)).find(
      (s) => Date.parse(s.startAt) >= Date.parse(result.value.body.endAt),
    )!;
    const secondReservation = await reserveGuest(
      pool,
      t.slug,
      { ...guest, slotToken: secondSlot.slotToken },
      randomUUID(),
      requestId,
      null,
    );
    await cancelCustomerAppointment(pool, t.slug, session, secondReservation.body.id, requestId);
    expect(await customerHistory(pool, t.slug, session)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: secondReservation.body.id, status: 'cancelled' }),
      ]),
    );
    await requestCustomerAccess(pool, t.slug, guest.customerEmail, null, sender);
    const newPassword = 'Reset!' + randomUUID();
    const resetSession = await verifyCustomerAccess(pool, t.slug, link, newPassword, null);
    await expect(loginCustomer(pool, t.slug, guest.customerEmail, password, null)).rejects.toThrow(
      'UNAUTHORIZED',
    );
    await expect(customerHistory(pool, t.slug, passwordSession)).rejects.toThrow('UNAUTHORIZED');
    await expect(customerHistory(pool, t.slug, session)).rejects.toThrow('UNAUTHORIZED');
    await logoutCustomer(pool, t.slug, resetSession);
    await expect(customerHistory(pool, t.slug, resetSession)).rejects.toThrow('UNAUTHORIZED');
    await logoutCustomer(pool, t.slug, session);
    await expect(customerHistory(pool, t.slug, session)).rejects.toThrow('UNAUTHORIZED');
    const finalSession = await loginCustomer(pool, t.slug, guest.customerEmail, newPassword, null);
    await pool.query('UPDATE crm.customers SET email=$2 WHERE tenant_id=$1 AND lower(email)=$3', [
      t.tenantId,
      randomUUID() + '@example.test',
      guest.customerEmail.toLowerCase(),
    ]);
    await expect(customerHistory(pool, t.slug, finalSession)).rejects.toThrow('UNAUTHORIZED');
    await expect(
      loginCustomer(pool, t.slug, guest.customerEmail, newPassword, null),
    ).rejects.toThrow('UNAUTHORIZED');

    expect((await readLiveQueue(pool, actor, t.slug, t.branchId)).turns).toEqual([
      {
        folio: result.value.body.id.slice(-8).toUpperCase(),
        status: 'checked_in',
        startAt: (
          await pool.query<{ start_at: Date }>(
            'SELECT start_at FROM booking.appointments WHERE id=$1',
            [result.value.body.id],
          )
        ).rows[0]!.start_at.toISOString(),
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
