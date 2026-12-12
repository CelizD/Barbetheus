import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { GET as mfaStatusGet } from '@/app/api/v1/iam/mfa/route';
import { POST as confirmPost } from '@/app/api/v1/iam/mfa/totp/confirm/route';
import { POST as enrollPost } from '@/app/api/v1/iam/mfa/totp/enroll/route';
import { POST as verifyPost } from '@/app/api/v1/iam/mfa/verify/route';
import { POST as reauthPost } from '@/app/api/v1/iam/reauth/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { POST as staffPost } from '@/app/api/v1/staff/route';
import { computeTotp, currentTotpStep } from '@/modules/iam/domain/totp';

const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'OwnerPassword2026!';

describe.skipIf(!DATABASE_URL)('Real TOTP MFA + reauthentication (SEC-004, SEC-005)', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const email = `mfa-owner-${suffix}@barbetheus.test`;
  let tenantId = '';
  let branchId = '';
  let ownerUserId = '';
  let onboardingToken = '';
  let secret = '';

  const headers = (token: string) => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    'X-Tenant-Id': tenantId,
  });
  const post = (url: string, token: string, body?: unknown) =>
    new Request(`http://localhost/api/v1/${url}`, {
      method: 'POST',
      headers: headers(token),
      body: JSON.stringify(body ?? {}),
    });
  const createStaff = (token: string, mail: string) =>
    staffPost(
      post('staff', token, {
        branchId,
        displayName: 'Luis Barbero',
        email: mail,
        password: 'BarberPassword2026!',
        roleCode: 'barber',
      }),
    );
  const login = async () => {
    const res = await loginPost(
      new Request('http://localhost/api/v1/iam/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: PASSWORD }),
      }),
    );
    expect(res.status).toBe(200);
    return (await res.json()).data as { sessionToken: string; mfaState: string };
  };
  const codeNow = (offset = 0) => computeTotp(secret, currentTotpStep(new Date()) + offset);

  beforeAll(async () => {
    pool = createPostgresPool(DATABASE_URL!);
    const res = await onboardingPost(
      new Request('http://localhost/api/v1/onboarding', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          businessName: `MFA Shop ${suffix}`,
          slug: `mfa-${suffix}`,
          ownerName: 'Owner MFA',
          ownerEmail: email,
          ownerPassword: PASSWORD,
          branchName: 'Centro',
          branchCode: 'centro',
          firstServiceName: 'Corte',
        }),
      }),
    );
    expect(res.status).toBe(201);
    const { data } = await res.json();
    expect(data.mfaState).toBe('enrollment_required');
    tenantId = data.tenantId;
    branchId = data.branchId;
    ownerUserId = data.ownerUserId;
    onboardingToken = data.sessionToken;
  });

  afterAll(async () => {
    const c = await pool.connect();
    try {
      await c.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await c.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
      await c.query(
        'DELETE FROM iam.user_mfa_factors WHERE user_id IN (SELECT user_id FROM iam.memberships WHERE tenant_id = $1)',
        [tenantId],
      );
      for (const t of [
        'iam.staff_credentials',
        'catalog.barber_profiles',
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
        await c.query(`DELETE FROM ${t} WHERE tenant_id = $1`, [tenantId]);
      }
      await c.query('DELETE FROM iam.tenants WHERE id = $1', [tenantId]);
      await c.query(
        'DELETE FROM iam.users_profile WHERE id NOT IN (SELECT user_id FROM iam.memberships) AND display_name IN ($1, $2)',
        ['Owner MFA', 'Luis Barbero'],
      );
      await c.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
      await c.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    } finally {
      c.release();
    }
    await pool.end();
    await closeAppPostgresPool();
  });

  it('does NOT grant MFA at onboarding/login: owner actions are blocked until TOTP is enrolled', async () => {
    const denied = await createStaff(onboardingToken, `x1-${email}`);
    expect(denied.status).toBe(403);
    expect((await denied.json()).error.code).toBe('MFA_REQUIRED');

    const loginData = await login();
    expect(loginData.mfaState).toBe('enrollment_required');
    const viaLogin = await createStaff(loginData.sessionToken, `x2-${email}`);
    expect((await viaLogin.json()).error.code).toBe('MFA_REQUIRED');
  });

  it('enrolls TOTP (secret stored encrypted), rejects a bad code and unlocks owner actions', async () => {
    const enrollRes = await enrollPost(post('iam/mfa/totp/enroll', onboardingToken));
    expect(enrollRes.status).toBe(201);
    const enrolled = (await enrollRes.json()).data as { secret: string; otpauthUri: string };
    secret = enrolled.secret;
    expect(enrolled.otpauthUri).toContain('otpauth://totp/');

    const stored = await pool.query<{ secret_ciphertext: string }>(
      `SELECT secret_ciphertext FROM iam.user_mfa_factors WHERE user_id = $1`,
      [ownerUserId],
    );
    expect(stored.rows[0]?.secret_ciphertext).toBeTruthy();
    expect(stored.rows[0]?.secret_ciphertext).not.toContain(secret);

    const bad = await confirmPost(
      post('iam/mfa/totp/confirm', onboardingToken, { code: '000000' }),
    );
    expect(bad.status).toBe(401);

    const ok = await confirmPost(
      post('iam/mfa/totp/confirm', onboardingToken, { code: codeNow() }),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.state).toBe('verified');

    const allowed = await createStaff(onboardingToken, `ok-${email}`);
    expect(allowed.status).toBe(201);

    const again = await enrollPost(post('iam/mfa/totp/enroll', onboardingToken));
    expect(again.status).toBe(409);
  });

  it('requires a TOTP challenge on the next login and rejects code replay', async () => {
    const next = await login();
    expect(next.mfaState).toBe('challenge');
    const blocked = await createStaff(next.sessionToken, `no-${email}`);
    expect((await blocked.json()).error.code).toBe('MFA_REQUIRED');

    // The step consumed at enrollment can never be reused (anti-replay).
    const replay = await verifyPost(post('iam/mfa/verify', next.sessionToken, { code: codeNow() }));
    expect(replay.status).toBe(401);

    // A fresh step (next window) is accepted.
    const good = await verifyPost(post('iam/mfa/verify', next.sessionToken, { code: codeNow(1) }));
    expect(good.status).toBe(200);
    const status = await mfaStatusGet(
      new Request('http://localhost/api/v1/iam/mfa', { headers: headers(next.sessionToken) }),
    );
    expect((await status.json()).data.state).toBe('verified');
  });

  it('locks the factor after repeated failures (RATE_LIMITED), even for a correct code', async () => {
    const s = await login();
    for (let i = 0; i < 5; i += 1) {
      const r = await verifyPost(post('iam/mfa/verify', s.sessionToken, { code: '111111' }));
      expect([401, 429]).toContain(r.status);
    }
    const locked = await verifyPost(post('iam/mfa/verify', s.sessionToken, { code: codeNow(-1) }));
    expect(locked.status).toBe(429);
  });

  it('enforces recent reauthentication and restores it only with the correct password', async () => {
    // Fresh MFA but stale reauth => REAUTH_REQUIRED (SEC-004). Unlock the factor first.
    await pool.query(`UPDATE iam.user_mfa_factors SET locked_until = NULL, failed_attempts = 0`);
    const s = await login();
    await pool.query(`UPDATE iam.user_mfa_factors SET last_used_step = NULL`);
    const v = await verifyPost(post('iam/mfa/verify', s.sessionToken, { code: codeNow() }));
    expect(v.status).toBe(200);
    await pool.query(
      `UPDATE iam.auth_sessions SET reauthenticated_at = now() - interval '2 hours'
       WHERE tenant_id = $1`,
      [tenantId],
    );

    const stale = await createStaff(s.sessionToken, `re-${email}`);
    expect((await stale.json()).error.code).toBe('REAUTH_REQUIRED');

    const wrong = await reauthPost(post('iam/reauth', s.sessionToken, { password: 'nope-nope' }));
    expect(wrong.status).toBe(401);

    const right = await reauthPost(post('iam/reauth', s.sessionToken, { password: PASSWORD }));
    expect(right.status).toBe(200);

    const fresh = await createStaff(s.sessionToken, `re2-${email}`);
    expect(fresh.status).toBe(201);
  });

  it('keeps MFA state scoped to the verified tenant (cross-tenant token is rejected)', async () => {
    const res = await mfaStatusGet(
      new Request('http://localhost/api/v1/iam/mfa', {
        headers: { ...headers(onboardingToken), 'X-Tenant-Id': randomUUID() },
      }),
    );
    expect(res.status).toBe(401);
  });
});
