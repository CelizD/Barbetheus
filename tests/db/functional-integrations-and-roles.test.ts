import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as customersGet } from '@/app/api/v1/customers/route';
import { GET as apiKeysGet, POST as apiKeysPost } from '@/app/api/v1/developer/api-keys/route';
import { POST as webhooksPost } from '@/app/api/v1/developer/webhooks/route';
import { GET as sessionsGet } from '@/app/api/v1/iam/sessions/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import {
  resolveRequestActor,
  ROLE_PERMISSION_TEMPLATES,
  type VerifiedActorContext,
} from '@/modules/iam';
import { assignMembership } from '@/modules/iam/application/membership-service';
import {
  createCustomRole,
  deleteCustomRole,
  endImpersonationSession,
  listCustomRoles,
  startImpersonationSession,
} from '@/modules/iam/application/wave6-iam-service';
import { hashSessionToken } from '@/modules/iam';
import {
  createPinnedHttpsPost,
  deliverDueWebhooks,
  dispatchDueOutbox,
  pinnedHttpsPost,
  verifyWebhookSignature,
  type WebhookPoster,
} from '@/modules/messaging';
import { parseTenantId, parseUserId, type RequestId } from '@/shared/kernel/ids';
import { enrollOwnerMfa } from './helpers/mfa';

const DATABASE_URL = process.env.DATABASE_URL;

interface Tenant {
  tenantId: string;
  ownerUserId: string;
  token: string;
}

