import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import {
  dispatchBillingNotifications,
  enqueueBillingReminders,
  purgeExpiredTenants,
  runBillingLifecycle,
  type BillingEmailSender,
} from '@/modules/core';
import { enrollOwnerMfa } from './helpers/mfa';

const DATABASE_URL = process.env.DATABASE_URL;

const KEY_HASH = (tenantId: string): string => tenantId.replace(/-/g, '').repeat(2);

interface Tenant {
  tenantId: string;
  ownerUserId: string;
  token: string;
}

describe.skipIf(!DATABASE_URL)('Personal-data purge after retention (0031, ADR-013)', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const tenants: Tenant[] = [];

  async function onboard(label: string): Promise<Tenant> {
    const res = await onboardingPost(
      new Request('http://localhost/api/v1/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName: `Purge ${label} ${suffix}`,
          slug: `purge-${label}-${suffix}`,
          ownerName: `Owner ${label}`,
          ownerEmail: `purge-${label}-${suffix}@example.test`,
          ownerPassword: `Passw0rd-${label}-2026!`,
          branchName: 'Centro',
          branchCode: 'centro',
          currency: 'MXN',
          timeZone: 'America/Mexico_City',
          firstServiceName: 'Corte',
          firstServiceDurationMinutes: 30,
          firstServicePriceMinor: 25_000,
        }),
      }),
    );
    expect(res.status, await res.clone().text()).toBe(201);
    const d = (
      (await res.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      }
    ).data;
    await enrollOwnerMfa(d.sessionToken, d.tenantId);
    const t = { tenantId: d.tenantId, ownerUserId: d.ownerUserId, token: d.sessionToken };
    tenants.push(t);
    return t;
  }

  async function seedPersonalData(t: Tenant): Promise<string> {
    const cust = await pool.query<{ id: string }>(
      `INSERT INTO crm.customers (tenant_id, full_name, email, phone)
       VALUES ($1, 'Juan Pérez', 'juan@example.test', '+5215512345678') RETURNING id`,
      [t.tenantId],
    );
    const customerId = cust.rows[0]!.id;
    await pool.query(
      `INSERT INTO crm.notes (tenant_id, customer_id, purpose, body, created_by_user_id)
       VALUES ($1, $2, 'allergy_note', 'Alérgico al látex', $3)`,
      [t.tenantId, customerId, t.ownerUserId],
    );
    await pool.query(
      `INSERT INTO inventory.suppliers (tenant_id, code, name, contact_email, contact_phone)
       VALUES ($1, 'sup1', 'Proveedor', 'prov@example.test', '555')`,
      [t.tenantId],
    );
    await pool.query(
      `INSERT INTO messaging.outbound_webhooks (tenant_id, name, target_url, signing_secret_hash)
       VALUES ($1, 'hook', 'https://hooks.example.test/x', repeat('a', 64))`,
      [t.tenantId],
    );
    await pool.query(
      `INSERT INTO iam.tenant_api_keys (tenant_id, name, key_prefix, key_hash)
       VALUES ($1, 'key', 'bt_live_ab', $2)`,
      [t.tenantId, KEY_HASH(t.tenantId)],
    );
    return customerId;
  }

  const sub = async (t: Tenant) =>
    (await pool.query(`SELECT * FROM core.saas_subscriptions WHERE tenant_id = $1`, [t.tenantId]))
      .rows[0] as Record<string, unknown>;

  const ok: BillingEmailSender = {
    async sendEmail() {
      return { outcome: 'sent', errorDetail: null };
    },
  };

  beforeAll(() => {
    pool = createPostgresPool(DATABASE_URL!);
  });

  afterAll(async () => {
    if (pool && tenants.length > 0) {
      const client = await pool.connect();
      try {
        await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
        await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
        await client.query(
          'ALTER TABLE core.saas_subscription_events DISABLE TRIGGER trg_core_saas_subscription_events_immutable',
        );
        await client.query(
          'ALTER TABLE core.tenant_purge_log DISABLE TRIGGER trg_core_tenant_purge_log_immutable',
        );
        for (const t of tenants) {
          await client.query('DELETE FROM core.tenant_purge_log WHERE tenant_id = $1', [
            t.tenantId,
          ]);
          for (const table of [
            'core.saas_subscription_events',
            'core.saas_subscriptions',
            'crm.notes',
            'crm.consents',
            'crm.loyalty_accounts',
            'crm.customers',
            'inventory.suppliers',
            'messaging.outbound_webhooks',
            'iam.tenant_api_keys',
            'iam.staff_credentials',
            'iam.auth_sessions',
            'iam.memberships',
            'iam.role_permissions',
            'iam.roles',
            'audit.events',
            'catalog.service_branches',
            'catalog.service_versions',
            'catalog.services',
            'core.portal_branding',
            'core.branches',
          ]) {
            await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t.tenantId]);
          }
          await client.query('DELETE FROM iam.tenants WHERE id = $1', [t.tenantId]);
          await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
        }
        await client.query('DELETE FROM iam.auth_throttle');
        await client.query(
          'ALTER TABLE core.tenant_purge_log ENABLE TRIGGER trg_core_tenant_purge_log_immutable',
        );
        await client.query(
          'ALTER TABLE core.saas_subscription_events ENABLE TRIGGER trg_core_saas_subscription_events_immutable',
        );
        await client.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
        await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      } finally {
        client.release();
      }
    }
    await pool?.end();
    await closeAppPostgresPool();
  });

  it('purges only expired, warned, non-held, inactive tenants; erases personal data; never revives', async () => {
    const a = await onboard('a'); // will be purged
    const b = await onboard('b'); // active control tenant
    const hold = await onboard('hold'); // legal hold
    const early = await onboard('early'); // retention not elapsed
    for (const t of [a, b, hold, early]) await seedPersonalData(t);

    // a, hold: canceled with elapsed retention; early: canceled, retention in the future
    await pool.query(
      `UPDATE core.saas_subscriptions SET status = 'canceled', suspended_reason = 'tenant_canceled',
         retention_until = now() - interval '1 hour' WHERE tenant_id = ANY($1::uuid[])`,
      [[a.tenantId, hold.tenantId]],
    );
    await pool.query(
      `UPDATE core.saas_subscriptions SET legal_hold = true, legal_hold_reason = 'dispute' WHERE tenant_id = $1`,
      [hold.tenantId],
    );
    await pool.query(
      `UPDATE core.saas_subscriptions SET status = 'canceled', retention_until = now() + interval '40 days' WHERE tenant_id = $1`,
      [early.tenantId],
    );

    // No purge without the warning notice having gone out (due process), even if enabled
    let summary = await purgeExpiredTenants(pool, { enabled: true });
    expect(summary.candidates).toBe(0);
    expect((await sub(a)).purged_at).toBeNull();

    // Warning is only queued inside the final 7 days; a is past retention so queue it directly via
    // the same reminder job after moving retention just ahead, then deliver it.
    await pool.query(
      `UPDATE core.saas_subscriptions SET retention_until = now() + interval '3 days' WHERE tenant_id = $1`,
      [a.tenantId],
    );
    await enqueueBillingReminders(pool);
    await enqueueBillingReminders(pool); // idempotent
    const warnings = await pool.query(
      `SELECT tenant_id FROM core.billing_notifications WHERE kind = 'purge_warning' AND tenant_id = ANY($1::uuid[])`,
      [[a.tenantId, b.tenantId, hold.tenantId, early.tenantId]],
    );
    expect(warnings.rows.map((r: { tenant_id: string }) => r.tenant_id)).toEqual([a.tenantId]);
    await dispatchBillingNotifications(pool, ok, {
      appUrl: 'https://app.example.test',
      limit: 200,
    });
    await pool.query(
      `UPDATE core.saas_subscriptions SET retention_until = now() - interval '1 hour' WHERE tenant_id = $1`,
      [a.tenantId],
    );

    // Dry run reports but touches nothing
    summary = await purgeExpiredTenants(pool, { enabled: false });
    expect(summary).toMatchObject({ dryRun: true, purged: 0 });
    expect(summary.candidates).toBeGreaterThanOrEqual(1);
    expect((await sub(a)).purged_at).toBeNull();

    // Direct calls cannot bypass preconditions
    for (const [t, reason] of [
      [b, 'not_inactive'],
      [hold, 'legal_hold'],
      [early, 'retention_not_elapsed'],
    ] as const) {
      const r = await pool.query<{ r: { skipped?: string } }>(
        `SELECT core.purge_tenant_personal_data($1::uuid) AS r`,
        [t.tenantId],
      );
      expect(r.rows[0]!.r.skipped, reason).toBe(reason);
    }

    // Real purge
    summary = await purgeExpiredTenants(pool, { enabled: true });
    expect(summary.purged).toBe(1);
    expect(summary.failed).toBe(0);

    const cust = (
      await pool.query(`SELECT * FROM crm.customers WHERE tenant_id = $1`, [a.tenantId])
    ).rows[0];
    expect(cust).toMatchObject({
      full_name: 'ANONYMIZED',
      email: null,
      phone: null,
      status: 'anonymized',
    });
    const note = await pool.query(`SELECT body FROM crm.notes WHERE tenant_id = $1`, [a.tenantId]);
    expect(note.rows[0].body).toBe('[erased]');
    const sup = (
      await pool.query(`SELECT * FROM inventory.suppliers WHERE tenant_id = $1`, [a.tenantId])
    ).rows[0];
    expect(sup.contact_email).toBeNull();
    const cred = (
      await pool.query(`SELECT * FROM iam.staff_credentials WHERE tenant_id = $1`, [a.tenantId])
    ).rows[0];
    expect(cred.active).toBe(false);
    expect(cred.email).toMatch(/@purged\.invalid$/);
    expect(
      (await pool.query(`SELECT 1 FROM iam.auth_sessions WHERE tenant_id = $1`, [a.tenantId]))
        .rowCount,
    ).toBe(0);
    expect(
      (
        await pool.query(`SELECT display_name FROM iam.users_profile WHERE id = $1`, [
          a.ownerUserId,
        ])
      ).rows[0].display_name,
    ).toBe('ERASED');
    const hook = (
      await pool.query(`SELECT * FROM messaging.outbound_webhooks WHERE tenant_id = $1`, [
        a.tenantId,
      ])
    ).rows[0];
    expect(hook).toMatchObject({ active: false, target_url: 'https://purged.invalid/' });
    const key = (
      await pool.query(`SELECT * FROM iam.tenant_api_keys WHERE tenant_id = $1`, [a.tenantId])
    ).rows[0];
    expect(key.revoked_at).not.toBeNull();
    expect(key.key_hash).not.toBe(KEY_HASH(a.tenantId));
    expect(key.key_hash).toHaveLength(64);
    expect(
      (await pool.query(`SELECT status FROM iam.tenants WHERE id = $1`, [a.tenantId])).rows[0]
        .status,
    ).toBe('archived');
    // audit trail is kept (not rewritten) and the purge itself is logged with counts only
    expect(
      Number(
        (await pool.query(`SELECT count(*) FROM audit.events WHERE tenant_id = $1`, [a.tenantId]))
          .rows[0].count,
      ),
    ).toBeGreaterThan(0);
    const log = (
      await pool.query(`SELECT counts FROM core.tenant_purge_log WHERE tenant_id = $1`, [
        a.tenantId,
      ])
    ).rows;
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log[0].counts)).not.toMatch(/example\.test|Juan/);

    // Idempotent, and other tenants are untouched
    expect((await purgeExpiredTenants(pool, { enabled: true })).purged).toBe(0);
    for (const t of [b, hold, early]) {
      const c = (await pool.query(`SELECT * FROM crm.customers WHERE tenant_id = $1`, [t.tenantId]))
        .rows[0];
      expect(c.full_name, t.tenantId).toBe('Juan Pérez');
      expect((await sub(t)).purged_at).toBeNull();
    }

    // A purged tenant can never be revived, not even by a paid-invoice style update
    await expect(
      pool.query(`UPDATE core.saas_subscriptions SET status = 'active' WHERE tenant_id = $1`, [
        a.tenantId,
      ]),
    ).rejects.toThrow(/purged/);
    await expect(
      pool.query(`UPDATE core.saas_subscriptions SET purged_at = NULL WHERE tenant_id = $1`, [
        a.tenantId,
      ]),
    ).rejects.toThrow();
    // Lifecycle job keeps working with purged tenants around
    await expect(runBillingLifecycle(pool)).resolves.toBeDefined();
  });
});
