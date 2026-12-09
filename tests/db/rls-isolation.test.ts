import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const MULTI_TENANT_TABLES = [
  'iam.tenants',
  'iam.roles',
  'iam.role_permissions',
  'iam.memberships',
  'core.branches',
  'core.resources',
  'core.settings',
  'booking.resource_allocations',
  'audit.events',
  'audit.outbox_events',
  'audit.idempotency_keys',
] as const;

describe('T-RLS: Multi-tenant Row Level Security isolation (ADR-003, SEC-001, SEC-003)', () => {
  let pool: Pool;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const userA = parseUserId(randomUUID());
  const userB = parseUserId(randomUUID());
  const branchA = parseBranchId(randomUUID());
  const branchB = parseBranchId(randomUUID());
  const resourceB = randomUUID();

  beforeAll(async () => {
    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Barberia Alpha'), ($3, $4, 'Barberia Beta')`,
      [tenantA, `rls-alpha-${suffix}`, tenantB, `rls-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'User Alpha'), ($2, 'User Beta')`,
      [userA, userB],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name)
       VALUES ($1, $2, 'alpha-1', 'Alpha Centro'), ($3, $4, 'beta-1', 'Beta Norte')`,
      [branchA, tenantA, branchB, tenantB],
    );
    await pool.query(
      `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name)
       VALUES ($1, $2, $3, 'barber', 'Barbero Beta')`,
      [resourceB, tenantB, branchB],
    );
  });

  afterAll(async () => {
    await pool.query('DELETE FROM core.resources WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [[userA, userB]]);
    await pool.end();
  });

  it('verifies ENABLE and FORCE ROW LEVEL SECURITY on every multi-tenant table', async () => {
    const result = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `
      SELECT
        n.nspname || '.' || c.relname AS fqn,
        c.relrowsecurity,
        c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname || '.' || c.relname = ANY($1::text[])
    `,
      [MULTI_TENANT_TABLES],
    );

    expect(result.rows).toHaveLength(MULTI_TENANT_TABLES.length);
    for (const row of result.rows) {
      expect(row.relrowsecurity, `${row.fqn} must have RLS enabled`).toBe(true);
      expect(row.relforcerowsecurity, `${row.fqn} must have FORCE RLS enabled`).toBe(true);
    }
  });

  it('denies all reads and writes by default when tenant context is unset (SEC-002)', async () => {
    const readCount = await withUnscopedAppTransaction(pool, async (client) => {
      const res = await client.query('SELECT id FROM core.branches');
      return res.rowCount ?? 0;
    });
    expect(readCount).toBe(0);

    await expect(
      withUnscopedAppTransaction(pool, async (client) => {
        await client.query(
          `INSERT INTO core.branches (tenant_id, code, name) VALUES ($1, 'sneak', 'Unauthorized')`,
          [tenantA],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('isolates SELECT between Tenant A and Tenant B even when querying known UUIDs (SEC-003)', async () => {
    const visibleToA = await withTenantTransaction(
      pool,
      { tenantId: tenantA, userId: userA },
      async (client) => {
        const allBranches = await client.query<{ id: string }>('SELECT id FROM core.branches');
        const targetedB = await client.query<{ id: string }>(
          'SELECT id FROM core.branches WHERE id = $1',
          [branchB],
        );
        const targetedResourceB = await client.query<{ id: string }>(
          'SELECT id FROM core.resources WHERE id = $1',
          [resourceB],
        );
        return {
          allIds: allBranches.rows.map((r) => r.id),
          targetedBCount: targetedB.rowCount ?? 0,
          targetedResourceBCount: targetedResourceB.rowCount ?? 0,
        };
      },
    );

    expect(visibleToA.allIds).toEqual([branchA]);
    expect(visibleToA.targetedBCount).toBe(0);
    expect(visibleToA.targetedResourceBCount).toBe(0);
  });

  it('blocks cross-tenant INSERT, UPDATE, DELETE, and cross-tenant FK references', async () => {
    // 1. Cross-tenant INSERT (Tenant A tries to insert a row claiming tenant_id = Tenant B) -> 42501
    await expect(
      withTenantTransaction(pool, { tenantId: tenantA, userId: userA }, async (client) => {
        await client.query(
          `INSERT INTO core.branches (tenant_id, code, name) VALUES ($1, 'forged', 'Forged Branch')`,
          [tenantB],
        );
      }),
    ).rejects.toMatchObject({ code: '42501' });

    // 2. Cross-tenant UPDATE & DELETE targeting Tenant B's known UUID affect 0 rows
    const mutationCounts = await withTenantTransaction(
      pool,
      { tenantId: tenantA, userId: userA },
      async (client) => {
        const upd = await client.query(`UPDATE core.branches SET name = 'Hacked' WHERE id = $1`, [
          branchB,
        ]);
        const del = await client.query(`DELETE FROM core.branches WHERE id = $1`, [branchB]);
        return { updated: upd.rowCount ?? 0, deleted: del.rowCount ?? 0 };
      },
    );
    expect(mutationCounts).toEqual({ updated: 0, deleted: 0 });

    // Confirm Tenant B's branch is untouched
    const betaName = await withTenantTransaction(
      pool,
      { tenantId: tenantB, userId: userB },
      async (client) => {
        const res = await client.query<{ name: string }>(
          'SELECT name FROM core.branches WHERE id = $1',
          [branchB],
        );
        return res.rows[0]?.name;
      },
    );
    expect(betaName).toBe('Beta Norte');

    // 3. Cross-tenant FK reference: Tenant A inserts resource with tenant_id=A but branch_id=B -> 23503
    await expect(
      withTenantTransaction(pool, { tenantId: tenantA, userId: userA }, async (client) => {
        await client.query(
          `INSERT INTO core.resources (tenant_id, branch_id, resource_type, name)
           VALUES ($1, $2, 'barber', 'Cross-tenant FK Attempt')`,
          [tenantA, branchB],
        );
      }),
    ).rejects.toMatchObject({ code: '23503' });
  });

  it('does not leak tenant context across pooled connections after transaction commit', async () => {
    const singleConnPool = createPostgresPool(TEST_DB_URL, { max: 1 });
    try {
      await withTenantTransaction(
        singleConnPool,
        { tenantId: tenantA, userId: userA },
        async (client) => {
          const res = await client.query<{ tid: string }>('SELECT iam.current_tenant_id() AS tid');
          expect(res.rows[0]?.tid).toBe(tenantA);
        },
      );

      // Next transaction on the exact same pooled connection without context must see NULL and 0 rows
      const leaked = await withUnscopedAppTransaction(singleConnPool, async (client) => {
        const tidRes = await client.query<{ tid: string | null }>(
          'SELECT iam.current_tenant_id() AS tid',
        );
        const rowsRes = await client.query('SELECT id FROM core.branches');
        return { tid: tidRes.rows[0]?.tid, rowCount: rowsRes.rowCount ?? 0 };
      });

      expect(leaked.tid).toBeNull();
      expect(leaked.rowCount).toBe(0);
    } finally {
      await singleConnPool.end();
    }
  });
});
