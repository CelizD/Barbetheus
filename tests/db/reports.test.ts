import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as postExport } from '@/app/api/v1/exports/route';
import { GET as getReport } from '@/app/api/v1/reports/route';
import { createBranch } from '@/modules/core';
import { postJournalEntry } from '@/modules/finance';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  type VerifiedActorContext,
} from '@/modules/iam';
import { captureSalePayment, createSale } from '@/modules/sales';
import { deleteCatalogForTenant, insertCatalogService } from './support/catalog';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 12 T-DB / T-RLS / T-API / T-SEC: Ledger-Reconciled Reports & MFA-Protected CSV Exports', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const adminNoMfaA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());

  const ownerRoleA = randomUUID();
  const adminRoleA = randomUUID();
  const ownerRoleB = randomUUID();

  const ownerAToken = generateOpaqueSessionToken();
  const adminNoMfaToken = generateOpaqueSessionToken();
  const ownerBToken = generateOpaqueSessionToken();

  const actorA: VerifiedActorContext = {
    sessionId: randomUUID(),
    userId: ownerA,
    tenantId: tenantA,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };

  function authHeaders(token: string, tenantId: string): Record<string, string> {
    return {
      authorization: `Bearer ${token}`,
      'x-tenant-id': tenantId,
      'content-type': 'application/json',
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name)
       VALUES ($1, $2, 'Rpt Alpha'), ($3, $4, 'Rpt Beta')`,
      [tenantA, `rpt-alpha-${suffix}`, tenantB, `rpt-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Admin NoMfa A'), ($3, 'Owner B')`,
      [ownerA, adminNoMfaA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true),
              ($3, $2, 'admin', 'Administrador', true),
              ($4, $5, 'owner', 'Propietario', true)`,
      [ownerRoleA, tenantA, adminRoleA, ownerRoleB, tenantB],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3), ($4, $5, $3)`,
        [tenantA, ownerRoleA, perm, tenantB, ownerRoleB],
      );
    }
    for (const perm of ROLE_PERMISSION_TEMPLATES.admin) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3)`,
        [tenantA, adminRoleA, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active'), ($6, $7, $8, 'active')`,
      [tenantA, ownerA, ownerRoleA, adminNoMfaA, adminRoleA, tenantB, ownerB, ownerRoleB],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $4, $5),
              ($1, $6, $7, NULL, NULL, $5),
              ($8, $9, $10, $4, $4, $5)`,
      [
        tenantA,
        ownerA,
        hashSessionToken(ownerAToken),
        recentIso,
        inOneHour,
        adminNoMfaA,
        hashSessionToken(adminNoMfaToken),
        tenantB,
        ownerB,
        hashSessionToken(ownerBToken),
      ],
    );
  });

  afterAll(async () => {
    try {
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE finance.journal_lines DISABLE TRIGGER trg_finance_journal_lines_immutable',
      );
      await pool.query(
        'ALTER TABLE finance.journal_entries DISABLE TRIGGER trg_finance_journal_entries_immutable',
      );
      await pool.query('DELETE FROM finance.journal_lines WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM finance.journal_entries WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM sales.payments WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM sales.sale_lines WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM sales.sales WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await deleteCatalogForTenant(pool, tenantA);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.idempotency_keys WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.memberships WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.roles WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
        [ownerA, adminNoMfaA, ownerB],
      ]);
    } finally {
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE finance.journal_lines ENABLE TRIGGER trg_finance_journal_lines_immutable',
      );
      await pool.query(
        'ALTER TABLE finance.journal_entries ENABLE TRIGGER trg_finance_journal_entries_immutable',
      );
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    }
  });

  it('T-API / T-BR-067 / T-BR-068 / T-RLS / T-SEC: reconciles sales with double-entry ledger, enforces MFA on CSV exports, and isolates tenants', async () => {
    const branch = await createBranch(
      pool,
      actorA,
      {
        code: 'rpt-01',
        name: 'Sucursal Polanco',
        timeZone: 'America/Mexico_City',
        currency: 'MXN',
      },
      { requestId: createRequestId() },
    );
    const branchId = parseBranchId(branch.id);

    // Create and pay a POS sale of 50,000 minor units (500.00 MXN, 0% tax for clean test)
    const serviceVersionId = await insertCatalogService(pool, {
      tenantId: tenantA,
      branchId,
      name: 'Corte Ejecutivo',
      priceMinor: 50_000,
    });
    const sale = await createSale(
      pool,
      actorA,
      {
        branchId,
        currency: 'MXN',
        orderDiscountMinor: 0,
        lines: [
          {
            itemType: 'service',
            serviceVersionId,
            quantity: 1,
            lineDiscountMinor: 0,
            taxRateBps: 0,
            taxMode: 'exclusive',
          },
        ],
      },
      { requestId: createRequestId(), idempotencyKey: `rep-sale-${randomUUID().slice(0, 8)}` },
    );

    await captureSalePayment(
      pool,
      actorA,
      sale.id,
      {
        method: 'card_tokenized',
        amountMinor: 50_000,
        tipMinor: 0,
        currency: 'MXN',
      },
      { requestId: createRequestId(), idempotencyKey: `pay-rpt-${randomUUID().slice(0, 8)}` },
    );

    // Post matching double-entry ledger entry (cash/card asset debit 50,000, revenue credit 50,000)
    await postJournalEntry(
      pool,
      actorA,
      {
        branchId,
        sourceType: 'sale',
        sourceId: sale.id,
        description: 'Ingreso por venta POS',
        currency: 'MXN',
        lines: [
          {
            accountCode: '1100-card-clearing',
            side: 'debit',
            amountMinor: 50_000,
            currency: 'MXN',
          },
          {
            accountCode: '4100-service-revenue',
            side: 'credit',
            amountMinor: 50_000,
            currency: 'MXN',
          },
        ],
      },
      { requestId: createRequestId(), idempotencyKey: `je-rpt-${randomUUID().slice(0, 8)}` },
    );

    const fromIso = new Date(Date.now() - 3_600_000).toISOString();
    const toIso = new Date(Date.now() + 3_600_000).toISOString();

    // 1. Sales & Profitability report for Tenant A (BR-067 + BR-068)
    const salesRptRes = await getReport(
      new Request(
        `http://localhost/api/v1/reports?type=sales_and_profitability&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&timeZone=America/Mexico_City&currency=MXN&branchId=${branch.id}`,
        { method: 'GET', headers: authHeaders(ownerAToken, tenantA) },
      ),
    );
    expect(salesRptRes.status).toBe(200);
    const salesRpt = (await salesRptRes.json()) as {
      data: {
        meta: { timeZone: string; currency: string; status: string; accountingSource: string };
        summary: {
          grossSalesMinor: number;
          netSalesMinor: number;
          netRevenueLedgerMinor: number;
          ledgerReconciled: boolean;
        };
      };
    };
    expect(salesRpt.data.meta.timeZone).toBe('America/Mexico_City');
    expect(salesRpt.data.meta.currency).toBe('MXN');
    expect(salesRpt.data.meta.status).toBe('provisional');
    expect(salesRpt.data.summary.grossSalesMinor).toBe(50_000);
    expect(salesRpt.data.summary.netSalesMinor).toBe(50_000);
    expect(salesRpt.data.summary.netRevenueLedgerMinor).toBe(50_000);
    expect(salesRpt.data.summary.ledgerReconciled).toBe(true);

    // 2. Occupancy report for Tenant A
    const occRptRes = await getReport(
      new Request(
        `http://localhost/api/v1/reports?type=occupancy&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&timeZone=America/Mexico_City&currency=MXN`,
        { method: 'GET', headers: authHeaders(ownerAToken, tenantA) },
      ),
    );
    expect(occRptRes.status).toBe(200);

    // 3. T-RLS: Tenant B sees ZERO sales from Tenant A
    const tenantBRptRes = await getReport(
      new Request(
        `http://localhost/api/v1/reports?type=sales_and_profitability&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&timeZone=UTC&currency=MXN`,
        { method: 'GET', headers: authHeaders(ownerBToken, tenantB) },
      ),
    );
    expect(tenantBRptRes.status).toBe(200);
    const tenantBRpt = (await tenantBRptRes.json()) as {
      data: { summary: { grossSalesMinor: number; netRevenueLedgerMinor: number } };
    };
    expect(tenantBRpt.data.summary.grossSalesMinor).toBe(0);
    expect(tenantBRpt.data.summary.netRevenueLedgerMinor).toBe(0);

    // 4. T-SEC: Export without MFA is rejected (403 MFA_REQUIRED)
    const noMfaExportRes = await postExport(
      new Request('http://localhost/api/v1/exports', {
        method: 'POST',
        headers: authHeaders(adminNoMfaToken, tenantA),
        body: JSON.stringify({
          type: 'sales_and_profitability',
          from: fromIso,
          to: toIso,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(noMfaExportRes.status).toBe(403);

    // 5. Export with MFA succeeds, returns CSV, and records audit event
    const okExportRes = await postExport(
      new Request('http://localhost/api/v1/exports', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          type: 'sales_and_profitability',
          from: fromIso,
          to: toIso,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(okExportRes.status).toBe(200);
    expect(okExportRes.headers.get('content-disposition')).toContain('attachment; filename=');
    const exported = (await okExportRes.json()) as { data: { csv: string } };
    expect(exported.data.csv).toContain('net_sales_minor,50000,MXN');
    expect(exported.data.csv).toContain('ledger_reconciled,true,MXN');

    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM audit.events WHERE tenant_id = $1 AND action = 'report.exported'`,
      [tenantA],
    );
    expect(auditRes.rows).toHaveLength(1);
  });
});
