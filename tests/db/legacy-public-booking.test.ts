import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
  confirmAppointment,
  transitionAppointmentStatus,
} from '@/modules/booking/application/booking-service';
import {
  startDepositCheckout,
  reconcileDepositSession,
  recoverOwnerDeposit,
  requestDepositRefund,
  reconcileDueDeposits,
} from '@/modules/booking/application/stripe-deposit-service';
import { createDepositSale } from '@/modules/sales/application/deposit-pos-service';
import { captureSalePayment } from '@/modules/sales/application/pos-service';
import type {
  DepositCheckoutProvider,
  DepositRecoveryProvider,
  DepositSession,
} from '@/adapters/stripe/deposit-checkout';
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
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import type { ConnectProvider } from '@/adapters/stripe/connect';
import {
  getConnectStatus,
  startConnectOnboarding,
} from '@/modules/booking/application/stripe-connect-service';
import {
  getBookingWhatsAppSettings,
  setBookingWhatsAppSettings,
  replaceBookingWhatsApp,
} from '@/modules/messaging/application/booking-whatsapp';
import { dispatchDueOutbox } from '@/modules/messaging/application/dispatch-service';
import type { SendWhatsAppTemplateInput } from '@/adapters/whatsapp/client';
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
  it('persists only tenant-bound Stripe Connect identities and uses one idempotent intent', async () => {
    const { t, actor } = await provision();
    const other = await provision();
    const id = 'acct_' + randomUUID().replace(/-/g, '');
    const a = {
      id,
      country: 'MX',
      detailsSubmitted: true,
      chargesEnabled: true,
      payoutsEnabled: true,
      cardPaymentsActive: true,
    };
    const keys: string[] = [];
    const provider: ConnectProvider = {
      livemode: false,
      createAccount: async (input) => {
        keys.push(input.idempotencyKey);
        expect(input.tenantId).toBe(t.tenantId);
        return a;
      },
      retrieveAccount: async (accountId) => {
        expect(accountId).toBe(id);
        return a;
      },
      onboardingLink: async (accountId) => {
        expect(accountId).toBe(id);
        return { url: 'https://connect.stripe.com/setup/synthetic', expiresAt: 9999999999 };
      },
    };
    const rid = createRequestId();
    expect(await getConnectStatus(pool, actor, null)).toMatchObject({
      state: 'not_configured',
      onlineDepositsEnabled: false,
    });
    expect(await getConnectStatus(pool, actor, provider)).toMatchObject({ state: 'not_linked' });
    await expect(startConnectOnboarding(pool, actor, 'MX', null, rid)).rejects.toThrow(
      'SERVICE_UNAVAILABLE',
    );
    await expect(
      startConnectOnboarding(pool, { ...actor, role: 'barber' }, 'MX', provider, rid),
    ).rejects.toThrow('FORBIDDEN');
    await Promise.all([
      startConnectOnboarding(pool, actor, 'MX', provider, rid),
      startConnectOnboarding(pool, actor, 'MX', provider, rid),
    ]);
    expect(new Set(keys).size).toBe(1);
    expect(await getConnectStatus(pool, actor, provider)).toMatchObject({
      state: 'ready',
      chargesEnabled: true,
      payoutsEnabled: true,
      onlineDepositsEnabled: false,
    });
    expect(await getConnectStatus(pool, actor, { ...provider, livemode: true })).toMatchObject({
      state: 'unavailable',
    });
    expect(await getConnectStatus(pool, other.actor, provider)).toMatchObject({
      state: 'not_linked',
    });
    await expect(startConnectOnboarding(pool, actor, 'US', provider, rid)).rejects.toThrow(
      'CONFLICT',
    );
    expect(
      await withTenantTransaction(
        pool,
        other.actor,
        async (c) =>
          (
            await c.query('SELECT * FROM core.stripe_connect_accounts WHERE tenant_id=$1', [
              t.tenantId,
            ])
          ).rows,
      ),
    ).toEqual([]);
    expect(
      await withUnscopedAppTransaction(
        pool,
        async (c) => (await c.query('SELECT * FROM core.stripe_connect_accounts')).rows,
      ),
    ).toEqual([]);
    await pool.query(
      "INSERT INTO core.stripe_connect_accounts(tenant_id,country,livemode,created_at) VALUES($1,$2,false,now()-interval '24 hours')",
      [other.t.tenantId, 'MX'],
    );
    expect(await getConnectStatus(pool, other.actor, provider)).toMatchObject({
      state: 'reconciliation_required',
    });
    await expect(startConnectOnboarding(pool, other.actor, 'MX', provider, rid)).rejects.toThrow(
      'CONFLICT',
    );
  });
  it('queues real WhatsApp events only for consenting recipients and invalidates revoked consent before dispatch', async () => {
    const { t, actor } = await provision();
    const other = await provision();
    const rid = createRequestId();
    const vars = [
      'FF_WHATSAPP_BOOKING_AUTOMATION',
      'WHATSAPP_ACCESS_TOKEN',
      'WHATSAPP_PHONE_NUMBER_ID',
    ] as const;
    const previous = vars.map((k) => process.env[k]);
    try {
      process.env.FF_WHATSAPP_BOOKING_AUTOMATION = 'false';
      resetEnvCacheForTesting();
      expect(await getBookingWhatsAppSettings(pool, actor)).toEqual({
        configured: false,
        enabled: false,
      });
      await expect(setBookingWhatsAppSettings(pool, actor, true, rid)).rejects.toThrow(
        'SERVICE_UNAVAILABLE',
      );
      process.env.FF_WHATSAPP_BOOKING_AUTOMATION = 'true';
      process.env.WHATSAPP_ACCESS_TOKEN = 'synthetic-token-not-a-secret';
      process.env.WHATSAPP_PHONE_NUMBER_ID = '123456789';
      resetEnvCacheForTesting();
      expect(await getBookingWhatsAppSettings(pool, actor)).toEqual({
        configured: true,
        enabled: false,
      });
      await setBookingWhatsAppSettings(pool, actor, true, rid);
      expect(await getBookingWhatsAppSettings(pool, other.actor)).toEqual({
        configured: true,
        enabled: false,
      });
      const phone = '+525550000123';
      const customerId = randomUUID(),
        appointmentId = randomUUID();
      await withTenantTransaction(pool, actor, async (c) => {
        await c.query(
          'INSERT INTO crm.customers(id,tenant_id,full_name,phone) VALUES($1,$2,$3,$4)',
          [customerId, t.tenantId, 'Synthetic guest', phone],
        );
        await c.query(
          `INSERT INTO booking.appointments(id,tenant_id,branch_id,customer_id,customer_name,start_at,end_at,status,source)
          VALUES($1,$2,$3,$4,'Synthetic guest',now()+interval '3 days',now()+interval '3 days 30 minutes','confirmed','public')`,
          [appointmentId, t.tenantId, t.branchId, customerId],
        );
        await replaceBookingWhatsApp(c, t.tenantId, appointmentId, rid, 'confirmed');
        expect(
          (
            await c.query('SELECT id FROM messaging.messages WHERE appointment_id=$1', [
              appointmentId,
            ])
          ).rowCount,
        ).toBe(0);
        await c.query(
          `INSERT INTO crm.consents(tenant_id,customer_id,channel,purpose,granted,evidence_source)
          VALUES($1,$2,'whatsapp','transactional',true,'synthetic_test')`,
          [t.tenantId, customerId],
        );
        await replaceBookingWhatsApp(c, t.tenantId, appointmentId, rid, 'confirmed');
      });
      const rows = () =>
        pool.query<{
          status: string;
          dedup_key: string;
          booking_recipient_hash: string | null;
          available_at: Date;
        }>(
          `SELECT m.status,m.dedup_key,m.booking_recipient_hash,o.available_at FROM messaging.messages m JOIN audit.outbox_events o ON o.id=m.outbox_event_id WHERE m.tenant_id=$1 AND m.appointment_id=$2 ORDER BY o.available_at`,
          [t.tenantId, appointmentId],
        );
      const queued = (await rows()).rows;
      expect(queued).toHaveLength(2);
      expect(queued[0]).toMatchObject({
        status: 'queued',
        dedup_key: 'booking-wa:' + appointmentId + ':1:confirmed',
      });
      expect(queued[1]!.available_at.getTime()).toBeGreaterThan(Date.now() + 86400000);
      expect(queued[0]!.booking_recipient_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(
        await withTenantTransaction(
          pool,
          other.actor,
          async (c) =>
            (
              await c.query(
                'SELECT * FROM messaging.booking_whatsapp_settings WHERE tenant_id=$1',
                [t.tenantId],
              )
            ).rows,
        ),
      ).toEqual([]);
      const sendTemplateMessage = vi.fn(async (input: SendWhatsAppTemplateInput) => ({
        outcome: 'sent' as const,
        providerMessageId: 'synthetic-delivery-' + input.templateName,
        errorDetail: null,
      }));
      // Isolate this fixture from older due events by prioritizing its confirmation.
      await pool.query(
        `UPDATE audit.outbox_events SET available_at=now()-interval '10 years',created_at=now()-interval '10 years' WHERE id IN (SELECT outbox_event_id FROM messaging.messages WHERE tenant_id=$1 AND dedup_key=$2)`,
        [t.tenantId, queued[0]!.dedup_key],
      );
      await dispatchDueOutbox(
        pool,
        { whatsapp: { sendTemplateMessage } },
        { requestId: rid, limit: 1 },
      );
      expect(sendTemplateMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ templateName: 'bt_booking_confirmed', toE164: '525550000123' }),
      );
      expect((await rows()).rows[0]).toMatchObject({
        status: 'sent',
        booking_recipient_hash: null,
      });
      // Changing the phone revokes consent; the pending reminder cannot reach the new number.
      await withTenantTransaction(pool, actor, async (c) => {
        await c.query('UPDATE crm.customers SET phone=$2 WHERE id=$1', [
          customerId,
          '+525550000124',
        ]);
        expect(
          (await c.query('SELECT granted FROM crm.consents WHERE customer_id=$1', [customerId]))
            .rows[0],
        ).toEqual({ granted: false });
      });
      await pool.query(
        `UPDATE audit.outbox_events SET available_at=now()-interval '10 years',created_at=now()-interval '10 years' WHERE id IN (SELECT outbox_event_id FROM messaging.messages WHERE tenant_id=$1 AND dedup_key=$2)`,
        [t.tenantId, queued[1]!.dedup_key],
      );
      await dispatchDueOutbox(
        pool,
        { whatsapp: { sendTemplateMessage } },
        { requestId: rid, limit: 1 },
      );
      expect(sendTemplateMessage).toHaveBeenCalledTimes(1);
      expect((await rows()).rows.find((r) => r.dedup_key.endsWith(':reminder'))).toMatchObject({
        status: 'invalidated',
        booking_recipient_hash: null,
      });
      await setBookingWhatsAppSettings(pool, actor, false, rid);
      expect(await getBookingWhatsAppSettings(pool, actor)).toEqual({
        configured: true,
        enabled: false,
      });
    } finally {
      vars.forEach((k, i) => {
        if (previous[i] === undefined) delete process.env[k];
        else process.env[k] = previous[i];
      });
      resetEnvCacheForTesting();
    }
  });
  it('holds a real allocation until a verified deposit and applies the credit exactly once in POS', async () => {
    const { t, actor } = await provision();
    const other = await provision();
    const requestId = createRequestId();
    const account = 'acct_' + randomUUID().replace(/-/g, '');
    const sid = 'cs_test_' + randomUUID().replace(/-/g, '');
    const pi = 'pi_' + randomUUID().replace(/-/g, '');
    const date = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
    const dayOfWeek = new Date(date + 'T00:00:00Z').getUTCDay();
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
    const resourceId = (await readBookingSetup(pool, actor, t.branchId)).barbers[0]!.id;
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
    const policy = await getBranchDepositPolicy(pool, actor, t.branchId);
    await upsertBranchDepositPolicy(
      pool,
      actor,
      { ...policy, branchId: t.branchId, enabled: false },
      requestId,
    );
    const slots = await publicAvailability(
      pool,
      t.slug,
      { serviceId: t.serviceId, date, branchId: t.branchId },
      null,
    );
    const slot = slots[0]!;
    await pool.query(
      "INSERT INTO core.stripe_connect_accounts(tenant_id,stripe_account_id,country,livemode,linked_at) VALUES($1,$2,'MX',false,now())",
      [t.tenantId, account],
    );
    await pool.query(
      'UPDATE booking.deposit_policies SET enabled=true,public_booking_opt_in=false,paid_booking_opt_in=true WHERE tenant_id=$1 AND branch_id=$2',
      [t.tenantId, t.branchId],
    );
    const accepted = {
      depositMinor: 8750,
      serviceTotalMinor: 35000,
      currency: 'MXN' as const,
      freeCancelHours: policy.freeCancelHours,
      noShowForfeit: policy.noShowForfeit,
    };
    const guest: VerifiedActorContext = {
      tenantId: actor.tenantId,
      userId: parseUserId('00000000-0000-4000-8000-000000000001'),
      branchId: parseBranchId(t.branchId),
      sessionId: 'guest-booking',
      role: 'customer',
      permissions: new Set(['booking.read', 'booking.write']),
    };
    const input = {
      branchId: t.branchId,
      resourceId,
      serviceId: t.serviceId,
      source: 'public' as const,
      startAt: slot.startAt,
      endAt: slot.endAt,
      customerName: 'Synthetic deposit guest',
      customerEmail: randomUUID() + '@example.test',
      customerPhone: '5550000123',
      notifyEmail: false,
    };
    const meta = {
      requestId,
      publicSlug: t.slug,
      idempotencyKey: randomUUID(),
      depositCheckout: { accountId: account, livemode: false, accepted },
    };
    const booking = await confirmAppointment(pool, guest, input, meta);
    expect(booking.body.status).toBe('pending');
    const oid = booking.body.depositOrderId!;
    expect(oid).toBeTruthy();
    await expect(
      confirmAppointment(pool, guest, input, { ...meta, idempotencyKey: randomUUID() }),
    ).rejects.toThrow();
    await expect(
      transitionAppointmentStatus(pool, actor, booking.body.id, 'confirmed', { requestId }),
    ).rejects.toThrow();
    let session: DepositSession;
    const provider: DepositCheckoutProvider = {
      livemode: false,
      create: async (i) => {
        expect(i.accountId).toBe(account);
        expect(i.amountMinor).toBe(8750);
        session = {
          id: sid,
          orderId: i.orderId,
          livemode: false,
          expiresAt: i.expiresAt,
          currency: i.currency,
          amountMinor: i.amountMinor,
          status: 'open',
          paymentStatus: 'unpaid',
          checkoutUrl: 'https://checkout.stripe.com/c/pay/synthetic',
          paymentIntentId: null,
          paymentVerified: false,
          refundedMinor: 0,
          disputed: false,
        };
        return session;
      },
      retrieve: async () => session,
      expire: async () => session,
    };
    expect(
      await startDepositCheckout(pool, t.tenantId, oid, t.slug, provider, requestId),
    ).toMatchObject({ amountMinor: 8750 });
    expect(
      await reconcileDepositSession(pool, t.tenantId, oid, provider, account, sid, requestId),
    ).toMatchObject({ state: 'open' });
    session = {
      ...session!,
      status: 'complete',
      paymentStatus: 'paid',
      checkoutUrl: null,
      paymentIntentId: pi,
      paymentVerified: true,
    };
    await expect(
      reconcileDepositSession(pool, other.t.tenantId, oid, provider, account, sid, requestId),
    ).rejects.toThrow('NOT_FOUND');
    await expect(
      reconcileDepositSession(pool, t.tenantId, oid, provider, 'acct_wrong', sid, requestId),
    ).rejects.toThrow('CONFLICT');
    const reconcile = () =>
      reconcileDepositSession(pool, t.tenantId, oid, provider, account, sid, requestId);
    expect(await reconcile()).toMatchObject({ state: 'paid' });
    expect(await reconcile()).toMatchObject({ state: 'paid' });
    expect(
      (await pool.query('SELECT status FROM booking.appointments WHERE id=$1', [booking.body.id]))
        .rows[0],
    ).toMatchObject({ status: 'confirmed' });
    expect(
      (
        await pool.query(
          "SELECT id FROM finance.journal_entries WHERE tenant_id=$1 AND source_type='booking.deposit.received' AND source_id=$2",
          [t.tenantId, oid],
        )
      ).rowCount,
    ).toBe(1);
    await transitionAppointmentStatus(pool, actor, booking.body.id, 'checked_in', { requestId });
    const sale = await createDepositSale(
      pool,
      actor,
      { appointmentId: booking.body.id, taxRateBps: 1600 },
      provider,
      requestId,
    );
    expect(sale).toMatchObject({
      paidMinor: 8750,
      totalMinor: 35000,
      remainingMinor: 26250,
      status: 'open',
    });
    expect(
      await createDepositSale(
        pool,
        actor,
        { appointmentId: booking.body.id, taxRateBps: 1600 },
        provider,
        requestId,
      ),
    ).toMatchObject({ id: sale.id, replayed: true });
    expect(
      (
        await pool.query(
          "SELECT id FROM sales.payments WHERE sale_id=$1 AND method='deposit_credit'",
          [sale.id],
        )
      ).rowCount,
    ).toBe(1);
    const payment = await captureSalePayment(
      pool,
      actor,
      sale.id,
      { method: 'transfer', amountMinor: 26250, tipMinor: 0, currency: 'MXN' },
      { requestId, idempotencyKey: randomUUID(), depositProvider: provider },
    );
    expect(payment).toMatchObject({ saleStatus: 'paid', paidMinor: 35000, remainingMinor: 0 });
    session = { ...session!, refundedMinor: 8750 };
    expect(await reconcile()).toMatchObject({ state: 'review' });
    expect(
      (await pool.query('SELECT paid_minor::text FROM sales.sales WHERE id=$1', [sale.id])).rows[0],
    ).toMatchObject({ paid_minor: '35000' });

    // A second appointment loses the initial Checkout response. Recover only the provider's
    // exact order, never manufacture paid data or create another Checkout.
    const secondSlot = slots.find((s) => Date.parse(s.startAt) >= Date.parse(slot.endAt))!;
    expect(secondSlot).toBeTruthy();
    const second = await confirmAppointment(
      pool,
      guest,
      { ...input, startAt: secondSlot.startAt, endAt: secondSlot.endAt },
      { ...meta, idempotencyKey: randomUUID() },
    );
    const secondOrder = second.body.depositOrderId!;
    const secondSid = 'cs_test_' + randomUUID().replace(/-/g, '');
    const secondPi = 'pi_' + randomUUID().replace(/-/g, '');
    let found = false;
    let secondSession: DepositSession;
    const refundCalls: string[] = [];
    const recovery: DepositRecoveryProvider = {
      livemode: false,
      create: async (i) => {
        secondSession = {
          ...session!,
          id: secondSid,
          orderId: i.orderId,
          expiresAt: i.expiresAt,
          status: 'open',
          paymentStatus: 'unpaid',
          checkoutUrl: 'https://checkout.stripe.com/c/pay/synthetic',
          paymentIntentId: null,
          paymentVerified: false,
          refundedMinor: 0,
          disputed: false,
        };
        throw new Error('Synthetic transport timeout after provider accepted');
      },
      findCheckout: async (merchant, order) => {
        expect(merchant).toBe(account);
        expect(order).toBe(secondOrder);
        return found ? secondSid : null;
      },
      retrieve: async (merchant, sessionId) => {
        expect(merchant).toBe(account);
        return sessionId === secondSid ? secondSession : session;
      },
      expire: async () => secondSession,
      refundFull: async (i) => {
        refundCalls.push(i.requestId);
        expect(i.accountId).toBe(account);
        expect(i.paymentIntentId).toBe(secondPi);
        expect(i.amountMinor).toBe(8750);
        const state = (
          await pool.query(
            'SELECT state,refund_request_id FROM booking.stripe_deposit_orders WHERE id=$1',
            [secondOrder],
          )
        ).rows[0];
        expect(state).toMatchObject({ state: 'review', refund_request_id: i.requestId });
        secondSession = { ...secondSession, refundPending: true };
        return { id: 're_' + secondOrder.replace(/-/g, ''), status: 'pending' };
      },
    };
    await expect(
      startDepositCheckout(pool, t.tenantId, secondOrder, t.slug, recovery, requestId),
    ).rejects.toThrow();
    await expect(
      recoverOwnerDeposit(pool, other.actor, second.body.id, recovery, requestId),
    ).rejects.toThrow('NOT_FOUND');
    expect(
      await recoverOwnerDeposit(pool, actor, second.body.id, recovery, requestId),
    ).toMatchObject({ state: 'preparing', needsProviderReview: true });
    found = true;
    secondSession = {
      ...secondSession!,
      status: 'complete',
      paymentStatus: 'paid',
      checkoutUrl: null,
      paymentIntentId: secondPi,
      paymentVerified: true,
    };
    expect(
      await recoverOwnerDeposit(pool, actor, second.body.id, recovery, requestId),
    ).toMatchObject({ state: 'paid' });
    const refund = {
      appointmentId: second.body.id,
      reason: 'customer_request' as const,
      confirmed: true as const,
    };
    await expect(
      requestDepositRefund(
        pool,
        { ...actor, reauthenticatedAt: null },
        refund,
        recovery,
        requestId,
      ),
    ).rejects.toThrow('REAUTH_REQUIRED');
    expect(await requestDepositRefund(pool, actor, refund, recovery, requestId)).toMatchObject({
      state: 'review',
    });
    expect(refundCalls).toHaveLength(1);
    expect(await requestDepositRefund(pool, actor, refund, recovery, requestId)).toMatchObject({
      state: 'review',
    });
    expect(refundCalls).toHaveLength(1);
    await expect(
      createDepositSale(
        pool,
        actor,
        { appointmentId: second.body.id, taxRateBps: 1600 },
        recovery,
        requestId,
      ),
    ).rejects.toThrow('RULE_VIOLATION');
    expect(
      (await pool.query('SELECT status FROM booking.appointments WHERE id=$1', [second.body.id]))
        .rows[0],
    ).toMatchObject({ status: 'confirmed' });
    secondSession = { ...secondSession!, refundPending: false, refundedMinor: 8750 };
    expect(
      await recoverOwnerDeposit(pool, actor, second.body.id, recovery, requestId),
    ).toMatchObject({ state: 'refunded' });
    expect(
      await recoverOwnerDeposit(pool, actor, second.body.id, recovery, requestId),
    ).toMatchObject({ state: 'refunded' });
    expect(
      (
        await pool.query(
          'SELECT status FROM booking.resource_allocations WHERE appointment_id=$1',
          [second.body.id],
        )
      ).rows[0],
    ).toMatchObject({ status: 'cancelled' });
    expect(
      (
        await pool.query(
          "SELECT id FROM finance.journal_entries WHERE tenant_id=$1 AND source_type='booking.deposit.refunded' AND source_id=$2",
          [t.tenantId, secondOrder],
        )
      ).rowCount,
    ).toBe(1);
    const due = await reconcileDueDeposits(pool, recovery, requestId);
    expect(due.checked).toBeGreaterThanOrEqual(1);
    expect(due.failed).toBe(0);
    expect((await reconcileDueDeposits(pool, recovery, requestId)).checked).toBe(0);
  });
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
