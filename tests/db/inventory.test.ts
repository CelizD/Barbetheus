import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as movementRoute } from '@/app/api/v1/inventory/movements/route';
import { GET as stockRoute } from '@/app/api/v1/inventory/route';
import { POST as receiveTransferRoute } from '@/app/api/v1/inventory/transfers/[transferId]/receive/route';
import { POST as transferRoute } from '@/app/api/v1/inventory/transfers/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL = process.env.DATABASE_URL;

const INVENTORY_TABLES = [
  'inventory.suppliers',
  'inventory.locations',
  'inventory.stock_items',
  'inventory.stock_movements',
  'inventory.transfers',
] as const;

describe('Phase 09 T-INV / T-DB / T-RLS / T-API: Immutable Movements, Negative Stock Policy & Transfers', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantId = parseTenantId(randomUUID());
  const managerId = parseUserId(randomUUID());
  const managerBId = parseUserId(randomUUID());
  const managerRoleId = randomUUID();
  const branchA = parseBranchId(randomUUID());
  const branchB = parseBranchId(randomUUID());
  const locA = randomUUID();
  const locB = randomUUID();
  const supplierId = randomUUID();
  const stockItemId = randomUUID();
  const token = generateOpaqueSessionToken();
  const tokenB = generateOpaqueSessionToken();

  beforeAll(async () => {
    if (!TEST_DB_URL) throw new Error('DATABASE_URL must identify an isolated test database.');
    const connection = new URL(TEST_DB_URL);
    if (
      !['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname) ||
      !/_(ci|test|local)$/.test(connection.pathname)
    )
      throw new Error('Inventory tests require an isolated local database.');
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL);
    await runMigrations(pool);

    const suffix = tenantId.slice(0, 8);
    await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Inv Barber')`, [
      tenantId,
      `inv-${suffix}`,
    ]);
    await pool.query(
      `INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Manager A test'), ($2, 'Manager B test')`,
      [managerId, managerBId],
    );
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system) VALUES ($1, $2, 'manager', 'Gerente', true)`,
      [managerRoleId, tenantId],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.manager) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, managerRoleId, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active'), ($1, $4, $3, 'active')`,
      [tenantId, managerId, managerRoleId, managerBId],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name)
       VALUES ($1, $2, 'bodega-a', 'Sucursal A'), ($3, $2, 'bodega-b', 'Sucursal B')`,
      [branchA, tenantId, branchB],
    );
    await pool.query(
      `INSERT INTO inventory.suppliers (id, tenant_id, code, name) VALUES ($1, $2, 'prov-1', 'Distribuidora Barber')`,
      [supplierId, tenantId],
    );
    await pool.query(
      `INSERT INTO inventory.locations (id, tenant_id, branch_id, code, name, allow_negative_stock)
       VALUES ($1, $2, $3, 'almacen-a', 'Almacén A', false), ($4, $2, $5, 'almacen-b', 'Almacén B', false)`,
      [locA, tenantId, branchA, locB, branchB],
    );
    await pool.query(
      `INSERT INTO inventory.stock_items (id, tenant_id, sku, name, item_kind, supplier_id, reorder_point, unit_cost_minor, currency)
       VALUES ($1, $2, 'POM-MAT-100', 'Pomada Mate 100g', 'retail_product', $3, 5, 12000, 'MXN')`,
      [stockItemId, tenantId, supplierId],
    );

    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5), ($1, $6, $7, $8, $5)`,
      [
        tenantId,
        managerId,
        branchA,
        hashSessionToken(token),
        inOneHour,
        managerBId,
        branchB,
        hashSessionToken(tokenB),
      ],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    if (!pool) return;
    await pool.query('DELETE FROM inventory.transfers WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE inventory.stock_movements DISABLE TRIGGER trg_inventory_stock_movements_immutable',
    );
    await pool.query('DELETE FROM inventory.stock_movements WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE inventory.stock_movements ENABLE TRIGGER trg_inventory_stock_movements_immutable',
    );
    await pool.query('DELETE FROM inventory.stock_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory.locations WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM inventory.suppliers WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.users_profile WHERE id IN ($1,$2)', [managerId, managerBId]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on all 5 inventory.* tables', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname = ANY($1::text[])`,
      [INVENTORY_TABLES],
    );
    expect(res.rows).toHaveLength(INVENTORY_TABLES.length);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('T-INV: enforces idempotent movements, immutability, negative-stock block (BR-052), two-phase transfers (BR-053), and low-stock alerts', async () => {
    // 1. Receipt of 10 units at locA
    const recRes = await movementRoute(
      new Request('http://localhost:3000/api/v1/inventory/movements', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `rec-10-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          locationId: locA,
          stockItemId,
          movementType: 'receipt',
          quantityDelta: 10,
          reason: 'Compra proveedor inicial',
        }),
      }),
    );
    expect(recRes.status).toBe(201);
    const { data: rec } = await recRes.json();
    expect(rec.onHandQuantity).toBe(10);
    expect(rec.lowStockAlert).toBe(false);

    // Immutability check (DB-008)
    await expect(
      pool.query(`UPDATE inventory.stock_movements SET quantity_delta = 999 WHERE id = $1`, [
        rec.movementId,
      ]),
    ).rejects.toThrow(/Immutable table/);

    // 2. Idempotent sale_consumption of -2 units (replay does NOT deduct twice — BR-051)
    const saleKey = `sale-cons-${randomUUID().slice(0, 10)}`;
    const cons1 = await movementRoute(
      new Request('http://localhost:3000/api/v1/inventory/movements', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': saleKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          locationId: locA,
          stockItemId,
          movementType: 'sale_consumption',
          quantityDelta: -2,
          reason: 'Venta POS #501',
        }),
      }),
    );
    expect(cons1.status).toBe(201);
    expect((await cons1.json()).data.onHandQuantity).toBe(8);

    const consReplay = await movementRoute(
      new Request('http://localhost:3000/api/v1/inventory/movements', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': saleKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          locationId: locA,
          stockItemId,
          movementType: 'sale_consumption',
          quantityDelta: -2,
          reason: 'Venta POS #501',
        }),
      }),
    );
    expect(consReplay.status).toBe(200);
    expect((await consReplay.json()).data.onHandQuantity).toBe(8);

    // 3. Negative stock blocked (BR-052): trying to deduct 20 when only 8 exist -> 422 RULE_VIOLATION
    const overDeduct = await movementRoute(
      new Request('http://localhost:3000/api/v1/inventory/movements', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `over-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          locationId: locA,
          stockItemId,
          movementType: 'adjustment',
          quantityDelta: -20,
          reason: 'Merma excesiva',
        }),
      }),
    );
    expect(overDeduct.status).toBe(422);

    // 4. Two-phase transfer of 4 units from locA -> locB (BR-053)
    // locA drops 8 -> 4 (<= reorder_point 5 => lowStockAlert=true); locB stays 0 with inTransitIncoming=4
    const trInit = await transferRoute(
      new Request('http://localhost:3000/api/v1/inventory/transfers', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': `tr-${randomUUID().slice(0, 10)}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({
          fromLocationId: locA,
          toLocationId: locB,
          stockItemId,
          quantity: 4,
          reason: 'Reabastecimiento Sucursal B',
        }),
      }),
    );
    expect(trInit.status).toBe(201);
    const { data: transfer } = await trInit.json();

    const stockAInTransit = await stockRoute(
      new Request(`http://localhost:3000/api/v1/inventory?locationId=${locA}`, {
        headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
      }),
    );
    const itemA = (await stockAInTransit.json()).data[0];
    expect(itemA.onHandQuantity).toBe(4);
    expect(itemA.lowStockAlert).toBe(true);

    const deniedCrossBranch = await stockRoute(
      new Request(`http://localhost:3000/api/v1/inventory?locationId=${locB}`, {
        headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
      }),
    );
    expect(deniedCrossBranch.status).toBe(403);
    const stockBInTransit = await stockRoute(
      new Request(`http://localhost:3000/api/v1/inventory?locationId=${locB}`, {
        headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantId },
      }),
    );
    const itemB = (await stockBInTransit.json()).data[0];
    expect(itemB.onHandQuantity).toBe(0);
    expect(itemB.inTransitIncoming).toBe(4);

    // 5. Receive transfer at locB -> locB increases to 4; second receive fails with 409 CONFLICT
    const recv1 = await receiveTransferRoute(
      new Request(
        `http://localhost:3000/api/v1/inventory/transfers/${transfer.transferId}/receive`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantId },
        },
      ),
      { params: Promise.resolve({ transferId: transfer.transferId }) },
    );
    expect(recv1.status).toBe(200);

    const recvDup = await receiveTransferRoute(
      new Request(
        `http://localhost:3000/api/v1/inventory/transfers/${transfer.transferId}/receive`,
        {
          method: 'POST',
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantId },
        },
      ),
      { params: Promise.resolve({ transferId: transfer.transferId }) },
    );
    expect(recvDup.status).toBe(409);

    const stockBAfter = await stockRoute(
      new Request(`http://localhost:3000/api/v1/inventory?locationId=${locB}`, {
        headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantId },
      }),
    );
    const itemBAfter = (await stockBAfter.json()).data[0];
    expect(itemBAfter.onHandQuantity).toBe(4);
    expect(itemBAfter.inTransitIncoming).toBe(0);
  });
});
