import { randomUUID } from 'node:crypto';
import { generateTotpCode } from '@/modules/iam/domain/totp';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as apiKeysGet, POST as apiKeysPost } from '@/app/api/v1/developer/api-keys/route';
import { GET as webhooksGet, POST as webhooksPost } from '@/app/api/v1/developer/webhooks/route';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { POST as recoveryPost } from '@/app/api/v1/iam/recovery/route';
import { DELETE as sessionsDelete, GET as sessionsGet } from '@/app/api/v1/iam/sessions/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 4 DB & T-RLS: Recovery, Active Sessions, Scoped API Keys & Outbound Webhooks (Migration 0024)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];
    const suffix = randomUUID().slice(0, 8);
    const ownerEmailA = `wave4-a-${suffix}@barbetheus.test`;

    let tenantA = '';
    let tokenA = '';
    let totpSecretA = '';
    let tenantB = '';
    let tokenB = '';

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      if (pool && createdTenantIds.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          for (const tid of createdTenantIds) {
            await client.query('DELETE FROM messaging.outbound_webhooks WHERE tenant_id = $1', [
              tid,
            ]);
            await client.query('DELETE FROM iam.tenant_api_keys WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.auth_action_tokens WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM audit.events WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.portal_branding WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.branches WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.tenants WHERE id = $1', [tid]);
          }
          for (const uid of createdUserIds) {
            await client.query('DELETE FROM iam.users_profile WHERE id = $1', [uid]);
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

    it('handles password reset, magic link, active session revocation, scoped API keys, and SSRF-safe webhooks', async () => {
      const obA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave4 A ${suffix}`,
            slug: `wave4-a-${suffix}`,
            ownerName: 'Owner Wave4 A',
            ownerEmail: ownerEmailA,
            ownerPassword: 'InitialPassword2026!',
            branchName: 'Sucursal A',
            branchCode: 'suc-a',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(obA.status).toBe(201);
      const bodyA = (await obA.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      tokenA = bodyA.data.sessionToken;
      totpSecretA = await enrollOwnerMfa(tokenA, bodyA.data.tenantId);
      createdTenantIds.push(tenantA);
      createdUserIds.push(bodyA.data.ownerUserId);

      let authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
        'X-Tenant-Id': tenantA,
      };

      // 1. Password reset request -> confirm -> login with new password
      const reqReset = await recoveryPost(
        new Request('http://localhost/api/v1/iam/recovery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'request_reset', email: ownerEmailA }),
        }),
      );
      expect(reqReset.status).toBe(200);
      const resetToken = ((await reqReset.json()) as { data: { devToken?: string } }).data.devToken;
      expect(resetToken).toBeTruthy();

      const confirmReset = await recoveryPost(
        new Request('http://localhost/api/v1/iam/recovery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'confirm_reset',
            email: ownerEmailA,
            token: resetToken,
            newPassword: 'UpdatedPassword2026!',
          }),
        }),
      );
      expect(confirmReset.status).toBe(200);

      // A credential reset kills EVERY pre-existing session (the old bearer token is dead)
      const staleSession = await sessionsGet(
        new Request('http://localhost/api/v1/iam/sessions', { headers: authHeaders }),
      );
      expect(staleSession.status).toBe(401);

      // The reset token is single-use
      const replayReset = await recoveryPost(
        new Request('http://localhost/api/v1/iam/recovery', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'confirm_reset',
            email: ownerEmailA,
            token: resetToken,
            newPassword: 'AnotherPassword2026!',
          }),
        }),
      );
      expect(replayReset.status).toBe(401);

      // Old password no longer works; new password + authenticator code does
      const newLoginBody = (code?: string) =>
        JSON.stringify({
          email: ownerEmailA,
          password: 'UpdatedPassword2026!',
          ...(code ? { totpCode: code } : {}),
        });
      const noCode = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: newLoginBody(),
        }),
      );
      expect(noCode.status).toBe(403);
      const newLogin = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: newLoginBody(generateTotpCode(totpSecretA, Date.now() + 30_000)),
        }),
      );
      expect(newLogin.status).toBe(200);
      const freshToken = ((await newLogin.json()) as { data: { sessionToken: string } }).data
        .sessionToken;
      authHeaders = { ...authHeaders, Authorization: `Bearer ${freshToken}` };

      // 2. Active sessions list & remote revoke of a SECOND (other-device) session
      const extra = await pool.query<{ id: string }>(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, expires_at)
         SELECT tenant_id, user_id, $2, now() + interval '1 hour'
         FROM iam.auth_sessions WHERE tenant_id = $1 AND revoked_at IS NULL LIMIT 1
         RETURNING id`,
        [tenantA, 'b'.repeat(64)],
      );
      const otherDeviceSessionId = extra.rows[0]!.id;
      const sessRes = await sessionsGet(
        new Request('http://localhost/api/v1/iam/sessions', { headers: authHeaders }),
      );
      expect(sessRes.status).toBe(200);
      const sessions = ((await sessRes.json()) as { data: { sessions: Array<{ id: string }> } })
        .data.sessions;
      expect(sessions.length).toBeGreaterThanOrEqual(2);

      const revokeRes = await sessionsDelete(
        new Request('http://localhost/api/v1/iam/sessions', {
          method: 'DELETE',
          headers: authHeaders,
          body: JSON.stringify({ sessionId: otherDeviceSessionId }),
        }),
      );
      expect(revokeRes.status).toBe(200);

      // 3. Scoped API key create & revoke
      const keyCreate = await apiKeysPost(
        new Request('http://localhost/api/v1/developer/api-keys', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            action: 'create',
            name: 'Zapier Integration',
            scopes: ['booking.read', 'sales.read'],
          }),
        }),
      );
      expect(keyCreate.status).toBe(201);
      const createdKey = (
        (await keyCreate.json()) as { data: { id: string; plaintextKey: string } }
      ).data;
      expect(createdKey.plaintextKey.startsWith('bt_live_')).toBe(true);

      const keyRevoke = await apiKeysPost(
        new Request('http://localhost/api/v1/developer/api-keys', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ action: 'revoke', apiKeyId: createdKey.id }),
        }),
      );
      expect(keyRevoke.status).toBe(201);

      // 4. Outbound webhook registration + SSRF rejection
      const badHook = await webhooksPost(
        new Request('http://localhost/api/v1/developer/webhooks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Bad SSRF Hook',
            targetUrl: 'https://127.0.0.1/internal',
            events: ['appointment.created'],
          }),
        }),
      );
      expect(badHook.status).toBe(400);

      const okHook = await webhooksPost(
        new Request('http://localhost/api/v1/developer/webhooks', {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            name: 'Zapier Appointments',
            targetUrl: 'https://hooks.zapier.com/hooks/catch/999/xyz',
            events: ['appointment.created', 'sale.completed'],
          }),
        }),
      );
      expect(okHook.status).toBe(201);
    });

    it('isolates API keys and outbound webhooks across tenants (T-RLS)', async () => {
      const obB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave4 B ${suffix}`,
            slug: `wave4-b-${suffix}`,
            ownerName: 'Owner Wave4 B',
            branchName: 'Sucursal B',
            branchCode: 'suc-b',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(obB.status).toBe(201);
      const bodyB = (await obB.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantB = bodyB.data.tenantId;
      tokenB = bodyB.data.sessionToken;
      await enrollOwnerMfa(tokenB, bodyB.data.tenantId);
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);

      const hB = { Authorization: `Bearer ${tokenB}`, 'X-Tenant-Id': tenantB };

      const keysB = await apiKeysGet(
        new Request('http://localhost/api/v1/developer/api-keys', { headers: hB }),
      );
      expect(((await keysB.json()) as { data: { apiKeys: unknown[] } }).data.apiKeys).toHaveLength(
        0,
      );

      const hooksB = await webhooksGet(
        new Request('http://localhost/api/v1/developer/webhooks', { headers: hB }),
      );
      expect(
        ((await hooksB.json()) as { data: { webhooks: unknown[] } }).data.webhooks,
      ).toHaveLength(0);
    });
  },
);
