import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { GET as getSyncChanges } from '@/app/api/v1/sync/changes/route';
import { POST as postSyncPush } from '@/app/api/v1/sync/push/route';
import { createBranch } from '@/modules/core';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  type VerifiedActorContext,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 14 T-OFF / T-RLS / T-API: Offline Pull/Push, Idempotency, Conflicts & Revocation', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const barberNoSyncA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());

  const ownerRoleA = randomUUID();
  const barberRoleA = randomUUID();
  const ownerRoleB = randomUUID();

  const ownerAToken = generateOpaqueSessionToken();
  const barberAToken = generateOpaqueSessionToken();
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
       VALUES ($1, $2, 'Sync Alpha'), ($3, $4, 'Sync Beta')`,
      [tenantA, `sync-alpha-${suffix}`, tenantB, `sync-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Barber NoSync A'), ($3, 'Owner B')`,
      [ownerA, barberNoSyncA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true),
              ($3, $2, 'barber', 'Barbero', true),
              ($4, $5, 'owner', 'Propietario', true)`,
      [ownerRoleA, tenantA, barberRoleA, ownerRoleB, tenantB],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3), ($4, $5, $3)`,
        [tenantA, ownerRoleA, perm, tenantB, ownerRoleB],
      );
    }
    for (const perm of ROLE_PERMISSION_TEMPLATES.barber) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3)`,
        [tenantA, barberRoleA, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active'), ($6, $7, $8, 'active')`,
      [tenantA, ownerA, ownerRoleA, barberNoSyncA, barberRoleA, tenantB, ownerB, ownerRoleB],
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
        barberNoSyncA,
        hashSessionToken(barberAToken),
        tenantB,
        ownerB,
        hashSessionToken(ownerBToken),
      ],
    );
  });

  afterAll(async () => {
    try {
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await pool.query('DELETE FROM audit.sync_operations WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM booking.appointments WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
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
        [ownerA, barberNoSyncA, ownerB],
      ]);
    } finally {
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    }
  });

  it('T-RLS: audit.sync_operations enforces FORCE RLS', async () => {
    const res = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'audit' AND c.relname = 'sync_operations'`,
    );
    expect(res.rows[0]?.relrowsecurity).toBe(true);
    expect(res.rows[0]?.relforcerowsecurity).toBe(true);
  });

  it('T-OFF: handles pull cursor, idempotent push, two-device stale conflict, prohibited offline op, and revocation purge header', async () => {
    const branch = await createBranch(
      pool,
      actorA,
      {
        code: 'sync-01',
        name: 'Sucursal Condesa',
        timeZone: 'America/Mexico_City',
        currency: 'MXN',
      },
      { requestId: createRequestId() },
    );

    // Insert a confirmed appointment (version 1) for offline check-in
    const apptId = randomUUID();
    const startAt = new Date(Date.now() + 1_800_000).toISOString();
    const endAt = new Date(Date.now() + 4_500_000).toISOString();
    await pool.query(
      `INSERT INTO booking.appointments (id, tenant_id, branch_id, customer_name, source, status, start_at, end_at, version)
       VALUES ($1, $2, $3, 'Cliente Offline', 'staff', 'confirmed', $4, $5, 1)`,
      [apptId, tenantA, branch.id, startAt, endAt],
    );

    // 1. Pull changes for Tenant A -> sees branch & confirmed appointment
    const pullRes = await getSyncChanges(
      new Request('http://localhost/api/v1/sync/changes', {
        method: 'GET',
        headers: authHeaders(ownerAToken, tenantA),
      }),
    );
    expect(pullRes.status).toBe(200);
    const pullBody = (await pullRes.json()) as {
      data: { changes: { entity: string; id: string }[]; nextCursor: string };
    };
    expect(pullBody.data.changes.some((c) => c.entity === 'appointment' && c.id === apptId)).toBe(
      true,
    );
    expect(pullBody.data.nextCursor).toBeTruthy();

    // 2. Push batch:
    //    - op1: valid appointment.check_in (baseVersion 1) -> accepted (serverVersion 2)
    //    - op1 duplicate retry -> already_applied
    //    - op2 from second device with stale baseVersion 1 -> conflict (NEVER last-write-wins!)
    //    - op3 prohibited payment.capture -> forbidden (BR-064)
    const op1 = randomUUID();
    const op2 = randomUUID();
    const op3 = randomUUID();
    const device1 = randomUUID();
    const device2 = randomUUID();
    const nowIso = new Date().toISOString();

    const pushRes = await postSyncPush(
      new Request('http://localhost/api/v1/sync/push', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          commands: [
            {
              operationId: op1,
              type: 'appointment.check_in',
              entityId: apptId,
              baseVersion: 1,
              payload: {},
              deviceId: device1,
              createdAt: nowIso,
            },
            {
              operationId: op1,
              type: 'appointment.check_in',
              entityId: apptId,
              baseVersion: 1,
              payload: {},
              deviceId: device1,
              createdAt: nowIso,
            },
            {
              operationId: op2,
              type: 'appointment.check_in',
              entityId: apptId,
              baseVersion: 1,
              payload: {},
              deviceId: device2,
              createdAt: nowIso,
            },
            {
              operationId: op3,
              type: 'payment.capture',
              entityId: randomUUID(),
              baseVersion: 1,
              payload: { amountMinor: 50_000 },
              deviceId: device1,
              createdAt: nowIso,
            },
          ],
        }),
      }),
    );
    expect(pushRes.status).toBe(200);
    const pushBody = (await pushRes.json()) as {
      data: { results: { operationId: string; outcome: string; serverVersion: number | null }[] };
    };
    expect(pushBody.data.results[0]).toMatchObject({
      operationId: op1,
      outcome: 'accepted',
      serverVersion: 2,
    });
    expect(pushBody.data.results[1]).toMatchObject({
      operationId: op1,
      outcome: 'already_applied',
      serverVersion: 2,
    });
    expect(pushBody.data.results[2]).toMatchObject({
      operationId: op2,
      outcome: 'conflict',
      serverVersion: 2,
    });
    expect(pushBody.data.results[3]).toMatchObject({
      operationId: op3,
      outcome: 'forbidden',
    });

    // 3. Unauthorized / revoked actor receives 403 + X-Sync-Purge-Required: true
    const revokedRes = await getSyncChanges(
      new Request('http://localhost/api/v1/sync/changes', {
        method: 'GET',
        headers: authHeaders(barberAToken, tenantA),
      }),
    );
    expect(revokedRes.status).toBe(403);
    expect(revokedRes.headers.get('x-sync-purge-required')).toBe('true');

    // 4. Tenant B sees ZERO sync operations from Tenant A (T-RLS)
    const tenantBOps = await withTenantTransaction(
      pool,
      { tenantId: tenantB, userId: ownerB },
      async (client) => {
        const r = await client.query('SELECT operation_id FROM audit.sync_operations');
        return r.rows;
      },
    );
    expect(tenantBOps).toHaveLength(0);
  });
});
