import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPostgresPool } from '@/adapters/postgres/client';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { upsertTenantSubscription } from '@/modules/core';
import { POST as publicOnboarding } from '@/app/api/v1/onboarding/route';
import {
  managePlatformTenant,
  provisionPrivateTenant,
  type VerifiedActorContext,
} from '@/modules/iam';
import { authenticateStaffByEmailPassword } from '@/modules/iam/application/staff-auth-service';
import { processRecoveryAction } from '@/modules/iam/application/wave4-security-service';
import { hashSecretToken } from '@/modules/iam/domain/security-tokens';
import { createRequestId, parseTenantId, parseUserId } from '@/shared/kernel/ids';

const DATABASE_URL = process.env.DATABASE_URL;

describe.skipIf(!DATABASE_URL)('MVP-02 private onboarding and manual access', () => {
  let pool: Pool;
  const suffix = randomUUID().slice(0, 8);
  const actor: VerifiedActorContext = {
    userId: parseUserId(randomUUID()),
    tenantId: parseTenantId(randomUUID()),
    sessionId: randomUUID(),
    role: 'volantius_support',
    permissions: new Set(['audit.read', 'report.read']),
    mfaVerifiedAt: new Date(),
    reauthenticatedAt: new Date(),
  };
  const meta = { requestId: createRequestId(), allowedUserIds: actor.userId };
  const created: { tenantId: string; ownerUserId: string }[] = [];

  beforeAll(() => {
    pool = createPostgresPool(DATABASE_URL!);
  });

  afterAll(async () => {
    if (!pool) return;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('ALTER TABLE audit.events DISABLE TRIGGER trg_audit_events_immutable');
      for (const t of created) {
        for (const table of [
          'iam.auth_action_tokens',
          'iam.auth_sessions',
          'iam.staff_credentials',
          'iam.memberships',
          'iam.role_permissions',
          'iam.roles',
          'audit.events',
          'core.portal_branding',
          'core.branches',
          'core.saas_subscriptions',
        ]) {
          await client.query(`DELETE FROM ${table} WHERE tenant_id = $1`, [t.tenantId]);
        }
        await client.query('DELETE FROM iam.tenants WHERE id = $1', [t.tenantId]);
        await client.query('DELETE FROM iam.users_profile WHERE id = $1', [t.ownerUserId]);
      }
      await client.query('ALTER TABLE audit.events ENABLE TRIGGER trg_audit_events_immutable');
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
      await pool.end();
    }
  });

  it('blocks the public route directly even without middleware', async () => {
    vi.stubEnv('BARBETHEUS_PRODUCT_PROFILE', 'mvp');
    try {
      const response = await publicOnboarding(
        new Request('http://localhost/api/v1/onboarding', { method: 'POST', body: '{}' }),
      );
      expect(response.status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('provisions two isolated shops, issues one-use invitations, and enforces validity', async () => {
    const input = (name: string) => ({
      businessName: `MVP ${name}`,
      slug: `mvp-${name.toLowerCase()}-${suffix}`,
      ownerName: `Owner ${name}`,
      ownerEmail: `${name.toLowerCase()}-${suffix}@example.test`,
      branchName: 'Principal',
      branchCode: 'principal',
      timeZone: 'America/Tijuana',
      currency: 'MXN' as const,
      validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      maxStaff: 5,
    });
    await expect(
      provisionPrivateTenant(pool, { ...actor, role: 'owner' }, input('Denied'), meta),
    ).rejects.toThrow('FORBIDDEN');
    const a = await provisionPrivateTenant(pool, actor, input('Alpha'), meta);
    created.push(a);
    const b = await provisionPrivateTenant(pool, actor, input('Beta'), meta);
    created.push(b);
    const invisible = await withTenantTransaction(
      pool,
      { tenantId: parseTenantId(a.tenantId), userId: parseUserId(a.ownerUserId) },
      (client) => client.query('SELECT id FROM core.branches WHERE tenant_id=$1', [b.tenantId]),
    );
    expect(invisible.rowCount).toBe(0);
    const ownerActor: VerifiedActorContext = {
      ...actor,
      role: 'owner',
      tenantId: parseTenantId(a.tenantId),
      userId: parseUserId(a.ownerUserId),
      permissions: new Set(['tenant.manage']),
    };
    await expect(
      upsertTenantSubscription(
        pool,
        ownerActor,
        { planCode: 'starter', status: 'canceled', retentionDays: 90 },
        { requestId: meta.requestId },
      ),
    ).rejects.toThrow('FORBIDDEN');
    const res = await pool.query<{
      sessions: string;
      services: string;
      branches: string;
      public_enabled: boolean;
      token_hash: string;
    }>(
      `SELECT (SELECT count(*) FROM iam.auth_sessions WHERE tenant_id=$1) AS sessions,
        (SELECT count(*) FROM catalog.services WHERE tenant_id=$1) AS services,
        (SELECT count(*) FROM core.branches WHERE tenant_id=$1) AS branches,
        (SELECT public_enabled FROM core.portal_branding WHERE tenant_id=$1) AS public_enabled,
        (SELECT token_hash FROM iam.auth_action_tokens WHERE tenant_id=$1) AS token_hash`,
      [a.tenantId],
    );
    expect(res.rows[0]).toEqual({
      sessions: '0',
      services: '0',
      branches: '1',
      public_enabled: false,
      token_hash: hashSecretToken(a.invitation.token),
    });
    const replacement = await managePlatformTenant(
      pool,
      actor,
      { action: 'invite', tenantId: a.tenantId },
      meta,
    );
    expect(replacement.invitation?.token).not.toBe(a.invitation.token);
    const newPassword = 'Secure-test-password-2026!';
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token: a.invitation.token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    const token = replacement.invitation!.token;
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: b.invitation.email,
        token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token,
        newPassword,
      }),
    ).resolves.toMatchObject({ kind: 'password_updated' });
    await expect(
      processRecoveryAction(pool, {
        action: 'confirm_reset',
        email: a.invitation.email,
        token,
        newPassword,
      }),
    ).rejects.toThrow('UNAUTHORIZED');
    const session = await authenticateStaffByEmailPassword(pool, {
      email: a.invitation.email,
      password: newPassword,
    });
    expect(session.tenantId).toBe(a.tenantId);
    expect(session.mfaVerified).toBe(false);
    await managePlatformTenant(
      pool,
      actor,
      { action: 'set_access', status: 'suspended', tenantId: a.tenantId },
      meta,
    );
    const revoked = await pool.query<{ revoked: boolean }>(
      'SELECT (revoked_at IS NOT NULL) AS revoked FROM iam.auth_sessions WHERE tenant_id=$1',
      [a.tenantId],
    );
    expect(revoked.rows[0]?.revoked).toBe(true);
    const distinct = await pool.query<{ status: string }>(
      'SELECT status FROM iam.tenants WHERE id=$1',
      [b.tenantId],
    );
    expect(distinct.rows[0]?.status).toBe('active');
    await managePlatformTenant(
      pool,
      actor,
      { action: 'activate', tenantId: a.tenantId, validUntil: input('Alpha').validUntil },
      meta,
    );
    await pool.query(
      "UPDATE core.saas_subscriptions SET manual_valid_until=now()-interval '1 minute' WHERE tenant_id=$1",
      [a.tenantId],
    );
    const expiry = await pool.query<{ status: string }>(
      'SELECT core.tenant_effective_subscription_status($1) AS status',
      [a.tenantId],
    );
    expect(expiry.rows[0]?.status).toBe('suspended');
    await expect(
      pool.query("SELECT core.assert_plan_allows($1, 'staff.create')", [a.tenantId]),
    ).rejects.toMatchObject({ code: 'P0402' });
  });
});
