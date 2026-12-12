import { randomUUID } from 'node:crypto';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as expensesGet, POST as expensesPost } from '@/app/api/v1/finance/expenses/route';
import { GET as poGet, POST as poPost } from '@/app/api/v1/inventory/purchase-orders/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as attendanceGet, POST as attendancePost } from '@/app/api/v1/staff/attendance/route';
import { GET as leaveGet, POST as leavePost } from '@/app/api/v1/staff/leave-requests/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 2 DB & T-RLS: Attendance Clock, Leave Approvals, Operating Expenses & Purchase Orders (Migration 0023)',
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
            await client.query('DELETE FROM inventory.purchase_orders WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM finance.operating_expenses WHERE tenant_id = $1', [
              tid,
            ]);
            await client.query('DELETE FROM core.staff_leave_requests WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.staff_attendance_logs WHERE tenant_id = $1', [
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

    it('records clock-in/out, leave request/approval, operating expenses, and supplier purchase orders', async () => {
      const obA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave2 A ${suffix}`,
            slug: `wave2-a-${suffix}`,
            ownerName: 'Owner Wave2 A',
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

      // 1. Clock-in & Clock-out
      const inRes = await attendancePost(
        new Request('http://localhost/api/v1/staff/attendance', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ action: 'clock_in', branchId: branchA, staffName: 'Mateo R.' }),
        }),
      );
      expect(inRes.status).toBe(201);
      const logId = ((await inRes.json()) as { data: { id: string } }).data.id;

      const outRes = await attendancePost(
        new Request('http://localhost/api/v1/staff/attendance', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ action: 'clock_out', logId, breakMinutes: 15 }),
        }),
      );
      expect(outRes.status).toBe(201);
      expect(((await outRes.json()) as { data: { status: string } }).data.status).toBe(
        'clocked_out',
      );

      // 2. Leave request & owner approval
      const reqRes = await leavePost(
        new Request('http://localhost/api/v1/staff/leave-requests', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            action: 'request',
            branchId: branchA,
            staffName: 'Mateo R.',
            leaveType: 'vacation',
            startDate: '2026-12-20',
            endDate: '2026-12-22',
            reason: 'Viaje familiar',
          }),
        }),
      );
      expect(reqRes.status).toBe(201);
      const reqId = ((await reqRes.json()) as { data: { id: string } }).data.id;

      const revRes = await leavePost(
        new Request('http://localhost/api/v1/staff/leave-requests', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ action: 'review', requestId: reqId, decision: 'approved' }),
        }),
      );
      expect(revRes.status).toBe(201);
      expect(((await revRes.json()) as { data: { status: string } }).data.status).toBe('approved');

      // 3. Operating expense
      const expRes = await expensesPost(
        new Request('http://localhost/api/v1/finance/expenses', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            branchId: branchA,
            category: 'rent',
            description: 'Renta mensual',
            amountMinor: 150_000,
            currency: 'MXN',
          }),
        }),
      );
      expect(expRes.status).toBe(201);

      // 4. Purchase order create + receive
      const poCreate = await poPost(
        new Request('http://localhost/api/v1/inventory/purchase-orders', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            action: 'create',
            branchId: branchA,
            supplierName: 'Distribuidora Pro',
            orderCode: `PO-${suffix}`,
            itemsSummary: '20x Pomada + 100x Navajas',
            totalCostMinor: 280_000,
            currency: 'MXN',
          }),
        }),
      );
      expect(poCreate.status).toBe(201);
      const orderId = ((await poCreate.json()) as { data: { id: string } }).data.id;

      const poRecv = await poPost(
        new Request('http://localhost/api/v1/inventory/purchase-orders', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ action: 'receive', orderId }),
        }),
      );
      expect(poRecv.status).toBe(201);
      expect(((await poRecv.json()) as { data: { status: string } }).data.status).toBe('received');
    });

    it('isolates all Wave 2 tables strictly across tenants (T-RLS)', async () => {
      const obB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave2 B ${suffix}`,
            slug: `wave2-b-${suffix}`,
            ownerName: 'Owner Wave2 B',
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

      const attB = await attendanceGet(
        new Request('http://localhost/api/v1/staff/attendance', { headers: hB }),
      );
      expect(((await attB.json()) as { data: { logs: unknown[] } }).data.logs).toHaveLength(0);

      const lvB = await leaveGet(
        new Request('http://localhost/api/v1/staff/leave-requests', { headers: hB }),
      );
      expect(
        ((await lvB.json()) as { data: { leaveRequests: unknown[] } }).data.leaveRequests,
      ).toHaveLength(0);

      const expB = await expensesGet(
        new Request('http://localhost/api/v1/finance/expenses', { headers: hB }),
      );
      expect(((await expB.json()) as { data: { expenses: unknown[] } }).data.expenses).toHaveLength(
        0,
      );

      const poB = await poGet(
        new Request('http://localhost/api/v1/inventory/purchase-orders', { headers: hB }),
      );
      expect(
        ((await poB.json()) as { data: { purchaseOrders: unknown[] } }).data.purchaseOrders,
      ).toHaveLength(0);
    });
  },
);
