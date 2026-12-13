import { randomUUID } from 'node:crypto';
import { generateTotpCode } from '@/modules/iam/domain/totp';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as staffGet, POST as staffPost } from '@/app/api/v1/staff/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Staff Role Accounts & Per-Role Login (Migration 0021, FR-001, SEC-001, T-RLS)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];

    const suffix = randomUUID().slice(0, 8);
    const testPassword1 = `Test-${randomUUID()}-Aa!`;
    const testPassword2 = `Test-${randomUUID()}-Aa!`;
    const testPassword3 = `Test-${randomUUID()}-Aa!`;
    const testPassword4 = `Test-${randomUUID()}-Aa!`;
    const testPassword5 = `Test-${randomUUID()}-Aa!`;
    const ownerEmailA = `owner-a-${suffix}@barbetheus.test`;
    const barberEmailA = `barber-a-${suffix}@barbetheus.test`;
    const receptionEmailA = `reception-a-${suffix}@barbetheus.test`;
    const ownerEmailB = `owner-b-${suffix}@barbetheus.test`;

    let tenantA = '';
    let branchA = '';
    let ownerTokenA = '';
    let ownerTotpSecretA = '';
    let tenantB = '';
    let ownerTokenB = '';

    beforeAll(async () => {
      const connection = new URL(DATABASE_URL!);
      if (
        !['127.0.0.1', 'localhost', '[::1]'].includes(connection.hostname) ||
        !/_(ci|test|local)$/.test(connection.pathname)
      ) {
        throw new Error('Staff cleanup tests require an isolated local test database.');
      }
      pool = createPostgresPool(DATABASE_URL!);
    });

    afterAll(async () => {
      if (pool && createdTenantIds.length > 0) {
        const client = await pool.connect();
        try {
          await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
          await client.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
          for (const tid of createdTenantIds) {
            await client.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.barber_profiles WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.memberships WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM iam.roles WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM audit.events WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_branches WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.service_versions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM catalog.services WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.portal_branding WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM core.resources WHERE tenant_id = $1', [tid]);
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

    it('onboards a barbershop with owner email+password and logs owner into /admin', async () => {
      const res = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Barbería Staff A ${suffix}`,
            slug: `staff-a-${suffix}`,
            ownerName: 'Owner test A',
            ownerEmail: ownerEmailA,
            ownerPassword: testPassword1,
            branchName: 'Sucursal Centro',
            branchCode: 'centro',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte Clásico',
            firstServiceDurationMinutes: 35,
            firstServicePriceMinor: 35_000,
          }),
        }),
      );
      expect(res.status).toBe(201);
      const body = (await res.json()) as {
        data: { tenantId: string; branchId: string; ownerUserId: string; sessionToken: string };
      };
      tenantA = body.data.tenantId;
      branchA = body.data.branchId;
      ownerTokenA = body.data.sessionToken;
      ownerTotpSecretA = await enrollOwnerMfa(ownerTokenA, body.data.tenantId);
      createdTenantIds.push(tenantA);
      createdUserIds.push(body.data.ownerUserId);

      // Owner has an authenticator now: password alone must NOT yield a session (SEC-005)
      const noTotpLogin = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: ownerEmailA, password: testPassword1 }),
        }),
      );
      expect(noTotpLogin.status).toBe(403);
      expect(((await noTotpLogin.json()) as { error: { code: string } }).error.code).toBe(
        'MFA_REQUIRED',
      );

      // Enrollment consumed the current 30s step: the NEXT step's code is valid and not a replay
      const nextStepCode = generateTotpCode(ownerTotpSecretA, Date.now() + 30_000);
      const loginRes = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email: ownerEmailA,
            password: testPassword1,
            totpCode: nextStepCode,
          }),
        }),
      );
      expect(loginRes.status).toBe(200);
      const loginBody = (await loginRes.json()) as {
        data: { roleCode: string; redirectPath: string; tenantId: string; sessionToken: string };
      };
      expect(loginBody.data.roleCode).toBe('owner');
      expect(loginBody.data.redirectPath).toBe('/admin');
      expect(loginBody.data.tenantId).toBe(tenantA);
      expect(loginBody.data.sessionToken.length).toBeGreaterThan(20);
    });

    it('allows branch owner to create Barber and Receptionist accounts and routes each role to its own workspace', async () => {
      const barberCreateRes = await staffPost(
        new Request('http://localhost/api/v1/staff', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerTokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            branchId: branchA,
            displayName: 'Barbero de prueba',
            email: barberEmailA,
            password: testPassword2,
            roleCode: 'barber',
            chairLabel: 'Silla 2',
            specialization: 'Skin Fade',
          }),
        }),
      );
      expect(barberCreateRes.status).toBe(201);
      const barberCreated = (await barberCreateRes.json()) as { data: { userId: string } };
      createdUserIds.push(barberCreated.data.userId);

      const receptionCreateRes = await staffPost(
        new Request('http://localhost/api/v1/staff', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerTokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            branchId: branchA,
            displayName: 'Recepción de prueba',
            email: receptionEmailA,
            password: testPassword3,
            roleCode: 'receptionist',
          }),
        }),
      );
      expect(receptionCreateRes.status).toBe(201);
      const receptionCreated = (await receptionCreateRes.json()) as { data: { userId: string } };
      createdUserIds.push(receptionCreated.data.userId);

      // Barber logs in -> /barber
      const barberLogin = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: barberEmailA, password: testPassword2 }),
        }),
      );
      expect(barberLogin.status).toBe(200);
      const barberLoginJson = (await barberLogin.json()) as {
        data: { roleCode: string; redirectPath: string; displayName: string };
      };
      expect(barberLoginJson.data.roleCode).toBe('barber');
      expect(barberLoginJson.data.redirectPath).toBe('/barber');
      expect(barberLoginJson.data.displayName).toBe('Barbero de prueba');

      // Receptionist logs in -> /reception
      const receptionLogin = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: receptionEmailA, password: testPassword3 }),
        }),
      );
      expect(receptionLogin.status).toBe(200);
      const receptionLoginJson = (await receptionLogin.json()) as {
        data: { roleCode: string; redirectPath: string; displayName: string };
      };
      expect(receptionLoginJson.data.roleCode).toBe('receptionist');
      expect(receptionLoginJson.data.redirectPath).toBe('/reception');

      // Wrong password rejected
      const badLogin = await loginPost(
        new Request('http://localhost/api/v1/iam/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: barberEmailA, password: testPassword4 }),
        }),
      );
      expect(badLogin.status).toBe(401);
    });

    it('isolates staff credentials strictly between tenants (T-RLS)', async () => {
      const resB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Barbería Staff B ${suffix}`,
            slug: `staff-b-${suffix}`,
            ownerName: 'Owner test B',
            ownerEmail: ownerEmailB,
            ownerPassword: testPassword5,
            branchName: 'Sucursal Norte',
            branchCode: 'norte',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 30_000,
          }),
        }),
      );
      expect(resB.status).toBe(201);
      const bodyB = (await resB.json()) as {
        data: { tenantId: string; ownerUserId: string; sessionToken: string };
      };
      tenantB = bodyB.data.tenantId;
      ownerTokenB = bodyB.data.sessionToken;
      await enrollOwnerMfa(ownerTokenB, bodyB.data.tenantId);
      createdTenantIds.push(tenantB);
      createdUserIds.push(bodyB.data.ownerUserId);

      // Tenant A sees its 3 staff accounts (owner + barber + receptionist)
      const listA = await staffGet(
        new Request('http://localhost/api/v1/staff', {
          headers: { Authorization: `Bearer ${ownerTokenA}`, 'X-Tenant-Id': tenantA },
        }),
      );
      expect(listA.status).toBe(200);
      const jsonA = (await listA.json()) as { data: { staff: Array<{ email: string }> } };
      expect(jsonA.data.staff.map((s) => s.email)).toEqual(
        expect.arrayContaining([ownerEmailA, barberEmailA, receptionEmailA]),
      );

      // Tenant B sees ONLY its own owner, never Tenant A's staff
      const listB = await staffGet(
        new Request('http://localhost/api/v1/staff', {
          headers: { Authorization: `Bearer ${ownerTokenB}`, 'X-Tenant-Id': tenantB },
        }),
      );
      expect(listB.status).toBe(200);
      const jsonB = (await listB.json()) as { data: { staff: Array<{ email: string }> } };
      expect(jsonB.data.staff.map((s) => s.email)).toEqual([ownerEmailB]);
    });
  },
);
