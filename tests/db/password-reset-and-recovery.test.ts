import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { closeAppPostgresPool, createPostgresPool } from '@/adapters/postgres/client';
import { POST as loginPost } from '@/app/api/v1/iam/login/route';
import { GET as mfaStatusGet } from '@/app/api/v1/iam/mfa/route';
import { POST as recoveryRegenPost } from '@/app/api/v1/iam/mfa/recovery-codes/route';
import { POST as confirmPost } from '@/app/api/v1/iam/mfa/totp/confirm/route';
import { POST as enrollPost } from '@/app/api/v1/iam/mfa/totp/enroll/route';
import { POST as verifyPost } from '@/app/api/v1/iam/mfa/verify/route';
import { POST as resetConfirmPost } from '@/app/api/v1/iam/password-reset/confirm/route';
import { POST as resetRequestPost } from '@/app/api/v1/iam/password-reset/request/route';
import { POST as reauthPost } from '@/app/api/v1/iam/reauth/route';
import { POST as onboardingPost } from '@/app/api/v1/onboarding/route';
import { requestPasswordReset, type PasswordResetMailer } from '@/modules/iam';
import { computeTotp, currentTotpStep } from '@/modules/iam/domain/totp';
import { createRequestId } from '@/shared/kernel/ids';

const DATABASE_URL = process.env.DATABASE_URL;
const PASSWORD = 'OwnerPassword2026!';
const NEW_PASSWORD = 'BrandNewPassword2027!';
const APP_URL = 'http://localhost:3000';

