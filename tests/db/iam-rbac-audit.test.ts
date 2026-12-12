import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { GET as getAuditEvents } from '@/app/api/v1/audit/events/route';
import { GET as getMe } from '@/app/api/v1/iam/me/route';
import { DELETE as deleteMembership } from '@/app/api/v1/memberships/[membershipId]/route';
import { GET as getMemberships, POST as postMembership } from '@/app/api/v1/memberships/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
  issueSupportGrant,
  revokeSupportGrant,
  type VerifiedActorContext,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { insertStaffCredential } from './support/staff-credential';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 03 T-DB / T-RLS / T-API: IAM, MFA, RBAC, Session Revocation, Support Grants & Audit', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantA = parseTenantId(randomUUID());
  const tenantB = parseTenantId(randomUUID());

  const ownerUserId = parseUserId(randomUUID());
  const barberUserId = parseUserId(randomUUID());
  const inviteeUserId = parseUserId(randomUUID());
  const supportUserId = parseUserId(randomUUID());

  const ownerRoleId = randomUUID();
  const barberRoleId = randomUUID();

  const ownerFreshToken = generateOpaqueSessionToken();
  const ownerNoMfaToken = generateOpaqueSessionToken();
  const ownerStaleReauthToken = generateOpaqueSessionToken();
  const barberToken = generateOpaqueSessionToken();
  const inviteeToken = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantA.slice(0, 8);
    await pool.query(
      `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'IAM Alpha'), ($3, $4, 'IAM Beta')`,
      [tenantA, `iam-alpha-${suffix}`, tenantB, `iam-beta-${suffix}`],
    );

    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner User'), ($2, 'Barber User'), ($3, 'Invitee User'), ($4, 'Support User')`,
      [ownerUserId, barberUserId, inviteeUserId, supportUserId],
    );

    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
       VALUES ($1, $2, 'owner', 'Propietario', true), ($3, $2, 'barber', 'Barbero', true)`,
      [ownerRoleId, tenantA, barberRoleId],
    );

    for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantA, ownerRoleId, perm],
      );
    }
    for (const perm of ROLE_PERMISSION_TEMPLATES.barber) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantA, barberRoleId, perm],
      );
    }

    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active'), ($1, $4, $5, 'active')`,
      [tenantA, ownerUserId, ownerRoleId, barberUserId, barberRoleId],
    );

    const now = Date.now();
    const inOneHour = new Date(now + 3_600_000).toISOString();
    const recentIso = new Date(now - 60_000).toISOString();
    const staleIso = new Date(now - 3_600_000).toISOString();

    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES
         ($1, $2, $3, $4, $4, $5),
         ($1, $2, $6, NULL, $4, $5),
         ($1, $2, $7, $4, $8, $5),
         ($1, $9, $10, NULL, NULL, $5)`,
      [
        tenantA,
        ownerUserId,
        hashSessionToken(ownerFreshToken),
        recentIso,
        inOneHour,
        hashSessionToken(ownerNoMfaToken),
        hashSessionToken(ownerStaleReauthToken),
        staleIso,
        barberUserId,
        hashSessionToken(barberToken),
      ],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query('DELETE FROM audit.access_grants WHERE tenant_id = ANY($1::uuid[])', [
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
      [ownerUserId, barberUserId, inviteeUserId, supportUserId],
    ]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on iam.auth_sessions and audit.access_grants', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname IN ('iam.auth_sessions', 'audit.access_grants')`,
    );
    expect(res.rows).toHaveLength(2);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('GET /api/v1/iam/me rejects missing auth and spoofed X-Tenant-Id (SEC-001, SEC-003)', async () => {
    const noAuth = await getMe(
      new Request('http://localhost:3000/api/v1/iam/me', {
        headers: { 'x-tenant-id': tenantA },
      }),
    );
    expect(noAuth.status).toBe(401);

    // Owner tries to spoof X-Tenant-Id for Tenant B -> 401 without revealing existence
    const spoofed = await getMe(
      new Request('http://localhost:3000/api/v1/iam/me', {
        headers: {
          authorization: `Bearer ${ownerFreshToken}`,
          'x-tenant-id': tenantB,
        },
      }),
    );
    expect(spoofed.status).toBe(401);

    const valid = await getMe(
      new Request('http://localhost:3000/api/v1/iam/me', {
        headers: {
          authorization: `Bearer ${ownerFreshToken}`,
          'x-tenant-id': tenantA,
        },
      }),
    );
    expect(valid.status).toBe(200);
    const body = await valid.json();
    expect(body.data.role).toBe('owner');
    expect(body.data.mfaVerified).toBe(true);
    expect(body.data.permissions).toContain('iam.manage');
  });

  it('enforces RBAC, MFA, and recent reauth on /api/v1/memberships and revokes active sessions atomically', async () => {
    // 1. Barber lacks iam.manage -> 403 FORBIDDEN
    const barberRes = await getMemberships(
      new Request('http://localhost:3000/api/v1/memberships', {
        headers: { authorization: `Bearer ${barberToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(barberRes.status).toBe(403);
    expect((await barberRes.json()).error.code).toBe('FORBIDDEN');

    // 2. Owner without MFA -> 403 MFA_REQUIRED
    const noMfaRes = await getMemberships(
      new Request('http://localhost:3000/api/v1/memberships', {
        headers: { authorization: `Bearer ${ownerNoMfaToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(noMfaRes.status).toBe(403);
    expect((await noMfaRes.json()).error.code).toBe('MFA_REQUIRED');

    // 3. Owner with stale reauth -> 403 REAUTH_REQUIRED
    const staleRes = await getMemberships(
      new Request('http://localhost:3000/api/v1/memberships', {
        headers: { authorization: `Bearer ${ownerStaleReauthToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(staleRes.status).toBe(403);
    expect((await staleRes.json()).error.code).toBe('REAUTH_REQUIRED');

    // 4. Fresh MFA owner assigns membership to invitee -> 201 + audit event
    const createRes = await postMembership(
      new Request('http://localhost:3000/api/v1/memberships', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${ownerFreshToken}`,
          'x-tenant-id': tenantA,
          'x-forwarded-for': '198.51.100.77',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ userId: inviteeUserId, roleId: barberRoleId }),
      }),
    );
    expect(createRes.status).toBe(201);
    const { data: created } = await createRes.json();
    expect(created.membershipId).toBeTruthy();

    // Create an active session for invitee (pinned to a branch, SEC-002) and confirm /iam/me works
    const inviteeBranchId = randomUUID();
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'iam-a', 'Sucursal IAM A')`,
      [inviteeBranchId, tenantA],
    );
    await insertStaffCredential(pool, {
      tenantId: tenantA,
      userId: inviteeUserId,
      branchId: inviteeBranchId,
      roleCode: 'barber',
    });
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        tenantA,
        inviteeUserId,
        inviteeBranchId,
        hashSessionToken(inviteeToken),
        new Date(Date.now() + 3_600_000).toISOString(),
      ],
    );
    const beforeRevoke = await getMe(
      new Request('http://localhost:3000/api/v1/iam/me', {
        headers: { authorization: `Bearer ${inviteeToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(beforeRevoke.status).toBe(200);

    // 5. Owner revokes invitee membership -> immediately revokes invitee's active session
    const revokeRes = await deleteMembership(
      new Request(`http://localhost:3000/api/v1/memberships/${created.membershipId}`, {
        method: 'DELETE',
        headers: {
          authorization: `Bearer ${ownerFreshToken}`,
          'x-tenant-id': tenantA,
        },
      }),
      { params: Promise.resolve({ membershipId: created.membershipId }) },
    );
    expect(revokeRes.status).toBe(200);
    expect((await revokeRes.json()).data.revokedSessions).toBe(1);

    // Invitee's token is now immediately rejected (401)
    const afterRevoke = await getMe(
      new Request('http://localhost:3000/api/v1/iam/me', {
        headers: { authorization: `Bearer ${inviteeToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(afterRevoke.status).toBe(401);

    // 6. Verify immutable audit events via read-only GET /api/v1/audit/events
    const auditRes = await getAuditEvents(
      new Request('http://localhost:3000/api/v1/audit/events?limit=10', {
        headers: { authorization: `Bearer ${ownerFreshToken}`, 'x-tenant-id': tenantA },
      }),
    );
    expect(auditRes.status).toBe(200);
    const auditBody = await auditRes.json();
    const actions = auditBody.data.map((e: { action: string }) => e.action);
    expect(actions).toContain('iam.membership.assigned');
    expect(actions).toContain('iam.membership.revoked');
    const assignedEvent = auditBody.data.find(
      (e: { action: string }) => e.action === 'iam.membership.assigned',
    );
    expect(assignedEvent.truncatedIp).toBe('198.51.100.0/24');
  });

  it('issues, isolates via RLS, and revokes temporary Volantius support grants (SEC-009)', async () => {
    const ownerActor: VerifiedActorContext = {
      sessionId: randomUUID(),
      userId: ownerUserId,
      tenantId: tenantA,
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
    };

    // Self-approval blocked
    await expect(
      issueSupportGrant(
        pool,
        ownerActor,
        {
          supportUserId: ownerUserId,
          purpose: 'Investigating ticket #12345 on booking availability',
          durationMinutes: 60,
        },
        { requestId: createRequestId('req_self_01') },
      ),
    ).rejects.toMatchObject({ code: 'RULE_VIOLATION' });

    const grant = await issueSupportGrant(
      pool,
      ownerActor,
      {
        supportUserId,
        purpose: 'Investigating ticket #12345 on booking availability',
        durationMinutes: 60,
      },
      { requestId: createRequestId('req_grant_01') },
    );
    expect(grant.grantId).toBeTruthy();

    // Tenant B cannot see Tenant A's support grant under RLS
    const visibleToB = await withTenantTransaction(
      pool,
      { tenantId: tenantB, userId: supportUserId },
      async (client) => {
        const res = await client.query('SELECT id FROM audit.access_grants WHERE id = $1', [
          grant.grantId,
        ]);
        return res.rowCount ?? 0;
      },
    );
    expect(visibleToB).toBe(0);

    await revokeSupportGrant(pool, ownerActor, grant.grantId, {
      requestId: createRequestId('req_grant_02'),
    });
  });
});
