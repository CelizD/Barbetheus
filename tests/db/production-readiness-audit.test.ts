import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as postAssistantQuery } from '@/app/api/v1/assistant/query/route';
import { GET as getReport } from '@/app/api/v1/reports/route';
import { POST as postSyncPush } from '@/app/api/v1/sync/push/route';
import { createService } from '@/modules/catalog';
import { createBranch } from '@/modules/core';
import { postJournalEntry } from '@/modules/finance';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  type VerifiedActorContext,
} from '@/modules/iam';
import { captureSalePayment, createSale } from '@/modules/sales';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const DOMAIN_SCHEMAS = [
  'iam',
  'core',
  'catalog',
  'crm',
  'booking',
  'sales',
  'finance',
  'commission',
  'inventory',
  'messaging',
  'audit',
] as const;

describe('Phase 16 Production Readiness Audit: Global T-RLS Sweep, T-E2E Golden Path & T-PERF p95', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantId = parseTenantId(randomUUID());
  const ownerId = parseUserId(randomUUID());
  const ownerRoleId = randomUUID();
  const ownerToken = generateOpaqueSessionToken();

  const actor: VerifiedActorContext = {
    sessionId: randomUUID(),
    userId: ownerId,
    tenantId,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };

  function authHeaders(): Record<string, string> {
    return {
      authorization: `Bearer ${ownerToken}`,
      'x-tenant-id': tenantId,
      'content-type': 'application/json',
    };
  }

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantId.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Prod Audit Shop')`,
      [tenantId, `prod-audit-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Audit Owner')`,
      [ownerId],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true)`,
      [ownerRoleId, tenantId],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, ownerRoleId, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active')`,
      [tenantId, ownerId, ownerRoleId],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $4, $5)`,
      [tenantId, ownerId, hashSessionToken(ownerToken), recentIso, inOneHour],
    );
  });

  afterAll(async () => {
    try {
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
      );
      await pool.query(
        'ALTER TABLE finance.journal_lines DISABLE TRIGGER trg_finance_journal_lines_immutable',
      );
      await pool.query(
        'ALTER TABLE finance.journal_entries DISABLE TRIGGER trg_finance_journal_entries_immutable',
      );

      await pool.query('DELETE FROM audit.sync_operations WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM audit.idempotency_keys WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM finance.journal_lines WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM finance.journal_entries WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM sales.payments WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM sales.sale_lines WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM sales.sales WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM booking.appointments WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [ownerId]);
    } finally {
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
      );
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

  it('T-SEC / T-RLS GLOBAL AUDIT: 100% of multi-tenant tables across all 11 schemas enforce FORCE RLS and barbetheus_app is NOBYPASSRLS', async () => {
    // 1. Verify application DB role cannot bypass RLS
    const roleRes = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'barbetheus_app'`,
    );
    expect(roleRes.rows[0]?.rolsuper).toBe(false);
    expect(roleRes.rows[0]?.rolbypassrls).toBe(false);

    // 2. Inspect EVERY table with a tenant_id column across all 11 BARBETHEUS schemas
    const tablesRes = await pool.query<{
      schema_name: string;
      table_name: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
      policy_count: string;
    }>(
      `SELECT n.nspname AS schema_name,
              c.relname AS table_name,
              c.relrowsecurity,
              c.relforcerowsecurity,
              (SELECT COUNT(*) FROM pg_policy p WHERE p.polrelid = c.oid)::text AS policy_count
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       JOIN information_schema.columns col
         ON col.table_schema = n.nspname
        AND col.table_name = c.relname
        AND col.column_name = 'tenant_id'
       WHERE c.relkind = 'r'
         AND n.nspname = ANY($1::text[])
       ORDER BY n.nspname, c.relname`,
      [DOMAIN_SCHEMAS],
    );

    expect(tablesRes.rows.length).toBeGreaterThanOrEqual(30);
    for (const row of tablesRes.rows) {
      const fq = `${row.schema_name}.${row.table_name}`;
      expect(row.relrowsecurity, `${fq} must ENABLE RLS`).toBe(true);
      expect(row.relforcerowsecurity, `${fq} must FORCE RLS`).toBe(true);
      expect(Number(row.policy_count), `${fq} must define RLS policy`).toBeGreaterThanOrEqual(1);
    }
  });

  it('T-E2E & T-PERF: golden path (branch -> catalog -> booking -> offline check-in -> POS -> ledger -> report -> advisory assistant) within NFR-002 p95 budget', async () => {
    // 1. Provision branch & published service
    const branch = await createBranch(
      pool,
      actor,
      { code: 'e2e-01', name: 'Sucursal Piloto', timeZone: 'America/Mexico_City', currency: 'MXN' },
      { requestId: createRequestId() },
    );
    const branchId = parseBranchId(branch.id);

    const created = await createService(
      pool,
      actor,
      {
        code: 'corte-piloto',
        name: 'Corte Piloto v1',
        description: 'Servicio completo',
        status: 'published',
        durationMinutes: 45,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 5,
        price: { amount: 40_000, currency: 'MXN' },
        branchIds: [branch.id],
      },
      { requestId: createRequestId() },
    );

    // 2. Confirmed appointment -> Offline check-in via /api/v1/sync/push
    const apptId = randomUUID();
    const startAt = new Date(Date.now() + 900_000).toISOString();
    const endAt = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO booking.appointments (id, tenant_id, branch_id, customer_name, source, status, start_at, end_at, version)
       VALUES ($1, $2, $3, 'Cliente Piloto', 'public', 'confirmed', $4, $5, 1)`,
      [apptId, tenantId, branch.id, startAt, endAt],
    );

    const checkInRes = await postSyncPush(
      new Request('http://localhost/api/v1/sync/push', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          commands: [
            {
              operationId: randomUUID(),
              type: 'appointment.check_in',
              entityId: apptId,
              baseVersion: 1,
              payload: {},
              deviceId: randomUUID(),
              createdAt: new Date().toISOString(),
            },
          ],
        }),
      }),
    );
    expect(checkInRes.status).toBe(200);

    // 3. POS Sale + Payment + Balanced Double-Entry Journal Entry
    const sale = await createSale(
      pool,
      actor,
      {
        branchId,
        currency: 'MXN',
        orderDiscountMinor: 0,
        lines: [
          {
            itemType: 'service',
            serviceVersionId: created.activeVersion.id,
            quantity: 1,
            lineDiscountMinor: 0,
            taxRateBps: 0,
            taxMode: 'exclusive',
          },
        ],
      },
      { requestId: createRequestId(), idempotencyKey: `e2e-sale-${randomUUID().slice(0, 8)}` },
    );

    await captureSalePayment(
      pool,
      actor,
      sale.id,
      { method: 'card_tokenized', amountMinor: 40_000, tipMinor: 0, currency: 'MXN' },
      { requestId: createRequestId(), idempotencyKey: `e2e-pay-${randomUUID().slice(0, 8)}` },
    );

    await postJournalEntry(
      pool,
      actor,
      {
        branchId,
        sourceType: 'sale',
        sourceId: sale.id,
        description: 'Asiento E2E Piloto',
        currency: 'MXN',
        lines: [
          {
            accountCode: '1100-card-clearing',
            side: 'debit',
            amountMinor: 40_000,
            currency: 'MXN',
          },
          {
            accountCode: '4100-service-revenue',
            side: 'credit',
            amountMinor: 40_000,
            currency: 'MXN',
          },
        ],
      },
      { requestId: createRequestId(), idempotencyKey: `e2e-je-${randomUUID().slice(0, 8)}` },
    );

    // 4. Ledger-reconciled report + Advisory assistant + T-PERF p95 latency check
    const fromIso = new Date(Date.now() - 3_600_000).toISOString();
    const toIso = new Date(Date.now() + 7_200_000).toISOString();

    const latenciesMs: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const t0 = performance.now();
      const rptRes = await getReport(
        new Request(
          `http://localhost/api/v1/reports?type=sales_and_profitability&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&timeZone=America/Mexico_City&currency=MXN&branchId=${branch.id}`,
          { method: 'GET', headers: authHeaders() },
        ),
      );
      latenciesMs.push(performance.now() - t0);
      expect(rptRes.status).toBe(200);
      if (i === 0) {
        const body = (await rptRes.json()) as {
          data: { summary: { netSalesMinor: number; ledgerReconciled: boolean } };
        };
        expect(body.data.summary.netSalesMinor).toBe(40_000);
        expect(body.data.summary.ledgerReconciled).toBe(true);
      }
    }

    latenciesMs.sort((a, b) => a - b);
    const p95 = latenciesMs[Math.floor(latenciesMs.length * 0.95)] ?? 0;
    expect(p95).toBeLessThan(300);

    const astRes = await postAssistantQuery(
      new Request('http://localhost/api/v1/assistant/query', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          prompt: '¿Cuánto hemos vendido hoy y cuál es la ocupación?',
          from: fromIso,
          to: toIso,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(astRes.status).toBe(200);
    const astBody = (await astRes.json()) as {
      data: { readOnly: boolean; executedActions: unknown[]; answer: string };
    };
    expect(astBody.data.readOnly).toBe(true);
    expect(astBody.data.executedActions).toEqual([]);
    expect(astBody.data.answer).toContain('400.00 MXN');
  });
});