describe.skipIf(!DATABASE_URL)('Password reset & MFA recovery codes (SEC-004, SEC-005)', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const email = `reset-${suffix}@barbetheus.test`;
  let tenantId = '';
  let ownerUserId = '';
  let secret = '';

  const sent: Array<{ to: string; textBody: string }> = [];
  const mailer: PasswordResetMailer = {
    configured: true,
    send: async (input) => {
      sent.push({ to: input.to, textBody: input.textBody });
      return { outcome: 'sent' };
    },
  };
  const meta = () => ({ requestId: createRequestId(null), clientIp: null });
  const issue = async (address: string, keepLimits = false) => {
    // Buckets are hashed, so reset them wholesale between calls unless the limit itself is under test.
    if (!keepLimits) await pool.query('DELETE FROM iam.rate_limit_buckets');
    sent.length = 0;
    await requestPasswordReset(
      pool,
      { email: address },
      { mailer, appUrl: APP_URL, locale: 'es' },
      meta(),
    );
    const link = sent[0]?.textBody.match(/#token=([A-Za-z0-9_-]+)/);
    return link?.[1] ?? null;
  };
  const json = (url: string, init: { token?: string; body?: unknown; origin?: boolean } = {}) =>
    new Request(`http://localhost/api/v1/${url}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(init.token ? { Authorization: `Bearer ${init.token}`, 'X-Tenant-Id': tenantId } : {}),
        ...(init.origin ? { Origin: APP_URL } : {}),
      },
      body: JSON.stringify(init.body ?? {}),
    });
  const login = async (password = PASSWORD) => {
    const res = await loginPost(json('iam/login', { body: { email, password } }));
    return {
      status: res.status,
      data: (await res.json()).data as { sessionToken: string; mfaState: string },
    };
  };
  const codeNow = (offset = 0) => computeTotp(secret, currentTotpStep(new Date()) + offset);
  const confirmReset = (token: string, newPassword = NEW_PASSWORD) =>
    resetConfirmPost(
      json('iam/password-reset/confirm', { origin: true, body: { token, newPassword } }),
    );

  beforeAll(async () => {
    pool = createPostgresPool(DATABASE_URL!);
    const res = await onboardingPost(
      json('onboarding', {
        body: {
          businessName: `Reset Shop ${suffix}`,
          slug: `reset-${suffix}`,
          ownerName: 'Owner Reset',
          ownerEmail: email,
          ownerPassword: PASSWORD,
          branchName: 'Centro',
          branchCode: 'centro',
          firstServiceName: 'Corte',
        },
      }),
    );
    expect(res.status).toBe(201);
    const { data } = await res.json();
    tenantId = data.tenantId;
    ownerUserId = data.ownerUserId;
  });

  afterAll(async () => {
    const c = await pool.connect();
    try {
      await c.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      await c.query('ALTER TABLE catalog.service_versions DISABLE TRIGGER USER');
      await c.query('DELETE FROM iam.password_reset_tokens WHERE tenant_id = $1', [tenantId]);
      await c.query('DELETE FROM iam.mfa_recovery_codes WHERE user_id = $1', [ownerUserId]);
      await c.query('DELETE FROM iam.user_mfa_factors WHERE user_id = $1', [ownerUserId]);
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
      await c.query('DELETE FROM iam.users_profile WHERE id = $1', [ownerUserId]);
      await c.query('ALTER TABLE catalog.service_versions ENABLE TRIGGER USER');
      await c.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
    } finally {
      c.release();
    }
    await pool.end();
    await closeAppPostgresPool();
  });

  it('issues recovery codes once at enrollment and stores only keyed hashes', async () => {
    const owner = (await login()).data.sessionToken;
    const enrolled = (
      await (await enrollPost(json('iam/mfa/totp/enroll', { token: owner }))).json()
    ).data as { secret: string };
    secret = enrolled.secret;
    const ok = await confirmPost(
      json('iam/mfa/totp/confirm', { token: owner, body: { code: codeNow() } }),
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()).data as {
      recoveryCodes: string[];
      recoveryCodesRemaining: number;
    };
    expect(body.recoveryCodes).toHaveLength(10);
    expect(body.recoveryCodesRemaining).toBe(10);

    const rows = await pool.query<{ code_hash: string }>(
      'SELECT code_hash FROM iam.mfa_recovery_codes WHERE user_id = $1',
      [ownerUserId],
    );
    expect(rows.rows).toHaveLength(10);
    for (const code of body.recoveryCodes) {
      expect(rows.rows.some((r) => r.code_hash.includes(code.replace('-', '')))).toBe(false);
    }
    recoveryCodes = body.recoveryCodes;
  });
  let recoveryCodes: string[] = [];

  it('a recovery code answers the MFA challenge once, with look-alike tolerance, and reports what is left', async () => {
    const s = (await login()).data;
    expect(s.mfaState).toBe('challenge');
    const wrong = await verifyPost(
      json('iam/mfa/verify', { token: s.sessionToken, body: { recoveryCode: 'ZZZZZ-ZZZZZ' } }),
    );
    expect(wrong.status).toBe(401);

    const sloppy = recoveryCodes[0]!.toLowerCase().replace('-', ' ');
    const ok = await verifyPost(
      json('iam/mfa/verify', { token: s.sessionToken, body: { recoveryCode: sloppy } }),
    );
    expect(ok.status).toBe(200);
    expect((await ok.json()).data.recoveryCodesRemaining).toBe(9);

    const status = await mfaStatusGet(
      new Request('http://localhost/api/v1/iam/mfa', {
        headers: { Authorization: `Bearer ${s.sessionToken}`, 'X-Tenant-Id': tenantId },
      }),
    );
    const view = (await status.json()).data;
    expect(view.state).toBe('verified');
    expect(view.recoveryCodesRemaining).toBe(9);

    const s2 = (await login()).data;
    const reuse = await verifyPost(
      json('iam/mfa/verify', { token: s2.sessionToken, body: { recoveryCode: recoveryCodes[0] } }),
    );
    expect(reuse.status).toBe(401);
  });

  it('regeneration needs a recent password re-entry and invalidates the old set', async () => {
    const s = (await login()).data;
    const verified = await verifyPost(
      json('iam/mfa/verify', { token: s.sessionToken, body: { recoveryCode: recoveryCodes[1] } }),
    );
    expect(verified.status).toBe(200);

    // Backdate reauth beyond the 15-minute window.
    await pool.query(
      `UPDATE iam.auth_sessions SET reauthenticated_at = now() - interval '2 hours' WHERE user_id = $1`,
      [ownerUserId],
    );
    const stale = await recoveryRegenPost(
      json('iam/mfa/recovery-codes', { token: s.sessionToken }),
    );
    expect(stale.status).toBe(403);
    expect((await stale.json()).error.code).toBe('REAUTH_REQUIRED');

    expect(
      (
        await reauthPost(
          json('iam/reauth', { token: s.sessionToken, body: { password: PASSWORD } }),
        )
      ).status,
    ).toBe(200);
    const fresh = await recoveryRegenPost(
      json('iam/mfa/recovery-codes', { token: s.sessionToken }),
    );
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get('cache-control')).toBe('no-store');
    const next = (await fresh.json()).data.recoveryCodes as string[];
    expect(next).toHaveLength(10);
    expect(next.some((c) => recoveryCodes.includes(c))).toBe(false);

    const s3 = (await login()).data;
    const old = await verifyPost(
      json('iam/mfa/verify', { token: s3.sessionToken, body: { recoveryCode: recoveryCodes[2] } }),
    );
    expect(old.status).toBe(401);
    const good = await verifyPost(
      json('iam/mfa/verify', { token: s3.sessionToken, body: { recoveryCode: next[0] } }),
    );
    expect(good.status).toBe(200);
  });

  it('wrong recovery codes share the factor lockout (429) so they cannot be guessed faster than TOTP', async () => {
    const s = (await login()).data;
    for (let i = 0; i < 5; i += 1) {
      const r = await verifyPost(
        json('iam/mfa/verify', { token: s.sessionToken, body: { recoveryCode: 'ABCDE-FGHJK' } }),
      );
      expect([401, 429]).toContain(r.status);
    }
    const locked = await verifyPost(
      json('iam/mfa/verify', { token: s.sessionToken, body: { code: codeNow(1) } }),
    );
    expect(locked.status).toBe(429);
    await pool.query(
      `UPDATE iam.user_mfa_factors SET locked_until = NULL, failed_attempts = 0 WHERE user_id = $1`,
      [ownerUserId],
    );
  });

  it('password reset answers identically for unknown emails and never mails them', async () => {
    expect(await issue(`ghost-${suffix}@barbetheus.test`)).toBeNull();
    expect(sent).toHaveLength(0);

    const res = await resetRequestPost(
      json('iam/password-reset/request', {
        origin: true,
        body: { email: `ghost2-${suffix}@barbetheus.test` },
      }),
    );
    expect(res.status).toBe(202);
    expect((await res.json()).data).toEqual({ accepted: true });
    const known = await resetRequestPost(
      json('iam/password-reset/request', { origin: true, body: { email } }),
    );
    expect(known.status).toBe(202);
    expect((await known.json()).data).toEqual({ accepted: true });
    const noOrigin = await resetRequestPost(
      json('iam/password-reset/request', { body: { email } }),
    );
    expect(noOrigin.status).toBe(403);
  });

  it('stores only a hash, supersedes older links, and rejects weak passwords and expired links', async () => {
    const first = await issue(email);
    expect(first).toBeTruthy();
    expect(sent[0]?.to).toBe(email);
    const second = await issue(email);
    expect(second).toBeTruthy();
    expect(second).not.toBe(first);

    const stored = await pool.query<{ token_hash: string }>(
      'SELECT token_hash FROM iam.password_reset_tokens WHERE user_id = $1',
      [ownerUserId],
    );
    expect(stored.rows.some((r) => r.token_hash.includes(second!))).toBe(false);

    expect((await confirmReset(first!)).status).toBe(400);
    expect((await confirmReset(second!, 'short')).status).toBe(400);

    await pool.query(
      `UPDATE iam.password_reset_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND used_at IS NULL`,
      [ownerUserId],
    );
    expect((await confirmReset(second!)).status).toBe(400);
    expect((await login()).status).toBe(200);
  });

  it('redeeming a link sets the password, unlocks the account, revokes every session and is single-use', async () => {
    const live = (await login()).data.sessionToken;
    const meBefore = await mfaStatusGet(
      new Request('http://localhost/api/v1/iam/mfa', {
        headers: { Authorization: `Bearer ${live}`, 'X-Tenant-Id': tenantId },
      }),
    );
    expect(meBefore.status).toBe(200);

    const token = await issue(email);
    const done = await confirmReset(token!);
    expect(done.status).toBe(200);
    expect(done.headers.get('set-cookie')).toContain('Max-Age=0');

    const meAfter = await mfaStatusGet(
      new Request('http://localhost/api/v1/iam/mfa', {
        headers: { Authorization: `Bearer ${live}`, 'X-Tenant-Id': tenantId },
      }),
    );
    expect(meAfter.status).toBe(401);
    expect((await login(PASSWORD)).status).toBe(401);
    const fresh = await login(NEW_PASSWORD);
    expect(fresh.status).toBe(200);
    // The password alone does not bypass MFA.
    expect(fresh.data.mfaState).toBe('challenge');

    expect((await confirmReset(token!)).status).toBe(400);

    const audit = await pool.query(
      `SELECT action FROM audit.events WHERE tenant_id = $1 AND action LIKE 'iam.password_reset.%'`,
      [tenantId],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(
      expect.arrayContaining(['iam.password_reset.requested', 'iam.password_reset.completed']),
    );
  });

  it('limits reset requests per email', async () => {
    const target = `limit-${suffix}@barbetheus.test`;
    await issue(target, true);
    await issue(target, true);
    await issue(target, true);
    await expect(issue(target, true)).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });
});
