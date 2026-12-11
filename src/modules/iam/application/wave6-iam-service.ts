import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import {
  ROLE_PERMISSION_TEMPLATES,
  assertAuthorized,
  type VerifiedActorContext,
} from '@/modules/iam/domain/rbac';
import { AppError } from '@/shared/http/errors';

const ALLOWED_PERMISSIONS = new Set<string>(ROLE_PERMISSION_TEMPLATES.owner);

export interface CustomRoleRecord {
  readonly id: string;
  readonly roleName: string;
  readonly description: string;
  readonly permissions: readonly string[];
  readonly createdAt: string;
}

export interface ImpersonationSessionRecord {
  readonly id: string;
  readonly actorUserId: string;
  readonly targetTenantId: string;
  readonly reason: string;
  readonly expiresAt: string;
  readonly endedAt: string | null;
  readonly createdAt: string;
}

export async function listCustomRoles(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly CustomRoleRecord[]> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        role_name: string;
        description: string;
        permissions: string[];
        created_at: Date;
      }>(
        `SELECT id, role_name, description, permissions, created_at
       FROM iam.custom_roles
       WHERE tenant_id = $1
       ORDER BY role_name ASC`,
        [actor.tenantId],
      );
      return rows.map((r) => ({
        id: r.id,
        roleName: r.role_name,
        description: r.description,
        permissions: r.permissions,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function createCustomRole(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly roleName: string;
    readonly description?: string | undefined;
    readonly permissions: readonly string[];
  },
): Promise<CustomRoleRecord> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  const uniquePerms = Array.from(new Set(input.permissions.map((p) => p.trim())));
  if (uniquePerms.length === 0 || uniquePerms.some((p) => !ALLOWED_PERMISSIONS.has(p))) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'permissions', issue: 'One or more permissions are invalid.' }],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const { rows } = await c.query<{
        id: string;
        role_name: string;
        description: string;
        permissions: string[];
        created_at: Date;
      }>(
        `INSERT INTO iam.custom_roles (tenant_id, role_name, description, permissions, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, role_name)
       DO UPDATE SET description = EXCLUDED.description, permissions = EXCLUDED.permissions
       RETURNING id, role_name, description, permissions, created_at`,
        [
          actor.tenantId,
          input.roleName.trim(),
          (input.description ?? '').trim(),
          uniquePerms,
          actor.userId,
        ],
      );
      const r = rows[0]!;
      return {
        id: r.id,
        roleName: r.role_name,
        description: r.description,
        permissions: r.permissions,
        createdAt: r.created_at.toISOString(),
      };
    },
  );
}

export async function deleteCustomRole(
  pool: Pool,
  actor: VerifiedActorContext,
  roleId: string,
): Promise<{ readonly deleted: boolean; readonly id: string }> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (c) => {
      const res = await c.query(`DELETE FROM iam.custom_roles WHERE tenant_id = $1 AND id = $2`, [
        actor.tenantId,
        roleId,
      ]);
      return { deleted: (res.rowCount ?? 0) > 0, id: roleId };
    },
  );
}

export async function startImpersonationSession(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly targetTenantId: string;
    readonly reason: string;
    readonly durationMinutes?: number | undefined;
  },
): Promise<ImpersonationSessionRecord> {
  if (actor.role !== 'volantius_support') {
    throw new AppError('FORBIDDEN', {
      message: 'Only platform SuperAdmin support actors can start impersonation sessions.',
    });
  }
  const minutes = Math.min(Math.max(input.durationMinutes ?? 15, 5), 60);
  const expiresAt = new Date(Date.now() + minutes * 60_000);

  const { rows } = await pool.query<{
    id: string;
    actor_user_id: string;
    target_tenant_id: string;
    reason: string;
    expires_at: Date;
    ended_at: Date | null;
    created_at: Date;
  }>(
    `INSERT INTO iam.impersonation_sessions (actor_user_id, target_tenant_id, reason, expires_at)
     VALUES ($1, $2, $3, $4)
     RETURNING id, actor_user_id, target_tenant_id, reason, expires_at, ended_at, created_at`,
    [actor.userId, input.targetTenantId, input.reason.trim(), expiresAt],
  );
  const r = rows[0]!;
  return {
    id: r.id,
    actorUserId: r.actor_user_id,
    targetTenantId: r.target_tenant_id,
    reason: r.reason,
    expiresAt: r.expires_at.toISOString(),
    endedAt: r.ended_at ? r.ended_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  };
}

export async function listImpersonationSessions(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly ImpersonationSessionRecord[]> {
  if (actor.role !== 'volantius_support') {
    throw new AppError('FORBIDDEN', {
      message: 'Only platform SuperAdmin support actors can list impersonation sessions.',
    });
  }
  const { rows } = await pool.query<{
    id: string;
    actor_user_id: string;
    target_tenant_id: string;
    reason: string;
    expires_at: Date;
    ended_at: Date | null;
    created_at: Date;
  }>(
    `SELECT id, actor_user_id, target_tenant_id, reason, expires_at, ended_at, created_at
     FROM iam.impersonation_sessions
     ORDER BY created_at DESC
     LIMIT 50`,
  );
  return rows.map((r) => ({
    id: r.id,
    actorUserId: r.actor_user_id,
    targetTenantId: r.target_tenant_id,
    reason: r.reason,
    expiresAt: r.expires_at.toISOString(),
    endedAt: r.ended_at ? r.ended_at.toISOString() : null,
    createdAt: r.created_at.toISOString(),
  }));
}
