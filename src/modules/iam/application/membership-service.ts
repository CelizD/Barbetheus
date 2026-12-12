import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { assertAuthorized, type VerifiedActorContext } from '../domain/rbac';

export const assignMembershipSchema = z.object({
  userId: z.string().uuid(),
  roleId: z.string().uuid(),
});

export type AssignMembershipInput = z.infer<typeof assignMembershipSchema>;

export interface MembershipView {
  readonly id: string;
  readonly tenantId: string;
  readonly userId: string;
  readonly roleId: string;
  readonly roleCode: string;
  readonly roleName: string;
  readonly status: 'invited' | 'active' | 'suspended' | 'revoked';
  readonly createdAt: string;
}

export interface MutationAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

export async function listMemberships(
  pool: Pool,
  actor: VerifiedActorContext,
  clock: Clock = new SystemClock(),
): Promise<readonly MembershipView[]> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId }, clock);

  return withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
    },
    async (client) => {
      const result = await client.query<{
        id: string;
        tenant_id: string;
        user_id: string;
        role_id: string;
        role_code: string;
        role_name: string;
        status: 'invited' | 'active' | 'suspended' | 'revoked';
        created_at: Date;
      }>(
        `SELECT m.id, m.tenant_id, m.user_id, m.role_id, r.code AS role_code, r.name AS role_name, m.status, m.created_at
         FROM iam.memberships m
         JOIN iam.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT 100`,
      );

      return result.rows.map((row) => ({
        id: row.id,
        tenantId: row.tenant_id,
        userId: row.user_id,
        roleId: row.role_id,
        roleCode: row.role_code,
        roleName: row.role_name,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      }));
    },
  );
}

export async function assignMembership(
  pool: Pool,
  actor: VerifiedActorContext,
  input: AssignMembershipInput,
  meta: MutationAuditMeta,
  clock: Clock = new SystemClock(),
): Promise<{ readonly membershipId: string }> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId }, clock);

  return withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
    },
    async (client) => {
      // No privilege escalation: you can only hand out a role whose permissions you already hold
      // (an admin must not be able to make anyone, including themselves, an owner).
      const rolePerms = await client.query<{ permission_code: string }>(
        `SELECT permission_code FROM iam.role_permissions WHERE tenant_id = $1 AND role_id = $2`,
        [actor.tenantId, input.roleId],
      );
      const missing = rolePerms.rows
        .map((r) => r.permission_code)
        .filter((code) => !actor.permissions.has(code));
      if (missing.length > 0) {
        throw new AppError('FORBIDDEN', {
          details: [{ field: 'roleId', issue: 'Role grants permissions you do not hold.' }],
        });
      }

      const inserted = await client.query<{ id: string }>(
        `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
         VALUES ($1, $2, $3, 'active')
         RETURNING id`,
        [actor.tenantId, input.userId, input.roleId],
      );

      const membershipId = inserted.rows[0]?.id;
      if (!membershipId) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        ...(actor.branchId ? { branchId: actor.branchId } : {}),
        actorUserId: actor.userId,
        action: 'iam.membership.assigned',
        targetType: 'membership',
        targetId: membershipId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { assignedUserId: input.userId, roleId: input.roleId },
      });

      return { membershipId };
    },
  );
}

/**
 * Revokes an active membership, immediately revokes all active sessions for that user
 * in the tenant, and records an immutable audit event in the same transaction (SEC-004, SEC-012).
 */
export async function revokeMembership(
  pool: Pool,
  actor: VerifiedActorContext,
  membershipId: string,
  meta: MutationAuditMeta,
  clock: Clock = new SystemClock(),
): Promise<{ readonly revokedSessions: number }> {
  assertAuthorized(actor, { action: 'iam.manage', tenantId: actor.tenantId }, clock);

  return withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
    },
    async (client) => {
      const updated = await client.query<{ id: string; user_id: string }>(
        `UPDATE iam.memberships
         SET status = 'revoked'
         WHERE id = $1 AND status <> 'revoked'
         RETURNING id, user_id`,
        [membershipId],
      );

      const target = updated.rows[0];
      if (!target) {
        throw new AppError('NOT_FOUND');
      }

      // Immediately revoke all active sessions for this user within this tenant (SECURITY_SPECIFICATION.md §3)
      const sessionRevoke = await client.query(
        `UPDATE iam.auth_sessions
         SET revoked_at = $1
         WHERE user_id = $2 AND revoked_at IS NULL`,
        [clock.now().toISOString(), target.user_id],
      );

      const revokedSessions = sessionRevoke.rowCount ?? 0;

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        ...(actor.branchId ? { branchId: actor.branchId } : {}),
        actorUserId: actor.userId,
        action: 'iam.membership.revoked',
        targetType: 'membership',
        targetId: membershipId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { targetUserId: target.user_id, revokedSessions },
      });

      return { revokedSessions };
    },
  );
}
