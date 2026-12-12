import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as logoutRoute } from '@/app/api/v1/iam/logout/route';
import { GET as meRoute } from '@/app/api/v1/iam/me/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  SESSION_COOKIE_NAME,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe.skipIf(!process.env.DATABASE_URL)(
  'Session revocation & cookie auth (SEC-001, SEC-005)',
  () => {
    let pool: Pool;
    const originalDbUrl = process.env.DATABASE_URL;
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const userA = randomUUID();
    const userA2 = randomUUID();
    const userB = randomUUID();
    const origin = 'http://localhost:3000';

    async function newSession(tenantId: string, userId: string): Promise<string> {
      const token = generateOpaqueSessionToken();
      await pool.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, now(), now(), now() + interval '1 hour')`,
        [tenantId, userId, hashSessionToken(token)],
      );
      return token;
    }

    const logout = (token: string | null, body: object | null = null, withOrigin = true) =>
      logoutRoute(
        new Request('http://localhost:3000/api/v1/iam/logout', {
          method: 'POST',
          headers: {
            ...(token ? { cookie: `${SESSION_COOKIE_NAME}=${token}` } : {}),
            ...(withOrigin ? { origin } : {}),
            'content-type': 'application/json',
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );

    const me = async (token: string, tenantId: string) =>
      (
        await meRoute(
          new Request('http://localhost:3000/api/v1/iam/me', {
            headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, 'x-tenant-id': tenantId },
          }),
        )
      ).status;

    beforeAll(async () => {
      process.env.DATABASE_URL = TEST_DB_URL;
      resetEnvCacheForTesting();
      pool = createPostgresPool(TEST_DB_URL, { max: 5 });
      await runMigrations(pool);

      for (const [tenantId, slug] of [
        [tenantA, `sess-a-${tenantA.slice(0, 8)}`],
        [tenantB, `sess-b-${tenantB.slice(0, 8)}`],
      ] as const) {
        await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Sesiones')`, [
          tenantId,
          slug,
        ]);
      }
      const roleByTenant = new Map<string, string>();
      for (const tenantId of [tenantA, tenantB]) {
        const roleId = randomUUID();
        roleByTenant.set(tenantId, roleId);
        await pool.query(
          `INSERT INTO iam.roles (id, tenant_id, code, name, is_system) VALUES ($1, $2, 'owner', 'Propietario', true)`,
          [roleId, tenantId],
        );
        for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
          await pool.query(
            `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
            [tenantId, roleId, perm],
          );
        }
      }
      for (const [tenantId, userId] of [
        [tenantA, userA],
        [tenantA, userA2],
        [tenantB, userB],
      ] as const) {
        await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Staff')`, [
          userId,
        ]);
        await pool.query(
          `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')`,
          [tenantId, userId, roleByTenant.get(tenantId)],
        );
      }
    });

    afterAll(async () => {
      await closeAppPostgresPool();
      for (const t of [tenantA, tenantB]) {
        await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [t]);
        await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
        await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [t]);
        await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
        await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [t]);
        await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [t]);
        await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [t]);
        await pool.query('DELETE FROM iam.tenants WHERE id = $1', [t]);
      }
      await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1)', [
        [userA, userA2, userB],
      ]);
      await pool.end();
      if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = originalDbUrl;
      resetEnvCacheForTesting();
    });

    it('logout revokes only the current session, clears the cookie, and is idempotent', async () => {
      const t1 = await newSession(tenantA, userA);
      const t2 = await newSession(tenantA, userA);
      expect(await me(t1, tenantA)).toBe(200);

      const res = await logout(t1);
      expect(res.status).toBe(200);
      expect((await res.json()).data.revokedCount).toBe(1);
      const cookie = res.headers.get('set-cookie') ?? '';
      expect(cookie).toContain('Max-Age=0');
      expect(cookie).toContain('HttpOnly');

      expect(await me(t1, tenantA)).toBe(401);
      expect(await me(t2, tenantA)).toBe(200);

      const again = await logout(t1);
      expect(again.status).toBe(200);
      expect((await again.json()).data.revokedCount).toBe(0);
      expect((await logout(null)).status).toBe(200);
    });

    it('scope "all" revokes every session of that user but never other users or tenants', async () => {
      const mine1 = await newSession(tenantA, userA);
      const mine2 = await newSession(tenantA, userA);
      const colleague = await newSession(tenantA, userA2);
      const otherTenant = await newSession(tenantB, userB);

      const res = await logout(mine1, { scope: 'all' });
      expect(res.status).toBe(200);
      expect((await res.json()).data.revokedCount).toBeGreaterThanOrEqual(2);

      expect(await me(mine1, tenantA)).toBe(401);
      expect(await me(mine2, tenantA)).toBe(401);
      expect(await me(colleague, tenantA)).toBe(200);
      expect(await me(otherTenant, tenantB)).toBe(200);
    });

    it('rejects cookie logout without a same-origin Origin (CSRF) and malformed scope', async () => {
      const token = await newSession(tenantA, userA);
      expect((await logout(token, null, false)).status).toBe(403);
      expect(await me(token, tenantA)).toBe(200);
      expect((await logout(token, { scope: 'everything' })).status).toBe(400);
      expect(await me(token, tenantA)).toBe(200);
    });

    it('records an audit event for the revocation', async () => {
      const token = await newSession(tenantA, userA);
      await logout(token);
      const audit = await pool.query(
        `SELECT 1 FROM audit.events WHERE tenant_id = $1 AND action = 'iam.session.revoked' LIMIT 1`,
        [tenantA],
      );
      expect(audit.rowCount).toBe(1);
    });
  },
);
