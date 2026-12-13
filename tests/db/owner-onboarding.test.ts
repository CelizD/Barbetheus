import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Pool } from 'pg';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as settingsGet, PUT as settingsPut } from '@/app/api/v1/owner/settings/route';
import { SAAS_PLAN_CATALOG } from '@/modules/core';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { enrollOwnerMfa } from './helpers/mfa';

const databaseUrl = process.env.DATABASE_URL;
// These integration tests create synthetic accounts only in the disposable CI database.
const disposableDatabase = databaseUrl && new URL(databaseUrl).pathname === '/barbetheus_ci';

interface Tenant {
  tenantId: string;
  sessionToken: string;
}

describe.skipIf(!disposableDatabase)('Owner onboarding and settings isolation', () => {
  let pool: Pool;
  const originalProfile = process.env.BARBETHEUS_PRODUCT_PROFILE;

  beforeAll(() => {
    process.env.BARBETHEUS_PRODUCT_PROFILE = 'legacy';
    resetEnvCacheForTesting();
    pool = createPostgresPool(databaseUrl!);
  });

  afterAll(async () => {
    await pool?.end();
    await closeAppPostgresPool();
    if (originalProfile === undefined) delete process.env.BARBETHEUS_PRODUCT_PROFILE;
    else process.env.BARBETHEUS_PRODUCT_PROFILE = originalProfile;
    resetEnvCacheForTesting();
  });

  async function onboard(planCode: 'starter' | 'growth'): Promise<Tenant> {
    const unique = randomUUID();
    const response = await onboardingPost(
      new Request('http://localhost/api/v1/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          planCode,
          businessName: `Synthetic business ${unique}`,
          slug: `test-${unique}`,
          ownerName: 'Synthetic owner',
          ownerEmail: `${unique}@example.test`,
          ownerPassword: `A!a9${randomUUID()}`,
          branchName: 'Principal',
          branchCode: 'principal',
          currency: 'MXN',
          timeZone: 'America/Mexico_City',
          firstServiceName: 'Corte',
          firstServiceDurationMinutes: 30,
          firstServicePriceMinor: 25000,
        }),
      }),
    );
    expect(response.status).toBe(201);
    const { data } = (await response.json()) as { data: Tenant };
    await enrollOwnerMfa(data.sessionToken, data.tenantId);
    return data;
  }

  it('isolates owner settings across tenants and persists a validated profile', async () => {
    const a = await onboard('starter');
    const b = await onboard('starter');
    const url = 'http://localhost/api/v1/owner/settings';
    const headers = (tenant: Tenant, session = tenant.sessionToken) => ({
      authorization: `Bearer ${session}`,
      'x-tenant-id': tenant.tenantId,
      'content-type': 'application/json',
    });
    const response = await settingsGet(new Request(url, { headers: headers(a) }));
    expect(response.status).toBe(200);
    const { data } = await response.json();
    const denied = await settingsGet(new Request(url, { headers: headers(b, a.sessionToken) }));
    expect(denied.status).toBe(401);
    const saved = await settingsPut(
      new Request(url, {
        method: 'PUT',
        headers: headers(a),
        body: JSON.stringify({ ...data, displayName: 'Nuevo nombre', tenantId: b.tenantId }),
      }),
    );
    expect(saved.status).toBe(200);
    const updated = await settingsGet(new Request(url, { headers: headers(a) }));
    expect((await updated.json()).data.displayName).toBe('Nuevo nombre');
    const unchanged = await settingsGet(new Request(url, { headers: headers(b) }));
    expect((await unchanged.json()).data.displayName).not.toBe('Nuevo nombre');
  });

  it('rejects duplicate login credentials atomically and distinguishes only the public slug conflict', async () => {
    const suffix = randomUUID();
    const originalSlug = `test-${suffix}`;
    const otherSlug = `test-${randomUUID()}`;
    const email = `${suffix}@example.test`;
    const payload = {
      planCode: 'starter',
      businessName: 'Synthetic conflict test',
      slug: originalSlug,
      ownerName: 'Synthetic owner',
      ownerEmail: email,
      ownerPassword: `A!a9${randomUUID()}`,
      branchName: 'Principal',
      branchCode: 'principal',
      currency: 'MXN',
      timeZone: 'America/Mexico_City',
      firstServiceName: 'Corte',
      firstServiceDurationMinutes: 30,
      firstServicePriceMinor: 25000,
    };
    const submit = (overrides: Partial<typeof payload> = {}) =>
      onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...payload, ...overrides }),
        }),
      );
    expect((await submit()).status).toBe(201);
    const emailConflict = await submit({ slug: otherSlug, ownerEmail: email.toUpperCase() });
    expect(emailConflict.status).toBe(409);
    const error = (await emailConflict.json()).error;
    expect(error).toMatchObject({ code: 'CONFLICT', details: [] });
    expect(emailConflict.headers.get('set-cookie')).toBeNull();
    const orphan = await pool.query('SELECT id FROM iam.tenants WHERE slug=$1', [otherSlug]);
    expect(orphan.rowCount).toBe(0);
    const slugConflict = await submit({ ownerEmail: `${randomUUID()}@example.test` });
    expect(slugConflict.status).toBe(409);
    expect((await slugConflict.json()).error).toMatchObject({
      code: 'CONFLICT',
      details: [{ field: 'slug' }],
    });
    // The previously rejected identifier can be used with distinct credentials.
    expect(
      (await submit({ slug: otherSlug, ownerEmail: `${randomUUID()}@example.test` })).status,
    ).toBe(201);
  });

  it('persists the selected plan without marking it paid, with only one branch', async () => {
    const tenant = await onboard('growth');
    const result = await pool.query(
      'SELECT plan_code, max_branches, max_staff, monthly_price_minor, status FROM core.saas_subscriptions WHERE tenant_id = $1',
      [tenant.tenantId],
    );
    const data = result.rows[0];
    const plan = SAAS_PLAN_CATALOG.growth;
    expect(data.plan_code).toBe(plan.code);
    expect(data.max_branches).toBe(plan.maxBranches);
    expect(data.max_staff).toBe(plan.maxStaff);
    expect(Number(data.monthly_price_minor)).toBe(plan.monthlyPriceMinor);
    expect(data.status).toBe('trialing');
    const branches = await pool.query('SELECT id FROM core.branches WHERE tenant_id = $1', [
      tenant.tenantId,
    ]);
    expect(branches.rowCount).toBe(1);
  });
});
