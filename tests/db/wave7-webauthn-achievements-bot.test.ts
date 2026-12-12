import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import {
  DELETE as webauthnDelete,
  GET as webauthnGet,
  POST as webauthnPost,
} from '@/app/api/v1/iam/webauthn/route';
import {
  GET as achievementsGet,
  POST as achievementsPost,
} from '@/app/api/v1/loyalty/achievements/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { enrollOwnerMfa } from './helpers/mfa';
import { POST as botPost } from '@/app/api/v1/public/whatsapp-bot/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 7 DB & T-RLS: WebAuthn Passkeys, Loyalty Achievements & WhatsApp Bot (Migration 0027)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];
    const suffix = randomUUID().slice(0, 8);

    let tenantA = '';
    let tokenA = '';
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
            await client.query('DELETE FROM crm.loyalty_achievements WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.webauthn_credentials WHERE tenant_id = $1', [tid]);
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
      await closeAppPostgresPool();
      if (pool) await pool.end();
    });

    async function onboard(label: string) {
      const res = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            businessName: `Barbería Wave7 ${label} ${suffix}`,
            slug: `wave7-${label.toLowerCase()}-${suffix}`,
            ownerName: `Dueño Wave7 ${label}`,
            branchName: 'Sucursal Centro',
            branchCode: 'suc-centro',
            firstServiceName: 'Corte Clásico',
            firstServicePriceMinor: 35000,
            firstServiceDurationMinutes: 35,
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      createdTenantIds.push(body.data.tenantId);
      createdUserIds.push(body.data.ownerUserId);
      // Owners must hold a real TOTP-verified session for MFA-gated actions (SEC-005)
      await enrollOwnerMfa(body.data.sessionToken, body.data.tenantId);
      return body.data;
    }

    it('provisions Tenant A & Tenant B via onboarding', async () => {
      const a = await onboard('A');
      tenantA = a.tenantId;
      tokenA = a.sessionToken;
      const b = await onboard('B');
      tenantB = b.tenantId;
      tokenB = b.sessionToken;
    });

    it('registers, isolates (T-RLS), and deletes WebAuthn passkeys', async () => {
      const authA = {
        'content-type': 'application/json',
        authorization: `Bearer ${tokenA}`,
        'x-tenant-id': tenantA,
      };
      const createRes = await webauthnPost(
        new Request('http://localhost/api/v1/iam/webauthn', {
          method: 'POST',
          headers: authA,
          body: JSON.stringify({
            credentialId: `cred-${suffix}-abcdefghijkl`,
            publicKeyB64: 'pQECAyYgASFYIPublicKeySyntheticFixtureValue0123456789',
            deviceName: 'iPhone Face ID',
          }),
        }),
      );
      expect(createRes.status).toBe(201);
      const created = await createRes.json();

      const listA = await webauthnGet(
        new Request('http://localhost/api/v1/iam/webauthn', { headers: authA }),
      );
      const listABody = await listA.json();
      expect(listABody.data.items).toHaveLength(1);
      expect(listABody.data.challenge.challenge.length).toBeGreaterThanOrEqual(40);

      const listB = await webauthnGet(
        new Request('http://localhost/api/v1/iam/webauthn', {
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantB },
        }),
      );
      expect((await listB.json()).data.items).toHaveLength(0);

      const delRes = await webauthnDelete(
        new Request('http://localhost/api/v1/iam/webauthn', {
          method: 'DELETE',
          headers: authA,
          body: JSON.stringify({ id: created.data.item.id }),
        }),
      );
      expect((await delRes.json()).data.deleted).toBe(true);
    });

    it('unlocks gamified loyalty achievements with strict T-RLS isolation', async () => {
      const createRes = await achievementsPost(
        new Request('http://localhost/api/v1/loyalty/achievements', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${tokenA}`,
            'x-tenant-id': tenantA,
          },
          body: JSON.stringify({
            customerName: 'Cliente Sintético',
            badgeCode: 'fiel_10_cortes',
            title: 'Cliente Fiel: 10 cortes',
            pointsBonus: 100,
          }),
        }),
      );
      expect(createRes.status).toBe(201);

      const listB = await achievementsGet(
        new Request('http://localhost/api/v1/loyalty/achievements', {
          headers: { authorization: `Bearer ${tokenB}`, 'x-tenant-id': tenantB },
        }),
      );
      expect((await listB.json()).data.items).toHaveLength(0);
    });

    it('answers WhatsApp bot booking intents and rejects non-https URLs', async () => {
      const ok = await botPost(
        new Request('http://localhost/api/v1/public/whatsapp-bot', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            shopName: 'Barbería Wave7',
            bookingUrl: 'https://barbetheus.app/book/wave7',
            messageText: 'Quiero agendar un corte',
          }),
        }),
      );
      expect(ok.status).toBe(200);
      expect((await ok.json()).data.reply.intent).toBe('book');

      const bad = await botPost(
        new Request('http://localhost/api/v1/public/whatsapp-bot', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            shopName: 'Barbería Wave7',
            bookingUrl: 'javascript:alert(1)',
            messageText: 'hola',
          }),
        }),
      );
      expect(bad.status).toBe(400);
    });
  },
);
