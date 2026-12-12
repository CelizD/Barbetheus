import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as billingGet, POST as billingPost } from '@/app/api/v1/cron/billing-lifecycle/route';
import { GET as dispatchGet, POST as dispatchPost } from '@/app/api/v1/cron/dispatch-outbox/route';
import { GET as customRolesGet } from '@/app/api/v1/iam/custom-roles/route';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { POST as reauthPost } from '@/app/api/v1/iam/reauth/route';
import { POST as recoveryPost } from '@/app/api/v1/iam/recovery/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { ROLE_PERMISSION_TEMPLATES, type VerifiedActorContext } from '@/modules/iam';
import { generateTotpCode } from '@/modules/iam/domain/totp';
import { dispatchDueOutbox, enqueueMessage, type DispatchProviders } from '@/modules/messaging';
import { resetEnvCacheForTesting } from '@/shared/config/env';
import { parseTenantId, parseUserId } from '@/shared/kernel/ids';
import { enrollOwnerMfa } from './helpers/mfa';

const DATABASE_URL = process.env.DATABASE_URL;

interface Tenant {
  tenantId: string;
  ownerUserId: string;
  token: string;
  email: string;
  password: string;
}

describe.skipIf(!DATABASE_URL)(
  'Auth hardening (throttle, MFA, reauth, magic link) & real outbox dispatcher (Migration 0028)',
  () => {
    let pool: Pool;
    const suffix = randomUUID().slice(0, 8);
    const created: Tenant[] = [];

    async function onboard(label: string, ip: string): Promise<Tenant> {
      const email = `${label}-${suffix}@example.test`;
      const password = `Passw0rd-${label}-2026!`;
      const res = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
          body: JSON.stringify({
            businessName: `Auth ${label} ${suffix}`,
            slug: `auth-${label}-${suffix}`,
            ownerName: `Owner ${label}`,
            ownerEmail: email,
            ownerPassword: password,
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
      const data = (
        (await res.json()) as {
          data: { tenantId: string; ownerUserId: string; sessionToken: string };
        }
      ).data;
      const t: Tenant = {
        tenantId: data.tenantId,
        ownerUserId: data.ownerUserId,
        token: data.sessionToken,
        email,
        password,
      };
      created.push(t);
      return t;
    }

    const login = (body: Record<string, unknown>, ip: string) =>
      loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
          body: JSON.stringify(body),
        }),
      );

    const authed = (t: Tenant, token = t.token) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Tenant-Id': t.tenantId,
    });

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      if (pool && created.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          await client.query(
            'ALTER TABLE messaging.deliveries DISABLE TRIGGER trg_messaging_deliveries_immutable',
          );
          for (const t of created) {
            const tid = t.tenantId;
            for (const table of [
              'messaging.deliveries',
              'messaging.messages',
              'messaging.templates',
              'crm.consents',
              'crm.customers',
              'audit.outbox_events',
              'iam.auth_action_tokens',
              'iam.staff_credentials',
              'iam.auth_sessions',
              'iam.memberships',
              'iam.roles',
              'audit.events',
              'catalog.service_branches',
              'catalog.service_versions',
              'catalog.services',
              'core.portal_branding',
              'core.branches',
            ]) {
              await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tid]);
            }
            await client.query('DELETE FROM iam.tenants WHERE id = $1', [tid]);
            await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
          }
          await client.query(`DELETE FROM iam.auth_throttle`);
          await client.query(
            'ALTER TABLE messaging.deliveries ENABLE TRIGGER trg_messaging_deliveries_immutable',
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

    it('does not hand out MFA for free: a fresh owner session is denied iam.manage until a TOTP is enrolled', async () => {
      const t = await onboard('mfa', '10.0.0.1');
      const before = await customRolesGet(
        new Request('http://localhost/api/v1/iam/custom-roles', { headers: authed(t) }),
      );
      expect(before.status).toBe(403);
      expect(((await before.json()) as { error: { code: string } }).error.code).toBe(
        'MFA_REQUIRED',
      );

      await enrollOwnerMfa(t.token, t.tenantId);
      const after = await customRolesGet(
        new Request('http://localhost/api/v1/iam/custom-roles', { headers: authed(t) }),
      );
      expect(after.status).toBe(200);
    });

    it('rejects a replayed TOTP code and re-enrolling over a verified factor', async () => {
      const t = await onboard('replay', '10.0.0.2');
      const secret = await enrollOwnerMfa(t.token, t.tenantId);

      // The enrollment code's time step is already consumed -> same code cannot log in
      const replay = await login(
        { email: t.email, password: t.password, totpCode: generateTotpCode(secret, Date.now()) },
        '10.0.0.2',
      );
      expect(replay.status).toBe(401);

      const rebind = await (
        await import('@/app/api/v1/iam/mfa/route')
      ).POST(
        new Request('http://localhost/api/v1/iam/mfa', {
          method: 'POST',
          headers: authed(t),
          body: JSON.stringify({ action: 'begin' }),
        }),
      );
      expect(rebind.status).toBe(409);
    });

    it('locks an account after repeated failures (even for the right password) and treats unknown e-mails identically', async () => {
      const t = await onboard('lock', '10.0.0.3');
      const statuses: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        statuses.push(
          (await login({ email: t.email, password: 'wrong-password' }, '10.9.9.9')).status,
        );
      }
      expect(statuses).toEqual([401, 401, 401, 401, 401]);

      const locked = await login({ email: t.email, password: t.password }, '10.9.9.9');
      expect(locked.status).toBe(429);

      // Unknown e-mail: same 401 and it is throttled too (no enumeration oracle)
      const ghost = `ghost-${suffix}@example.test`;
      const ghostStatuses: number[] = [];
      for (let i = 0; i < 6; i += 1) {
        ghostStatuses.push(
          (await login({ email: ghost, password: 'whatever-1' }, '10.9.9.8')).status,
        );
      }
      expect(ghostStatuses).toEqual([401, 401, 401, 401, 401, 429]);
    });

    it('expires the reauth window and restores it with POST /iam/reauth (password verified, throttled)', async () => {
      const t = await onboard('reauth', '10.0.0.4');
      await enrollOwnerMfa(t.token, t.tenantId);

      await pool.query(
        `UPDATE iam.auth_sessions SET reauthenticated_at = now() - interval '2 hours'
         WHERE tenant_id = $1`,
        [t.tenantId],
      );
      const stale = await customRolesGet(
        new Request('http://localhost/api/v1/iam/custom-roles', { headers: authed(t) }),
      );
      expect(stale.status).toBe(403);
      expect(((await stale.json()) as { error: { code: string } }).error.code).toBe(
        'REAUTH_REQUIRED',
      );

      const wrong = await reauthPost(
        new Request('http://localhost/api/v1/iam/reauth', {
          method: 'POST',
          headers: authed(t),
          body: JSON.stringify({ password: 'not-my-password' }),
        }),
      );
      expect(wrong.status).toBe(401);

      const ok = await reauthPost(
        new Request('http://localhost/api/v1/iam/reauth', {
          method: 'POST',
          headers: authed(t),
          body: JSON.stringify({ password: t.password }),
        }),
      );
      expect(ok.status).toBe(200);

      const fresh = await customRolesGet(
        new Request('http://localhost/api/v1/iam/custom-roles', { headers: authed(t) }),
      );
      expect(fresh.status).toBe(200);
    });

    it('sends no reset token in production-like responses, keeps responses uniform and consumes magic links once', async () => {
      const t = await onboard('magic', '10.0.0.5');
      const secret = await enrollOwnerMfa(t.token, t.tenantId);
      const recovery = (body: Record<string, unknown>, ip = '10.0.0.5') =>
        recoveryPost(
          new Request('http://localhost/api/v1/iam/recovery', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-forwarded-for': ip },
            body: JSON.stringify(body),
          }),
        );

      const unknown = await recovery(
        { action: 'request_magic_link', email: `nobody-${suffix}@example.test` },
        '10.0.0.6',
      );
      expect(unknown.status).toBe(200);
      expect(((await unknown.json()) as { data: unknown }).data).toEqual({ accepted: true });

      const req = await recovery({ action: 'request_magic_link', email: t.email });
      const token = ((await req.json()) as { data: { devToken: string } }).data.devToken;

      // Owner has an authenticator: the link alone is not enough
      const noTotp = await recovery({ action: 'confirm_magic_link', email: t.email, token });
      expect(noTotp.status).toBe(403);

      const ok = await recovery({
        action: 'confirm_magic_link',
        email: t.email,
        token,
        totpCode: generateTotpCode(secret, Date.now() + 30_000),
      });
      expect(ok.status).toBe(200);
      const session = (
        (await ok.json()) as { data: { sessionToken: string; mfaVerified: boolean } }
      ).data;
      expect(session.mfaVerified).toBe(true);

      // Single use
      const again = await recovery({
        action: 'confirm_magic_link',
        email: t.email,
        token,
        totpCode: generateTotpCode(secret, Date.now() - 30_000),
      });
      expect(again.status).toBe(401);

      // A magic-link session is possession-only: it never counts as a recent password reauth
      const row = await pool.query<{ reauthenticated_at: Date | null }>(
        `SELECT reauthenticated_at FROM iam.auth_sessions
         WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 1`,
        [t.tenantId],
      );
      expect(row.rows[0]!.reauthenticated_at).toBeNull();
    });

    it('blocks billing and authenticates the transactional cron directly under the MVP profile', async () => {
      vi.stubEnv('APP_ENV', 'local');
      vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
      vi.stubEnv('CRON_SECRET', 'synthetic-cron-secret');
      vi.stubEnv('RESEND_API_KEY', '');
      vi.stubEnv('RESEND_FROM_EMAIL', '');
      resetEnvCacheForTesting();
      try {
        const request = (path: string, method: string, authorized = true) =>
          new Request('http://localhost/api/v1/cron/' + path, {
            method,
            headers: authorized ? { authorization: 'Bearer synthetic-cron-secret' } : {},
          });
        expect((await billingGet(request('billing-lifecycle', 'GET'))).status).toBe(404);
        expect((await billingPost(request('billing-lifecycle', 'POST'))).status).toBe(404);
        expect((await billingGet(request('billing-lifecycle', 'GET', false))).status).toBe(401);
        expect((await dispatchPost(request('dispatch-outbox', 'POST', false))).status).toBe(401);
        const result = await dispatchGet(request('dispatch-outbox', 'GET'));
        expect(result.status).toBe(200);
        expect(await result.json()).toMatchObject({
          data: { claimed: 0, emailConfigured: false, whatsappConfigured: false, webhooks: null },
        });
      } finally {
        vi.unstubAllEnvs();
        resetEnvCacheForTesting();
      }
    });

    it('dispatches queued messages for real, per tenant, with retry/permanent-failure and consent re-check', async () => {
      const a = await onboard('disp-a', '10.0.1.1');
      const b = await onboard('disp-b', '10.0.1.2');

      const seed = async (t: Tenant, email: string) => {
        const customerId = randomUUID();
        await pool.query(
          `INSERT INTO crm.customers (id, tenant_id, full_name, email) VALUES ($1, $2, 'Cliente', $3)`,
          [customerId, t.tenantId, email],
        );
        for (const purpose of ['transactional', 'marketing'] as const) {
          await pool.query(
            `INSERT INTO messaging.templates (tenant_id, code, channel, purpose, locale, version_number, subject, body_template)
             VALUES ($1, $2, 'email', $3, 'es', 1, 'Hola', 'Cita {{when}}')`,
            [t.tenantId, `tpl-${purpose}`, purpose],
          );
        }
        const actor: VerifiedActorContext = {
          sessionId: randomUUID(),
          userId: parseUserId(t.ownerUserId),
          tenantId: parseTenantId(t.tenantId),
          role: 'owner',
          permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
          mfaVerifiedAt: new Date(),
          reauthenticatedAt: new Date(),
        };
        return { customerId, actor };
      };

      const sa = await seed(a, `a-${suffix}@cliente.test`);
      const sb = await seed(b, `b-${suffix}@cliente.test`);
      const meta = { requestId: randomUUID() as never, clientIp: null };
      const enqueue = (s: typeof sa, code: string, dedup: string) =>
        enqueueMessage(
          pool,
          s.actor,
          {
            templateCode: code,
            channel: 'email',
            locale: 'es',
            customerId: s.customerId,
            recipient: 'ignored@x.test',
            variables: { when: 'mañana' },
            dedupKey: dedup,
            maxAttempts: 2,
          },
          meta,
        );

      const ma = await enqueue(sa, 'tpl-transactional', `dk-a-${suffix}`);
      const mb = await enqueue(sb, 'tpl-transactional', `dk-b-${suffix}`);
      // Marketing consent is granted at enqueue, then withdrawn before dispatch (BR-063)
      await pool.query(
        `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source)
         VALUES ($1, $2, 'email', 'marketing', true, 'test')`,
        [a.tenantId, sa.customerId],
      );
      const mm = await enqueue(sa, 'tpl-marketing', `dk-m-${suffix}`);
      await pool.query(
        `UPDATE crm.consents SET granted = false WHERE tenant_id = $1 AND customer_id = $2`,
        [a.tenantId, sa.customerId],
      );

      const sentTo: string[] = [];
      const providers: DispatchProviders = {
        email: {
          async sendEmail(input) {
            sentTo.push(input.to);
            return { outcome: 'sent', providerMessageId: 'prov-1', errorDetail: null };
          },
        },
      };
      const mvp = await dispatchDueOutbox(pool, providers, {
        requestId: randomUUID(),
        mvpOnly: true,
      });
      expect(mvp.claimed).toBe(0);
      expect(sentTo).toHaveLength(0);
      const summary = await dispatchDueOutbox(pool, providers, { requestId: randomUUID() });
      expect(summary.sent).toBe(2);
      expect(summary.suppressed).toBe(1);
      // Each tenant's message reached ITS OWN customer address, never the other's
      expect(sentTo.sort()).toEqual([`a-${suffix}@cliente.test`, `b-${suffix}@cliente.test`]);

      const status = async (id: string) =>
        (
          await pool.query<{ status: string }>(
            `SELECT status FROM messaging.messages WHERE id = $1`,
            [id],
          )
        ).rows[0]!.status;
      expect(await status(ma.id)).toBe('sent');
      expect(await status(mb.id)).toBe('sent');
      expect(await status(mm.id)).toBe('failed');

      const outbox = await pool.query<{ status: string; n: string }>(
        `SELECT status, count(*)::text AS n FROM audit.outbox_events
         WHERE tenant_id = ANY($1::uuid[]) AND event_type = 'messaging.dispatch_requested'
         GROUP BY status`,
        [[a.tenantId, b.tenantId]],
      );
      expect(Object.fromEntries(outbox.rows.map((r) => [r.status, r.n]))).toEqual({
        published: '2',
        failed: '1',
      });

      // Nothing left to claim: dispatch is idempotent
      const again = await dispatchDueOutbox(pool, providers, { requestId: randomUUID() });
      expect(again.sent).toBe(0);
      expect(sentTo).toHaveLength(2);

      // Transient provider failure -> retry with backoff, then permanent after maxAttempts
      const flaky = await enqueue(sa, 'tpl-transactional', `dk-flaky-${suffix}`);
      const failing: DispatchProviders = {
        email: {
          async sendEmail() {
            return { outcome: 'retryable_error', providerMessageId: null, errorDetail: 'HTTP 503' };
          },
        },
      };
      const r1 = await dispatchDueOutbox(pool, failing, { requestId: randomUUID() });
      expect(r1.retried).toBe(1);
      const retryRow = await pool.query<{ status: string; attempts: number; next_retry_at: Date }>(
        `SELECT status, attempts, next_retry_at FROM messaging.messages WHERE id = $1`,
        [flaky.id],
      );
      expect(retryRow.rows[0]!.status).toBe('queued');
      expect(retryRow.rows[0]!.attempts).toBe(1);
      expect(retryRow.rows[0]!.next_retry_at.getTime()).toBeGreaterThan(Date.now());

      // Not due yet: a new run does not hammer the provider
      const notDue = await dispatchDueOutbox(pool, failing, { requestId: randomUUID() });
      expect(notDue.claimed).toBe(0);

      await pool.query(
        `UPDATE audit.outbox_events SET available_at = now() - interval '1 second'
         WHERE id = (SELECT outbox_event_id FROM messaging.messages WHERE id = $1)`,
        [flaky.id],
      );
      const r2 = await dispatchDueOutbox(pool, failing, { requestId: randomUUID() });
      expect(r2.failed).toBe(1);
      expect(await status(flaky.id)).toBe('failed');

      // An approved MVP code is claimable, but missing appointment consent prevents delivery.
      await pool.query(
        `INSERT INTO messaging.templates (tenant_id, code, channel, purpose, locale, version_number, subject, body_template)
         VALUES ($1, 'mvp-booking-confirmed', 'email', 'transactional', 'es', 1, 'Hola', 'Cita {{when}}')`,
        [a.tenantId],
      );
      const approved = await enqueue(sa, 'mvp-booking-confirmed', `dk-mvp-${suffix}`);
      const deferred = await enqueue(sa, 'tpl-transactional', `dk-legacy-${suffix}`);
      const filtered = await dispatchDueOutbox(pool, providers, {
        requestId: randomUUID(),
        mvpOnly: true,
      });
      expect(filtered.claimed).toBe(1);
      expect(filtered.sent).toBe(0);
      expect(await status(approved.id)).toBe('invalidated');
      expect(await status(deferred.id)).toBe('queued');
    });
  },
);
