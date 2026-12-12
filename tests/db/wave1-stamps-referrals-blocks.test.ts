import { randomUUID } from 'node:crypto';
import { enrollOwnerMfa } from './helpers/mfa';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { GET as blocksGet, POST as blocksPost } from '@/app/api/v1/appointments/blocks/route';
import { POST as customersPost } from '@/app/api/v1/customers/route';
import { GET as stampsGet, POST as stampsPost } from '@/app/api/v1/loyalty/stamps/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { GET as referralsGet, POST as referralsPost } from '@/app/api/v1/referrals/route';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'Wave 1 DB & T-RLS: Digital Stamp Cards, Referral Program & Barber Time Blocks (Migration 0022)',
  () => {
    let pool: Pool;
    const createdTenantIds: string[] = [];
    const createdUserIds: string[] = [];
    const suffix = randomUUID().slice(0, 8);

    let tenantA = '';
    let branchA = '';
    let tokenA = '';
    let customerA1 = '';
    let customerA2 = '';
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
            await client.query('DELETE FROM booking.staff_time_blocks WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.referral_redemptions WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.referral_codes WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.stamp_cards WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.consents WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.loyalty_accounts WHERE tenant_id = $1', [tid]);
            await client.query('DELETE FROM crm.customers WHERE tenant_id = $1', [tid]);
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

    it('provisions tenant A and customers, earns/redeems digital stamps, referrals, and barber time blocks', async () => {
      const obA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave1 A ${suffix}`,
            slug: `wave1-a-${suffix}`,
            ownerName: 'Owner Wave1 A',
            branchName: 'Sucursal A',
            branchCode: 'suc-a',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 30_000,
          }),
        }),
      );
      expect(obA.status).toBe(201);
      const bodyA = (await obA.json()) as {
        data: { tenantId: string; branchId: string; ownerUserId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      branchA = bodyA.data.branchId;
      tokenA = bodyA.data.sessionToken;
      await enrollOwnerMfa(tokenA, bodyA.data.tenantId);
      createdTenantIds.push(tenantA);
      createdUserIds.push(bodyA.data.ownerUserId);

      // Create 2 customers in tenant A
      const c1 = await customersPost(
        new Request('http://localhost/api/v1/customers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            fullName: 'Diego Morales',
            email: `diego-${suffix}@barbetheus.test`,
            phone: '+525511112222',
          }),
        }),
      );
      expect(c1.status).toBe(201);
      customerA1 = ((await c1.json()) as { data: { id: string } }).data.id;

      const c2 = await customersPost(
        new Request('http://localhost/api/v1/customers', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            fullName: 'Carlos Méndez',
            email: `carlos-${suffix}@barbetheus.test`,
            phone: '+525533334444',
          }),
        }),
      );
      expect(c2.status).toBe(201);
      customerA2 = ((await c2.json()) as { data: { id: string } }).data.id;

      // Earn 10 stamps -> unlocks 1 free cut, then redeem
      const earnRes = await stampsPost(
        new Request('http://localhost/api/v1/loyalty/stamps', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            customerId: customerA1,
            action: 'earn',
            stampsToAdd: 10,
            stampsRequired: 10,
          }),
        }),
      );
      expect(earnRes.status).toBe(201);
      const earned = (await earnRes.json()) as {
        data: { stampsCollected: number; freeCutsAvailable: number };
      };
      expect(earned.data.stampsCollected).toBe(0);
      expect(earned.data.freeCutsAvailable).toBe(1);

      const redeemCutRes = await stampsPost(
        new Request('http://localhost/api/v1/loyalty/stamps', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({ customerId: customerA1, action: 'redeem' }),
        }),
      );
      expect(redeemCutRes.status).toBe(201);
      const afterRedeem = (await redeemCutRes.json()) as {
        data: { freeCutsAvailable: number; totalRedeemed: number };
      };
      expect(afterRedeem.data.freeCutsAvailable).toBe(0);
      expect(afterRedeem.data.totalRedeemed).toBe(1);

      // Issue referral code for customerA1 and redeem for customerA2
      const issueRef = await referralsPost(
        new Request('http://localhost/api/v1/referrals', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            action: 'issue',
            customerId: customerA1,
            customerName: 'Diego Morales',
            rewardPoints: 150,
          }),
        }),
      );
      expect(issueRef.status).toBe(201);
      const refCode = ((await issueRef.json()) as { data: { code: string } }).data.code;
      expect(refCode).toContain('DIEGOM-');

      const redeemRef = await referralsPost(
        new Request('http://localhost/api/v1/referrals', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            action: 'redeem',
            code: refCode,
            referredCustomerId: customerA2,
          }),
        }),
      );
      expect(redeemRef.status).toBe(201);

      // Self-referral rejected with 409
      const selfRef = await referralsPost(
        new Request('http://localhost/api/v1/referrals', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            action: 'redeem',
            code: refCode,
            referredCustomerId: customerA1,
          }),
        }),
      );
      expect(selfRef.status).toBe(409);

      // Create barber lunch block
      const blkRes = await blocksPost(
        new Request('http://localhost/api/v1/appointments/blocks', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${tokenA}`,
            'X-Tenant-Id': tenantA,
          },
          body: JSON.stringify({
            branchId: branchA,
            barberName: 'Mateo R.',
            blockType: 'lunch',
            reason: 'Comida',
            startsAt: '2026-12-14T20:00:00.000Z',
            endsAt: '2026-12-14T21:00:00.000Z',
          }),
        }),
      );
      expect(blkRes.status).toBe(201);
    });

    it('isolates stamp cards, referral codes, and time blocks across tenants (T-RLS)', async () => {
      const obB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: `Wave1 B ${suffix}`,
            slug: `wave1-b-${suffix}`,
            ownerName: 'Owner Wave1 B',
            branchName: 'Sucursal B',
            branchCode: 'suc-b',
            currency: 'MXN',
            timeZone: 'America/Mexico_City',
            firstServiceName: 'Corte',
            firstServiceDurationMinutes: 30,
            firstServicePriceMinor: 30_000,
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

      const stampsB = await stampsGet(
        new Request('http://localhost/api/v1/loyalty/stamps', {
          headers: { Authorization: `Bearer ${tokenB}`, 'X-Tenant-Id': tenantB },
        }),
      );
      expect(
        ((await stampsB.json()) as { data: { stampCards: unknown[] } }).data.stampCards,
      ).toHaveLength(0);

      const refsB = await referralsGet(
        new Request('http://localhost/api/v1/referrals', {
          headers: { Authorization: `Bearer ${tokenB}`, 'X-Tenant-Id': tenantB },
        }),
      );
      expect(
        ((await refsB.json()) as { data: { referrals: unknown[] } }).data.referrals,
      ).toHaveLength(0);

      const blocksB = await blocksGet(
        new Request('http://localhost/api/v1/appointments/blocks', {
          headers: { Authorization: `Bearer ${tokenB}`, 'X-Tenant-Id': tenantB },
        }),
      );
      expect(((await blocksB.json()) as { data: { blocks: unknown[] } }).data.blocks).toHaveLength(
        0,
      );
    });
  },
);
