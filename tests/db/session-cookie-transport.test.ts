import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as meGet } from '@/app/api/v1/iam/me/route';
import { POST as logoutPost } from '@/app/api/v1/iam/logout/route';
import { POST as reauthPost } from '@/app/api/v1/iam/reauth/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { resetEnvCacheForTesting } from '@/shared/config/env';

const DATABASE_URL = process.env.DATABASE_URL;
const ORIGIN = 'http://localhost:3000';

describe.skipIf(!DATABASE_URL)(
  'Session in an HttpOnly cookie (no token in JS-readable places)',
  () => {
    let pool: Pool;
    const suffix = randomUUID().slice(0, 8);
    const created: { tenantId: string; ownerUserId: string }[] = [];

    const onboardRequest = (label: string, extra: Record<string, string> = {}) =>
      new Request('http://localhost/api/v1/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...extra },
        body: JSON.stringify({
          businessName: `Cookie ${label} ${suffix}`,
          slug: `cookie-${label}-${suffix}`,
          ownerName: 'Owner',
          ownerEmail: `cookie-${label}-${suffix}@example.test`,
          ownerPassword: `Passw0rd-${label}-2026!`,
          branchName: 'Centro',
          branchCode: 'centro',
          currency: 'MXN',
          timeZone: 'America/Mexico_City',
          firstServiceName: 'Corte',
          firstServiceDurationMinutes: 30,
          firstServicePriceMinor: 25_000,
        }),
      });

    beforeAll(() => {
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      vi.unstubAllEnvs();
      resetEnvCacheForTesting();
      if (pool && created.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          for (const t of created) {
            for (const table of [
              'core.saas_subscriptions',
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
          await client.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
          await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
        } finally {
          client.release();
        }
      }
      await pool?.end();
      await closeAppPostgresPool();
    });

    it('production-like: token only in an HttpOnly cookie; cookie authenticates; CSRF enforced; logout revokes + clears', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('NEXT_PUBLIC_APP_URL', ORIGIN);
      resetEnvCacheForTesting();

      const res = await onboardingPost(onboardRequest('prod'));
      expect(res.status, await res.clone().text()).toBe(201);
      const body = (await res.json()) as { data: Record<string, unknown> };
      created.push({
        tenantId: String(body.data.tenantId),
        ownerUserId: String(body.data.ownerUserId),
      });
      expect(body.data.sessionToken).toBeUndefined();
      expect(JSON.stringify(body)).not.toMatch(/sessionToken/);

      const setCookie = res.headers.get('set-cookie') ?? '';
      expect(setCookie).toMatch(/^bt_session=[^;]{20,}/);
      expect(setCookie).toContain('HttpOnly');
      expect(setCookie).toContain('SameSite=Lax');
      expect(setCookie).toContain('Path=/');
      expect(setCookie).toMatch(/Max-Age=\d+/);
      expect(setCookie).not.toContain('Secure'); // http origin in this test

      const cookie = setCookie.split(';')[0]!;
      const tenantId = String(body.data.tenantId);

      // The cookie alone authenticates (browser path, no Authorization header)
      const me = await meGet(
        new Request('http://localhost/api/v1/iam/me', {
          headers: { cookie, 'x-tenant-id': tenantId },
        }),
      );
      expect(me.status).toBe(200);
      expect(((await me.json()) as { data: { role: string } }).data.role).toBe('owner');

      // Cookie + mutation without a matching Origin is rejected (CSRF), with it is accepted
      const noOrigin = await logoutPost(
        new Request('http://localhost/api/v1/iam/logout', {
          method: 'POST',
          headers: { cookie, 'x-tenant-id': tenantId },
        }),
      );
      expect(noOrigin.status).toBe(403);
      expect(noOrigin.headers.get('set-cookie')).toBeNull();
      const evil = await logoutPost(
        new Request('http://localhost/api/v1/iam/logout', {
          method: 'POST',
          headers: { cookie, 'x-tenant-id': tenantId, origin: 'https://evil.example' },
        }),
      );
      expect(evil.status).toBe(403);
      expect(evil.headers.get('set-cookie')).toBeNull();
      expect(
        (
          await meGet(
            new Request('http://localhost/api/v1/iam/me', {
              headers: { cookie, 'x-tenant-id': tenantId },
            }),
          )
        ).status,
      ).toBe(200); // still alive: forged-origin logout did nothing

      const out = await logoutPost(
        new Request('http://localhost/api/v1/iam/logout', {
          method: 'POST',
          headers: { cookie, 'x-tenant-id': tenantId, origin: ORIGIN },
        }),
      );
      expect(((await out.json()) as { data: { revoked: boolean } }).data.revoked).toBe(true);
      expect(out.headers.get('set-cookie')).toMatch(/^bt_session=;.*Max-Age=0/);
      expect(
        (
          await meGet(
            new Request('http://localhost/api/v1/iam/me', {
              headers: { cookie, 'x-tenant-id': tenantId },
            }),
          )
        ).status,
      ).toBe(401);
    });

    it('adds Secure over https and lets non-browser clients opt in to the token in the body', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.test');
      resetEnvCacheForTesting();

      const res = await onboardingPost(onboardRequest('opt', { 'x-return-session-token': '1' }));
      expect(res.status, await res.clone().text()).toBe(201);
      const body = (await res.json()) as {
        data: { sessionToken?: string; tenantId: string; ownerUserId: string };
      };
      created.push({ tenantId: body.data.tenantId, ownerUserId: body.data.ownerUserId });
      expect(typeof body.data.sessionToken).toBe('string');
      expect(res.headers.get('set-cookie')).toContain('Secure');
    });

    it('Vercel production: cookie reauthentication works with the official URL, not a foreign origin', async () => {
      vi.stubEnv('NODE_ENV', 'production');
      vi.stubEnv('NEXT_PUBLIC_APP_URL', 'http://localhost:3000');
      vi.stubEnv('VERCEL', '1');
      vi.stubEnv('VERCEL_ENV', 'production');
      vi.stubEnv('VERCEL_PROJECT_PRODUCTION_URL', 'barbetheus.vercel.app');
      resetEnvCacheForTesting();
      try {
        const res = await onboardingPost(onboardRequest('vercel'));
        expect(res.status, await res.clone().text()).toBe(201);
        const body = (await res.json()) as { data: { tenantId: string; ownerUserId: string } };
        created.push(body.data);
        const cookieHeader = res.headers.get('set-cookie') ?? '';
        expect(cookieHeader).toContain('Secure');
        const cookie = cookieHeader.split(';')[0]!;
        const official = 'https://barbetheus.vercel.app';
        const confirm = (headers: Record<string, string>, password = 'Passw0rd-vercel-2026!') =>
          reauthPost(
            new Request(`${official}/api/v1/iam/reauth`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                cookie,
                'x-tenant-id': body.data.tenantId,
                ...headers,
              },
              body: JSON.stringify({ password }),
            }),
          );
        expect((await confirm({})).status).toBe(403);
        const foreign = await confirm({
          origin: 'https://evil.example',
          referer: `${official}/security`,
        });
        expect(foreign.status).toBe(403);
        expect((await foreign.json()).error.details).toEqual([
          { field: 'origin', issue: 'Invalid or missing CSRF origin.' },
        ]);
        expect((await confirm({ origin: official }, 'wrong-password')).status).toBe(401);
        const valid = await confirm({ origin: official });
        expect(valid.status, await valid.clone().text()).toBe(200);
        expect((await valid.json()).data.mfaVerified).toBe(false);
        expect((await confirm({ referer: `${official}/security` })).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
        resetEnvCacheForTesting();
      }
    });
  },
);
