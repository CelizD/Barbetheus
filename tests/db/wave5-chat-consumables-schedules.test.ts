import { randomUUID } from 'node:crypto';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as chatGet, POST as chatPost } from '@/app/api/v1/chat/messages/route';
import {
  GET as consumablesGet,
  POST as consumablesPost,
} from '@/app/api/v1/inventory/consumables/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as schedulesGet, POST as schedulesPost } from '@/app/api/v1/reports/schedules/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 5 DB & T-RLS: Client-Reception Chat, Service Consumables & Scheduled Reports (Migration 0025)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];
    const suffix = randomUUID().slice(0, 8);

    let tenantA = '';
    let branchA = '';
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
            await client.query('DELETE FROM core.scheduled_reports WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM inventory.service_consumables WHERE tenant_id = $1', [
              tid,
            ]);
            await client.query('DELETE FROM messaging.client_chat_messages WHERE tenant_id = $1', [
              tid,
            ]);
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
      await pool?.end();
      await closeAppPostgresPool();
    });

    it('creates chat messages, service consumable recipes, and scheduled email reports', async () => {
      const obA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave5 A ${suffix}`,
            slug: `wave5-a-${suffix}`,
            ownerName: 'Owner Wave5 A',
            branchName: 'Sucursal A',
            branchCode: 'suc-a',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(obA.status).toBe(201);
      const bodyA = (await obA.json()) as {
        data: { tenantId: string; branchId: string; ownerUserId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      branchA = bodyA.data.branchId;
      tokenA = bodyA.data.sessionToken;
      await enrollOwnerMfa(tokenA, bodyA.data.tenantId);
      createdTenantIds.push(tenantA);
      createdUserIds.push(bodyA.data.ownerUserId);

      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
        'X-Tenant-Id': tenantA,
      };

      const msgRes = await chatPost(
        new Request('http://localhost/api/v1/chat/messages', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            branchId: branchA,
            customerName: 'Diego Morales',
            senderRole: 'client',
            senderName: 'Diego Morales',
            body: 'Llego 5 minutos tarde, por favor guarden mi silla.',
          }),
        }),
      );
      expect(msgRes.status).toBe(201);

      const consRes = await consumablesPost(
        new Request('http://localhost/api/v1/inventory/consumables', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            serviceName: 'Corte Clásico + Navaja',
            productSku: 'SKU-LOCION-01',
            quantityPerService: 15,
            unitLabel: 'ml',
          }),
        }),
      );
      expect(consRes.status).toBe(201);

      const schedRes = await schedulesPost(
        new Request('http://localhost/api/v1/reports/schedules', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            recipientEmail: `owner-${suffix}@barbetheus.test`,
            cadence: 'weekly',
            reportType: 'executive_pnl',
          }),
        }),
      );
      expect(schedRes.status).toBe(201);
    });

    it('isolates chat, consumables, and scheduled reports across tenants (T-RLS)', async () => {
      const obB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave5 B ${suffix}`,
            slug: `wave5-b-${suffix}`,
            ownerName: 'Owner Wave5 B',
            branchName: 'Sucursal B',
            branchCode: 'suc-b',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(obB.status).toBe(201);
      const bodyB = (await obB.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantB = bodyB.data.tenantId;
      tokenB = bodyB.data.sessionToken;
      await enrollOwnerMfa(tokenB, bodyB.data.tenantId);
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);

      const hB = { Authorization: `Bearer ${tokenB}`, 'X-Tenant-Id': tenantB };

      const chatB = await chatGet(
        new Request('http://localhost/api/v1/chat/messages', { headers: hB }),
      );
      expect(
        ((await chatB.json()) as { data: { messages: unknown[] } }).data.messages,
      ).toHaveLength(0);

      const consB = await consumablesGet(
        new Request('http://localhost/api/v1/inventory/consumables', { headers: hB }),
      );
      expect(
        ((await consB.json()) as { data: { consumables: unknown[] } }).data.consumables,
      ).toHaveLength(0);

      const schedB = await schedulesGet(
        new Request('http://localhost/api/v1/reports/schedules', { headers: hB }),
      );
      expect(
        ((await schedB.json()) as { data: { schedules: unknown[] } }).data.schedules,
      ).toHaveLength(0);
    });
  },
);
