import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { GET as getPublicCatalog } from '@/app/api/v1/public/[slug]/catalog/route';
import { createService } from '@/modules/catalog';
import { createBranch, upsertPortalBranding } from '@/modules/core';
import { createCustomer } from '@/modules/crm';
import { ROLE_PERMISSION_TEMPLATES, type VerifiedActorContext } from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 10 T-DB / T-RLS / T-API: Public Booking Portal & Safe Branding', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());
  const ownerRoleA = randomUUID();
  const ownerRoleB = randomUUID();

  const slugA = `portal-alpha-${tenantA.slice(0, 8)}`;
  const slugB = `portal-beta-${tenantB.slice(0, 8)}`;

  const actorA: VerifiedActorContext = {
    sessionId: randomUUID(),
    userId: ownerA,
    tenantId: tenantA,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };

  const actorB: VerifiedActorContext = {
    sessionId: randomUUID(),
    userId: ownerB,
    tenantId: tenantB,
    role: 'owner',
    permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name)
       VALUES ($1, $2, 'Portal Alpha'), ($3, $4, 'Portal Beta')`,
      [tenantA, slugA, tenantB, slugB],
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
  });

  afterAll(async () => {
    try {
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await pool.query(
        'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
      );
      await pool.query('DELETE FROM audit.events WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.loyalty_accounts WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.consents WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM crm.customers WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM catalog.service_branches WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM catalog.service_versions WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM catalog.services WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM core.portal_branding WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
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
        'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
      );
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    }
  });

  it('T-RLS: core.portal_branding has FORCE RLS enabled and isolates tenants', async () => {
    const rlsRes = await pool.query<{ relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'core' AND c.relname = 'portal_branding'`,
    );
    expect(rlsRes.rows[0]?.relrowsecurity).toBe(true);
    expect(rlsRes.rows[0]?.relforcerowsecurity).toBe(true);

    await upsertPortalBranding(
      pool,
      actorA,
      {
        displayName: 'Barbetheus Roma',
        tagline: 'Precisión clásica',
        accentHex: '#7D6234',
        logoUrl: 'https://cdn.barbetheus.example/logo.svg',
        bookingPolicyText: 'Cancela con 2 horas de anticipación.',
        publicEnabled: true,
      },
      { requestId: createRequestId() },
    );

    await upsertPortalBranding(
      pool,
      actorB,
      {
        displayName: 'Beta Private Shop',
        tagline: 'Solo interno',
        accentHex: '#1F3A5F',
        bookingPolicyText: 'Política interna.',
        publicEnabled: false,
      },
      { requestId: createRequestId() },
    );

    const rowsForA = await withTenantTransaction(
      pool,
      { tenantId: tenantA, userId: ownerA },
      async (client) => {
        const res = await client.query<{ tenant_id: string }>(
          'SELECT tenant_id FROM core.portal_branding',
        );
        return res.rows;
      },
    );
    expect(rowsForA).toHaveLength(1);
    expect(rowsForA[0]?.tenant_id).toBe(tenantA);
  });

  it('T-API / T-SEC: GET /api/v1/public/{slug}/catalog exposes only published services and zero customer PII', async () => {
    const branch = await createBranch(
      pool,
      actorA,
      {
        code: 'roma-01',
        name: 'Sucursal Roma Norte',
        timeZone: 'America/Mexico_City',
        currency: 'MXN',
      },
      { requestId: createRequestId() },
    );

    await createService(
      pool,
      actorA,
      {
        code: 'corte-pub',
        name: 'Corte Clásico',
        description: 'Corte con tijera y acabado con navaja.',
        status: 'published',
        durationMinutes: 45,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 5,
        price: { amount: 35000, currency: 'MXN' },
        branchIds: [branch.id],
      },
      { requestId: createRequestId() },
    );

    await createService(
      pool,
      actorA,
      {
        code: 'corte-draft',
        name: 'Servicio Borrador Interno',
        description: 'No debe exponerse públicamente.',
        status: 'draft',
        durationMinutes: 60,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 0,
        price: { amount: 99000, currency: 'MXN' },
        branchIds: [branch.id],
      },
      { requestId: createRequestId() },
    );

    await createCustomer(
      pool,
      actorA,
      {
        fullName: 'Carlos Privado',
        email: 'carlos.privado@example.com',
        phone: '+525512345678',
        marketingOptIn: false,
        transactionalEmailOptIn: true,
        evidenceSource: 'reception_intake',
      },
      { requestId: createRequestId() },
    );

    const res = await getPublicCatalog(
      new Request(`http://localhost/api/v1/public/${slugA}/catalog`, { method: 'GET' }),
      { params: Promise.resolve({ slug: slugA }) },
    );

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('public');

    const body = (await res.json()) as {
      data: {
        tenantSlug: string;
        branding: { displayName: string; accentHex: string; logoUrl: string | null };
        branches: { id: string; name: string }[];
        services: { code: string; name: string; priceMinor: number; branchIds: string[] }[];
      };
    };

    expect(body.data.tenantSlug).toBe(slugA);
    expect(body.data.branding.displayName).toBe('Barbetheus Roma');
    expect(body.data.branding.accentHex).toBe('#7D6234');
    expect(body.data.branches).toHaveLength(1);
    expect(body.data.branches[0]?.id).toBe(branch.id);
    expect(body.data.services).toHaveLength(1);
    expect(body.data.services[0]?.code).toBe('corte-pub');

    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('corte-draft');
    expect(serialized).not.toContain('carlos.privado@example.com');
    expect(serialized).not.toContain('+525512345678');
    expect(serialized).not.toContain('Carlos Privado');
  });

  it('T-API: returns 404 for disabled portal, unknown slug, or invalid slug format', async () => {
    const disabledRes = await getPublicCatalog(
      new Request(`http://localhost/api/v1/public/${slugB}/catalog`, { method: 'GET' }),
      { params: Promise.resolve({ slug: slugB }) },
    );
    expect(disabledRes.status).toBe(404);

    const unknownRes = await getPublicCatalog(
      new Request('http://localhost/api/v1/public/nonexistent-shop-999/catalog', { method: 'GET' }),
      { params: Promise.resolve({ slug: 'nonexistent-shop-999' }) },
    );
    expect(unknownRes.status).toBe(404);

    const invalidRes = await getPublicCatalog(
      new Request('http://localhost/api/v1/public/INVALID_SLUG!/catalog', { method: 'GET' }),
      { params: Promise.resolve({ slug: 'INVALID_SLUG!' }) },
    );
    expect(invalidRes.status).toBe(404);
  });
});
