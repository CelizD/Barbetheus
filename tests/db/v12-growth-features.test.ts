import { randomUUID } from 'node:crypto';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as clientMembershipsPost } from '@/app/api/v1/client-memberships/route';
import {
  GET as cronDispatchGet,
  POST as cronDispatchPost,
} from '@/app/api/v1/cron/dispatch-outbox/route';
import { POST as giftCardRedeemPost } from '@/app/api/v1/gift-cards/[giftCardId]/redeem/route';
import { POST as giftCardsPost } from '@/app/api/v1/gift-cards/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { POST as promotionsEvaluatePost } from '@/app/api/v1/promotions/evaluate/route';
import { POST as reviewsPost } from '@/app/api/v1/reviews/route';
import { POST as waitlistOfferPost } from '@/app/api/v1/waitlist/[entryId]/offer/route';
import { POST as waitlistPost } from '@/app/api/v1/waitlist/route';
import type { VerifiedActorContext } from '@/modules/iam';
import {
  cancelClientMembership,
  consumeClientMembershipCredit,
  createPromotion,
} from '@/modules/sales';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import type { RequestId, TenantId, UserId } from '@/shared/kernel/ids';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);
const TEST_CRON_SECRET = 'cron-secret-barbetheus-v12-test-0001';

describe.skipIf(!RUN_DB_TESTS)(
  'v1.2 Growth Suite (Onboarding, Commercial, Waitlist/Reviews, Cron & RLS)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];

    const slugA = `v12-alpha-${randomUUID().slice(0, 8)}`;
    const slugB = `v12-beta-${randomUUID().slice(0, 8)}`;

    let tenantA = '';
    let userA = '';
    let tokenA = '';
    let branchA = '';
    let serviceA = '';
    let tenantB = '';

    beforeAll(async () => {
      process.env.CRON_SECRET = TEST_CRON_SECRET;
      resetEnvCacheForTesting();
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      delete process.env.CRON_SECRET;
      resetEnvCacheForTesting();
      if (pool && createdTenantIds.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query(
            'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
          );
          await client.query(
            'ALTER TABLE sales.gift_card_transactions DISABLE TRIGGER trg_sales_gift_card_transactions_immutable',
          );
          await client.query(
            'ALTER TABLE crm.client_membership_usages DISABLE TRIGGER trg_crm_client_membership_usages_immutable',
          );

          await client.query(
            'DELETE FROM booking.post_visit_reviews WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query(
            'DELETE FROM booking.waitlist_entries WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query('DELETE FROM booking.appointments WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM core.resources WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query(
            'DELETE FROM crm.client_membership_usages WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query(
            'DELETE FROM crm.client_memberships WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query('DELETE FROM crm.customers WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query(
            'DELETE FROM sales.gift_card_transactions WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query('DELETE FROM sales.gift_cards WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM catalog.promotions WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query(
            'DELETE FROM catalog.service_branches WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query(
            'DELETE FROM catalog.service_versions WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query('DELETE FROM catalog.services WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM core.portal_branding WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM audit.outbox_events WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM iam.auth_sessions WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM iam.memberships WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM iam.role_permissions WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM iam.roles WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          if (createdUserIds.length > 0) {
            await client.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
              createdUserIds,
            ]);
          }

          await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
          await client.query(
            'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
          );
          await client.query(
            'ALTER TABLE sales.gift_card_transactions ENABLE TRIGGER trg_sales_gift_card_transactions_immutable',
          );
          await client.query(
            'ALTER TABLE crm.client_membership_usages ENABLE TRIGGER trg_crm_client_membership_usages_immutable',
          );
        } finally {
          client.release();
        }
      }
      if (pool) await pool.end();
      await closeAppPostgresPool();
    });

    function authHeaders(idemKey?: string): HeadersInit {
      return {
        Authorization: `Bearer ${tokenA}`,
        'X-Tenant-Id': tenantA,
        'Content-Type': 'application/json',
        ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
      };
    }

    it('provisions two independent barbershop tenants via POST /api/v1/onboarding and rejects duplicate slug', async () => {
      const resA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería Alpha',
            slug: slugA,
            ownerName: 'Ana Owner',
            branchName: 'Sucursal Norte',
            branchCode: 'norte',
            timeZone: 'America/Mexico_City',
            currency: 'MXN',
            firstServiceName: 'Corte Clásico',
            firstServiceDurationMinutes: 45,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(resA.status).toBe(201);
      const bodyA = (await resA.json()) as {
        data: {
          tenantId: string;
          ownerUserId: string;
          branchId: string;
          serviceId: string;
          sessionToken: string;
          publicPortalPath: string;
        };
      };
      tenantA = bodyA.data.tenantId;
      userA = bodyA.data.ownerUserId;
      tokenA = bodyA.data.sessionToken;
      await enrollOwnerMfa(tokenA, bodyA.data.tenantId);
      branchA = bodyA.data.branchId;
      serviceA = bodyA.data.serviceId;
      createdTenantIds.push(tenantA);
      createdUserIds.push(userA);
      expect(bodyA.data.publicPortalPath).toBe(`/book/${slugA}`);

      // Duplicate slug returns 409 CONFLICT
      const dupRes = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Dup',
            slug: slugA,
            ownerName: 'Otro',
            branchName: 'Sucursal B',
            branchCode: 'b1',
            firstServiceName: 'Corte',
          }),
        }),
      );
      expect(dupRes.status).toBe(409);

      // Second tenant for T-RLS isolation check
      const resB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería Beta',
            slug: slugB,
            ownerName: 'Beto Owner',
            branchName: 'Sucursal Sur',
            branchCode: 'sur',
            firstServiceName: 'Barba',
          }),
        }),
      );
      expect(resB.status).toBe(201);
      const bodyB = (await resB.json()) as { data: { tenantId: string; ownerUserId: string } };
      tenantB = bodyB.data.tenantId;
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);
    });

    it('T-BR-056: issues gift card, redeems idempotently, and blocks over-balance redemption', async () => {
      const issueRes = await giftCardsPost(
        new Request('http://localhost/api/v1/gift-cards', {
          method: 'POST',
          headers: authHeaders('idem-gc-issue-0001'),
          body: JSON.stringify({
            code: 'GIFT-2026-01',
            initialAmountMinor: 50_000,
            currency: 'MXN',
          }),
        }),
      );
      expect(issueRes.status).toBe(201);
      const issued = (await issueRes.json()) as { data: { id: string; balanceMinor: number } };
      expect(issued.data.balanceMinor).toBe(50_000);

      const redeem1 = await giftCardRedeemPost(
        new Request(`http://localhost/api/v1/gift-cards/${issued.data.id}/redeem`, {
          method: 'POST',
          headers: authHeaders('idem-gc-redeem-0001'),
          body: JSON.stringify({ amountMinor: 20_000 }),
        }),
        { params: Promise.resolve({ giftCardId: issued.data.id }) },
      );
      expect(redeem1.status).toBe(201);
      const r1 = (await redeem1.json()) as { data: { balanceMinor: number; replayed: boolean } };
      expect(r1.data).toMatchObject({ balanceMinor: 30_000, replayed: false });

      // Idempotent replay with same key
      const redeemReplay = await giftCardRedeemPost(
        new Request(`http://localhost/api/v1/gift-cards/${issued.data.id}/redeem`, {
          method: 'POST',
          headers: authHeaders('idem-gc-redeem-0001'),
          body: JSON.stringify({ amountMinor: 20_000 }),
        }),
        { params: Promise.resolve({ giftCardId: issued.data.id }) },
      );
      expect(redeemReplay.status).toBe(200);
      expect(redeemReplay.headers.get('X-Idempotent-Replayed')).toBe('true');

      // Over-balance blocked
      const overRes = await giftCardRedeemPost(
        new Request(`http://localhost/api/v1/gift-cards/${issued.data.id}/redeem`, {
          method: 'POST',
          headers: authHeaders('idem-gc-redeem-0002'),
          body: JSON.stringify({ amountMinor: 40_000 }),
        }),
        { params: Promise.resolve({ giftCardId: issued.data.id }) },
      );
      expect(overRes.status).toBe(422);
    });

    it('T-BR-057: evaluates promotions and picks the single highest non-stackable discount', async () => {
      const actor: VerifiedActorContext = {
        tenantId: tenantA as TenantId,
        userId: userA as UserId,
        sessionId: randomUUID(),
        role: 'owner',
        permissions: new Set(['sales.write', 'sales.read', 'catalog.manage', 'loyalty.manage']),
        mfaVerifiedAt: new Date(),
        reauthenticatedAt: new Date(),
      };

      await createPromotion(
        pool,
        actor,
        {
          code: 'PROMO10',
          name: '10% Off',
          discountType: 'percentage_bps',
          discountValue: 1000,
          currency: 'MXN',
          stackable: false,
          minSubtotalMinor: 10_000,
        },
        { requestId: 'req-promo-1' as RequestId },
      );
      await createPromotion(
        pool,
        actor,
        {
          code: 'FIXED50',
          name: '50 MXN Off',
          discountType: 'fixed_minor',
          discountValue: 5_000,
          currency: 'MXN',
          stackable: false,
          minSubtotalMinor: 10_000,
        },
        { requestId: 'req-promo-2' as RequestId },
      );

      const evalRes = await promotionsEvaluatePost(
        new Request('http://localhost/api/v1/promotions/evaluate', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            subtotalMinor: 35_000,
            currency: 'MXN',
            codes: ['PROMO10', 'FIXED50'],
          }),
        }),
      );
      expect(evalRes.status).toBe(200);
      const evalBody = (await evalRes.json()) as {
        data: {
          appliedCodes: string[];
          totalDiscountMinor: number;
          netSubtotalMinor: number;
        };
      };
      expect(evalBody.data.appliedCodes).toEqual(['FIXED50']);
      expect(evalBody.data.totalDiscountMinor).toBe(5_000);
      expect(evalBody.data.netSubtotalMinor).toBe(30_000);
    });

    it('T-BR-058: creates client membership, consumes credit, and preserves usage history after cancel', async () => {
      const customerId = randomUUID();
      await pool.query(
        `INSERT INTO crm.customers (id, tenant_id, full_name, status)
       VALUES ($1, $2, 'Luis Frecuente', 'active')`,
        [customerId, tenantA],
      );

      const createRes = await clientMembershipsPost(
        new Request('http://localhost/api/v1/client-memberships', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            customerId,
            planName: 'Club Mensual 4 Cortes',
            monthlyCredits: 4,
            priceMinor: 99_900,
            currency: 'MXN',
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = (await createRes.json()) as {
        data: { id: string; remainingCredits: number; status: string };
      };
      expect(created.data.remainingCredits).toBe(4);

      const actor: VerifiedActorContext = {
        tenantId: tenantA as TenantId,
        userId: userA as UserId,
        sessionId: randomUUID(),
        role: 'owner',
        permissions: new Set(['loyalty.manage']),
        mfaVerifiedAt: new Date(),
        reauthenticatedAt: new Date(),
      };

      const used = await consumeClientMembershipCredit(pool, actor, created.data.id, 1);
      expect(used.remainingCredits).toBe(3);

      const cancelled = await cancelClientMembership(pool, actor, created.data.id);
      expect(cancelled.status).toBe('cancelled');

      const usageCount = await pool.query<{ cnt: string }>(
        `SELECT count(*)::text AS cnt FROM crm.client_membership_usages WHERE membership_id = $1`,
        [created.data.id],
      );
      expect(Number(usageCount.rows[0]!.cnt)).toBe(1);
    });

    it('handles waitlist offer -> outbox event, post-visit review, and CRON_SECRET-protected dispatch', async () => {
      const wlRes = await waitlistPost(
        new Request('http://localhost/api/v1/waitlist', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            branchId: branchA,
            serviceId: serviceA,
            customerName: 'Mario Espera',
            contactMasked: '+52***5678',
            preferredDate: '2026-12-20',
          }),
        }),
      );
      expect(wlRes.status).toBe(201);
      const wl = (await wlRes.json()) as { data: { id: string; status: string } };

      const offerRes = await waitlistOfferPost(
        new Request(`http://localhost/api/v1/waitlist/${wl.data.id}/offer`, {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            offerTtlMinutes: 30,
            slotStartUtc: '2026-12-20T16:00:00.000Z',
          }),
        }),
        { params: Promise.resolve({ entryId: wl.data.id }) },
      );
      expect(offerRes.status).toBe(200);

      // Seed a completed appointment to submit a post-visit review
      const appointmentId = randomUUID();
      await pool.query(
        `INSERT INTO booking.appointments (
         id, tenant_id, branch_id, customer_name, start_at, end_at, status
       )
       VALUES ($1, $2, $3, 'Mario Espera', '2026-12-10T16:00:00Z', '2026-12-10T16:45:00Z', 'completed')`,
        [appointmentId, tenantA, branchA],
      );

      const revRes = await reviewsPost(
        new Request('http://localhost/api/v1/reviews', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({
            appointmentId,
            rating: 5,
            comment: 'Excelente corte y puntualidad',
          }),
        }),
      );
      expect(revRes.status).toBe(201);

      // Cron auth: 401 without secret
      const unauthCron = await cronDispatchGet(
        new Request('http://localhost/api/v1/cron/dispatch-outbox', { method: 'GET' }),
      );
      expect(unauthCron.status).toBe(401);

      // Cron auth: 200 with valid CRON_SECRET dispatches pending waitlist outbox event
      const okCron = await cronDispatchPost(
        new Request('http://localhost/api/v1/cron/dispatch-outbox', {
          method: 'POST',
          headers: { Authorization: `Bearer ${TEST_CRON_SECRET}` },
        }),
      );
      expect(okCron.status).toBe(200);
      const cronBody = (await okCron.json()) as {
        data: { claimed: number; settledNonMessage: number };
      };
      expect(cronBody.data.claimed).toBeGreaterThanOrEqual(1);
      // waitlist.offer is not a message event: it is settled, not silently marked as delivered
      expect(cronBody.data.settledNonMessage).toBeGreaterThanOrEqual(1);
    });

    it('T-RLS: isolates all 7 new v1.2 tables between Tenant A and Tenant B under barbetheus_app', async () => {
      const tables = [
        'sales.gift_cards',
        'sales.gift_card_transactions',
        'catalog.promotions',
        'crm.client_memberships',
        'crm.client_membership_usages',
        'booking.waitlist_entries',
        'booking.post_visit_reviews',
      ];

      for (const table of tables) {
        const countA = await withTenantTransaction(
          pool,
          { tenantId: tenantA as TenantId, userId: userA as UserId },
          async (client) => {
            const r = await client.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM ${table}`,
            );
            return Number(r.rows[0]!.cnt);
          },
        );
        expect(countA, `Tenant A should see rows in ${table}`).toBeGreaterThanOrEqual(1);

        const countB = await withTenantTransaction(
          pool,
          { tenantId: tenantB as TenantId, userId: userA as UserId },
          async (client) => {
            const r = await client.query<{ cnt: string }>(
              `SELECT count(*)::text AS cnt FROM ${table}`,
            );
            return Number(r.rows[0]!.cnt);
          },
        );
        expect(countB, `Tenant B must see 0 rows in ${table}`).toBe(0);
      }
    });
  },
);
