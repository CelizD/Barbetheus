import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  GET as getClosures,
  POST as postClosure,
} from '@/app/api/v1/branches/[branchId]/closures/route';
import { GET as getHours, POST as postHour } from '@/app/api/v1/branches/[branchId]/hours/route';
import {
  GET as getResources,
  POST as postResource,
} from '@/app/api/v1/branches/[branchId]/resources/route';
import { GET as getBranches, POST as postBranch } from '@/app/api/v1/branches/route';
import { POST as postServiceVersion } from '@/app/api/v1/services/[serviceId]/versions/route';
import { GET as getServices, POST as postService } from '@/app/api/v1/services/route';
import { assignResourceSkill } from '@/modules/catalog';
import { deactivateResource } from '@/modules/core';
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

const PHASE_04_TABLES = [
  'core.business_hours',
  'core.closures',
  'catalog.services',
  'catalog.service_versions',
  'catalog.service_branches',
  'catalog.resource_skills',
] as const;

describe('Phase 04 T-DB / T-RLS / T-API: Branches, Resources, Schedules & Versioned Catalog', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const barberA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());

  const ownerRoleA = randomUUID();
  const barberRoleA = randomUUID();
  const ownerRoleB = randomUUID();

  const ownerAToken = generateOpaqueSessionToken();
  const barberAToken = generateOpaqueSessionToken();
  const ownerBToken = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Cat Alpha'), ($3, $4, 'Cat Beta')`,
      [tenantA, `cat-alpha-${suffix}`, tenantB, `cat-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Barber A'), ($3, 'Owner B')`,
      [ownerA, barberA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES
         ($1, $2, 'owner', 'Propietario', true),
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
      [tenantA, ownerA, ownerRoleA, barberA, barberRoleA, tenantB, ownerB, ownerRoleB],
    );

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES
         ($1, $2, $3, $4, $4, $5),
         ($1, $6, $7, NULL, NULL, $5),
         ($8, $9, $10, $4, $4, $5)`,
      [
        tenantA,
        ownerA,
        hashSessionToken(ownerAToken),
        recentIso,
        inOneHour,
        barberA,
        hashSessionToken(barberAToken),
        tenantB,
        ownerB,
        hashSessionToken(ownerBToken),
      ],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query('DELETE FROM catalog.resource_skills WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM catalog.service_branches WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query(
      'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
    );
    await pool.query('DELETE FROM catalog.service_versions WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query(
      'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
    );
    await pool.query('DELETE FROM catalog.services WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM core.closures WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM core.business_hours WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM core.resources WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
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
      [ownerA, barberA, ownerB],
    ]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on all 6 Phase 04 multi-tenant tables', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [PHASE_04_TABLES],
    );
    expect(res.rows).toHaveLength(PHASE_04_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('manages branches, resources, schedules, closures, and versioned services with BR-004, BR-005, BR-006, and RLS', async () => {
    // Barber cannot create branches (403 FORBIDDEN)
    const deniedBranch = await postBranch(
      new Request('http://localhost:3000/api/v1/branches', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${barberAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ code: 'unauthorized', name: 'No Permiso' }),
      }),
    );
    expect(deniedBranch.status).toBe(403);

    // Owner A creates branch
    const branchRes = await postBranch(
      new Request('http://localhost:3000/api/v1/branches', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          code: 'polanco',
          name: 'Sucursal Polanco',
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(branchRes.status).toBe(201);
    const { data: branch } = await branchRes.json();

    const branchesList = await getBranches(
      new Request('http://localhost:3000/api/v1/branches', {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect((await branchesList.json()).data).toHaveLength(1);

    // Tenant B sees 0 branches
    const branchesB = await getBranches(
      new Request('http://localhost:3000/api/v1/branches', {
        headers: { authorization: `Bearer ${ownerBToken}`, 'x-tenant-id': tenantB },
      }),
    );
    expect((await branchesB.json()).data).toHaveLength(0);

    // Create resource in branch
    const resourceRes = await postResource(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/resources`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ resourceType: 'barber', name: 'Carlos Navaja' }),
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect(resourceRes.status).toBe(201);
    const { data: resource } = await resourceRes.json();

    const resourcesList = await getResources(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/resources`, {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect((await resourcesList.json()).data).toHaveLength(1);

    // Business hours (FR-004): reject inverted range, accept valid range
    const badHour = await postHour(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/hours`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ dayOfWeek: 1, startTime: '18:00', endTime: '09:00' }),
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect(badHour.status).toBe(400);

    const goodHour = await postHour(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/hours`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ dayOfWeek: 1, startTime: '09:00', endTime: '19:00' }),
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect(goodHour.status).toBe(201);

    const hoursList = await getHours(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/hours`, {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect((await hoursList.json()).data).toHaveLength(1);

    // Closures (DB-003): accept valid UTC interval
    const goodClosure = await postClosure(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/closures`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          startAt: '2026-12-25T00:00:00Z',
          endAt: '2026-12-26T00:00:00Z',
          reason: 'Feriado de Navidad',
        }),
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect(goodClosure.status).toBe(201);

    const closuresList = await getClosures(
      new Request(`http://localhost:3000/api/v1/branches/${branch.id}/closures`, {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ branchId: branch.id }) },
    );
    expect((await closuresList.json()).data).toHaveLength(1);

    // BR-004: publishing a service with no branches must fail with 422 RULE_VIOLATION
    const invalidPublish = await postService(
      new Request('http://localhost:3000/api/v1/services', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          code: 'corte-clasico',
          name: 'Corte Clásico',
          status: 'published',
          durationMinutes: 30,
          price: { amount: 25000, currency: 'MXN' },
          branchIds: [],
        }),
      }),
    );
    expect(invalidPublish.status).toBe(422);
    expect((await invalidPublish.json()).error.code).toBe('RULE_VIOLATION');

    // Valid published service with enabled branch -> 201 (version 1)
    const svcRes = await postService(
      new Request('http://localhost:3000/api/v1/services', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          code: 'corte-clasico',
          name: 'Corte Clásico',
          status: 'published',
          durationMinutes: 30,
          price: { amount: 25000, currency: 'MXN' },
          branchIds: [branch.id],
        }),
      }),
    );
    expect(svcRes.status).toBe(201);
    const { data: svc } = await svcRes.json();
    expect(svc.activeVersion.versionNumber).toBe(1);
    expect(svc.activeVersion.price).toEqual({ amount: 25000, currency: 'MXN' });

    // BR-005: creating version 2 preserves version 1 snapshot immutably
    const v2Res = await postServiceVersion(
      new Request(`http://localhost:3000/api/v1/services/${svc.id}/versions`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          durationMinutes: 40,
          price: { amount: 30000, currency: 'MXN' },
        }),
      }),
      { params: Promise.resolve({ serviceId: svc.id }) },
    );
    expect(v2Res.status).toBe(201);
    const { data: v2 } = await v2Res.json();
    expect(v2.versionNumber).toBe(2);
    expect(v2.price).toEqual({ amount: 30000, currency: 'MXN' });

    // Verify historical v1 price cannot be rewritten even by direct SQL (BR-005 trigger)
    await expect(
      pool.query(`UPDATE catalog.service_versions SET price_minor = 100 WHERE id = $1`, [
        svc.activeVersion.id,
      ]),
    ).rejects.toThrow(/cannot be modified/i);

    const servicesList = await getServices(
      new Request('http://localhost:3000/api/v1/services', {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
    );
    const listed = (await servicesList.json()).data;
    expect(listed).toHaveLength(1);
    expect(listed[0].activeVersion.versionNumber).toBe(2);

    // Assign resource skill (BR-010) and soft-deactivate resource (BR-006)
    const ownerActorA: VerifiedActorContext = {
      sessionId: randomUUID(),
      userId: ownerA,
      tenantId: tenantA,
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };
    await assignResourceSkill(
      pool,
      ownerActorA,
      { resourceId: resource.id, serviceId: svc.id },
      { requestId: createRequestId('req_skill_01') },
    );
    await deactivateResource(pool, ownerActorA, resource.id, {
      requestId: createRequestId('req_deact_01'),
    });

    // BR-006: resource remains in history with active = false
    const deactivatedCheck = await withTenantTransaction(
      pool,
      { tenantId: tenantA, userId: ownerA },
      async (client) => {
        const res = await client.query<{ active: boolean }>(
          'SELECT active FROM core.resources WHERE id = $1',
          [resource.id],
        );
        return res.rows[0]?.active;
      },
    );
    expect(deactivatedCheck).toBe(false);
  });
});
