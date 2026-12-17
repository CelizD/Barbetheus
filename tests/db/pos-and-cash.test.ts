import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as closeCashRoute } from '@/app/api/v1/cash-sessions/[sessionId]/close/route';
import { POST as openCashRoute } from '@/app/api/v1/cash-sessions/route';
import { POST as paySaleRoute } from '@/app/api/v1/sales/[saleId]/payments/route';
import { POST as refundSaleRoute } from '@/app/api/v1/sales/[saleId]/refunds/route';
import { POST as createSaleRoute } from '@/app/api/v1/sales/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { deleteCatalogForTenant, insertCatalogService } from './support/catalog';
import { insertStaffCredential } from './support/staff-credential';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const SALES_TABLES = [
  'sales.cash_sessions',
  'sales.cash_movements',
  'sales.sales',
  'sales.sale_lines',
  'sales.payments',
  'sales.refunds',
] as const;

describe('Phase 07 T-MONEY / T-CONC / T-DB / T-RLS / T-API: POS Sales, Payments, Refunds & Cash Sessions', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantId = parseTenantId(randomUUID());
  const ownerId = parseUserId(randomUUID());
  const recepId = parseUserId(randomUUID());
  const ownerRoleId = randomUUID();
  const recepRoleId = randomUUID();
  const branchId = parseBranchId(randomUUID());

  const ownerToken = generateOpaqueSessionToken();
  const recepToken = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL, { max: 15 });
    await runMigrations(pool);

    const suffix = tenantId.slice(0, 8);
    await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'POS Barber')`, [
      tenantId,
      `pos-${suffix}`,
    ]);
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Owner POS'), ($2, 'Recep POS')`,
      [ownerId, recepId],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true), ($3, $2, 'receptionist', 'Recepcionista', true)`,
      [ownerRoleId, tenantId, recepRoleId],
    );

    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, ownerRoleId, perm],
      );
    }
    for (const perm of ROLE_PERMISSION_TEMPLATES.receptionist) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, recepRoleId, perm],
      );
    }

    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active')`,
      [tenantId, ownerId, ownerRoleId, recepId, recepRoleId],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'condesa', 'Sucursal Condesa')`,
      [branchId, tenantId],
    );
    await insertStaffCredential(pool, {
      tenantId,
      userId: recepId,
      branchId,
      roleCode: 'receptionist',
    });

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $5, $6), ($1, $7, $3, $8, NULL, NULL, $6)`,
      [
        tenantId,
        ownerId,
        branchId,
        hashSessionToken(ownerToken),
        recentIso,
        inOneHour,
        recepId,
        hashSessionToken(recepToken),
      ],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query('DELETE FROM core.settings WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit.idempotency_keys WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    await pool.query('ALTER TABLE sales.refunds DISABLE TRIGGER trg_sales_refunds_immutable');
    await pool.query('DELETE FROM sales.refunds WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE sales.refunds ENABLE TRIGGER trg_sales_refunds_immutable');
    await pool.query(
      'ALTER TABLE sales.cash_movements DISABLE TRIGGER trg_sales_cash_movements_immutable',
    );
    await pool.query('DELETE FROM sales.cash_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE sales.cash_movements ENABLE TRIGGER trg_sales_cash_movements_immutable',
    );
    await pool.query('DELETE FROM sales.payments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales.sale_lines WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales.sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM sales.cash_sessions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tenantId]);
    await deleteCatalogForTenant(pool, tenantId);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
      [ownerId, recepId],
    ]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on all 6 sales.* tables', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [SALES_TABLES],
    );
    expect(res.rows).toHaveLength(SALES_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('executes full POS flow: single open drawer (BR-038), exact sale totals, mixed idempotent payments, MFA refund, and concurrent cash close (T-CONC)', async () => {
    // 1. Open cash session with $1,000.00 MXN opening float (100000 minor)
    const open1 = await openCashRoute(
      new Request('http://localhost:3000/api/v1/cash-sessions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          drawerCode: 'caja-1',
          currency: 'MXN',
          openingFloatMinor: 100000,
        }),
      }),
    );
    expect(open1.status).toBe(201);
    const { data: session } = await open1.json();

    // BR-038: Second open session on same drawer fails with 409 CONFLICT
    const openDup = await openCashRoute(
      new Request('http://localhost:3000/api/v1/cash-sessions', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          drawerCode: 'caja-1',
          currency: 'MXN',
          openingFloatMinor: 50000,
        }),
      }),
    );
    expect(openDup.status).toBe(409);

    // 2. Create POS sale: 200.00 MXN + 16% exclusive IVA = 232.00 MXN (23200 minor).
    // The rate comes from the tenant configuration, never from the request (ADR-018).
    await pool.query(
      `INSERT INTO core.settings (tenant_id, setting_key, setting_value)
       VALUES ($1, 'sales.tax', '{"rateBps":1600,"mode":"exclusive"}'::jsonb)`,
      [tenantId],
    );
    const serviceVersionId = await insertCatalogService(pool, {
      tenantId,
      branchId,
      name: 'Corte + Barba',
      priceMinor: 20000,
    });
    const saleRes = await createSaleRoute(
      new Request('http://localhost:3000/api/v1/sales', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `sale-${randomUUID()}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          cashSessionId: session.id,
          currency: 'MXN',
          lines: [
            {
              itemType: 'service',
              serviceVersionId,
              quantity: 1,
            },
          ],
        }),
      }),
    );
    expect(saleRes.status).toBe(201);
    const { data: sale } = await saleRes.json();
    expect(sale.totalMinor).toBe(23200);
    expect(sale.taxMinor).toBe(3200);

    // 3. Mixed payment 1: 13200 cash + 2000 tip (total cash inflow = 15200)
    const payKey1 = `pay-cash-${randomUUID().slice(0, 10)}`;
    const pay1 = await paySaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': payKey1,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          method: 'cash',
          amountMinor: 13200,
          tipMinor: 2000,
          currency: 'MXN',
          cashSessionId: session.id,
        }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(pay1.status).toBe(201);
    const { data: p1 } = await pay1.json();
    expect(p1.saleStatus).toBe('open');
    expect(p1.remainingMinor).toBe(10000);

    // Replay same idempotency key -> returns 200 replayed without double-charging
    const pay1Replay = await paySaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': payKey1,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          method: 'cash',
          amountMinor: 13200,
          tipMinor: 2000,
          currency: 'MXN',
          cashSessionId: session.id,
        }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(pay1Replay.status).toBe(200);
    expect(pay1Replay.headers.get('X-Idempotent-Replayed')).toBe('true');

    // Mixed payment 2: 10000 card_tokenized -> transitions sale to `paid`
    const pay2 = await paySaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/payments`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `pay-card-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          method: 'card_tokenized',
          amountMinor: 10000,
          currency: 'MXN',
          providerRef: 'ch_tok_test_001',
        }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(pay2.status).toBe(201);
    expect((await pay2.json()).data.saleStatus).toBe('paid');

    // 4. Refund: receptionist denied (403 FORBIDDEN), MFA owner issues partial cash refund of 3200
    const refundDenied = await refundSaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/refunds`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `ref-denied-${randomUUID().slice(0, 8)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ paymentId: p1.paymentId, amountMinor: 3200, reason: 'Sin permiso' }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(refundDenied.status).toBe(403);

    const refundOk = await refundSaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/refunds`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `ref-ok-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          paymentId: p1.paymentId,
          amountMinor: 3200,
          reason: 'Ajuste cortesía por espera',
          cashSessionId: session.id,
        }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(refundOk.status).toBe(201);
    expect((await refundOk.json()).data.saleStatus).toBe('partially_refunded');

    // Over-refund blocked (BR-036)
    const overRefund = await refundSaleRoute(
      new Request(`http://localhost:3000/api/v1/sales/${sale.id}/refunds`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `ref-over-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          paymentId: p1.paymentId,
          amountMinor: 25000,
          reason: 'Excede total capturado',
        }),
      }),
      { params: Promise.resolve({ saleId: sale.id }) },
    );
    expect(overRefund.status).toBe(422);

    // 5. Concurrent cash close (T-CONC): expected = 100000 + 15200 - 3200 = 112000; counted = 111500 -> diff = -500
    const closeAttempts = await Promise.all([
      closeCashRoute(
        new Request(`http://localhost:3000/api/v1/cash-sessions/${session.id}/close`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ownerToken}`,
            'x-tenant-id': tenantId,
            'if-match': '"v1"',
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            countedCashMinor: 111500,
            closeReason: 'Cierre turno vespertino',
          }),
        }),
        { params: Promise.resolve({ sessionId: session.id }) },
      ),
      closeCashRoute(
        new Request(`http://localhost:3000/api/v1/cash-sessions/${session.id}/close`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${ownerToken}`,
            'x-tenant-id': tenantId,
            'if-match': '"v1"',
            'content-type': 'application/json',
          },
          body: JSON.stringify({ countedCashMinor: 111500, closeReason: 'Cierre simultáneo' }),
        }),
        { params: Promise.resolve({ sessionId: session.id }) },
      ),
    ]);

    const closeStatuses = closeAttempts.map((r) => r.status).sort();
    expect(closeStatuses).toEqual([200, 409]);

    const winner = closeAttempts.find((r) => r.status === 200)!;
    const winnerBody = (await winner.json()).data;
    expect(winnerBody.expectedCashMinor).toBe(112000);
    expect(winnerBody.countedCashMinor).toBe(111500);
    expect(winnerBody.differenceMinor).toBe(-500);
  });
});
