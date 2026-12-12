import type { Pool } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  ROLE_PERMISSION_TEMPLATES,
  assertAuthorized,
  assertInteractiveSession,
  assertStepUp,
  type VerifiedActorContext,
} from '@/modules/iam/domain/rbac';
import { AppError } from '@/shared/http/errors';
import type { RequestId, TenantId } from '@/shared/kernel/ids';

/** Administration powers are never delegable through a custom role. */
const NON_DELEGABLE = new Set(['iam.manage', 'tenant.manage']);
const ALLOWED_PERMISSIONS = new Set<string>(
  ROLE_PERMISSION_TEMPLATES.owner.filter((p) => !NON_DELEGABLE.has(p)),
);

/** `Líder de turno` -> `custom_lider_de_turno` (matches iam.roles.code ^[a-z][a-z0-9_]{1,49}$). */
export function customRoleCode(roleName: string): string {
  const slug = roleName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .slice(0, 40);
  return `custom_${slug || 'role'}`;
}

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
  // No privilege escalation: a role can never grant more than its creator holds.
  const excess = uniquePerms.filter((p) => !actor.permissions.has(p));
  if (excess.length > 0) {
    throw new AppError('FORBIDDEN', {
      details: [
        { field: 'permissions', issue: `Permissions exceed your own: ${excess.join(', ')}` },
      ],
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
      const code = customRoleCode(r.role_name);
      const roleRes = await c.query<{ id: string }>(
        `INSERT INTO iam.roles (tenant_id, code, name, is_system)
         VALUES ($1, $2, $3, false)
         ON CONFLICT (tenant_id, code) DO UPDATE SET name = EXCLUDED.name
         RETURNING id`,
        [actor.tenantId, code, r.role_name],
      );
      const roleId = roleRes.rows[0]!.id;
      await c.query(`UPDATE iam.custom_roles SET role_id = $2 WHERE id = $1`, [r.id, roleId]);
      // Replace the permission set atomically: live members pick it up on their next request.
      await c.query(`DELETE FROM iam.role_permissions WHERE tenant_id = $1 AND role_id = $2`, [
        actor.tenantId,
        roleId,
      ]);
      await c.query(
        `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
         SELECT $1, $2, unnest($3::text[])`,
        [actor.tenantId, roleId, uniquePerms],
      );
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
      const found = await c.query<{ role_id: string | null }>(
        `SELECT role_id FROM iam.custom_roles WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, roleId],
      );
      if (found.rows.length === 0) {
        return { deleted: false, id: roleId };
      }
      const linkedRoleId = found.rows[0]!.role_id;
      if (linkedRoleId) {
        const inUse = await c.query(
          `SELECT 1 FROM iam.memberships
           WHERE tenant_id = $1 AND role_id = $2 AND status <> 'revoked' LIMIT 1`,
          [actor.tenantId, linkedRoleId],
        );
        if (inUse.rows.length > 0) {
          throw new AppError('CONFLICT', {
            details: [{ issue: 'Role is assigned to active members. Reassign them first.' }],
          });
        }
      }
      await c.query(`DELETE FROM iam.custom_roles WHERE tenant_id = $1 AND id = $2`, [
        actor.tenantId,
        roleId,
      ]);
      if (linkedRoleId) {
        await c.query(`DELETE FROM iam.role_permissions WHERE tenant_id = $1 AND role_id = $2`, [
          actor.tenantId,
          linkedRoleId,
        ]);
        // Revoked memberships keep their historical FK: retire the role (no permissions) instead.
        const referenced = await c.query(
          `SELECT 1 FROM iam.memberships WHERE tenant_id = $1 AND role_id = $2 LIMIT 1`,
          [actor.tenantId, linkedRoleId],
        );
        if (referenced.rows.length === 0) {
          await c.query(`DELETE FROM iam.roles WHERE tenant_id = $1 AND id = $2`, [
            actor.tenantId,
            linkedRoleId,
          ]);
        }
      }
      return { deleted: true, id: roleId };
    },
  );
}

const IMPERSONATION_COLUMNS =
  'id, actor_user_id, target_tenant_id, reason, expires_at, ended_at, created_at';

type ImpersonationRow = {
  id: string;
  actor_user_id: string;
  target_tenant_id: string;
  reason: string;
  expires_at: Date;
  ended_at: Date | null;
  created_at: Date;
};

function toImpersonationRecord(r: ImpersonationRow): ImpersonationSessionRecord {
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

function assertSupportActor(actor: VerifiedActorContext): void {
  assertInteractiveSession(actor);
  if (actor.role !== 'volantius_support') {
    throw new AppError('FORBIDDEN', {
      message: 'Only platform SuperAdmin support actors can manage impersonation sessions.',
    });
  }
}

/**
 * Opens an audited, time-boxed support-access record (SEC-009). Requires, in this order:
 * support role, MFA + recent reauthentication, and an ACTIVE tenant-approved access grant for this
 * very support user. The session can never outlive that grant, only one may be open per actor, and
 * the start is written to the TARGET tenant's audit trail (visible to its owner).
 */
export async function startImpersonationSession(
  pool: Pool,
  actor: VerifiedActorContext,
  input: {
    readonly targetTenantId: string;
    readonly reason: string;
    readonly durationMinutes?: number | undefined;
  },
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null } = {
    requestId: crypto.randomUUID() as RequestId,
  },
): Promise<ImpersonationSessionRecord> {
  assertSupportActor(actor);
  assertStepUp(actor);

  const minutes = Math.min(Math.max(input.durationMinutes ?? 15, 5), 60);
  const targetTenant = input.targetTenantId as TenantId;

  return withTenantTransaction(
    pool,
    { tenantId: targetTenant, userId: actor.userId },
    async (c) => {
      const grant = await c.query<{ id: string; expires_at: Date }>(
        `SELECT id, expires_at FROM audit.access_grants
       WHERE tenant_id = $1 AND support_user_id = $2 AND revoked_at IS NULL AND expires_at > now()
       ORDER BY expires_at DESC LIMIT 1`,
        [targetTenant, actor.userId],
      );
      const g = grant.rows[0];
      if (!g) {
        throw new AppError('FORBIDDEN', {
          details: [{ issue: 'No active tenant-approved support grant for this tenant.' }],
        });
      }

      const open = await c.query(
        `SELECT 1 FROM iam.impersonation_sessions
       WHERE actor_user_id = $1 AND ended_at IS NULL AND expires_at > now() LIMIT 1`,
        [actor.userId],
      );
      if (open.rows.length > 0) {
        throw new AppError('CONFLICT', {
          details: [{ issue: 'End your open impersonation session before starting another.' }],
        });
      }

      const expiresAt = new Date(Math.min(Date.now() + minutes * 60_000, g.expires_at.getTime()));
      const { rows } = await c.query<ImpersonationRow>(
        `INSERT INTO iam.impersonation_sessions (actor_user_id, target_tenant_id, reason, expires_at)
       VALUES ($1, $2, $3, $4)
       RETURNING ${IMPERSONATION_COLUMNS}`,
        [actor.userId, targetTenant, input.reason.trim(), expiresAt],
      );
      const r = rows[0]!;
      await recordAuditEvent(c, {
        tenantId: targetTenant,
        actorUserId: actor.userId,
        action: 'iam.impersonation.started',
        targetType: 'impersonation_session',
        targetId: r.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { grantId: g.id, reason: r.reason, expiresAt: expiresAt.toISOString() },
      });
      return toImpersonationRecord(r);
    },
  );
}

export async function endImpersonationSession(
  pool: Pool,
  actor: VerifiedActorContext,
  sessionId: string,
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<ImpersonationSessionRecord> {
  assertSupportActor(actor);
  return withUnscopedAppTransaction(pool, async (c) => {
    await c.query("SELECT set_config('app.current_user_id', $1, true)", [actor.userId]);
    const { rows } = await c.query<ImpersonationRow>(
      `UPDATE iam.impersonation_sessions SET ended_at = now()
       WHERE id = $1 AND actor_user_id = $2 AND ended_at IS NULL
       RETURNING ${IMPERSONATION_COLUMNS}`,
      [sessionId, actor.userId],
    );
    const r = rows[0];
    if (!r) {
      throw new AppError('NOT_FOUND', {
        details: [{ issue: 'Open impersonation session not found.' }],
      });
    }
    await c.query("SELECT set_config('app.current_tenant_id', $1, true)", [r.target_tenant_id]);
    await recordAuditEvent(c, {
      tenantId: r.target_tenant_id as TenantId,
      actorUserId: actor.userId,
      action: 'iam.impersonation.ended',
      targetType: 'impersonation_session',
      targetId: r.id,
      outcome: 'success',
      requestId: meta.requestId,
      clientIp: meta.clientIp ?? null,
    });
    return toImpersonationRecord(r);
  });
}

export async function listImpersonationSessions(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly ImpersonationSessionRecord[]> {
  assertSupportActor(actor);
  return withUnscopedAppTransaction(pool, async (c) => {
    await c.query("SELECT set_config('app.current_user_id', $1, true)", [actor.userId]);
    const { rows } = await c.query<ImpersonationRow>(
      `SELECT ${IMPERSONATION_COLUMNS}
       FROM iam.impersonation_sessions
       WHERE actor_user_id = $1
       ORDER BY created_at DESC
       LIMIT 50`,
      [actor.userId],
    );
    return rows.map(toImpersonationRecord);
  });
}
