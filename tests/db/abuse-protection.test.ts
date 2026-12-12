import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { hashStaffPassword } from '@/modules/iam/domain/password';
import { createStaffAccountSchema } from '@/modules/iam/application/staff-auth-service';
import { insertStaffWithPassword } from './support/abuse-fixture';

const DATABASE_URL = process.env.DATABASE_URL;

const login = (email: string, password: string, ip?: string) =>
  loginPost(
    new Request('http://localhost/api/v1/iam/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
      body: JSON.stringify({ email, password }),
    }),
  );

describe.skipIf(!DATABASE_URL)(
  'Abuse protection: rate limits, lockout, password policy (SEC-004)',
  () => {
    let pool: Pool;
    const tenantId = randomUUID();
    const userId = randomUUID();
    const email = `abuse-${randomUUID().slice(0, 8)}@barbetheus.test`;
    const password = 'CorrectHorse-2026!';
    const uniqueIp = () =>
      `203.0.113.${Math.floor(Math.random() * 250)}-${randomUUID().slice(0, 6)}`;

    beforeAll(async () => {
      pool = createPostgresPool(DATABASE_URL!);
      await insertStaffWithPassword(pool, {
        tenantId,
        userId,
        email,
        passwordHash: hashStaffPassword(password),
      });
    });

    afterAll(async () => {
      await pool
        .query('DELETE FROM audit.events WHERE tenant_id = $1', [tenantId])
        .catch(() => undefined);
      await pool.query('DELETE FROM iam.auth_sessions WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.staff_credentials WHERE tenant_id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
      await pool.query('DELETE FROM iam.users_profile WHERE id = $1', [userId]);
      await pool.end();
      await closeAppPostgresPool();
    });

    it('answers unknown emails and wrong passwords identically', async () => {
      const unknown = await login(
        `nobody-${randomUUID()}@barbetheus.test`,
        'whatever-1',
        uniqueIp(),
      );
      const wrong = await login(email, 'wrong-password-1', uniqueIp());
      expect(unknown.status).toBe(401);
      expect(wrong.status).toBe(401);
      const [a, b] = await Promise.all([unknown.json(), wrong.json()]);
      expect(a.error.code).toBe(b.error.code);
      await pool.query(`SELECT iam.staff_login_register_success($1, $2)`, [tenantId, userId]);
    });

    it('locks the account after 5 failures, even for the right password, then recovers', async () => {
      for (let i = 0; i < 5; i += 1) {
        expect((await login(email, `bad-password-${i}`, uniqueIp())).status).toBe(401);
      }
      const locked = await login(email, password, uniqueIp());
      expect(locked.status).toBe(429);
      expect(Number(locked.headers.get('Retry-After'))).toBeGreaterThan(0);

      await pool.query(
        `UPDATE iam.staff_credentials SET locked_until = now() - interval '1 second' WHERE user_id = $1`,
        [userId],
      );
      const ok = await login(email, password, uniqueIp());
      expect(ok.status).toBe(200);
      const row = await pool.query<{ failed_attempts: number; locked_until: Date | null }>(
        `SELECT failed_attempts, locked_until FROM iam.staff_credentials WHERE user_id = $1`,
        [userId],
      );
      expect(row.rows[0]).toMatchObject({ failed_attempts: 0, locked_until: null });
    });

    it('throttles a single email to 10 attempts per window regardless of IP', async () => {
      const target = `spray-${randomUUID()}@barbetheus.test`;
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) statuses.push((await login(target, 'x', uniqueIp())).status);
      expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
      expect(statuses[10]).toBe(429);
    });

    it('throttles a single IP to 30 attempts per window across emails', async () => {
      const ip = uniqueIp();
      let last = 0;
      for (let i = 0; i < 31; i += 1)
        last = (await login(`ip-${randomUUID()}@barbetheus.test`, 'x', ip)).status;
      expect(last).toBe(429);
    });

    it('throttles public onboarding per IP before parsing the body', async () => {
      const ip = uniqueIp();
      const post = () =>
        onboardingPost(
          new Request('http://localhost/api/v1/onboarding', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
            body: '{not json',
          }),
        );
      for (let i = 0; i < 5; i += 1) expect((await post()).status).toBe(400);
      const blocked = await post();
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('Retry-After')).not.toBeNull();
    });

    it('requires at least 10 characters for new staff passwords', () => {
      const base = {
        branchId: randomUUID(),
        displayName: 'Barbero Uno',
        email: 'b1@barbetheus.test',
        roleCode: 'barber' as const,
      };
      expect(createStaffAccountSchema.safeParse({ ...base, password: '123456789' }).success).toBe(
        false,
      );
      expect(createStaffAccountSchema.safeParse({ ...base, password: '1234567890' }).success).toBe(
        true,
      );
    });
  },
);