describe.skipIf(!DATABASE_URL)(
  'Functional API keys, signed webhook delivery, custom roles & guarded impersonation (Migration 0028)',
  () => {
    let pool: Pool;
    const suffix = randomUUID().slice(0, 8);
    const tenants: Tenant[] = [];
    const extraUsers: string[] = [];

    async function onboard(label: string): Promise<Tenant> {
      const res = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Func ${label} ${suffix}`,
            slug: `func-${label}-${suffix}`,
            ownerName: `Owner ${label}`,
            ownerEmail: `func-${label}-${suffix}@example.test`,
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

    const headers = (t: Tenant, token = t.token) => ({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      'X-Tenant-Id': t.tenantId,
    });

    const ownerActor = (
      t: Tenant,
      extra: Partial<VerifiedActorContext> = {},
    ): VerifiedActorContext => ({
      sessionId: randomUUID(),
      userId: parseUserId(t.ownerUserId),
      tenantId: parseTenantId(t.tenantId),
      role: 'owner',
      permissions: new Set(ROLE_PERMISSION_TEMPLATES.owner),
      mfaVerifiedAt: new Date(),
      reauthenticatedAt: new Date(),
      ...extra,
    });

    const meta = () => ({ requestId: randomUUID() as RequestId, clientIp: null });

    async function newUser(name: string): Promise<string> {
      const id = randomUUID();
      await pool.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, $2)`, [
        id,
        name,
      ]);
      extraUsers.push(id);
      return id;
    }

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      if (pool && tenants.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          for (const t of tenants) {
            const tid = t.tenantId;
            await client.query(
              'DELETE FROM iam.impersonation_sessions WHERE target_tenant_id = $1',
              [tid],
            );
            await client.query('DELETE FROM audit.access_grants WHERE tenant_id = $1', [tid]);
            for (const table of [
              'messaging.webhook_deliveries',
              'messaging.outbound_webhooks',
              'iam.tenant_api_keys',
              'audit.outbox_events',
              'iam.custom_roles',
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
              await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [tid]);
            }
            await client.query('DELETE FROM iam.tenants WHERE id = $1', [tid]);
            await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
          }
          for (const id of extraUsers) {
            await client.query('DELETE FROM iam.users_profile WHERE id = $1', [id]);
          }
          await client.query('DELETE FROM iam.auth_throttle');
          await client.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
          await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
        } finally {
          client.release();
        }
      }
      await pool?.end();
      await closeAppPostgresPool();
    });

    it('API keys authenticate, stay inside their scopes/tenant, never reach admin or session endpoints, and die on revoke', async () => {
      const a = await onboard('key-a');
      const b = await onboard('key-b');

      const create = (scopes: string[], t = a) =>
        apiKeysPost(
          new Request('http://localhost/api/v1/developer/api-keys', {
            method: 'POST',
            headers: headers(t),
            body: JSON.stringify({ action: 'create', name: 'Zapier', scopes }),
          }),
        );

      // Admin powers can never be minted into a key
      expect((await create(['iam.manage'])).status).toBe(400);
      expect((await create(['sales.refund'])).status).toBe(400);

      const ok = await create(['customer.read']);
      expect(ok.status).toBe(201);
      const { id, plaintextKey } = (
        (await ok.json()) as { data: { id: string; plaintextKey: string } }
      ).data;

      // Works for its scope
      const customers = await customersGet(
        new Request('http://localhost/api/v1/customers', { headers: headers(a, plaintextKey) }),
      );
      expect(customers.status).toBe(200);

      // Cannot do what it has no scope for / admin / interactive-session endpoints
      const keys = await apiKeysGet(
        new Request('http://localhost/api/v1/developer/api-keys', {
          headers: headers(a, plaintextKey),
        }),
      );
      expect(keys.status).toBe(403);
      const sessions = await sessionsGet(
        new Request('http://localhost/api/v1/iam/sessions', { headers: headers(a, plaintextKey) }),
      );
      expect(sessions.status).toBe(403);

      // Tenant-bound: the same key against another tenant is just unauthorized
      const crossTenant = await customersGet(
        new Request('http://localhost/api/v1/customers', { headers: headers(b, plaintextKey) }),
      );
      expect(crossTenant.status).toBe(401);

      // Wrong key
      const bogus = await customersGet(
        new Request('http://localhost/api/v1/customers', {
          headers: headers(a, `bt_live_${'0'.repeat(48)}`),
        }),
      );
      expect(bogus.status).toBe(401);

      const used = await pool.query<{ last_used_at: Date | null }>(
        `SELECT last_used_at FROM iam.tenant_api_keys WHERE id = $1`,
        [id],
      );
      expect(used.rows[0]!.last_used_at).not.toBeNull();

      // Revoke -> immediately dead
      const revoke = await apiKeysPost(
        new Request('http://localhost/api/v1/developer/api-keys', {
          method: 'POST',
          headers: headers(a),
          body: JSON.stringify({ action: 'revoke', apiKeyId: id }),
        }),
      );
      expect(revoke.status).toBe(201);
      const dead = await customersGet(
        new Request('http://localhost/api/v1/customers', { headers: headers(a, plaintextKey) }),
      );
      expect(dead.status).toBe(401);
    });

    it('delivers outbound webhooks signed with the tenant secret, retries 5xx, drops permanent 4xx and never crosses tenants', async () => {
      const a = await onboard('hook-a');
      const b = await onboard('hook-b');

      const createHook = async (t: Tenant, events: string[]) => {
        const res = await webhooksPost(
          new Request('http://localhost/api/v1/developer/webhooks', {
            method: 'POST',
            headers: headers(t),
            body: JSON.stringify({
              name: 'ERP',
              targetUrl: 'https://hooks.example.test/in',
              events,
            }),
          }),
        );
        expect(res.status, await res.clone().text()).toBe(201);
        return ((await res.json()) as { data: { id: string; signingSecret: string } }).data;
      };

      // Unknown events are rejected at the edge
      const bad = await webhooksPost(
        new Request('http://localhost/api/v1/developer/webhooks', {
          method: 'POST',
          headers: headers(a),
          body: JSON.stringify({
            name: 'x',
            targetUrl: 'https://hooks.example.test/in',
            events: ['nope.event'],
          }),
        }),
      );
      expect(bad.status).toBe(400);

      const hookA = await createHook(a, ['sale.paid']);
      await createHook(b, ['appointment.confirmed']); // B is not subscribed to sale.paid

      await pool.query(
        `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
         VALUES ($1, 'sale.paid', '{"saleId":"s-1","totalMinor":25000,"currency":"MXN"}'::jsonb, $2)`,
        [a.tenantId, randomUUID()],
      );

      const summary = await dispatchDueOutbox(pool, {}, { requestId: randomUUID() });
      expect(summary.settledNonMessage).toBeGreaterThanOrEqual(1);

      const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
      let nextStatus = 200;
      const poster: WebhookPoster = async (p) => {
        calls.push(p);
        return { statusCode: nextStatus, error: null };
      };

      const ok = await deliverDueWebhooks(pool, { requestId: randomUUID(), post: poster });
      expect(ok.delivered).toBe(1);
      expect(calls).toHaveLength(1); // tenant B's hook was never invoked
      const call = calls[0]!;
      expect(call.url).toBe('https://hooks.example.test/in');
      expect(JSON.parse(call.body)).toMatchObject({
        type: 'sale.paid',
        data: { saleId: 's-1', totalMinor: 25000 },
      });
      // The receiver can verify authenticity with the secret it was shown at creation
      expect(() =>
        verifyWebhookSignature({
          rawBody: call.body,
          signatureHeader: call.headers['X-Webhook-Signature']!,
          timestampHeader: call.headers['X-Webhook-Timestamp']!,
          secret: hookA.signingSecret,
        }),
      ).not.toThrow();
      expect(() =>
        verifyWebhookSignature({
          rawBody: call.body,
          signatureHeader: call.headers['X-Webhook-Signature']!,
          timestampHeader: call.headers['X-Webhook-Timestamp']!,
          secret: 'a-different-secret-entirely',
        }),
      ).toThrow();

      // Idempotent: nothing left to deliver, and re-dispatching the settled event creates no duplicate
      expect(
        (await deliverDueWebhooks(pool, { requestId: randomUUID(), post: poster })).claimed,
      ).toBe(0);

      // 5xx -> retry with backoff; 4xx -> permanent failure
      await pool.query(
        `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
         VALUES ($1, 'sale.paid', '{"saleId":"s-2"}'::jsonb, $2)`,
        [a.tenantId, randomUUID()],
      );
      await dispatchDueOutbox(pool, {}, { requestId: randomUUID() });
      nextStatus = 503;
      const retry = await deliverDueWebhooks(pool, { requestId: randomUUID(), post: poster });
      expect(retry.retried).toBe(1);
      const row = await pool.query<{ status: string; attempts: number; next_attempt_at: Date }>(
        `SELECT status, attempts, next_attempt_at FROM messaging.webhook_deliveries
         WHERE tenant_id = $1 AND payload->>'saleId' = 's-2'`,
        [a.tenantId],
      );
      expect(row.rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
      expect(row.rows[0]!.next_attempt_at.getTime()).toBeGreaterThan(Date.now());

      await pool.query(
        `UPDATE messaging.webhook_deliveries SET next_attempt_at = now() - interval '1 second'
         WHERE tenant_id = $1 AND payload->>'saleId' = 's-2'`,
        [a.tenantId],
      );
      nextStatus = 410;
      const perm = await deliverDueWebhooks(pool, { requestId: randomUUID(), post: poster });
      expect(perm.failed).toBe(1);
    });

    it('refuses to connect webhooks to internal addresses (DNS-pinned client)', async () => {
      const post = (url: string) => pinnedHttpsPost({ url, headers: {}, body: '{}' });
      expect(await post('https://127.0.0.1/x')).toEqual({
        statusCode: null,
        error: 'blocked_host',
      });
      expect(await post('https://[::1]/x')).toEqual({ statusCode: null, error: 'blocked_host' });
      expect(await post('http://hooks.example.test/x')).toEqual({
        statusCode: null,
        error: 'blocked_host',
      });
      // A public-looking name that resolves to loopback/metadata is blocked at CONNECT time
      const rebinding = createPinnedHttpsPost((_h, _o, cb) =>
        cb(null, [{ address: '169.254.169.254', family: 4 }]),
      );
      expect(
        await rebinding({ url: 'https://rebind.example.test/x', headers: {}, body: '{}' }),
      ).toEqual({
        statusCode: null,
        error: 'blocked_address',
      });
    });

    it('custom roles are real: permissions apply to members, cannot escalate, and deleting an in-use role is refused', async () => {
      const t = await onboard('roles');
      const owner = ownerActor(t);

      // iam.manage / tenant.manage can never be delegated
      await expect(
        createCustomRole(pool, owner, { roleName: 'Jefe total', permissions: ['iam.manage'] }),
      ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });

      // A creator cannot hand out what they do not hold
      const limited = ownerActor(t, {
        permissions: new Set(['iam.manage', 'booking.read']),
      });
      await expect(
        createCustomRole(pool, limited, { roleName: 'Vendedor', permissions: ['sales.write'] }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });

      const role = await createCustomRole(pool, owner, {
        roleName: 'Líder de turno',
        permissions: ['booking.read', 'customer.read'],
      });
      const roleRow = await pool.query<{ role_id: string; code: string }>(
        `SELECT c.role_id, r.code FROM iam.custom_roles c JOIN iam.roles r ON r.id = c.role_id WHERE c.id = $1`,
        [role.id],
      );
      expect(roleRow.rows[0]!.code).toBe('custom_lider_de_turno');
      const roleId = roleRow.rows[0]!.role_id;

      // Assign to a member and authenticate as them
      const memberId = await newUser('Member');
      await assignMembership(pool, owner, { userId: memberId, roleId }, meta());
      const memberToken = `member-token-${randomUUID()}`;
      await pool.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, reauthenticated_at, expires_at)
         VALUES ($1, $2, $3, now(), now() + interval '1 hour')`,
        [t.tenantId, memberId, hashSessionToken(memberToken)],
      );
      const resolve = () =>
        resolveRequestActor(
          pool,
          new Request('http://localhost/api/v1/iam/me', { headers: headers(t, memberToken) }),
        );
      const member = await resolve();
      expect([...member.permissions].sort()).toEqual(['booking.read', 'customer.read']);
      expect(member.customRoleCode).toBe('custom_lider_de_turno');
      expect(member.role).toBe('receptionist'); // restrictive policy base (branch-scoped)

      // Editing the role changes live members' permissions on their next request
      await createCustomRole(pool, owner, {
        roleName: 'Líder de turno',
        permissions: ['booking.read'],
      });
      expect([...(await resolve()).permissions]).toEqual(['booking.read']);

      // In-use roles cannot be deleted
      await expect(deleteCustomRole(pool, owner, role.id)).rejects.toMatchObject({
        code: 'CONFLICT',
      });
      await pool.query(
        `UPDATE iam.memberships SET status = 'revoked' WHERE tenant_id = $1 AND user_id = $2`,
        [t.tenantId, memberId],
      );
      expect((await deleteCustomRole(pool, owner, role.id)).deleted).toBe(true);
      expect(await listCustomRoles(pool, owner)).toHaveLength(0);

      // No escalation through assignment: an admin cannot hand out the owner role
      const ownerRoleId = (
        await pool.query<{ id: string }>(
          `SELECT id FROM iam.roles WHERE tenant_id = $1 AND code = 'owner'`,
          [t.tenantId],
        )
      ).rows[0]!.id;
      const admin = ownerActor(t, {
        role: 'admin',
        permissions: new Set(ROLE_PERMISSION_TEMPLATES.admin),
      });
      await expect(
        assignMembership(
          pool,
          admin,
          { userId: await newUser('Climber'), roleId: ownerRoleId },
          meta(),
        ),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    });

    it('impersonation needs MFA + reauth + an ACTIVE tenant grant, is audited in the target tenant and single-open', async () => {
      const t = await onboard('imp');
      const supportId = await newUser('Support Agent');
      const support = (extra: Partial<VerifiedActorContext> = {}): VerifiedActorContext => ({
        sessionId: randomUUID(),
        userId: parseUserId(supportId),
        tenantId: parseTenantId(t.tenantId),
        role: 'volantius_support',
        permissions: new Set(ROLE_PERMISSION_TEMPLATES.volantius_support),
        mfaVerifiedAt: new Date(),
        reauthenticatedAt: new Date(),
        ...extra,
      });
      const input = { targetTenantId: t.tenantId, reason: 'Ticket 4521: sync issue' };

      await expect(
        startImpersonationSession(pool, support({ mfaVerifiedAt: null }), input, meta()),
      ).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
      await expect(
        startImpersonationSession(
          pool,
          support({ reauthenticatedAt: new Date(Date.now() - 3_600_000) }),
          input,
          meta(),
        ),
      ).rejects.toMatchObject({ code: 'REAUTH_REQUIRED' });
      await expect(
        startImpersonationSession(pool, ownerActor(t), input, meta()),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
      // Valid step-up but the tenant never approved access
      await expect(startImpersonationSession(pool, support(), input, meta())).rejects.toMatchObject(
        {
          code: 'FORBIDDEN',
        },
      );

      await pool.query(
        `INSERT INTO audit.access_grants (tenant_id, support_user_id, approved_by_user_id, purpose, expires_at)
         VALUES ($1, $2, $3, 'Investigar fallo de sincronización', now() + interval '20 minutes')`,
        [t.tenantId, supportId, t.ownerUserId],
      );
      const started = await startImpersonationSession(
        pool,
        support(),
        { ...input, durationMinutes: 60 },
        meta(),
      );
      // Never outlives the grant even if 60 minutes were requested
      expect(new Date(started.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(
        20 * 60_000 + 5_000,
      );

      await expect(startImpersonationSession(pool, support(), input, meta())).rejects.toMatchObject(
        {
          code: 'CONFLICT',
        },
      );

      const audit = await pool.query<{ action: string }>(
        `SELECT action FROM audit.events WHERE tenant_id = $1 AND action LIKE 'iam.impersonation.%'`,
        [t.tenantId],
      );
      expect(audit.rows.map((r) => r.action)).toEqual(['iam.impersonation.started']);

      const ended = await endImpersonationSession(pool, support(), started.id, meta());
      expect(ended.endedAt).not.toBeNull();
      await expect(
        endImpersonationSession(pool, support(), started.id, meta()),
      ).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    });
  },
);
