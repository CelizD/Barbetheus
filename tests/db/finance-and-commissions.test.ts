import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as batchRoute } from '@/app/api/v1/commission-batches/route';
import { POST as calcRoute } from '@/app/api/v1/commission-calculations/route';
import { POST as planRoute } from '@/app/api/v1/commission-plans/route';
import { POST as journalRoute } from '@/app/api/v1/finance/journal-entries/route';
import { reverseCommissionCalculation } from '@/modules/commission';
import { buildSalePaidJournalLines, reverseJournalEntry } from '@/modules/finance';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  type VerifiedActorContext,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const PHASE_08_TABLES = [
  'finance.ledger_accounts',
  'finance.journal_entries',
  'finance.journal_lines',
  'commission.plans',
  'commission.plan_versions',
  'commission.calculations',
  'commission.batches',
  'commission.batch_items',
] as const;

describe('Phase 08 T-MONEY / T-COM / T-DB / T-RLS / T-API: Double-Entry Ledger & Commission Engine', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantId = parseTenantId(randomUUID());
  const ownerId = parseUserId(randomUUID());
  const ownerRoleId = randomUUID();
  const branchId = parseBranchId(randomUUID());
  const resource1 = randomUUID();
  const resource2 = randomUUID();
  const saleId = randomUUID();
  const saleLineId = randomUUID();
  const ownerToken = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantId.slice(0, 8);
    await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'FinCom Barber')`, [
      tenantId,
      `fincom-${suffix}`,
    ]);
    await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Owner Fin')`, [
      ownerId,
    ]);
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system) VALUES ($1, $2, 'owner', 'Propietario', true)`,
      [ownerRoleId, tenantId],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, ownerRoleId, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')`,
      [tenantId, ownerId, ownerRoleId],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'juarez', 'Sucursal Juárez')`,
      [branchId, tenantId],
    );
    await pool.query(
      `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name)
       VALUES ($1, $2, $3, 'barber', 'Barbero 1'), ($4, $2, $3, 'barber', 'Barbero 2')`,
      [resource1, tenantId, branchId, resource2],
    );
    await pool.query(
      `INSERT INTO sales.sales (id, tenant_id, branch_id, status, currency, subtotal_minor, discount_minor, tax_minor, total_minor, paid_minor, created_by_user_id)
       VALUES ($1, $2, $3, 'paid', 'MXN', 20000, 0, 3200, 23200, 23200, $4)`,
      [saleId, tenantId, branchId, ownerId],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $5, $6)`,
      [tenantId, ownerId, branchId, hashSessionToken(ownerToken), recentIso, inOneHour],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query('DELETE FROM commission.batch_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM commission.batches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM commission.calculations WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM commission.plan_versions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM commission.plans WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE finance.journal_lines DISABLE TRIGGER trg_finance_journal_lines_immutable',
    );
    await pool.query('DELETE FROM finance.journal_lines WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE finance.journal_lines ENABLE TRIGGER trg_finance_journal_lines_immutable',
    );
    await pool.query(
      'ALTER TABLE finance.journal_entries DISABLE TRIGGER trg_finance_journal_entries_immutable',
    );
    await pool.query('DELETE FROM finance.journal_entries WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE finance.journal_entries ENABLE TRIGGER trg_finance_journal_entries_immutable',
    );
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM sales.sales WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.resources WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [ownerId]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on all 8 finance.* and commission.* tables', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [PHASE_08_TABLES],
    );
    expect(res.rows).toHaveLength(PHASE_08_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('enforces DB-005 / FIN-003 at PostgreSQL level, immutability, and compensating journal reversals', async () => {
    // 1. Direct unbalanced insert into PostgreSQL MUST fail at COMMIT via deferred constraint trigger
    await expect(
      withTenantTransaction(pool, { tenantId, userId: ownerId }, async (client) => {
        const entry = await client.query<{ id: string }>(
          `INSERT INTO finance.journal_entries (tenant_id, source_type, source_id, idempotency_key, description, currency, created_by_user_id)
           VALUES ($1, 'manual', 'unbal-1', $2, 'Unbalanced test', 'MXN', $3) RETURNING id`,
          [tenantId, `unbal-${randomUUID().slice(0, 8)}`, ownerId],
        );
        await client.query(
          `INSERT INTO finance.journal_lines (tenant_id, journal_entry_id, account_code, side, amount_minor, currency)
           VALUES ($1, $2, 'asset.cash', 'debit', 1000, 'MXN'), ($1, $2, 'revenue.sales', 'credit', 900, 'MXN')`,
          [tenantId, entry.rows[0]!.id],
        );
      }),
    ).rejects.toThrow(/Unbalanced journal entry/);

    // 2. Balanced entry via API succeeds and is immutable
    const lines = buildSalePaidJournalLines({
      currency: 'MXN',
      paymentMethod: 'cash',
      netRevenueMinor: 20000,
      taxMinor: 3200,
    });
    const postRes = await journalRoute(
      new Request('http://localhost:3000/api/v1/finance/journal-entries', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `je-sale-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          sourceType: 'sale_paid',
          sourceId: saleId,
          description: 'Venta pagada efectivo',
          currency: 'MXN',
          lines,
        }),
      }),
    );
    expect(postRes.status).toBe(201);
    const { data: posted } = await postRes.json();

    // Direct UPDATE on journal_entries blocked by immutability trigger (DB-008)
    await expect(
      pool.query(`UPDATE finance.journal_entries SET description = 'Tampered' WHERE id = $1`, [
        posted.entryId,
      ]),
    ).rejects.toThrow(/Immutable table/);

    // Compensating reversal succeeds cleanly
    const ownerActor: VerifiedActorContext = {
      sessionId: randomUUID(),
      userId: ownerId,
      tenantId,
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };
    const rev = await reverseJournalEntry(pool, ownerActor, posted.entryId, 'Reembolso total', {
      requestId: createRequestId('req_rev_je_01'),
      idempotencyKey: `je-rev-${randomUUID().slice(0, 10)}`,
    });
    expect(rev.reversalEntryId).toBeTruthy();
  });

  it('executes full commission lifecycle: versioned plan, multi-provider split, proportional reversal, and single-payout batch (BR-046)', async () => {
    // 1. Create published commission plan (40% on net_of_tax)
    const planRes = await planRoute(
      new Request('http://localhost:3000/api/v1/commission-plans', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          code: 'barberos-std',
          name: 'Plan Estándar 40%',
          scopeType: 'tenant',
          baseType: 'net_of_tax',
          formulaType: 'percentage',
          rateBps: 4000,
          currency: 'MXN',
        }),
      }),
    );
    expect(planRes.status).toBe(201);
    const { data: plan } = await planRes.json();

    // 2. Multi-provider split (60% / 40% of 40% of 20000 = 8000 -> 4800 + 3200)
    const calcRes = await calcRoute(
      new Request('http://localhost:3000/api/v1/commission-calculations', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `com-calc-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          saleId,
          saleLineId,
          planVersionId: plan.planVersionId,
          quantity: 1,
          grossMinor: 23200,
          netOfDiscountMinor: 23200,
          netOfTaxMinor: 20000,
          shares: [
            { resourceId: resource1, shareBps: 6000 },
            { resourceId: resource2, shareBps: 4000 },
          ],
        }),
      }),
    );
    expect(calcRes.status).toBe(201);
    const { data: calc } = await calcRes.json();
    expect(calc.totalCommissionMinor).toBe(8000);
    expect(calc.calculations.map((c: { commissionMinor: number }) => c.commissionMinor)).toEqual([
      4800, 3200,
    ]);

    // 3. Proportional reversal (BR-045) for 50% refund on resource1's calculation (4800 -> -2400)
    const ownerActor: VerifiedActorContext = {
      sessionId: randomUUID(),
      userId: ownerId,
      tenantId,
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };
    const rev = await reverseCommissionCalculation(
      pool,
      ownerActor,
      calc.calculations[0].id,
      { refundedBaseMinor: 10000, reason: 'Reembolso parcial 50%' },
      {
        requestId: createRequestId('req_com_rev_01'),
        idempotencyKey: `com-rev-${randomUUID().slice(0, 10)}`,
      },
    );
    expect(rev.reversalMinor).toBe(-2400);

    // 4. Pay batch including both calculations + reversal -> net = 4800 + 3200 - 2400 = 5600
    const calcIds = [calc.calculations[0].id, calc.calculations[1].id, rev.reversalId];
    const batch1 = await batchRoute(
      new Request('http://localhost:3000/api/v1/commission-batches', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          periodStart: '2026-12-01T00:00:00Z',
          periodEnd: '2026-12-15T23:59:59Z',
          currency: 'MXN',
          calculationIds: calcIds,
          payoutRef: 'PAYOUT-2026-12-Q1',
        }),
      }),
    );
    expect(batch1.status).toBe(201);
    expect((await batch1.json()).data.totalMinor).toBe(5600);

    // BR-046: Re-paying an already-paid calculation in a second batch MUST fail with 409 CONFLICT
    const batchDup = await batchRoute(
      new Request('http://localhost:3000/api/v1/commission-batches', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerToken}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          branchId,
          periodStart: '2026-12-01T00:00:00Z',
          periodEnd: '2026-12-15T23:59:59Z',
          currency: 'MXN',
          calculationIds: [calc.calculations[0].id],
          payoutRef: 'PAYOUT-DUP',
        }),
      }),
    );
    expect(batchDup.status).toBe(409);
  });
});
