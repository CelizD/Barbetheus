import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  ROLE_PERMISSION_TEMPLATES,
  hashSessionToken,
  resolveRequestActor,
  type VerifiedActorContext,
} from '@/modules/iam';
import { createSale } from '@/modules/sales';
import { createRequestId, parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { insertStaffCredential } from './support/staff-credential';

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)(
  'Branch scope (SEC-002): session pinning + PostgreSQL RESTRICTIVE RLS (migration 0022)',
  () => {
    let pool: Pool;
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const branchA = randomUUID();
    const branchB = randomUUID();
    const branchOtherTenant = randomUUID();
    const recepA = randomUUID();
    const recepNoCred = randomUUID();
    const ownerA = randomUUID();
    const ownerB = randomUUID();
    const tokenRecepA = `tok-recep-a-${randomUUID()}`;
    const tokenRecepNoCred = `tok-recep-nc-${randomUUID()}`;
    const tokenOwnerA = `tok-owner-a-${randomUUID()}`;
    const suffix = randomUUID().slice(0, 8);
    const origin = 'http://localhost:3000';

    function req(token: string, tenant: string, branch?: string): Request {
      return new Request(`${origin}/api/v1/iam/me`, {
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenant,
          ...(branch ? { 'x-branch-id': branch } : {}),
        },
      });
    }

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
      await pool.query(
        `INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Scope A'), ($3, $4, 'Scope B')`,
        [tenantA, `scope-a-${suffix}`, tenantB, `scope-b-${suffix}`],
      );
      await pool.query(
        `INSERT INTO iam.users_profile (id, display_name)
         VALUES ($1, 'Recep A'), ($2, 'Recep NC'), ($3, 'Owner A'), ($4, 'Owner B')`,
        [recepA, recepNoCred, ownerA, ownerB],
      );
      const roleIds = { recep: randomUUID(), owner: randomUUID(), ownerB: randomUUID() };
      await pool.query(
        `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
         VALUES ($1, $2, 'receptionist', 'Recepcion', true), ($3, $2, 'owner', 'Propietario', true), ($4, $5, 'owner', 'Propietario', true)`,
        [roleIds.recep, tenantA, roleIds.owner, roleIds.ownerB, tenantB],
      );
      for (const perm of ROLE_PERMISSION_TEMPLATES.receptionist) {
        await pool.query(
          `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
          [tenantA, roleIds.recep, perm],
        );
      }
      for (const perm of ROLE_PERMISSION_TEMPLATES.owner) {
        await pool.query(
          `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
          [tenantA, roleIds.owner, perm],
        );
      }
      await pool.query(
        `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
         VALUES ($1, $2, $3, 'active'), ($1, $4, $3, 'active'), ($1, $5, $6, 'active'), ($7, $8, $9, 'active')`,
        [
          tenantA,
          recepA,
          roleIds.recep,
          recepNoCred,
          ownerA,
          roleIds.owner,
          tenantB,
          ownerB,
          roleIds.ownerB,
        ],
      );
      await pool.query(
        `INSERT INTO core.branches (id, tenant_id, code, name)
         VALUES ($1, $2, 'sa', 'Branch A'), ($3, $2, 'sb', 'Branch B'), ($4, $5, 'sx', 'Other tenant')`,
        [branchA, tenantA, branchB, branchOtherTenant, tenantB],
      );
      await insertStaffCredential(pool, {
        tenantId: tenantA,
        userId: recepA,
        branchId: branchA,
        roleCode: 'receptionist',
      });
      const exp = new Date(Date.now() + 3_600_000).toISOString();
      await pool.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, $7), ($1, $5, NULL, $6, $7), ($1, $8, NULL, $9, $7)`,
        [
          tenantA,
          recepA,
          branchA,
          hashSessionToken(tokenRecepA),
          recepNoCred,
          hashSessionToken(tokenRecepNoCred),
          exp,
          ownerA,
          hashSessionToken(tokenOwnerA),
        ],
      );
      // One drawer per branch, created with the superuser pool (bypasses RLS).
      await pool.query(
        `INSERT INTO sales.cash_sessions (tenant_id, branch_id, drawer_code, currency, opening_float_minor, opened_by_user_id)
         VALUES ($1, $2, 'caja-a', 'MXN', 0, $4), ($1, $3, 'caja-b', 'MXN', 0, $4)`,
        [tenantA, branchA, branchB, ownerA],
      );
    });

    afterAll(async () => {
      await pool.query('DELETE FROM sales.cash_sessions WHERE tenant_id = $1', [tenantA]);
      await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantA]);
      await pool.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tenantA]);
      await pool.query('DELETE FROM iam.memberships WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantA]);
      await pool.query('DELETE FROM iam.roles WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM core.branches WHERE tenant_id = ANY($1::uuid[])', [
        [tenantA, tenantB],
      ]);
      await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [[tenantA, tenantB]]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = ANY($1::uuid[])', [
        [recepA, recepNoCred, ownerA, ownerB],
      ]);
      await pool.end();
    });

    it('pins a branch-scoped actor to the session branch and rejects a spoofed X-Branch-Id', async () => {
      process.env.NEXT_PUBLIC_APP_URL = origin;
      const actor = await resolveRequestActor(pool, req(tokenRecepA, tenantA));
      expect(actor.branchId).toBe(branchA);

      await expect(
        resolveRequestActor(pool, req(tokenRecepA, tenantA, branchB)),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      // Same branch header is accepted (narrowing to its own branch is harmless).
      await expect(
        resolveRequestActor(pool, req(tokenRecepA, tenantA, branchA)),
      ).resolves.toMatchObject({ branchId: branchA });
    });

    it('fails closed for a branch-scoped role whose session is not pinned to a branch', async () => {
      await expect(
        resolveRequestActor(pool, req(tokenRecepNoCred, tenantA, branchB)),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      await expect(resolveRequestActor(pool, req(tokenRecepNoCred, tenantA))).rejects.toMatchObject(
        { code: 'FORBIDDEN' },
      );
    });

    it('lets a tenant-wide owner choose any branch of its own tenant', async () => {
      const actor = await resolveRequestActor(pool, req(tokenOwnerA, tenantA, branchB));
      expect(actor.branchId).toBe(branchB);
    });

    it('blocks service calls on another branch with FORBIDDEN (app layer)', async () => {
      const actor = await resolveRequestActor(pool, req(tokenRecepA, tenantA));
      await expect(
        createSale(
          pool,
          actor as VerifiedActorContext,
          {
            branchId: branchB,
            currency: 'MXN',
            orderDiscountMinor: 0,
            lines: [
              {
                itemType: 'product',
                description: 'x',
                quantity: 1,
                unitPriceMinor: 100,
                lineDiscountMinor: 0,
                taxRateBps: 0,
                taxMode: 'exclusive',
              },
            ],
          },
          { requestId: createRequestId() },
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('enforces branch scope in PostgreSQL even if the app layer is bypassed (T-RLS)', async () => {
      const ctxRecep = { tenantId: parseTenantId(tenantA), userId: parseUserId(recepA) };
      // Spoofed branch in the DB context must be ignored: scope comes from credentials.
      const visible = await withTenantTransaction(
        pool,
        { ...ctxRecep, branchId: parseBranchId(branchB) },
        async (c) => (await c.query('SELECT drawer_code FROM sales.cash_sessions')).rows,
      );
      expect(visible.map((r) => r.drawer_code)).toEqual(['caja-a']);

      await expect(
        withTenantTransaction(pool, ctxRecep, async (c) => {
          await c.query(
            `INSERT INTO sales.cash_sessions (tenant_id, branch_id, drawer_code, currency, opening_float_minor, opened_by_user_id)
             VALUES ($1, $2, 'caja-b2', 'MXN', 0, $3)`,
            [tenantA, branchB, recepA],
          );
        }),
      ).rejects.toMatchObject({ code: '42501' });

      const branches = await withTenantTransaction(
        pool,
        ctxRecep,
        async (c) => (await c.query('SELECT id FROM core.branches')).rows,
      );
      expect(branches.map((r) => r.id)).toEqual([branchA]);

      const ownerRows = await withTenantTransaction(
        pool,
        { tenantId: parseTenantId(tenantA), userId: parseUserId(ownerA) },
        async (c) => (await c.query('SELECT drawer_code FROM sales.cash_sessions')).rows,
      );
      expect(ownerRows.map((r) => r.drawer_code).sort()).toEqual(['caja-a', 'caja-b']);
    });

    it('denies everything branch-scoped to a scoped role without credential and isolates tenants', async () => {
      const none = await withTenantTransaction(
        pool,
        { tenantId: parseTenantId(tenantA), userId: parseUserId(recepNoCred) },
        async (c) => (await c.query('SELECT id FROM sales.cash_sessions')).rows,
      );
      expect(none).toHaveLength(0);

      const otherTenantOwner = await withTenantTransaction(
        pool,
        { tenantId: parseTenantId(tenantB), userId: parseUserId(ownerB) },
        async (c) => ({
          drawers: (await c.query('SELECT id FROM sales.cash_sessions')).rows,
          branches: (await c.query('SELECT id FROM core.branches')).rows,
        }),
      );
      expect(otherTenantOwner.drawers).toHaveLength(0);
      expect(otherTenantOwner.branches.map((r) => r.id)).toEqual([branchOtherTenant]);
    });
  },
);
