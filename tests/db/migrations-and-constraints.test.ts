import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { createPostgresPool, pingPostgres } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

describe('T-DB: Migrations, constraints (DB-001..DB-008), and GiST booking exclusion', () => {
  let pool: Pool;
  const tenantId = parseTenantId(randomUUID());
  const otherTenantId = parseTenantId(randomUUID());
  const userId = parseUserId(randomUUID());
  const branchId = parseBranchId(randomUUID());
  const resourceId = randomUUID();
  const roleId = randomUUID();

  beforeAll(async () => {
    pool = createPostgresPool(TEST_DB_URL);
    expect(await pingPostgres(pool)).toBe(true);

    // Apply all migrations and verify idempotency on second run
    await runMigrations(pool);
    const secondRun = await runMigrations(pool);
    expect(secondRun.applied).toHaveLength(0);
    expect(secondRun.skipped.length).toBeGreaterThanOrEqual(6);

    // Provision synthetic tenants & base records as migration owner (outside RLS test scope)
    const slugSuffix = tenantId.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Tenant DB Test'), ($3, $4, 'Other Tenant')`,
      [tenantId, `db-test-${slugSuffix}`, otherTenantId, `db-other-${slugSuffix}`],
    );
    await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Test User')`, [
      userId,
    ]);
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system) VALUES ($1, $2, 'owner', 'Propietario', true)`,
      [roleId, tenantId],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'main-branch', 'Sucursal Principal')`,
      [branchId, tenantId],
    );
    await pool.query(
      `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name) VALUES ($1, $2, $3, 'barber', 'Barbero 1')`,
      [resourceId, tenantId, branchId],
    );
  });

  afterAll(async () => {
    // Clean up synthetic test records (audit.events cleaned via temporary trigger disable only in test teardown)
    await pool.query('DELETE FROM booking.resource_allocations WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('DELETE FROM core.resources WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('DELETE FROM iam.memberships WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('DELETE FROM iam.roles WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [
      [tenantId, otherTenantId],
    ]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [userId]);
    await pool.end();
  });

  it('seeds canonical permissions catalog via idempotent upsert', async () => {
    const result = await pool.query<{ count: string }>(
      'SELECT count(*) AS count FROM iam.permissions',
    );
    expect(Number(result.rows[0]?.count)).toBeGreaterThanOrEqual(20);
  });

  it('enforces DB-001: branch code unique within tenant, reusable across different tenants', async () => {
    // Duplicate code in same tenant -> 23505 unique_violation
    await expect(
      withTenantTransaction(pool, { tenantId, userId }, async (client) => {
        await client.query(
          `INSERT INTO core.branches (tenant_id, code, name) VALUES ($1, 'main-branch', 'Duplicada')`,
          [tenantId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });

    // Same code in another tenant -> allowed
    await expect(
      withTenantTransaction(pool, { tenantId: otherTenantId, userId }, async (client) => {
        await client.query(
          `INSERT INTO core.branches (tenant_id, code, name) VALUES ($1, 'main-branch', 'Otra Sucursal')`,
          [otherTenantId],
        );
      }),
    ).resolves.toBeUndefined();
  });

  it('enforces DB-002: at most one active membership per (tenant_id, user_id)', async () => {
    await withTenantTransaction(pool, { tenantId, userId }, async (client) => {
      await client.query(
        `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')`,
        [tenantId, userId, roleId],
      );
    });

    await expect(
      withTenantTransaction(pool, { tenantId, userId }, async (client) => {
        await client.query(
          `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')`,
          [tenantId, userId, roleId],
        );
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('enforces DB-003 and GiST exclusion: rejects inverted/overlapping confirmed slots, allows contiguous and cancelled', async () => {
    // DB-003: end_at <= start_at fails check_violation (23514)
    await expect(
      withTenantTransaction(pool, { tenantId, userId, branchId }, async (client) => {
        await client.query(
          `INSERT INTO booking.resource_allocations (tenant_id, branch_id, resource_id, start_at, end_at, status)
           VALUES ($1, $2, $3, '2026-12-10T15:00:00Z', '2026-12-10T15:00:00Z', 'confirmed')`,
          [tenantId, branchId, resourceId],
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });

    // Confirmed slot [15:00, 15:30)
    await withTenantTransaction(pool, { tenantId, userId, branchId }, async (client) => {
      await client.query(
        `INSERT INTO booking.resource_allocations (tenant_id, branch_id, resource_id, start_at, end_at, status)
         VALUES ($1, $2, $3, '2026-12-10T15:00:00Z', '2026-12-10T15:30:00Z', 'confirmed')`,
        [tenantId, branchId, resourceId],
      );
    });

    // Overlapping slot [15:15, 15:45) in_service -> 23P01 exclusion_violation!
    let overlapError: unknown;
    try {
      await withTenantTransaction(pool, { tenantId, userId, branchId }, async (client) => {
        await client.query(
          `INSERT INTO booking.resource_allocations (tenant_id, branch_id, resource_id, start_at, end_at, status)
           VALUES ($1, $2, $3, '2026-12-10T15:15:00Z', '2026-12-10T15:45:00Z', 'in_service')`,
          [tenantId, branchId, resourceId],
        );
      });
    } catch (error) {
      overlapError = error;
    }
    expect(getPgErrorCode(overlapError)).toBe('23P01');

    // Contiguous slot [15:30, 16:00) -> allowed because range is half-open '[)'
    await expect(
      withTenantTransaction(pool, { tenantId, userId, branchId }, async (client) => {
        await client.query(
          `INSERT INTO booking.resource_allocations (tenant_id, branch_id, resource_id, start_at, end_at, status)
           VALUES ($1, $2, $3, '2026-12-10T15:30:00Z', '2026-12-10T16:00:00Z', 'confirmed')`,
          [tenantId, branchId, resourceId],
        );
      }),
    ).resolves.toBeUndefined();

    // Cancelled overlapping slot [15:00, 15:30) -> allowed
    await expect(
      withTenantTransaction(pool, { tenantId, userId, branchId }, async (client) => {
        await client.query(
          `INSERT INTO booking.resource_allocations (tenant_id, branch_id, resource_id, start_at, end_at, status)
           VALUES ($1, $2, $3, '2026-12-10T15:00:00Z', '2026-12-10T15:30:00Z', 'cancelled')`,
          [tenantId, branchId, resourceId],
        );
      }),
    ).resolves.toBeUndefined();
  });

  it('enforces DB-008 / SEC-012: audit.events is strictly append-only (no UPDATE or DELETE)', async () => {
    const eventId = randomUUID();
    await withTenantTransaction(pool, { tenantId, userId }, async (client) => {
      await client.query(
        `INSERT INTO audit.events (id, tenant_id, actor_user_id, action, target_type, target_id, outcome, request_id)
         VALUES ($1, $2, $3, 'branch.created', 'branch', $4, 'success', 'req_audit_001')`,
        [eventId, tenantId, userId, branchId],
      );
    });

    // Even as table owner (bypassing role grants), immutability trigger blocks UPDATE and DELETE
    await expect(
      pool.query(`UPDATE audit.events SET outcome = 'denied' WHERE id = $1`, [eventId]),
    ).rejects.toThrow(/Immutable table audit\.events/);

    await expect(pool.query(`DELETE FROM audit.events WHERE id = $1`, [eventId])).rejects.toThrow(
      /Immutable table audit\.events/,
    );
  });

  it('rejects empty connection strings and enforces migration immutability & rollback (AGENTS.md §8)', async () => {
    expect(() => createPostgresPool('')).toThrow(/must not be empty/);

    const tempDir = mkdtempSync(path.join(tmpdir(), 'barbetheus-mig-'));
    const tempVersion = `9998_temp_${randomUUID().slice(0, 8).replace(/-/g, '')}.sql`;
    const failingVersion = `9999_fail_${randomUUID().slice(0, 8).replace(/-/g, '')}.sql`;

    try {
      const tempFile = path.join(tempDir, tempVersion);
      writeFileSync(tempFile, 'SELECT 1;', 'utf8');

      // 1. Apply new migration cleanly
      const first = await runMigrations(pool, tempDir);
      expect(first.applied).toEqual([tempVersion]);

      // 2. Tampering with an already-applied migration must throw checksum mismatch
      writeFileSync(tempFile, 'SELECT 2;', 'utf8');
      await expect(runMigrations(pool, tempDir)).rejects.toThrow(/checksum mismatch/i);

      // Restore original content, add a failing SQL migration, verify rollback
      writeFileSync(tempFile, 'SELECT 1;', 'utf8');
      writeFileSync(
        path.join(tempDir, failingVersion),
        'SELECT * FROM nonexistent_table_xyz;',
        'utf8',
      );
      await expect(runMigrations(pool, tempDir)).rejects.toThrow(new RegExp(failingVersion));
    } finally {
      await pool.query('DELETE FROM public.schema_migrations WHERE version = ANY($1::text[])', [
        [tempVersion, failingVersion],
      ]);
      rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
