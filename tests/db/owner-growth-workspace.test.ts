import { randomUUID } from 'node:crypto';
import { beforeAll, afterAll, describe, it, expect } from 'vitest';
import type { Pool } from 'pg';
import { createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  provisionTenantOnboarding,
  ROLE_PERMISSION_TEMPLATES,
  type VerifiedActorContext,
} from '@/modules/iam';
import { getGrowthDashboard, mutateGrowth } from '@/modules/crm/application/growth-service';
import {
  requestCustomerAccess,
  verifyCustomerAccess,
  customerHistory,
  submitVerifiedVisitReview,
} from '@/modules/booking/application/customer-portal';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { resetEnvCacheForTesting } from '@/shared/config/env';

const url = process.env.DATABASE_URL;
describe.skipIf(!url || new URL(url).pathname !== '/barbetheus_ci')(
  'Growth workspace real DB and tenant isolation',
  () => {
    let pool: Pool;
    const original = process.env.BARBETHEUS_PRODUCT_PROFILE;
    beforeAll(async () => {
      process.env.BARBETHEUS_PRODUCT_PROFILE = 'legacy';
      resetEnvCacheForTesting();
      pool = createPostgresPool(url!);
      await runMigrations(pool);
    });
    afterAll(async () => {
      await pool?.end();
      if (original === undefined) delete process.env.BARBETHEUS_PRODUCT_PROFILE;
      else process.env.BARBETHEUS_PRODUCT_PROFILE = original;
      resetEnvCacheForTesting();
    });
    async function provision() {
      const t = await provisionTenantOnboarding(
        pool,
        {
          businessName: 'Synthetic growth shop',
          slug: 'test-growth-' + randomUUID().slice(0, 12),
          planCode: 'growth',
          ownerName: 'Synthetic owner',
          branchName: 'Test location',
          branchCode: 'main',
          timeZone: 'America/Tijuana',
          currency: 'MXN',
          firstServiceName: 'Synthetic service',
          firstServiceDurationMinutes: 30,
          firstServicePriceMinor: 10000,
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
      const customer = randomUUID(),
        email = randomUUID() + '@example.test',
        completed = randomUUID(),
        pending = randomUUID(),
        cancelled = randomUUID(),
        resource = randomUUID();
      await pool.query(
        'INSERT INTO crm.customers(id,tenant_id,full_name,email) VALUES($1,$2,$3,$4)',
        [customer, t.tenantId, 'Synthetic customer', email],
      );
      await pool.query(
        "INSERT INTO core.resources(id,tenant_id,branch_id,resource_type,name) VALUES($1,$2,$3,'barber','Synthetic barber')",
        [resource, t.tenantId, t.branchId],
      );
      const {
        rows: [v],
      } = await pool.query<{ id: string }>(
        'SELECT id FROM catalog.service_versions WHERE tenant_id=$1 AND service_id=$2',
        [t.tenantId, t.serviceId],
      );
      for (const [id, status, interval] of [
        [completed, 'completed', '-40 days'],
        [pending, 'pending', '2 days'],
        [cancelled, 'cancelled', '2 days'],
      ]) {
        await pool.query(
          `INSERT INTO booking.appointments(id,tenant_id,branch_id,customer_id,customer_name,status,start_at,end_at) VALUES($1,$2,$3,$4,'Synthetic customer',$5,now()+$6::interval,now()+$6::interval+interval '30 minutes')`,
          [id, t.tenantId, t.branchId, customer, status, interval],
        );
        await pool.query(
          "INSERT INTO booking.appointment_items(tenant_id,appointment_id,service_id,service_version_id,resource_id,service_name,duration_minutes,price_minor,currency) VALUES($1,$2,$3,$4,$5,'Synthetic service',30,10000,'MXN')",
          [t.tenantId, id, t.serviceId, v!.id, resource],
        );
      }
      const date = (
        await pool.query<{ day: string }>(
          "SELECT (start_at AT TIME ZONE 'America/Tijuana')::date::text AS day FROM booking.appointments WHERE id=$1",
          [cancelled],
        )
      ).rows[0]!.day;
      return { t, actor, customer, email, completed, pending, date, resource };
    }
    it('persists configured points, prevents duplicate awards, isolates customers, and identifies matching cancellations', async () => {
      const a = await provision(),
        b = await provision();
      const save = (action: Parameters<typeof mutateGrowth>[3]) =>
        mutateGrowth(pool, a.actor, a.t.branchId, action, createRequestId());
      const initial = await getGrowthDashboard(pool, a.actor, a.t.branchId);
      expect(initial.loyalty).toBeNull();
      expect(initial.offers).toEqual([]);
      expect(initial.alerts).toMatchObject({
        appointments: 1,
        cancellations: 1,
        inventory: 0,
        openSales: 0,
      });
      expect(initial.customers.map((c) => c.id)).toEqual([a.customer]);
      const sale = randomUUID(),
        refunded = randomUUID();
      for (const [saleId, status, refund] of [
        [sale, 'paid', 0],
        [refunded, 'refunded', 10440],
      ]) {
        await pool.query(
          `INSERT INTO sales.sales(id,tenant_id,branch_id,customer_id,status,currency,subtotal_minor,discount_minor,tax_minor,total_minor,paid_minor,refunded_minor,created_by_user_id,paid_at) VALUES($1,$2,$3,$4,$5,'MXN',10000,1000,1440,10440,10440,$6,$7,now())`,
          [saleId, a.t.tenantId, a.t.branchId, a.customer, status, refund, a.t.ownerUserId],
        );
        await pool.query(
          `INSERT INTO sales.sale_lines(tenant_id,sale_id,item_type,provider_resource_id,description,quantity,unit_price_minor,gross_minor,line_discount_minor,tax_rate_bps,tax_minor,line_total_minor,currency) VALUES($1,$2,'service',$3,'Synthetic service',1,10000,10000,1000,1600,1440,10440,'MXN')`,
          [a.t.tenantId, saleId, a.resource],
        );
      }
      const financial = await getGrowthDashboard(pool, a.actor, a.t.branchId);
      expect(financial.excludedSales).toBe(1);
      expect(financial.margin).toMatchObject([
        { dimension: 'barber', revenue: '9000', commission: '0' },
        { dimension: 'service', revenue: '9000', commission: '0' },
      ]);

      await expect(getGrowthDashboard(pool, a.actor, b.t.branchId)).rejects.toThrow('NOT_FOUND');
      await expect(
        getGrowthDashboard(pool, { ...a.actor, role: 'receptionist' }, a.t.branchId),
      ).rejects.toThrow('FORBIDDEN');
      await save({
        action: 'loyalty-settings',
        enabled: true,
        pointsPerVisit: 10,
        rewardPoints: 10,
        rewardName: 'Synthetic reward',
      });
      await Promise.all([
        save({ action: 'earn', appointmentId: a.completed }),
        save({ action: 'earn', appointmentId: a.completed }),
      ]);
      await expect(save({ action: 'earn', appointmentId: a.pending })).rejects.toThrow('NOT_FOUND');
      await expect(save({ action: 'earn', appointmentId: b.completed })).rejects.toThrow(
        'NOT_FOUND',
      );
      let dashboard = await getGrowthDashboard(pool, a.actor, a.t.branchId);
      expect(dashboard.customers[0]?.points).toBe(10);
      expect(dashboard.eligibleVisits).toEqual([]);
      const operationId = randomUUID();
      await save({ action: 'redeem', customerId: a.customer, operationId });
      await save({ action: 'redeem', customerId: a.customer, operationId });
      await expect(
        save({ action: 'redeem', customerId: a.customer, operationId: randomUUID() }),
      ).rejects.toThrow('RULE_VIOLATION');
      await expect(
        save({ action: 'redeem', customerId: b.customer, operationId: randomUUID() }),
      ).rejects.toThrow('NOT_FOUND');
      await save({
        action: 'membership-offer',
        name: 'Synthetic monthly offer',
        credits: 3,
        priceMinor: 50000,
      });
      await expect(
        save({
          action: 'membership-offer',
          name: 'Synthetic monthly offer',
          credits: 3,
          priceMinor: 50000,
        }),
      ).rejects.toThrow('CONFLICT');
      await save({
        action: 'waitlist-add',
        customerId: a.customer,
        serviceId: a.t.serviceId,
        date: a.date,
      });
      await expect(
        save({
          action: 'waitlist-add',
          customerId: a.customer,
          serviceId: a.t.serviceId,
          date: a.date,
        }),
      ).rejects.toThrow('CONFLICT');
      await expect(
        save({
          action: 'waitlist-add',
          customerId: b.customer,
          serviceId: a.t.serviceId,
          date: a.date,
        }),
      ).rejects.toThrow('CONFLICT');
      dashboard = await getGrowthDashboard(pool, a.actor, a.t.branchId);
      expect(dashboard.customers[0]?.points).toBe(0);
      expect(dashboard.offers).toMatchObject([{ credits: 3, priceMinor: '50000' }]);
      expect(dashboard.memberships).toEqual([]);
      expect(dashboard.waitlist).toMatchObject([
        { customer: 'Synthetic customer', cancellations: 1 },
      ]);
      const other = await getGrowthDashboard(pool, b.actor, b.t.branchId);
      expect(other.loyalty).toBeNull();
      expect(other.offers).toEqual([]);
      expect(other.waitlist).toEqual([]);
      await withTenantTransaction(
        pool,
        { tenantId: b.actor.tenantId, userId: b.actor.userId },
        async (c) => {
          expect(
            (
              await c.query('SELECT * FROM crm.loyalty_program_settings WHERE tenant_id=$1', [
                a.t.tenantId,
              ])
            ).rows,
          ).toEqual([]);
          expect(
            (
              await c.query('SELECT * FROM crm.membership_offers WHERE tenant_id=$1', [
                a.t.tenantId,
              ])
            ).rows,
          ).toEqual([]);
        },
      );
      await save({ action: 'waitlist-cancel', entryId: dashboard.waitlist[0]!.id });
      await save({ action: 'archive-offer', offerId: dashboard.offers[0]!.id });
      dashboard = await getGrowthDashboard(pool, a.actor, a.t.branchId);
      expect(dashboard.waitlist).toEqual([]);
      expect(dashboard.offers).toEqual([]);
    });
    it('accepts private feedback exactly once from the verified customer, not another customer or tenant', async () => {
      const a = await provision(),
        b = await provision();
      let code = '';
      const sender = {
        sendEmail: async (input: { textBody: string }) => {
          code = input.textBody.split('\n').at(-1)!;
          return {
            outcome: 'sent' as const,
            providerMessageId: 'test-provider-id',
            errorDetail: null,
          };
        },
      };
      await requestCustomerAccess(pool, a.t.slug, a.email, null, sender);
      const token = await verifyCustomerAccess(
        pool,
        a.t.slug,
        code,
        'Synthetic!' + randomUUID(),
        null,
      );
      await requestCustomerAccess(pool, a.t.slug, randomUUID() + '@example.test', null, sender);
      const outsider = await verifyCustomerAccess(
        pool,
        a.t.slug,
        code,
        'Synthetic!' + randomUUID(),
        null,
      );
      const review = { appointmentId: a.completed, rating: 5, comment: 'Synthetic feedback' };
      expect(
        (await customerHistory(pool, a.t.slug, token)).find((v) => v.id === a.completed)?.canReview,
      ).toBe(true);
      await expect(
        submitVerifiedVisitReview(pool, a.t.slug, outsider, review, createRequestId()),
      ).rejects.toThrow('RULE_VIOLATION');
      await expect(
        submitVerifiedVisitReview(
          pool,
          a.t.slug,
          token,
          { ...review, appointmentId: a.pending },
          createRequestId(),
        ),
      ).rejects.toThrow('RULE_VIOLATION');
      await expect(
        submitVerifiedVisitReview(pool, b.t.slug, token, review, createRequestId()),
      ).rejects.toThrow('UNAUTHORIZED');
      await Promise.all([
        submitVerifiedVisitReview(pool, a.t.slug, token, review, createRequestId()),
        submitVerifiedVisitReview(pool, a.t.slug, token, review, createRequestId()),
      ]);
      expect(
        (await customerHistory(pool, a.t.slug, token)).find((v) => v.id === a.completed)?.canReview,
      ).toBe(false);
      expect((await getGrowthDashboard(pool, a.actor, a.t.branchId)).reviews).toMatchObject([
        { rating: 5, comment: 'Synthetic feedback' },
      ]);
      expect((await getGrowthDashboard(pool, b.actor, b.t.branchId)).reviews).toEqual([]);
      expect(
        (
          await pool.query(
            'SELECT published,verified_customer FROM booking.post_visit_reviews WHERE tenant_id=$1 AND appointment_id=$2',
            [a.t.tenantId, a.completed],
          )
        ).rows,
      ).toEqual([{ published: false, verified_customer: true }]);
    });
  },
);
