import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as reviewPost } from '@/app/api/v1/barbers/[profileId]/reviews/route';
import { GET as profilesGet, POST as profilesPost } from '@/app/api/v1/barbers/profiles/route';
import { GET as rankingGet } from '@/app/api/v1/barbers/ranking/route';
import {
  GET as depositPolicyGet,
  PUT as depositPolicyPut,
} from '@/app/api/v1/bookings/deposit-policy/route';
import { POST as depositCalcPost } from '@/app/api/v1/bookings/deposits/calculate/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { markSessionMfaVerified } from './support/staff-credential';

const DATABASE_URL = process.env.DATABASE_URL;
const RUN_DB_TESTS = Boolean(DATABASE_URL);

describe.skipIf(!RUN_DB_TESTS)(
  'v1.4 Barber Profiles, Portfolio, Live Reviews Ranking & Deposit Policies (T-DB & T-RLS)',
  () => {
    let pool: Pool;
    let tenantA = '';
    let tokenA = '';
    let branchA = '';
    let tenantB = '';
    let tokenB = '';

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);

      const resA = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería v14 A',
            slug: `v14-a-${randomUUID().slice(0, 8)}`,
            ownerName: 'Dueño A',
            branchName: 'Sucursal A',
            branchCode: 'suc-a',
            firstServiceName: 'Corte Clásico',
          }),
        }),
      );
      expect(resA.status).toBe(201);
      const bodyA = (await resA.json()) as {
        data: { tenantId: string; branchId: string; sessionToken: string };
      };
      tenantA = bodyA.data.tenantId;
      branchA = bodyA.data.branchId;
      tokenA = bodyA.data.sessionToken;
      await markSessionMfaVerified(pool, tokenA);

      const resB = await onboardingPost(
        new Request('http://localhost/api/v1/onboarding', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            businessName: 'Barbería v14 B',
            slug: `v14-b-${randomUUID().slice(0, 8)}`,
            ownerName: 'Dueño B',
            branchName: 'Sucursal B',
            branchCode: 'suc-b',
            firstServiceName: 'Barba',
          }),
        }),
      );
      expect(resB.status).toBe(201);
      const bodyB = (await resB.json()) as {
        data: { tenantId: string; sessionToken: string };
      };
      tenantB = bodyB.data.tenantId;
      tokenB = bodyB.data.sessionToken;
      await markSessionMfaVerified(pool, tokenB);
    });

    afterAll(async () => {
      await closeAppPostgresPool();
      if (pool) await pool.end();
    });

    it('persists barber profiles with portfolio & reviews, computes live ranking, and enforces T-RLS across tenants', async () => {
      const headersA = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
        'x-tenant-id': tenantA,
      };

      const createMateo = await profilesPost(
        new Request('http://localhost/api/v1/barbers/profiles', {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({
            branchId: branchA,
            displayName: 'Mateo R.',
            chairLabel: 'Silla 1',
            photoUrl: 'https://cdn.example.com/mateo.jpg',
            specialization: 'Fade clásico & navaja',
            experienceYears: 8,
            characteristics: ['Navaja tradicional', 'Puntual'],
            portfolioPhotos: [{ id: 'pf-1', title: 'Mid Fade', styleTag: 'Fade' }],
          }),
        }),
      );
      expect(createMateo.status).toBe(201);
      const mateoData = (await createMateo.json()) as { data: { id: string } };

      const createCarlos = await profilesPost(
        new Request('http://localhost/api/v1/barbers/profiles', {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({
            branchId: branchA,
            displayName: 'Carlos V.',
            chairLabel: 'Silla 2',
            specialization: 'Barba & toalla caliente',
            experienceYears: 5,
            characteristics: ['Especialista en barba'],
          }),
        }),
      );
      expect(createCarlos.status).toBe(201);
      const carlosData = (await createCarlos.json()) as { data: { id: string } };

      // Post 5-star review for Carlos and 4-star review for Mateo -> Carlos becomes #1
      const revCarlos = await reviewPost(
        new Request(`http://localhost/api/v1/barbers/${carlosData.data.id}/reviews`, {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({
            authorName: 'Alejandro Silva',
            rating: 5,
            comment: 'Excelente barba y toalla caliente.',
          }),
        }),
        { params: Promise.resolve({ profileId: carlosData.data.id }) },
      );
      expect(revCarlos.status).toBe(201);

      const revMateo = await reviewPost(
        new Request(`http://localhost/api/v1/barbers/${mateoData.data.id}/reviews`, {
          method: 'POST',
          headers: headersA,
          body: JSON.stringify({
            authorName: 'Diego Morales',
            rating: 4,
            comment: 'Muy buen corte.',
          }),
        }),
        { params: Promise.resolve({ profileId: mateoData.data.id }) },
      );
      expect(revMateo.status).toBe(201);

      const rankRes = await rankingGet(
        new Request('http://localhost/api/v1/barbers/ranking', {
          headers: headersA,
        }),
      );
      expect(rankRes.status).toBe(200);
      const rankBody = (await rankRes.json()) as {
        data: { ranking: { rank: number; displayName: string; averageRating: number }[] };
      };
      expect(rankBody.data.ranking[0]?.displayName).toBe('Carlos V.');
      expect(rankBody.data.ranking[0]?.rank).toBe(1);
      expect(rankBody.data.ranking[1]?.displayName).toBe('Mateo R.');

      // T-RLS: Tenant B MUST see 0 profiles from Tenant A
      const tenantBProfiles = await profilesGet(
        new Request('http://localhost/api/v1/barbers/profiles', {
          headers: {
            Authorization: `Bearer ${tokenB}`,
            'x-tenant-id': tenantB,
          },
        }),
      );
      expect(tenantBProfiles.status).toBe(200);
      const bBody = (await tenantBProfiles.json()) as { data: { profiles: unknown[] } };
      expect(bBody.data.profiles).toHaveLength(0);
    });

    it('persists branch deposit policy and calculates exact minor-unit deposit quote', async () => {
      const headersA = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${tokenA}`,
        'x-tenant-id': tenantA,
      };

      const putRes = await depositPolicyPut(
        new Request('http://localhost/api/v1/bookings/deposit-policy', {
          method: 'PUT',
          headers: headersA,
          body: JSON.stringify({
            branchId: branchA,
            enabled: true,
            mode: 'percent',
            percentBps: 2_500,
            fixedAmountMinor: 0,
            currency: 'MXN',
            freeCancelHours: 4,
            noShowForfeit: true,
          }),
        }),
      );
      expect(putRes.status).toBe(200);

      const getRes = await depositPolicyGet(
        new Request(`http://localhost/api/v1/bookings/deposit-policy?branchId=${branchA}`, {
          headers: headersA,
        }),
      );
      expect(getRes.status).toBe(200);
      const policyBody = (await getRes.json()) as { data: { percentBps: number } };
      expect(policyBody.data.percentBps).toBe(2_500);

      const calcRes = await depositCalcPost(
        new Request('http://localhost/api/v1/bookings/deposits/calculate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            serviceTotalMinor: 35_000,
            policy: policyBody.data,
          }),
        }),
      );
      expect(calcRes.status).toBe(200);
      const quoteBody = (await calcRes.json()) as {
        data: { depositMinor: number; balanceAtShopMinor: number };
      };
      expect(quoteBody.data.depositMinor).toBe(8_750);
      expect(quoteBody.data.balanceAtShopMinor).toBe(26_250);
    });
  },
);
