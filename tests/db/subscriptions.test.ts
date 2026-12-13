import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { POST as postSubCheck } from '@/app/api/v1/subscriptions/check/route';
import { GET as listBranchesGet, POST as postBranch } from '@/app/api/v1/branches/route';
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

  it('T-BR-069 / T-BR-070 / T-API / T-RLS: enforces plan limits in the database, preserves data on downgrade and suspension, blocks writes (402) but keeps reads/exports, and never lets a tenant grant itself paid state', async () => {
    // 1. A paid growth subscription (as the billing provider would leave it)
    await pool.query(
      `INSERT INTO core.saas_subscriptions (tenant_id, plan_code, status, max_branches, max_staff,
         monthly_price_minor, currency, current_period_start, current_period_end)
       VALUES ($1, 'growth', 'active', 5, 30, 149900, 'MXN', now(), now() + interval '30 days')`,
      [tenantA],
    );
    for (const n of [1, 2]) {
      await createBranch(
        pool,
        actorA,
        {
          code: `sub-b${n}`,
          name: `Sucursal ${n}`,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        },
        { requestId: createRequestId() },
      );
    }

    // 2. Downgrade keeps both branches (BR-069) but flags over-limit
    const downgradeRes = await putSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'PUT',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ planCode: 'starter', reason: 'cost_optimization' }),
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

    // The advisory check AND the database trigger both refuse a third branch
    const blockedBranchRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'branch.create' }),
      }),
    );
    expect(blockedBranchRes.status).toBe(422);
    await expect(
      createBranch(
        pool,
        actorA,
        { code: 'sub-b3', name: 'Sucursal 3', timeZone: 'America/Mexico_City', currency: 'MXN' },
        { requestId: createRequestId() },
      ),
    ).rejects.toMatchObject({ code: 'P0402' });

    // 3. A tenant can NOT upgrade itself or force payment states (no free upgrade / reactivation)
    for (const body of [
      { planCode: 'growth' },
      { planCode: 'starter', status: 'suspended' },
      { planCode: 'starter', status: 'trialing' },
    ]) {
      const res = await putSubscription(
        new Request('http://localhost/api/v1/subscriptions', {
          method: 'PUT',
          headers: authHeaders(ownerAToken, tenantA),
          body: JSON.stringify(body),
        }),
      );
      expect(res.status, JSON.stringify(body)).toBe(403);
    }

    // 4. Suspension (set by provider/cron): writes -> 402, reads and exports preserved (BR-070)
    await pool.query(
      `UPDATE core.saas_subscriptions SET status = 'suspended', suspended_reason = 'invoice_unpaid',
         retention_until = now() + interval '180 days' WHERE tenant_id = $1`,
      [tenantA],
    );
    const suspendedGet = await getSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'GET',
        headers: authHeaders(ownerAToken, tenantA),
      }),
    );
    expect(suspendedGet.status).toBe(200);
    const suspended = (await suspendedGet.json()) as {
      data: { status: string; retentionUntil: string | null; usage: { activeBranches: number } };
    };
    expect(suspended.data.status).toBe('suspended');
    expect(suspended.data.retentionUntil).toBeTruthy();
    expect(suspended.data.usage.activeBranches).toBe(2);

    const writeBlocked = await postBranch(
      new Request('http://localhost/api/v1/branches', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          code: 'sub-b9',
          name: 'X',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(writeBlocked.status).toBe(402);
    expect(((await writeBlocked.json()) as { error: { code: string } }).error.code).toBe(
      'SUBSCRIPTION_INACTIVE',
    );
    const readAllowed = await listBranchesGet(
      new Request('http://localhost/api/v1/branches', {
        method: 'GET',
        headers: authHeaders(ownerAToken, tenantA),
      }),
    );
    expect(readAllowed.status).toBe(200);

    const opBlockedRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'booking.write' }),
      }),
    );
    expect(opBlockedRes.status).toBe(422);
    const exportAllowedRes = await postSubCheck(
      new Request('http://localhost/api/v1/subscriptions/check', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({ operation: 'report.export' }),
      }),
    );
    expect(exportAllowedRes.status).toBe(200);

    // 5. Tenant B is isolated: no persisted subscription means no invented trial.
    const missingSubscription = await getSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'GET',
        headers: authHeaders(ownerBToken, tenantB),
      }),
    );
    expect(missingSubscription.status).toBe(404);
    await pool.query(
      `INSERT INTO core.saas_subscriptions (tenant_id, plan_code, status, max_branches, max_staff,
        monthly_price_minor, currency, current_period_start, current_period_end)
       VALUES ($1, 'starter', 'trialing', 1, 5, 89000, 'MXN', now(), now() + interval '14 days')`,
      [tenantB],
    );
    // A genuinely provisioned trial has its own plan and zero branch usage.
    const tenantBSubRes = await getSubscription(
      new Request('http://localhost/api/v1/subscriptions', {
        method: 'GET',
        headers: authHeaders(ownerBToken, tenantB),
      }),
    );
    expect(tenantBSubRes.status).toBe(200);
    const tenantBSub = (await tenantBSubRes.json()) as {
      data: { planCode: string; status: string; usage: { activeBranches: number } };
    };
    expect(tenantBSub.data.planCode).toBe('starter');
    expect(tenantBSub.data.status).toBe('trialing');
    expect(tenantBSub.data.usage.activeBranches).toBe(0);

    // 6. Immutable subscription events cannot be updated or deleted
    await expect(
      withTenantTransaction(pool, { tenantId: tenantA, userId: ownerA }, async (client) => {
        await client.query(`UPDATE core.saas_subscription_events SET reason = 'tampered'`);
      }),
    ).rejects.toThrow();
  });
});
