import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { runMigrations } from '@/adapters/postgres/migrator';
import { POST as bookPost } from '@/app/api/v1/public/[slug]/appointments/route';
import { GET as availabilityGet } from '@/app/api/v1/public/[slug]/availability/route';
import { signSlotToken } from '@/modules/booking';
import { getServerEnv, resetEnvCacheForTesting } from '@/shared/config/env';

const DATABASE_URL = process.env.DATABASE_URL;

interface Slot {
  resourceId: string;
  startAt: string;
  endAt: string;
  slotToken: string;
}

describe.skipIf(!DATABASE_URL)(
  'Public booking portal: availability + anonymous booking (FR-015)',
  () => {
    let pool: Pool;
    const mk = () => ({
      tenantId: randomUUID(),
      branchId: randomUUID(),
      resourceId: randomUUID(),
      serviceId: randomUUID(),
      versionId: randomUUID(),
      slug: `pub-${randomUUID().slice(0, 8)}`,
    });
    const a = mk();
    const b = mk();
    const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
    const dow = new Date(`${date}T00:00:00Z`).getUTCDay();
    const uniqueIp = () => `198.51.100.${randomUUID().slice(0, 10)}`;

    async function seed(t: ReturnType<typeof mk>) {
      await pool.query(`INSERT INTO iam.tenants (id, slug, name) VALUES ($1, $2, 'Pub Test')`, [
        t.tenantId,
        t.slug,
      ]);
      await pool.query(
        `INSERT INTO core.portal_branding (tenant_id, display_name, public_enabled) VALUES ($1, 'Barbería Pública', true)`,
        [t.tenantId],
      );
      await pool.query(
        `INSERT INTO core.branches (id, tenant_id, code, name) VALUES ($1, $2, 'pub', 'Pública')`,
        [t.branchId, t.tenantId],
      );
      await pool.query(
        `INSERT INTO core.resources (id, tenant_id, branch_id, resource_type, name, active) VALUES ($1, $2, $3, 'barber', 'Mateo', true)`,
        [t.resourceId, t.tenantId, t.branchId],
      );
      await pool.query(
        `INSERT INTO core.business_hours (tenant_id, branch_id, day_of_week, start_time, end_time) VALUES ($1, $2, $3, '00:00', '23:00')`,
        [t.tenantId, t.branchId, dow],
      );
      await pool.query(
        `INSERT INTO catalog.services (id, tenant_id, code, name, status) VALUES ($1, $2, 'corte', 'Corte', 'published')`,
        [t.serviceId, t.tenantId],
      );
      await pool.query(
        `INSERT INTO catalog.service_versions (id, tenant_id, service_id, version_number, duration_minutes, price_minor, currency) VALUES ($1, $2, $3, 1, 30, 25000, 'MXN')`,
        [t.versionId, t.tenantId, t.serviceId],
      );
      await pool.query(
        `INSERT INTO catalog.service_branches (tenant_id, service_id, branch_id, enabled) VALUES ($1, $2, $3, true)`,
        [t.tenantId, t.serviceId, t.branchId],
      );
      await pool.query(
        `INSERT INTO catalog.resource_skills (tenant_id, resource_id, service_id) VALUES ($1, $2, $3)`,
        [t.tenantId, t.resourceId, t.serviceId],
      );
    }

    const getSlots = async (t: ReturnType<typeof mk>, slug = t.slug): Promise<Response> =>
      availabilityGet(
        new Request(
          `http://localhost/api/v1/public/${slug}/availability?branchId=${t.branchId}&serviceId=${t.serviceId}&date=${date}`,
          {
            headers: { 'x-forwarded-for': uniqueIp() },
          },
        ),
        { params: Promise.resolve({ slug }) },
      );
    const slotsOf = async (t: ReturnType<typeof mk>) =>
      ((await (await getSlots(t)).json()) as { data: Slot[] }).data;

    const book = (
      t: ReturnType<typeof mk>,
      body: Record<string, unknown>,
      opts: { key?: string | null; ip?: string } = {},
    ) =>
      bookPost(
        new Request(`http://localhost/api/v1/public/${t.slug}/appointments`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-forwarded-for': opts.ip ?? uniqueIp(),
            ...(opts.key === null ? {} : { 'idempotency-key': opts.key ?? `pub-${randomUUID()}` }),
          },
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ slug: t.slug }) },
      );
    const payload = (slot: Slot, over: Record<string, unknown> = {}) => ({
      slotToken: slot.slotToken,
      customerName: 'Carlos López',
      email: `carlos-${randomUUID().slice(0, 8)}@cliente.test`,
      transactionalConsent: true,
      marketingConsent: false,
      ...over,
    });

    beforeAll(async () => {
      process.env.DATABASE_URL = DATABASE_URL;
      resetEnvCacheForTesting();
      pool = createPostgresPool(DATABASE_URL!);
      await runMigrations(pool);
      await seed(a);
      await seed(b);
    });

    afterAll(async () => {
      await closeAppPostgresPool();
      const ids = [a.tenantId, b.tenantId];
      await pool.query('ALTER TABLE audit.events DISABLE TRIGGER USER');
      await pool.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
      try {
        for (const t of [
          'audit.idempotency_keys',
          'audit.outbox_events',
          'audit.events',
          'booking.holds',
          'booking.resource_allocations',
          'booking.appointment_items',
          'booking.appointments',
          'crm.consents',
          'crm.customers',
          'catalog.resource_skills',
          'catalog.service_branches',
          'catalog.service_versions',
          'catalog.services',
          'core.business_hours',
          'core.resources',
          'core.portal_branding',
          'core.branches',
        ]) {
          await pool.query(`DELETE FROM ${t} WHERE tenant_id = ANY($1::uuid[])`, [ids]);
        }
      } finally {
        await pool.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
        await pool.query('ALTER TABLE audit.events ENABLE TRIGGER USER');
      }
      await pool.query('DELETE FROM iam.tenants WHERE id = ANY($1::uuid[])', [ids]);
      await pool.end();
    });

    it('lists availability anonymously for a public tenant and hides unknown slugs', async () => {
      const res = await getSlots(a);
      expect(res.status).toBe(200);
      const slots = ((await res.json()) as { data: Slot[] }).data;
      expect(slots.length).toBeGreaterThan(0);
      expect((await getSlots(a, 'no-existe-slug')).status).toBe(404);
    });

    it('does not serve tenants whose portal is disabled', async () => {
      await pool.query(
        `UPDATE core.portal_branding SET public_enabled = false WHERE tenant_id = $1`,
        [b.tenantId],
      );
      try {
        expect((await getSlots(b)).status).toBe(404);
      } finally {
        await pool.query(
          `UPDATE core.portal_branding SET public_enabled = true WHERE tenant_id = $1`,
          [b.tenantId],
        );
      }
    });

    it('books a slot, creates the customer with consents and removes the slot from availability', async () => {
      const [slot] = await slotsOf(a);
      const email = `ana-${randomUUID().slice(0, 8)}@cliente.test`;
      const res = await book(a, payload(slot!, { email, marketingConsent: true }));
      expect(res.status).toBe(201);
      const body = (await res.json()) as { data: { appointmentId: string; status: string } };
      expect(body.data.status).toBe('confirmed');

      const apt = await pool.query<{
        source: string;
        customer_id: string | null;
        customer_name: string;
      }>(`SELECT source, customer_id, customer_name FROM booking.appointments WHERE id = $1`, [
        body.data.appointmentId,
      ]);
      expect(apt.rows[0]).toMatchObject({ source: 'public', customer_name: 'Carlos López' });
      expect(apt.rows[0]?.customer_id).not.toBeNull();
      const consents = await pool.query<{ purpose: string; granted: boolean }>(
        `SELECT purpose, granted FROM crm.consents WHERE customer_id = $1 ORDER BY purpose`,
        [apt.rows[0]?.customer_id],
      );
      expect(consents.rows).toEqual([
        { purpose: 'marketing', granted: true },
        { purpose: 'transactional', granted: true },
      ]);
      const after = await slotsOf(a);
      expect(
        after.some((s) => s.startAt === slot!.startAt && s.resourceId === slot!.resourceId),
      ).toBe(false);
    });

    it('is idempotent: the same key returns the same appointment once', async () => {
      const [slot] = (await slotsOf(a)).slice(-16);
      const key = `pub-${randomUUID()}`;
      const body = payload(slot!);
      const first = await book(a, body, { key });
      const second = await book(a, body, { key });
      expect(first.status).toBe(201);
      expect(second.status).toBe(200);
      expect(second.headers.get('X-Idempotent-Replayed')).toBe('true');
      const [x, y] = (await Promise.all([first.json(), second.json()])) as {
        data: { appointmentId: string };
      }[];
      expect(y?.data.appointmentId).toBe(x?.data.appointmentId);
    });

    it('lets exactly one of several concurrent visitors win the same slot (BR-014)', async () => {
      const [slot] = (await slotsOf(a)).slice(-28);
      const results = await Promise.all(Array.from({ length: 4 }, () => book(a, payload(slot!))));
      const statuses = results.map((r) => r.status).sort();
      expect(statuses.filter((s) => s === 201)).toHaveLength(1);
      expect(statuses.filter((s) => s === 409)).toHaveLength(3);
    });

    it('rejects forged, expired and cross-tenant slot tokens', async () => {
      const [slot] = (await slotsOf(a)).slice(-36);
      const forged = `${slot!.slotToken.split('.')[0]}.AAAA`;
      expect((await book(a, payload(slot!, { slotToken: forged }))).status).toBe(409);

      const salt = getServerEnv().TENANT_HASH_SALT;
      const base = {
        tenantId: a.tenantId,
        branchId: a.branchId,
        resourceId: a.resourceId,
        serviceId: a.serviceId,
        serviceVersionId: a.versionId,
        startAt: slot!.startAt,
        endAt: slot!.endAt,
      };
      const expired = signSlotToken({ ...base, exp: Date.now() - 1000 }, salt);
      expect((await book(a, payload(slot!, { slotToken: expired }))).status).toBe(409);

      // A valid token of tenant A must not book on tenant B's portal.
      const crossRes = await bookPost(
        new Request(`http://localhost/api/v1/public/${b.slug}/appointments`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': `pub-${randomUUID()}`,
            'x-forwarded-for': uniqueIp(),
          },
          body: JSON.stringify(payload(slot!)),
        }),
        { params: Promise.resolve({ slug: b.slug }) },
      );
      expect(crossRes.status).toBe(409);
      const leaked = await pool.query(`SELECT 1 FROM booking.appointments WHERE tenant_id = $1`, [
        b.tenantId,
      ]);
      expect(leaked.rowCount).toBe(0);
    });

    it('validates input: consent, contact and Idempotency-Key are mandatory', async () => {
      const [slot] = (await slotsOf(a)).slice(-44);
      expect((await book(a, payload(slot!, { transactionalConsent: false }))).status).toBe(400);
      expect((await book(a, payload(slot!, { email: undefined }))).status).toBe(400);
      expect(
        (await book(a, payload(slot!, { phone: '5512345678', email: undefined }))).status,
      ).toBe(400);
      expect((await book(a, payload(slot!), { key: null })).status).toBe(400);
    });

    it('does not overwrite an existing customer when the contact matches', async () => {
      const email = `repeat-${randomUUID().slice(0, 8)}@cliente.test`;
      const slots = (await slotsOf(a)).slice(-52);
      const r1 = await book(a, payload(slots[0]!, { email, customerName: 'Nombre Original' }));
      const r2 = await book(a, payload(slots[4]!, { email, customerName: 'Otro Nombre' }));
      expect([r1.status, r2.status]).toEqual([201, 201]);
      const customers = await pool.query<{ full_name: string }>(
        `SELECT full_name FROM crm.customers WHERE tenant_id = $1 AND email = $2`,
        [a.tenantId, email],
      );
      expect(customers.rows).toEqual([{ full_name: 'Nombre Original' }]);
    });

    it('throttles bookings per IP', async () => {
      const ip = uniqueIp();
      const [slot] = (await slotsOf(a)).slice(-84);
      let last = 0;
      for (let i = 0; i < 11; i += 1)
        last = (await book(a, payload(slot!, { slotToken: 'x'.repeat(30) }), { ip })).status;
      expect(last).toBe(429);
    });
  },
);
