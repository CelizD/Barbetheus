import { randomUUID } from 'node:crypto';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import {
  DELETE as customRolesDelete,
  GET as customRolesGet,
  POST as customRolesPost,
} from '@/app/api/v1/iam/custom-roles/route';
import { GET as campaignsGet, POST as campaignsPost } from '@/app/api/v1/marketing/campaigns/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as marketplaceGet } from '@/app/api/v1/public/marketplace/route';
import { POST as impersonatePost } from '@/app/api/v1/superadmin/impersonate/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 6 DB & T-RLS: Custom Roles, Impersonation Guard, A/B Campaigns & Public Marketplace (Migration 0026)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];
    const suffix = randomUUID().slice(0, 8);

    let tenantA = '';
    let slugA = '';
    let tokenA = '';
    let tenantB = '';
    let tokenB = '';

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      if (pool && createdTenantIds.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          for (const tid of createdTenantIds) {
            await client.query('DELETE FROM messaging.marketing_campaigns WHERE tenant_id = $1', [
              tid,
            ]);
            await client.query(
              'DELETE FROM iam.impersonation_sessions WHERE target_tenant_id = $1',
              [tid],
            );
            await client.query('DELETE FROM iam.custom_roles WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM audit.events WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.portal_branding WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.branches WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.tenants WHERE id = $1', [tid]);
          }
          for (const uid of createdUserIds) {
            await client.query('DELETE FROM iam.users_profile WHERE id = $1', [uid]);
          }
          await client.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
          await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
        } finally {
          client.release();
        }
      }
      await closeAppPostgresPool();
      if (pool) await pool.end();
    });

    it('provisions Tenant A & Tenant B via onboarding', async () => {
      slugA = `wave6-a-${suffix}`;
      const resA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            businessName: `Barbería Wave6 A ${suffix}`,
            slug: slugA,
            ownerName: 'Dueño Wave6 A',
            branchName: 'Sucursal Norte',
            branchCode: 'suc-norte',
            firstServiceName: 'Corte Clásico',
            firstServicePriceMinor: 35000,
            firstServiceDurationMinutes: 35,
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
          }),
        }),
      );
      expect(resA.status).toBe(201);
      const bodyA = (await resA.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      tokenA = bodyA.data.sessionToken;
      await enrollOwnerMfa(tokenA, bodyA.data.tenantId);
      createdTenantIds.push(tenantA);
      createdUserIds.push(bodyA.data.ownerUserId);

      const resB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            businessName: `Barbería Wave6 B ${suffix}`,
            slug: `wave6-b-${suffix}`,
            ownerName: 'Dueño Wave6 B',
            branchName: 'Sucursal Sur',
            branchCode: 'suc-sur',
            firstServiceName: 'Fade Clásico',
            firstServicePriceMinor: 32000,
            firstServiceDurationMinutes: 30,
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
          }),
        }),
      );
      expect(resB.status).toBe(201);
      const bodyB = (await resB.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantB = bodyB.data.tenantId;
      tokenB = bodyB.data.sessionToken;
      await enrollOwnerMfa(tokenB, bodyB.data.tenantId);
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);
    });

    it('creates, isolates (T-RLS), and deletes tenant custom roles', async () => {
      const createRes = await customRolesPost(
        new Request('http://localhost/api/v1/iam/custom-roles', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
            'x-tenant-id': tenantA,
          },
          body: JSON.stringify({
            roleName: 'Cajero Senior',
            description: 'Puede operar caja y ver reportes básicos',
            permissions: ['sales.read', 'sales.write', 'cash.operate'],
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = await createRes.json();
      expect(created.data.item.roleName).toBe('Cajero Senior');

      // Tenant B must not see Tenant A's custom role
      const listB = await customRolesGet(
        new Request('http://localhost/api/v1/iam/custom-roles', {
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantB },
        }),
      );
      expect(listB.status).toBe(200);
      expect((await listB.json()).data.items).toHaveLength(0);

      // Tenant A deletes its custom role
      const delRes = await customRolesDelete(
        new Request('http://localhost/api/v1/iam/custom-roles', {
          method: 'DELETE',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
            'x-tenant-id': tenantA,
          },
          body: JSON.stringify({ roleId: created.data.item.id }),
        }),
      );
      expect(delRes.status).toBe(200);
      expect((await delRes.json()).data.deleted).toBe(true);
    });

    it('blocks non-SuperAdmin from starting an impersonation session', async () => {
      const res = await impersonatePost(
        new Request('http://localhost/api/v1/superadmin/impersonate', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
            'x-tenant-id': tenantA,
          },
          body: JSON.stringify({
            targetTenantId: tenantB,
            reason: 'Unauthorized attempt by tenant owner',
          }),
        }),
      );
      expect(res.status).toBe(403);
    });

    it('creates A/B marketing campaigns with strict T-RLS isolation', async () => {
      const createRes = await campaignsPost(
        new Request('http://localhost/api/v1/marketing/campaigns', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
            'x-tenant-id': tenantA,
          },
          body: JSON.stringify({
            name: 'Reactivación 60 días',
            channel: 'whatsapp',
            segment: 'inactivos_60d',
            subjectA: 'Te extrañamos: 15% en tu próximo corte',
            subjectB: 'Vuelve esta semana y llévate toalla caliente gratis',
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = await createRes.json();
      expect(created.data.item.subjectB).toContain('toalla caliente');

      const listB = await campaignsGet(
        new Request('http://localhost/api/v1/marketing/campaigns', {
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantB },
        }),
      );
      expect(listB.status).toBe(200);
      expect((await listB.json()).data.items).toHaveLength(0);
    });

    it('lists active barbershops in the public non-PII marketplace directory', async () => {
      const res = await marketplaceGet(
        new Request(`http://localhost/api/v1/public/marketplace?q=${encodeURIComponent(slugA)}`),
      );
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.data.items.length).toBeGreaterThanOrEqual(1);
      const shop = body.data.items.find((s: { slug: string }) => s.slug === slugA);
      expect(shop).toBeDefined();
      expect(shop.brandName).toContain('Wave6 A');
      expect(shop.branchCount).toBe(1);
      expect(shop.serviceCount).toBe(1);
    });
  },
);
