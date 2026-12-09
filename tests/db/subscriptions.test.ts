import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as postSubCheck } from '@/app/api/v1/subscriptions/check/route';
import { GET as getSubscription, PUT as putSubscription } from '@/app/api/v1/subscriptions/route';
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

const PHASE_13_TABLES = ['core.saas_subscriptions', 'core.saas_subscription_events'] as const;

describe('Phase 13 T-DB / T-RLS / T-API: SaaS Subscriptions, Plan Limits & Data-Preserving Suspension', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());
  const ownerRoleA = randomUUID();
  const ownerRoleB = randomUUID();
  const ownerAToken = generateOpaqueSessionToken();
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
       VALUES ($1, $2, 'Sub Alpha'), ($3, $4, 'Sub Beta')`,
      [tenantA, `sub-alpha-${suffix}`, tenantB, `sub-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Owner B')`,
      [ownerA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true),
              ($3, $4, 'owner', 'Propietario', true)`,
      [ownerRoleA, tenantA, ownerRoleB, tenantB],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3), ($4, $5, $3)`,
        [tenantA, ownerRoleA, perm, tenantB, ownerRoleB],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($4, $5, $6, 'active')`,
      [tenantA, ownerA, ownerRoleA, tenantB, ownerB, ownerRoleB],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, $4, $4, $5), ($6, $7, $8, $4, $4, $5)`,
      [
        tenantA,
        ownerA,
        hashSessionToken(ownerAToken),
        recentIso,
        inOneHour,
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
        'ALTER TABLE core.saas_subscription_events DISABLE TRIGGER trg_core_saas_subscription_events_immutable',
      );
      await pool.query(
        'DELETE FROM core.saas_subscription_events WHERE tenant_id = ANY($1::uuid[])',
        [[tenantA, tenantB]],
      );
      await pool.query('DELETE FROM core.saas_subscriptions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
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
        [ownerA, ownerB],
      ]);
    } finally {
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE core.saas_subscription_events ENABLE TRIGGER trg_core_saas_subscription_events_immutable',
      );
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    }
  });

  it('T-RLS: Phase 13 subscription tables enforce FORCE RLS', async () => {
    for (const fqName of PHASE_13_TABLES) {
      const [schema, table] = fqName.split('.');
      const res = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
        `SELECT c.relrowsecurity, c.relforcerowsecurity
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = $1 AND c.relname = $2`,
        [schema, table],
      );
      expect(res.rows[0]?.relrowsecurity, `${fqName} RLS`).toBe(true);
      expect(res.rows[0]?.relforcerowsecurity, `${fqName} FORCE RLS`).toBe(true);
    }
  });

  it('T-BR-069 / T-BR-070 / T-API / T-RLS: enforces plan limits on server, preserves data on downgrade and suspension, and preserves admin exports', async () => {
    // 1. Activate growth plan (max 5 branches)
    const growthRes = await putSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'PUT',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ planCode: 'growth', status: 'active' }),
      }),
    );
    expect(growthRes.status).toBe(200);

    // Create 2 branches under growth plan
    await createBranch(
      pool,
      actorA,
      { code: 'sub-b1', name: 'Sucursal 1', timeZone: 'America/Mexico_City', currency: 'MXN' },
      { requestId: createRequestId() },
    );
    await createBranch(
      pool,
      actorA,
      { code: 'sub-b2', name: 'Sucursal 2', timeZone: 'America/Mexico_City', currency: 'MXN' },
      { requestId: createRequestId() },
    );

    // 2. Downgrade to starter (max 1 branch) -> MUST preserve both branches (BR-069)
    const downgradeRes = await putSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'PUT',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          planCode: 'starter',
          status: 'active',
          reason: 'cost_optimization',
        }),
      }),
    );
    expect(downgradeRes.status).toBe(200);
    const downgraded = (await downgradeRes.json()) as {
      data: {
        planCode: string;
        maxBranches: number;
        usage: { activeBranches: number };
        overLimit: { branches: boolean };
      };
    };
    expect(downgraded.data.planCode).toBe('starter');
    expect(downgraded.data.maxBranches).toBe(1);
    expect(downgraded.data.usage.activeBranches).toBe(2);
    expect(downgraded.data.overLimit.branches).toBe(true);

    // Creating another branch MUST be blocked server-side (422 RULE_VIOLATION)
    const blockedBranchRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'branch.create' }),
      }),
    );
    expect(blockedBranchRes.status).toBe(422);

    // 3. Suspend subscription -> sets retentionUntil, preserves data, blocks operational writes, preserves admin exports (BR-070)
    const suspendRes = await putSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'PUT',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          planCode: 'starter',
          status: 'suspended',
          reason: 'invoice_unpaid',
          retentionDays: 180,
        }),
      }),
    );
    expect(suspendRes.status).toBe(200);
    const suspended = (await suspendRes.json()) as {
      data: { status: string; retentionUntil: string | null; usage: { activeBranches: number } };
    };
    expect(suspended.data.status).toBe('suspended');
    expect(suspended.data.retentionUntil).toBeTruthy();
    expect(suspended.data.usage.activeBranches).toBe(2);

    // Operational write blocked
    const opBlockedRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'booking.write' }),
      }),
    );
    expect(opBlockedRes.status).toBe(422);

    // Administrative export preserved
    const exportAllowedRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'report.export' }),
      }),
    );
    expect(exportAllowedRes.status).toBe(200);

    // 4. GET /api/v1/subscriptions for Tenant B is isolated (default trialing, 0 branches)
    const tenantBSubRes = await getSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'GET',
        headers: authHeaders(ownerBToken, tenantB),
      }),
    );
    expect(tenantBSubRes.status).toBe(200);
    const tenantBSub = (await tenantBSubRes.json()) as {
      data: { status: string; usage: { activeBranches: number } };
    };
    expect(tenantBSub.data.status).toBe('trialing');
    expect(tenantBSub.data.usage.activeBranches).toBe(0);

    // 5. Immutable subscription events cannot be updated or deleted
    await expect(
      withTenantTransaction(pool, { tenantId: tenantA, userId: ownerA }, async (client) => {
        await client.query(`UPDATE core.saas_subscription_events SET reason = 'tampered'`);
      }),
    ).rejects.toThrow();
  });
});
