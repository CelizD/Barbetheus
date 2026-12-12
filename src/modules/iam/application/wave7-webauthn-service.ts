import { randomBytes } from 'node:crypto';
import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam/domain/rbac';

export interface WebAuthnCredentialRecord {
  readonly id: string;
  readonly credentialId: string;
  readonly deviceName: string;
  readonly signCount: number;
  readonly lastUsedAt: string | null;
  readonly createdAt: string;
}

export interface LoyaltyAchievementRecord {
  readonly id: string;
  readonly customerName: string;
  readonly badgeCode: string;
  readonly title: string;
  readonly pointsBonus: number;
  readonly unlockedAt: string;
}

export function issueWebAuthnChallenge(rpId: string): {
  readonly challenge: string;
  readonly rpId: string;
  readonly timeoutMs: number;
} {
  return {
    challenge: randomBytes(32).toString('base64url'),
    rpId,
    timeoutMs: 60_000,
  };
}

export async function listWebAuthnCredentials(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly WebAuthnCredentialRecord[]> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        credential_id: string;
        device_name: string;
        sign_count: number;
        last_used_at: Date | null;
        created_at: Date;
      }>(
        `SELECT id, credential_id, device_name, sign_count, last_used_at, created_at
         FROM iam.webauthn_credentials
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY created_at DESC`,
        [actor.tenantId, actor.userId],
      );
      return rows.map((r) => ({
        id: r.id,
        credentialId: r.credential_id,
        deviceName: r.device_name,
        signCount: r.sign_count,
        lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function registerWebAuthnCredential(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly credentialId: string;
    readonly publicKeyB64: string;
    readonly deviceName?: string | undefined;
  },
): Promise<WebAuthnCredentialRecord> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        credential_id: string;
        device_name: string;
        sign_count: number;
        last_used_at: Date | null;
        created_at: Date;
      }>(
        `INSERT INTO iam.webauthn_credentials
           (tenant_id, user_id, credential_id, public_key_b64, device_name)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, credential_id)
         DO UPDATE SET device_name = EXCLUDED.device_name
         RETURNING id, credential_id, device_name, sign_count, last_used_at, created_at`,
        [
          actor.tenantId,
          actor.userId,
          input.credentialId.trim(),
          input.publicKeyB64.trim(),
          (input.deviceName ?? 'Dispositivo Biométrico').trim(),
        ],
      );
      const r = rows[0]!;
      return {
        id: r.id,
        credentialId: r.credential_id,
        deviceName: r.device_name,
        signCount: r.sign_count,
        lastUsedAt: r.last_used_at ? r.last_used_at.toISOString() : null,
        createdAt: r.created_at.toISOString(),
      };
    },
  );
}

export async function deleteWebAuthnCredential(
  pool: Pool,
  actor: VerifiedActorContext,
  id: string,
): Promise<{ readonly deleted: boolean; readonly id: string }> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const res = await c.query(
        `DELETE FROM iam.webauthn_credentials WHERE tenant_id = $1 AND user_id = $2 AND id = $3`,
        [actor.tenantId, actor.userId, id],
      );
      return { deleted: (res.rowCount ?? 0) > 0, id };
    },
  );
}

export async function listLoyaltyAchievements(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly LoyaltyAchievementRecord[]> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        customer_name: string;
        badge_code: string;
        title: string;
        points_bonus: number;
        unlocked_at: Date;
      }>(
        `SELECT id, customer_name, badge_code, title, points_bonus, unlocked_at
         FROM crm.loyalty_achievements
         WHERE tenant_id = $1
         ORDER BY unlocked_at DESC
         LIMIT 100`,
        [actor.tenantId],
      );
      return rows.map((r) => ({
        id: r.id,
        customerName: r.customer_name,
        badgeCode: r.badge_code,
        title: r.title,
        pointsBonus: r.points_bonus,
        unlockedAt: r.unlocked_at.toISOString(),
      }));
    },
  );
}

export async function unlockLoyaltyAchievement(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly customerName: string;
    readonly badgeCode: string;
    readonly title: string;
    readonly pointsBonus?: number | undefined;
  },
): Promise<LoyaltyAchievementRecord> {
  assertAuthorized(actor, { action: 'loyalty.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        customer_name: string;
        badge_code: string;
        title: string;
        points_bonus: number;
        unlocked_at: Date;
      }>(
        `INSERT INTO crm.loyalty_achievements
           (tenant_id, customer_name, badge_code, title, points_bonus)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (tenant_id, customer_name, badge_code)
         DO UPDATE SET title = EXCLUDED.title, points_bonus = EXCLUDED.points_bonus
         RETURNING id, customer_name, badge_code, title, points_bonus, unlocked_at`,
        [
          actor.tenantId,
          input.customerName.trim(),
          input.badgeCode.trim().toLowerCase(),
          input.title.trim(),
          input.pointsBonus ?? 50,
        ],
      );
      const r = rows[0]!;
      return {
        id: r.id,
        customerName: r.customer_name,
        badgeCode: r.badge_code,
        title: r.title,
        pointsBonus: r.points_bonus,
        unlockedAt: r.unlocked_at.toISOString(),
      };
    },
  );
}
