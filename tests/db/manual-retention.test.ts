import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { POST as listRoute } from '@/app/api/v1/customers/retention/route';
import { PUT as settingsRoute } from '@/app/api/v1/customers/retention/settings/route';
import { PUT as preferenceRoute } from '@/app/api/v1/customers/retention/preference/route';
import { POST as actionRoute } from '@/app/api/v1/customers/retention/action/route';
import {
  provisionTenantOnboarding,
  ROLE_PERMISSION_TEMPLATES,
  type VerifiedActorContext,
} from '@/modules/iam';
import {
  getRetentionDashboard,
  performRetentionAction,
  setRetentionPreference,
} from '@/modules/crm';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import type { RetentionDashboard } from '@/modules/crm/domain/retention';
import { enrollOwnerMfa } from './helpers/mfa';

const url = process.env.DATABASE_URL;
const disposable = url && new URL(url).pathname === '/barbetheus_ci';

describe.skipIf(!disposable)(
  'Manual retention: real PostgreSQL, consent, API and tenant isolation',
  () => {
    let pool: Pool;
    const originalProfile = process.env.BARBETHEUS_PRODUCT_PROFILE;
    beforeAll(async () => {
      process.env.BARBETHEUS_PRODUCT_PROFILE = 'legacy';
      resetEnvCacheForTesting();
      pool = createPostgresPool(url!);
      await runMigrations(pool);
    });
    afterAll(async () => {
      await pool?.end();
      await closeAppPostgresPool();
      if (originalProfile === undefined) delete process.env.BARBETHEUS_PRODUCT_PROFILE;
      else process.env.BARBETHEUS_PRODUCT_PROFILE = originalProfile;
      resetEnvCacheForTesting();
    });
    async function provision() {
      const t = await provisionTenantOnboarding(
        pool,
        {
          businessName: 'Synthetic retention shop',
          slug: 'test-retention-' + randomUUID().slice(0, 12),
          planCode: 'growth',
          ownerName: 'Synthetic owner',
          branchName: 'Test location',
          branchCode: 'main',
          timeZone: 'America/Tijuana',
          currency: 'MXN',
          firstServiceName: 'Haircut',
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
      const resource = randomUUID(),
        version = (
          await pool.query<{ id: string }>(
            'SELECT id FROM catalog.service_versions WHERE tenant_id=$1 AND service_id=$2',
            [t.tenantId, t.serviceId],
          )
        ).rows[0]!.id;
      await pool.query(
        "INSERT INTO core.resources(id,tenant_id,branch_id,resource_type,name) VALUES($1,$2,$3,'barber','Synthetic barber')",
        [resource, t.tenantId, t.branchId],
      );
      await enrollOwnerMfa(t.sessionToken, t.tenantId);
      const headers = {
        authorization: 'Bearer ' + t.sessionToken,
        'x-tenant-id': t.tenantId,
        'content-type': 'application/json',
      };
      const request = (suffix: string, body: unknown, method = 'POST') =>
        new Request('http://localhost/api/v1/customers/retention' + suffix, {
          method,
          headers,
          body: JSON.stringify(body),
        });
      async function customer(name: string, phone: string | null = null, consent = false) {
        const id = randomUUID();
        await pool.query(
          'INSERT INTO crm.customers(id,tenant_id,full_name,phone) VALUES($1,$2,$3,$4)',
          [id, t.tenantId, name, phone],
        );
        if (consent)
          await pool.query(
            "INSERT INTO crm.consents(tenant_id,customer_id,channel,purpose,granted,evidence_source) VALUES($1,$2,'whatsapp','marketing',true,'test_consent')",
            [t.tenantId, id],
          );
        return id;
      }
      async function visit(id: string, daysAgo: number, status = 'completed', qualifying = true) {
        const appointment = randomUUID();
        await pool.query(
          "INSERT INTO booking.appointments(id,tenant_id,branch_id,customer_id,customer_name,status,start_at,end_at) VALUES($1,$2,$3,$4,'Synthetic client',$5,now()-make_interval(days=>$6::int),now()-make_interval(days=>$6::int)+interval '30 minutes')",
          [appointment, t.tenantId, t.branchId, id, status, daysAgo],
        );
        if (qualifying)
          await pool.query(
            "INSERT INTO booking.appointment_items(tenant_id,appointment_id,service_id,service_version_id,resource_id,service_name,duration_minutes,price_minor,currency) VALUES($1,$2,$3,$4,$5,'Haircut',30,10000,'MXN')",
            [t.tenantId, appointment, t.serviceId, version, resource],
          );
        return appointment;
      }
      async function dashboard(body: unknown = {}) {
        const res = await listRoute(request('', body));
        expect(res.status).toBe(200);
        return ((await res.json()) as { data: RetentionDashboard }).data;
      }
      return { t, actor, request, customer, visit, dashboard };
    }
    it('tracks only completed selected services, honors consent and intervals, and persists self-confirmed contact/snooze', async () => {
      const a = await provision(),
        b = await provision();
      const a1 = await a.customer('Synthetic A', '+525500000001', true),
        a2 = await a.customer('Synthetic B'),
        a3 = await a.customer('Synthetic C', '+525500000003', true);
      const future = await a.customer('Synthetic future', '+525500000004', true),
        cancelled = await a.customer('Synthetic cancelled', '+525500000005', true);
      const soon = await a.customer('Synthetic soon', '+525500000006', true),
        otherService = await a.customer('Synthetic noncut', '+525500000007', true);
      const visit = await a.visit(a1, 35);
      await a.visit(a1, 2, 'cancelled');
      await a.visit(a2, 35);
      const visit3 = await a.visit(a3, 20);
      await a.visit(future, 40);
      await a.visit(future, -3, 'confirmed');
      await a.visit(cancelled, 45, 'cancelled');
      await a.visit(soon, 28);
      await a.visit(otherService, 50, 'completed', false);
      const outsider = await b.customer('Synthetic other tenant', '+525500000009', true);
      const otherVisit = await b.visit(outsider, 45);
      expect((await a.dashboard()).settings.enabled).toBe(false);
      expect((await a.dashboard()).alerts).toEqual([]);
      const config = { enabled: true, intervalDays: 30, serviceIds: [a.t.serviceId] };
      expect(
        (
          await settingsRoute(
            a.request('/settings', { ...config, serviceIds: [b.t.serviceId] }, 'PUT'),
          )
        ).status,
      ).toBe(422);
      expect((await settingsRoute(a.request('/settings', config, 'PUT'))).status).toBe(200);
      expect(
        (
          await settingsRoute(
            b.request('/settings', { ...config, serviceIds: [b.t.serviceId] }, 'PUT'),
          )
        ).status,
      ).toBe(200);
      const prefer = {
        customerId: a3,
        intervalDays: 15,
        expectedVersion: 1,
        marketingConsent: true,
        consentConfirmed: false,
      };
      expect((await preferenceRoute(a.request('/preference', prefer, 'PUT'))).status).toBe(200);
      let d = await a.dashboard();
      expect(d.counts).toMatchObject({ pending: 2, soon: 1, blocked: 1, contacted: 0, snoozed: 0 });
      expect(d.alerts.map((v) => v.id)).not.toContain(outsider);
      expect(d.alerts.map((v) => v.id)).not.toContain(future);
      expect(d.alerts.map((v) => v.id)).not.toContain(cancelled);
      expect(d.alerts.map((v) => v.id)).not.toContain(otherService);
      expect(d.alerts.find((v) => v.id === a1)?.appointmentId).toBe(visit);
      expect(d.alerts.find((v) => v.id === a3)?.recommendedInterval).toBe(15);
      const prepare = { action: 'prepare', customerId: a1, appointmentId: visit };
      const prepared = await actionRoute(a.request('/action', prepare));
      expect(prepared.status).toBe(200);
      expect((await prepared.json()).data).toMatchObject({
        phone: '525500000001',
        message: expect.stringContaining('Synthetic'),
      });
      expect((await a.dashboard()).counts.contacted).toBe(0);
      expect(
        (
          await actionRoute(
            a.request('/action', { ...prepare, customerId: outsider, appointmentId: otherVisit }),
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await actionRoute(
            a.request('/action', {
              ...prepare,
              customerId: a2,
              appointmentId: d.alerts.find((v) => v.id === a2)!.appointmentId,
            }),
          )
        ).status,
      ).toBe(422);
      expect(
        (
          await actionRoute(
            a.request('/action', { ...prepare, action: 'contacted', confirmed: false }),
          )
        ).status,
      ).toBe(400);
      const confirm = { ...prepare, action: 'contacted', confirmed: true };
      expect((await actionRoute(a.request('/action', confirm))).status).toBe(200);
      expect((await actionRoute(a.request('/action', confirm))).status).toBe(200);
      expect(
        (
          await actionRoute(
            a.request('/action', {
              action: 'snooze',
              customerId: a3,
              appointmentId: visit3,
              days: 7,
            }),
          )
        ).status,
      ).toBe(200);
      d = await a.dashboard();
      expect(d.counts).toMatchObject({ pending: 0, soon: 1, blocked: 1, contacted: 1, snoozed: 1 });
      expect((await a.dashboard({ filter: 'contacted' })).alerts.map((v) => v.id)).toEqual([a1]);
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM crm.retention_followups WHERE tenant_id=$1',
            [a.t.tenantId],
          )
        ).rows[0]?.count,
      ).toBe(2);
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM messaging.messages WHERE tenant_id=$1',
            [a.t.tenantId],
          )
        ).rows[0]?.count,
      ).toBe(0);
      await a.visit(a1, 1);
      expect((await a.dashboard()).alerts.map((v) => v.id)).not.toContain(a1);
      expect((await actionRoute(a.request('/action', prepare))).status).toBe(409);
      // Consent is not borrowed from transactional notices. A fresh number requires fresh explicit consent.
      await pool.query(
        "INSERT INTO crm.consents(tenant_id,customer_id,channel,purpose,granted,evidence_source) VALUES($1,$2,'whatsapp','transactional',true,'test_consent')",
        [a.t.tenantId, a2],
      );
      expect((await a.dashboard()).counts.blocked).toBe(1);
      const p = {
        customerId: a2,
        intervalDays: null,
        expectedVersion: 1,
        phone: '+525500000002',
        marketingConsent: true,
        consentConfirmed: false,
      };
      expect((await preferenceRoute(a.request('/preference', p, 'PUT'))).status).toBe(422);
      expect(
        (await preferenceRoute(a.request('/preference', { ...p, consentConfirmed: true }, 'PUT')))
          .status,
      ).toBe(200);
      expect((await a.dashboard()).counts.blocked).toBe(0);
      await pool.query(
        "UPDATE crm.customers SET phone='+525500000008' WHERE tenant_id=$1 AND id=$2",
        [a.t.tenantId, a2],
      );
      expect((await a.dashboard()).counts.blocked).toBe(1);
      await pool.query(
        "UPDATE crm.customers SET status='anonymized',full_name='ANONYMIZED',phone=NULL WHERE tenant_id=$1 AND id=$2",
        [a.t.tenantId, a3],
      );
      expect(
        (await pool.query('SELECT retention_interval_days FROM crm.customers WHERE id=$1', [a3]))
          .rows[0]?.retention_interval_days,
      ).toBeNull();
      expect(
        (
          await pool.query(
            'SELECT count(*)::int AS count FROM crm.retention_followups WHERE customer_id=$1',
            [a3],
          )
        ).rows[0]?.count,
      ).toBe(0);
      await expect(
        getRetentionDashboard(
          pool,
          { ...a.actor, role: 'receptionist' },
          { view: 'alerts', filter: 'all', query: '' },
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        getRetentionDashboard(
          pool,
          { ...a.actor, apiKeyId: randomUUID() },
          { view: 'alerts', filter: 'all', query: '' },
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(
        setRetentionPreference(pool, b.actor, { ...prefer }, createRequestId()),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(
        performRetentionAction(
          pool,
          b.actor,
          { action: 'prepare', customerId: a1, appointmentId: visit },
          createRequestId(),
          'es',
        ),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
      const cross = await withTenantTransaction(
        pool,
        { tenantId: a.actor.tenantId, userId: a.actor.userId },
        (c) => c.query('SELECT * FROM crm.retention_settings WHERE tenant_id=$1', [b.t.tenantId]),
      );
      expect(cross.rowCount).toBe(0);
      const unscoped = await withUnscopedAppTransaction(pool, (c) =>
        c.query('SELECT * FROM crm.retention_followups'),
      );
      expect(unscoped.rowCount).toBe(0);
      const tables = await pool.query<{ relforcerowsecurity: boolean }>(
        "SELECT relforcerowsecurity FROM pg_class WHERE relname IN ('retention_settings','retention_services','retention_followups')",
      );
      expect(tables.rows).toHaveLength(3);
      expect(tables.rows.every((row) => row.relforcerowsecurity)).toBe(true);
    });
  },
);
