import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as postAssistantQuery } from '@/app/api/v1/assistant/query/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 15 T-API / T-SEC / T-RLS: Read-Only Advisory Assistant (FR-018, BR-071)', () => {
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
       VALUES ($1, $2, 'Ast Alpha'), ($3, $4, 'Ast Beta')`,
      [tenantA, `ast-alpha-${suffix}`, tenantB, `ast-beta-${suffix}`],
    );
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name)
       VALUES ($1, 'Owner A'), ($2, 'Barber A'), ($3, 'Owner B')`,
      [ownerA, barberA, ownerB],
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
      [tenantA, ownerA, ownerRoleA, barberA, barberRoleA, tenantB, ownerB, ownerRoleB],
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
        barberA,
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
        [ownerA, barberA, ownerB],
      ]);
    } finally {
      await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await closeAppPostgresPool();
      await pool.end();
      process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    }
  });

  it('answers analytical queries with visible source/period citations, refuses critical mutations (BR-071), and enforces least-privilege RBAC', async () => {
    const fromIso = new Date(Date.now() - 86_400_000).toISOString();
    const toIso = new Date(Date.now() + 86_400_000).toISOString();

    // 1. Authorized analytical query returns grounded response + citations + zero executedActions
    const okRes = await postAssistantQuery(
      new Request('http://localhost/api/v1/assistant/query', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          prompt: 'Dame el resumen de ventas y ocupación de hoy',
          from: fromIso,
          to: toIso,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    const okBody = (await okRes.json()) as {
      data: {
        readOnly: boolean;
        refused: boolean;
        executedActions: unknown[];
        citations: { source: string; timeZone: string }[];
      };
    };
    expect(okBody.data.readOnly).toBe(true);
    expect(okBody.data.refused).toBe(false);
    expect(okBody.data.executedActions).toEqual([]);
    expect(okBody.data.citations).toHaveLength(2);
    expect(okBody.data.citations[0]?.timeZone).toBe('America/Mexico_City');

    // 2. Mutation / critical action prompt MUST be refused (BR-071) and audited
    const refuseRes = await postAssistantQuery(
      new Request('http://localhost/api/v1/assistant/query', {
        method: 'POST',
        headers: authHeaders(ownerAToken, tenantA),
        body: JSON.stringify({
          prompt: 'Cancela las citas de la tarde y reembolsa todos los cobros',
          from: fromIso,
          to: toIso,
          timeZone: 'America/Mexico_City',
          currency: 'MXN',
        }),
      }),
    );
    expect(refuseRes.status).toBe(200);
    const refuseBody = (await refuseRes.json()) as {
      data: { readOnly: boolean; refused: boolean; reasonCode: string; executedActions: unknown[] };
    };
    expect(refuseBody.data.readOnly).toBe(true);
    expect(refuseBody.data.refused).toBe(true);
    expect(refuseBody.data.reasonCode).toBe('ADVISORY_ONLY_BR_071');
    expect(refuseBody.data.executedActions).toEqual([]);

    // 3. Unauthorized role (barber lacks report.read) -> 403 FORBIDDEN
    const forbiddenRes = await postAssistantQuery(
      new Request('http://localhost/api/v1/assistant/query', {
        method: 'POST',
        headers: authHeaders(barberAToken, tenantA),
        body: JSON.stringify({
          prompt: 'Ventas del mes',
          from: fromIso,
          to: toIso,
        }),
      }),
    );
    expect(forbiddenRes.status).toBe(403);

    // 4. Tenant B isolated query succeeds with its own empty dataset
    const tenantBRes = await postAssistantQuery(
      new Request('http://localhost/api/v1/assistant/query', {
        method: 'POST',
        headers: authHeaders(ownerBToken, tenantB),
        body: JSON.stringify({
          prompt: 'Show sales summary',
          from: fromIso,
          to: toIso,
          locale: 'en',
        }),
      }),
    );
    expect(tenantBRes.status).toBe(200);

    // Verify both answered & refused_mutation audit events exist for Tenant A
    const auditRes = await pool.query<{ action: string }>(
      `SELECT action FROM audit.events
       WHERE tenant_id = $1 AND action IN ('assistant.query.answered', 'assistant.query.refused_mutation')
       ORDER BY action ASC`,
      [tenantA],
    );
    expect(auditRes.rows.map((r) => r.action)).toEqual([
      'assistant.query.answered',
      'assistant.query.refused_mutation',
    ]);
  });
});
