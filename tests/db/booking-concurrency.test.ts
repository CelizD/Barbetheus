import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as cancelRoute } from '@/app/api/v1/appointments/[appointmentId]/cancel/route';
import { POST as rescheduleRoute } from '@/app/api/v1/appointments/[appointmentId]/reschedule/route';
import { POST as confirmRoute } from '@/app/api/v1/appointments/route';
import { GET as availabilityRoute } from '@/app/api/v1/availability/route';
import {
  ROLE_PERMISSION_TEMPLATES,
  generateOpaqueSessionToken,
  hashSessionToken,
} from '@/modules/iam';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseBranchId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const TEST_DB_URL =
  process.env.DATABASE_URL ||
  'postgresql://barbetheus:barbetheus_local@127.0.0.1:5432/barbetheus_local';

describe('Phase 05 T-BOOK / T-CONC / T-RLS / T-API: Availability, 50x Concurrency, Idempotency & Reschedule', () => {
  let pool: Pool;
  const originalDbUrl = process.env.DATABASE_URL;

  const tenantId = parseTenantId(randomUUID());
  const userId = parseUserId(randomUUID());
  const roleId = randomUUID();
  const branchId = parseBranchId(randomUUID());
  const resourceId = randomUUID();
  const serviceId = randomUUID();
  const serviceVersionId = randomUUID();
  const token = generateOpaqueSessionToken();

  beforeAll(async () => {
    process.env.DATABASE_URL = TEST_DB_URL;
    resetEnvCacheForTesting();

    pool = createPostgresPool(TEST_DB_URL, { max: 20 });
    await runMigrations(pool);

    const suffix = tenantId.slice(0, 8);
    await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Booking Salon')`, [
      tenantId,
      `book-${suffix}`,
    ]);
    await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, 'Reception')`, [
      userId,
    ]);
    await pool.query(
      `INSERT INTO iam.roles (id, tenant_id, code, name, is_system) VALUES ($1, $2, 'receptionist', 'Recepcionista', true)`,
      [roleId, tenantId],
    );
    for (const perm of ROLE_PERMISSION_TEMPLATES.receptionist) {
      await pool.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)`,
        [tenantId, roleId, perm],
      );
    }
    await pool.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status) VALUES ($1, $2, $3, 'active')`,
      [tenantId, userId, roleId],
    );
    await pool.query(
      `INSERT INTO core.branches (id, tenant_id, code, name, time_zone, currency)
       VALUES ($1, $2, 'roma', 'Sucursal Roma', 'UTC', 'MXN')`,
      [branchId, tenantId],
    );
    await pool.query(
      `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name, active)
       VALUES ($1, $2, $3, 'barber', 'Mateo Tijeras', true)`,
      [resourceId, tenantId, branchId],
    );
    // Open Tuesday (day_of_week = 2, 2026-12-15 is a Tuesday) 09:00 - 12:00 UTC
    await pool.query(
      `INSERT INTO core.business_hours (tenant_id, branch_id, day_of_week, start_time, end_time)
       VALUES ($1, $2, 2, '09:00', '12:00')`,
      [tenantId, branchId],
    );
    await pool.query(
      `INSERT INTO catalog.services (id, tenant_id, code, name, status)
       VALUES ($1, $2, 'fade', 'Fade Premium', 'published')`,
      [serviceId, tenantId],
    );
    await pool.query(
      `INSERT INTO catalog.service_versions (id, tenant_id, service_id, version_number, duration_minutes, price_minor, currency)
       VALUES ($1, $2, $3, 1, 30, 35000, 'MXN')`,
      [serviceVersionId, tenantId, serviceId],
    );
    await pool.query(
      `INSERT INTO catalog.service_branches (tenant_id, service_id, branch_id, enabled) VALUES ($1, $2, $3, true)`,
      [tenantId, serviceId, branchId],
    );
    await pool.query(
      `INSERT INTO catalog.resource_skills (tenant_id, resource_id, service_id) VALUES ($1, $2, $3)`,
      [tenantId, resourceId, serviceId],
    );

    const inOneHour = new Date(Date.now() + 3_600_000).toISOString();
    await pool.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, branch_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [tenantId, userId, branchId, hashSessionToken(token), inOneHour],
    );
  });

  afterAll(async () => {
    await closeAppPostgresPool();
    await pool.query('DELETE FROM audit.idempotency_keys WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM audit.outbox_events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId]);
    await pool.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    await pool.query('DELETE FROM booking.holds WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM booking.resource_allocations WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM booking.appointment_items WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM booking.appointments WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM catalog.resource_skills WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE catalog.service_versions DISABLE TRIGGER trg_catalog_service_versions_immutable',
    );
    await pool.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tenantId]);
    await pool.query(
      'ALTER TABLE catalog.service_versions ENABLE TRIGGER trg_catalog_service_versions_immutable',
    );
    await pool.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.business_hours WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.resources WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM core.branches WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.role_permissions WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
    await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [userId]);
    await pool.end();

    if (originalDbUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDbUrl;
    }
    resetEnvCacheForTesting();
  });

  it('verifies FORCE RLS on booking.appointments, booking.appointment_items, and booking.holds', async () => {
    const res = await pool.query<{
      fqn: string;
      relrowsecurity: boolean;
      relforcerowsecurity: boolean;
    }>(
      `SELECT n.nspname || '.' || c.relname AS fqn, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname || '.' || c.relname IN (
         'booking.appointments', 'booking.appointment_items', 'booking.holds'
       )`,
    );
    expect(res.rows).toHaveLength(3);
    for (const row of res.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }
  });

  it('T-CONC: 50 simultaneous confirmation requests for the exact same slot result in EXACTLY 1 winner and 49 SLOT_UNAVAILABLE', async () => {
    const payload = {
      branchId,
      resourceId,
      serviceId,
      customerName: 'Cliente Concurrente',
      source: 'staff',
      startAt: '2026-12-15T09:00:00Z',
      endAt: '2026-12-15T09:30:00Z',
    };

    const requests = Array.from({ length: 50 }, (_, index) =>
      confirmRoute(
        new Request('http://localhost:3000/api/v1/appointments', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'x-tenant-id': tenantId,
            'idempotency-key': `conc-key-${String(index).padStart(3, '0')}-${randomUUID().slice(0, 8)}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
      ),
    );

    const responses = await Promise.all(requests);
    const statuses = responses.map((r) => r.status);
    const winners = statuses.filter((s) => s === 201);
    const conflicts = statuses.filter((s) => s === 409);

    expect(winners).toHaveLength(1);
    expect(conflicts).toHaveLength(49);

    for (const conflict of responses.filter((r) => r.status === 409)) {
      expect((await conflict.json()).error.code).toBe('SLOT_UNAVAILABLE');
    }
    const persisted = await pool.query<{ count: string }>(
      `SELECT count(*) FROM booking.resource_allocations WHERE tenant_id=$1 AND resource_id=$2 AND status='confirmed' AND start_at=$3`,
      [tenantId, resourceId, payload.startAt],
    );
    expect(persisted.rows[0]?.count).toBe('1');
  });

  it('enforces Idempotency-Key replay and IDEMPOTENCY_MISMATCH, availability exclusion, atomic reschedule (BR-015), and cancel (BR-018)', async () => {
    const idemKey = `idem-booking-${randomUUID().slice(0, 12)}`;
    const body = {
      branchId,
      resourceId,
      serviceId,
      customerName: 'Cliente Idempotente',
      source: 'staff',
      startAt: '2026-12-15T10:00:00Z',
      endAt: '2026-12-15T10:30:00Z',
    };

    // 1. First confirmation -> 201
    const first = await confirmRoute(
      new Request('http://localhost:3000/api/v1/appointments', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': idemKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );
    expect(first.status).toBe(201);
    const firstJson = await first.json();
    const appointmentId = firstJson.data.id as string;

    // 2. Retry with same Idempotency-Key + same payload -> replays exact 201 response
    const replay = await confirmRoute(
      new Request('http://localhost:3000/api/v1/appointments', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': idemKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      }),
    );
    expect(replay.status).toBe(201);
    expect(replay.headers.get('X-Idempotent-Replayed')).toBe('true');
    expect((await replay.json()).data.id).toBe(appointmentId);

    // 3. Same Idempotency-Key + different payload -> 409 IDEMPOTENCY_MISMATCH
    const mismatch = await confirmRoute(
      new Request('http://localhost:3000/api/v1/appointments', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'idempotency-key': idemKey,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ...body, customerName: 'Payload Distinto' }),
      }),
    );
    expect(mismatch.status).toBe(409);
    expect((await mismatch.json()).error.code).toBe('IDEMPOTENCY_MISMATCH');

    // 4. Availability search excludes 09:00-09:30 and 10:00-10:30, includes 09:30-10:00 & 10:30-11:00
    const availRes = await availabilityRoute(
      new Request(
        `http://localhost:3000/api/v1/availability?branchId=${branchId}&serviceId=${serviceId}&date=2026-12-15&slotIncrementMinutes=30`,
        {
          headers: { authorization: `Bearer ${token}`, 'x-tenant-id': tenantId },
        },
      ),
    );
    expect(availRes.status).toBe(200);
    const availStarts = (await availRes.json()).data.map((s: { startAt: string }) => s.startAt);
    expect(availStarts).not.toContain('2026-12-15T09:00:00.000Z');
    expect(availStarts).not.toContain('2026-12-15T10:00:00.000Z');
    expect(availStarts).toContain('2026-12-15T09:30:00.000Z');
    expect(availStarts).toContain('2026-12-15T10:30:00.000Z');

    // 5. Atomic reschedule into occupied 09:00-09:30 fails with 409 SLOT_UNAVAILABLE
    const badReschedule = await rescheduleRoute(
      new Request(`http://localhost:3000/api/v1/appointments/${appointmentId}/reschedule`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ startAt: '2026-12-15T09:00:00Z', endAt: '2026-12-15T09:30:00Z' }),
      }),
      { params: Promise.resolve({ appointmentId }) },
    );
    expect(badReschedule.status).toBe(409);
    expect((await badReschedule.json()).error.code).toBe('SLOT_UNAVAILABLE');

    // 6. Atomic reschedule into free 10:30-11:00 succeeds (version increments to 2)
    const goodReschedule = await rescheduleRoute(
      new Request(`http://localhost:3000/api/v1/appointments/${appointmentId}/reschedule`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ startAt: '2026-12-15T10:30:00Z', endAt: '2026-12-15T11:00:00Z' }),
      }),
      { params: Promise.resolve({ appointmentId }) },
    );
    expect(goodReschedule.status).toBe(200);
    expect((await goodReschedule.json()).data.version).toBe(2);

    // 7. Cancel appointment -> releases slot & marks terminal; second cancel fails with 409 INVALID_STATE_TRANSITION
    const cancelRes = await cancelRoute(
      new Request(`http://localhost:3000/api/v1/appointments/${appointmentId}/cancel`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Cliente solicitó cancelar con anticipación' }),
      }),
      { params: Promise.resolve({ appointmentId }) },
    );
    expect(cancelRes.status).toBe(200);
    expect((await cancelRes.json()).data.status).toBe('cancelled');

    const secondCancel = await cancelRoute(
      new Request(`http://localhost:3000/api/v1/appointments/${appointmentId}/cancel`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-tenant-id': tenantId,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ reason: 'Intento duplicado' }),
      }),
      { params: Promise.resolve({ appointmentId }) },
    );
    expect(secondCancel.status).toBe(409);
    expect((await secondCancel.json()).error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('replays simultaneous equal idempotency keys and preserves independent resources and adjacent intervals', async () => {
    const otherResource = randomUUID();
    await pool.query(
      `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name, active)
       VALUES ($1, $2, $3, 'barber', 'Other test barber', true)`,
      [otherResource, tenantId, branchId],
    );
    await pool.query(
      'INSERT INTO catalog.resource_skills (tenant_id, resource_id, service_id) VALUES ($1,$2,$3)',
      [tenantId, otherResource, serviceId],
    );
    const key = randomUUID();
    const body = {
      branchId,
      resourceId,
      serviceId,
      source: 'staff',
      customerName: 'Synthetic concurrent retry',
      startAt: '2026-12-15T11:00:00Z',
      endAt: '2026-12-15T11:30:00Z',
    };
    const confirm = (payload: typeof body, idempotencyKey: string) =>
      confirmRoute(
        new Request('http://localhost:3000/api/v1/appointments', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${token}`,
            'x-tenant-id': tenantId,
            'idempotency-key': idempotencyKey,
            'content-type': 'application/json',
          },
          body: JSON.stringify(payload),
        }),
      );
    const retries = await Promise.all(Array.from({ length: 12 }, () => confirm(body, key)));
    expect(retries.every((response) => response.status === 201)).toBe(true);
    expect(
      retries.filter((response) => response.headers.get('X-Idempotent-Replayed') === 'true'),
    ).toHaveLength(11);
    const ids = await Promise.all(retries.map(async (response) => (await response.json()).data.id));
    expect(new Set(ids).size).toBe(1);
    const mismatch = await confirm({ ...body, resourceId: otherResource }, key);
    expect(mismatch.status).toBe(409);
    expect((await mismatch.json()).error.code).toBe('IDEMPOTENCY_MISMATCH');
    const adjacent = { ...body, startAt: body.endAt, endAt: '2026-12-15T12:00:00Z' };
    const independent = await Promise.all([
      confirm({ ...body, resourceId: otherResource }, randomUUID()),
      confirm(adjacent, randomUUID()),
    ]);
    expect(independent.map((response) => response.status)).toEqual([201, 201]);
  });
});
