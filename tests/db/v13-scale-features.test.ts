import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { DELETE as pushDelete, POST as pushPost } from '@/app/api/v1/push/subscriptions/route';
import { POST as fiscalInvoicePost } from '@/app/api/v1/sales/[saleId]/fiscal-invoice/route';
import { GET as receiptGet } from '@/app/api/v1/sales/[saleId]/receipt/route';
import { POST as salesPost } from '@/app/api/v1/sales/route';
import { GET as superadminGrantsGet } from '@/app/api/v1/superadmin/support-grants/route';
import { GET as superadminTenantsGet } from '@/app/api/v1/superadmin/tenants/route';
import { generateOpaqueSessionToken, hashSessionToken } from '@/modules/iam';
import type { TenantId, UserId } from '@/shared/kernel/ids';
import { insertCatalogService } from './support/catalog';
import { markSessionMfaVerified } from './support/staff-credential';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'v1.3 Scale Suite (Super-Admin, Web Push Subscriptions, Thermal Receipts & CFDI 4.0 + T-RLS)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];

    let tenantA = '';
    let userA = '';
    let tokenA = '';
    let branchA = '';
    let tenantB = '';
    let supportToken = '';
    let saleId = '';

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);

      // Provision Tenant A and Tenant B via self-service onboarding
      const resA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería Escala A',
            slug: `v13-a-${randomUUID().slice(0, 8)}`,
            ownerName: 'Owner A',
            branchName: 'Sucursal A',
            branchCode: 'suc-a',
            firstServiceName: 'Corte Premium',
          }),
        }),
      );
      expect(resA.status).toBe(201);
      const bodyA = (await resA.json()) as {
        data: { tenantId: string; ownerUserId: string; branchId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      userA = bodyA.data.ownerUserId;
      branchA = bodyA.data.branchId;
      tokenA = bodyA.data.sessionToken;
      await markSessionMfaVerified(pool, tokenA);
      createdTenantIds.push(tenantA);
      createdUserIds.push(userA);

      const resB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería Escala B',
            slug: `v13-b-${randomUUID().slice(0, 8)}`,
            ownerName: 'Owner B',
            branchName: 'Sucursal B',
            branchCode: 'suc-b',
            firstServiceName: 'Barba',
          }),
        }),
      );
      expect(resB.status).toBe(201);
      const bodyB = (await resB.json()) as { data: { tenantId: string; ownerUserId: string } };
      tenantB = bodyB.data.tenantId;
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);

      // Create an MFA-verified volantius_support user & session on Tenant A
      const supportUserId = randomUUID();
      createdUserIds.push(supportUserId);
      await pool.query(
        `INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Volantius Support')`,
        [supportUserId],
      );
      const supportRoleRes = await pool.query<{ id: string }>(
        `SELECT id FROM iam.roles WHERE tenant_id = $1 AND code = 'volantius_support'`,
        [tenantA],
      );
      await pool.query(
        `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
         VALUES ($1, $2, $3, 'active')`,
        [tenantA, supportUserId, supportRoleRes.rows[0]!.id],
      );
      supportToken = generateOpaqueSessionToken();
      await pool.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
         VALUES ($1, $2, $3, now(), now(), now() + interval '4 hours')`,
        [tenantA, supportUserId, hashSessionToken(supportToken)],
      );
    });

    afterAll(async () => {
      if (pool && createdTenantIds.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query(
            'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
          );
          await client.query(
            'ALTER TABLE sales.fiscal_invoices DISABLE TRIGGER trg_sales_fiscal_invoices_immutable',
          );

          await client.query(
            'DELETE FROM sales.fiscal_invoices WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query(
            'DELETE FROM audit.idempotency_keys WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
          await client.query('DELETE FROM sales.sale_lines WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query('DELETE FROM sales.sales WHERE tenant_id = ANY($1::uuid[])', [
            createdTenantIds,
          ]);
          await client.query(
            'DELETE FROM messaging.push_subscriptions WHERE tenant_id = ANY($1::uuid[])',
            [createdTenantIds],
          );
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
            'ALTER TABLE sales.fiscal_invoices ENABLE TRIGGER trg_sales_fiscal_invoices_immutable',
          );
        } finally {
          client.release();
        }
      }
      if (pool) await pool.end();
      await closeAppPostgresPool();
    });

    function ownerHeaders(idemKey?: string): HeadersInit {
      return {
        Authorization: `Bearer ${tokenA}`,
        'X-Tenant-Id': tenantA,
        'Content-Type': 'application/json',
        ...(idemKey ? { 'Idempotency-Key': idemKey } : {}),
      };
    }

    it('gates /api/v1/superadmin/* strictly to MFA-verified volantius_support actors', async () => {
      // Regular owner is denied (403 FORBIDDEN)
      const denied = await superadminTenantsGet(
        new Request('http://localhost/api/v1/superadmin/tenants', {
          method: 'GET',
          headers: ownerHeaders(),
        }),
      );
      expect(denied.status).toBe(403);

      // MFA-verified volantius_support succeeds
      const allowed = await superadminTenantsGet(
        new Request('http://localhost/api/v1/superadmin/tenants', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${supportToken}`,
            'X-Tenant-Id': tenantA,
          },
        }),
      );
      expect(allowed.status).toBe(200);
      const body = (await allowed.json()) as { data: { items: { tenantId: string }[] } };
      expect(body.data.items.some((t) => t.tenantId === tenantA)).toBe(true);

      const grants = await superadminGrantsGet(
        new Request('http://localhost/api/v1/superadmin/support-grants', {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${supportToken}`,
            'X-Tenant-Id': tenantA,
          },
        }),
      );
      expect(grants.status).toBe(200);
    });

    it('registers and deactivates PWA Web Push subscriptions under FORCE RLS', async () => {
      const endpoint = `https://push.barbetheus.example/sub/${randomUUID()}`;
      const regRes = await pushPost(
        new Request('http://localhost/api/v1/push/subscriptions', {
          method: 'POST',
          headers: ownerHeaders(),
          body: JSON.stringify({
            endpoint,
            p256dh: 'BOr7_fake_p256dh_key_for_testing_123456',
            auth: 'auth_secret_1234',
            userAgent: 'Chromium-Test',
          }),
        }),
      );
      expect(regRes.status).toBe(201);

      const delRes = await pushDelete(
        new Request('http://localhost/api/v1/push/subscriptions', {
          method: 'DELETE',
          headers: ownerHeaders(),
          body: JSON.stringify({ endpoint }),
        }),
      );
      expect(delRes.status).toBe(200);
      const delBody = (await delRes.json()) as { data: { deactivated: boolean } };
      expect(delBody.data.deactivated).toBe(true);
    });

    it('generates 58mm/80mm ESC/POS thermal receipt and idempotent CFDI 4.0 fiscal invoice for a sale', async () => {
      const serviceVersionId = await insertCatalogService(pool, {
        tenantId: tenantA,
        branchId: branchA,
        name: 'Corte Premium',
        priceMinor: 35_000,
      });
      const saleRes = await salesPost(
        new Request('http://localhost/api/v1/sales', {
          method: 'POST',
          headers: ownerHeaders(`v13-sale-${randomUUID().slice(0, 8)}`),
          body: JSON.stringify({
            branchId: branchA,
            currency: 'MXN',
            lines: [
              {
                itemType: 'service',
                serviceVersionId,
                quantity: 1,
                taxRateBps: 1600,
                taxMode: 'inclusive',
              },
            ],
          }),
        }),
      );
      expect(saleRes.status).toBe(201);
      const saleBody = (await saleRes.json()) as { data: { id: string } };
      saleId = saleBody.data.id;

      // Thermal receipt (58mm)
      const receiptRes = await receiptGet(
        new Request(`http://localhost/api/v1/sales/${saleId}/receipt?width=58`, {
          method: 'GET',
          headers: ownerHeaders(),
        }),
        { params: Promise.resolve({ saleId }) },
      );
      expect(receiptRes.status).toBe(200);
      const receipt = (await receiptRes.json()) as {
        data: { columns: number; plainText: string; escPosBase64: string };
      };
      expect(receipt.data.columns).toBe(32);
      expect(receipt.data.plainText).toContain('MXN 350.00');
      expect(receipt.data.escPosBase64.length).toBeGreaterThan(20);

      // CFDI 4.0 invoice creation + idempotent replay
      const invoicePayload = {
        issuerRfc: 'BAR240101AB1',
        issuerName: 'BARBERIA ESCALA A SA DE CV',
        issuerFiscalRegime: '601',
        expeditionPostalCode: '06700',
        recipientRfc: 'XAXX010101000',
        recipientName: 'PUBLICO EN GENERAL',
        recipientPostalCode: '06700',
        recipientFiscalRegime: '616',
        cfdiUse: 'S01',
      };

      const inv1 = await fiscalInvoicePost(
        new Request(`http://localhost/api/v1/sales/${saleId}/fiscal-invoice`, {
          method: 'POST',
          headers: ownerHeaders('idem-cfdi-0001'),
          body: JSON.stringify(invoicePayload),
        }),
        { params: Promise.resolve({ saleId }) },
      );
      expect(inv1.status).toBe(201);
      const inv1Body = (await inv1.json()) as { data: { xmlPayload: string; replayed: boolean } };
      expect(inv1Body.data.replayed).toBe(false);
      expect(inv1Body.data.xmlPayload).toContain('Version="4.0"');

      const invReplay = await fiscalInvoicePost(
        new Request(`http://localhost/api/v1/sales/${saleId}/fiscal-invoice`, {
          method: 'POST',
          headers: ownerHeaders('idem-cfdi-0001'),
          body: JSON.stringify(invoicePayload),
        }),
        { params: Promise.resolve({ saleId }) },
      );
      expect(invReplay.status).toBe(200);
      expect(invReplay.headers.get('X-Idempotent-Replayed')).toBe('true');
    });

    it('T-RLS: isolates messaging.push_subscriptions and sales.fiscal_invoices between Tenant A and Tenant B', async () => {
      for (const table of ['messaging.push_subscriptions', 'sales.fiscal_invoices']) {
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
        expect(countA).toBeGreaterThanOrEqual(1);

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
        expect(countB).toBe(0);
      }
    });
  },
);
