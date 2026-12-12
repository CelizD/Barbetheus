import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as anonymizeRoute } from '@/app/api/v1/customers/[customerId]/anonymize/route';
import { PUT as consentsRoute } from '@/app/api/v1/customers/[customerId]/consents/route';
import { GET as exportRoute } from '@/app/api/v1/customers/[customerId]/export/route';
import { POST as loyaltyRoute } from '@/app/api/v1/customers/[customerId]/loyalty/route';
import {
  GET as listCustomersRoute,
  POST as createCustomerRoute,
} from '@/app/api/v1/customers/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { insertStaffCredential } from './support/staff-credential';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

const CRM_TABLES = [
  'crm.customers',
  'crm.consents',
  'crm.notes',
  'crm.loyalty_accounts',
  'crm.loyalty_transactions',
] as const;

describe('Phase 06 T-PRIV / T-DB / T-RLS / T-API: CRM Privacy, Consents, Export/Anonymize & Loyalty', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const branchA = randomUUID();
  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());
  const ownerA = parseUserId(randomUUID());
  const receptionistA = parseUserId(randomUUID());
  const ownerB = parseUserId(randomUUID());

  const ownerRoleA = randomUUID();
  const recepRoleA = randomUUID();
  const ownerRoleB = randomUUID();

  const ownerAToken = generateOpaqueSessionToken();
  const recepAToken = generateOpaqueSessionToken();
  const ownerBToken = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'CRM Alpha'), ($3, $4, 'CRM Beta')`,
      [tenantA, `crm-alpha-${suffix}`, tenantB, `crm-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Reception A'), ($3, 'Owner B')`,
      [ownerA, receptionistA, ownerB],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES
         ($1, $2, 'owner', 'Propietario', true),
         ($3, $2, 'receptionist', 'Recepcionista', true),
         ($4, $5, 'owner', 'Propietario', true)`,
      [ownerRoleA, tenantA, recepRoleA, ownerRoleB, tenantB],
    );

    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         VALUES ($1, $2, $3), ($4, $5, $3)`,
        [tenantA, ownerRoleA, perm, tenantB, ownerRoleB],
      );
    }
    for (const perm of ROLE_PERMISSION_TEMPLATES.receptionist) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantA, recepRoleA, perm],
      );
    }

    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active'), ($6, $7, $8, 'active')`,
      [tenantA, ownerA, ownerRoleA, receptionistA, recepRoleA, tenantB, ownerB, ownerRoleB],
    );

    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'crm-a', 'Sucursal CRM A')`,
      [branchA, tenantA],
    );
    await insertStaffCredential(pool, {
      tenantId: tenantA,
      userId: receptionistA,
      branchId: branchA,
      roleCode: 'receptionist',
    });

    const recentIso = new Date(Date.now() - 60_000).toISOString();
    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at, branch_id)
       VALUES
         ($1, $2, $3, $4, $4, $5, NULL),
         ($1, $6, $7, NULL, NULL, $5, '${branchA}'),
         ($8, $9, $10, $4, $4, $5, NULL)`,
      [
        tenantA,
        ownerA,
        hashSessionToken(ownerAToken),
        recentIso,
        inOneHour,
        receptionistA,
        hashSessionToken(recepAToken),
        tenantB,
        ownerB,
        hashSessionToken(ownerBToken),
      ],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query(
      'ALTER TABLE crm.loyalty_transactions DISABLE TRIGGER trg_crm_loyalty_transactions_immutable',
    );
    await pool.query('DELETE FROM crm.loyalty_transactions WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query(
      'ALTER TABLE crm.loyalty_transactions ENABLE TRIGGER trg_crm_loyalty_transactions_immutable',
    );
    await pool.query('DELETE FROM crm.loyalty_accounts WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM crm.notes WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM crm.consents WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM crm.customers WHERE tenant_id = ANY($1::uuid[])', [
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
    await pool.query('DELETE FROM iam.staff_credentials WHERE tenant_id = ANY($1::uuid[])', [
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
    await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
      [tenantA, tenantB],
    ]);
    await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
      [ownerA, receptionistA, ownerB],
    ]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on all 5 CRM tables', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [CRM_TABLES],
    );
    expect(res.rows).toHaveLength(CRM_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('T-PRIV & Loyalty: enforces independent consents, idempotent points without negative balance, export/anonymize RBAC, and tenant isolation', async () => {
    // 1. Create customer in Tenant A
    const createRes = await createCustomerRoute(
      new Request('http://localhost:3000/api/v1/customers', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${recepAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          fullName: 'Sofía Martínez',
          email: 'sofia@example.com',
          phone: '+52 55 9876 5432',
          marketingOptIn: true,
          transactionalEmailOptIn: true,
        }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { data: customer } = await createCustomerRouteResult(createRes);

    // Tenant B cannot see Tenant A's customer
    const searchB = await listCustomersRoute(
      new Request('http://localhost:3000/api/v1/customers?q=Sofia', {
        headers: { authorization: `Bearer ${ownerBToken}`, 'x-tenant-id': tenantB },
      }),
    );
    expect((await searchB.json()).data).toHaveLength(0);

    // 2. BR-022 / SEC-008: opt out of email marketing without affecting transactional email
    const optOut = await consentsRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/consents`, {
        method: 'PUT',
        headers: {
          authorization: `Bearer ${recepAToken}`,
          'x-tenant-id': tenantA,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          channel: 'email',
          purpose: 'marketing',
          granted: false,
          evidenceSource: 'unsubscribe_link',
        }),
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(optOut.status).toBe(200);

    // 3. Loyalty earn + idempotency replay + negative balance prevention (BR-055)
    const earnKey = `earn-${randomUUID().slice(0, 12)}`;
    const earn1 = await loyaltyRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/loyalty`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'idempotency-key': earnKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ txType: 'earn', points: 100, reason: 'Venta POS #101' }),
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(earn1.status).toBe(201);
    expect((await earn1.json()).data.pointsBalance).toBe(100);

    // Replay same idempotency key -> does NOT double-credit
    const earnReplay = await loyaltyRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/loyalty`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'idempotency-key': earnKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ txType: 'earn', points: 100, reason: 'Venta POS #101' }),
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(earnReplay.status).toBe(200);
    expect((await earnReplay.json()).data.pointsBalance).toBe(100);

    // Redeem more than balance -> 422 RULE_VIOLATION (BR-055)
    const overRedeem = await loyaltyRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/loyalty`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'idempotency-key': `redeem-over-${randomUUID().slice(0, 8)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ txType: 'redeem', points: 150, reason: 'Canje inválido' }),
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(overRedeem.status).toBe(422);
    expect((await overRedeem.json()).error.code).toBe('RULE_VIOLATION');

    // Valid redeem of 40 points -> balance = 60
    const redeemOk = await loyaltyRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/loyalty`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerAToken}`,
          'x-tenant-id': tenantA,
          'idempotency-key': `redeem-ok-${randomUUID().slice(0, 8)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ txType: 'redeem', points: 40, reason: 'Descuento fidelidad' }),
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(redeemOk.status).toBe(201);
    expect((await redeemOk.json()).data.pointsBalance).toBe(60);

    // 4. Privacy export: receptionist denied (403), MFA+reauth owner succeeds (200)
    const exportDenied = await exportRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/export`, {
        headers: { authorization: `Bearer ${recepAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(exportDenied.status).toBe(403);

    const exportOk = await exportRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/export`, {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(exportOk.status).toBe(200);
    const exported = (await exportOk.json()).data;
    expect(exported.customer.pointsBalance).toBe(60);
    expect(exported.loyaltyTransactions).toHaveLength(2);
    const marketingConsent = exported.consents.find(
      (c: { channel: string; purpose: string }) =>
        c.channel === 'email' && c.purpose === 'marketing',
    );
    const transactionalConsent = exported.consents.find(
      (c: { channel: string; purpose: string }) =>
        c.channel === 'email' && c.purpose === 'transactional',
    );
    expect(marketingConsent.granted).toBe(false);
    expect(transactionalConsent.granted).toBe(true);

    // 5. Idempotent anonymization scrubs PII while preserving loyalty ledger (BR-023)
    const anon1 = await anonymizeRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/anonymize`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect(anon1.status).toBe(200);
    expect((await anon1.json()).data).toMatchObject({
      status: 'anonymized',
      alreadyAnonymized: false,
    });

    const anon2 = await anonymizeRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/anonymize`, {
        method: 'POST',
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    expect((await anon2.json()).data.alreadyAnonymized).toBe(true);

    // Verify PII scrubbed in DB while loyalty transactions remain intact
    const afterExport = await exportRoute(
      new Request(`http://localhost:3000/api/v1/customers/${customer.id}/export`, {
        headers: { authorization: `Bearer ${ownerAToken}`, 'x-tenant-id': tenantA },
      }),
      { params: Promise.resolve({ customerId: customer.id }) },
    );
    const afterData = (await afterExport.json()).data;
    expect(afterData.customer.fullName).toBe('ANONYMIZED');
    expect(afterData.customer.email).toBeNull();
    expect(afterData.customer.phone).toBeNull();
    expect(afterData.loyaltyTransactions).toHaveLength(2);
  });
});

async function createCustomerRouteResult(response: Response) {
  return (await response.json()) as { data: { id: string } };
}
