import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode } from '@/shared/kernel/money';
import { ianaTimeZoneSchema } from '@/shared/kernel/time';

const TIME_HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export const createBranchSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,39}$/),
  name: z.string().trim().min(2).max(120),
  timeZone: ianaTimeZoneSchema.default('America/Mexico_City'),
  currency: z.enum(SUPPORTED_CURRENCIES).default('MXN'),
});

export const createResourceSchema = z.object({
  resourceType: z.enum(['barber', 'chair', 'room']),
  name: z.string().trim().min(1).max(120),
});

export const createBusinessHourSchema = z
  .object({
    resourceId: z.string().uuid().optional(),
    dayOfWeek: z.number().int().min(0).max(6),
    startTime: z.string().regex(TIME_HH_MM_REGEX, 'startTime must be HH:MM or HH:MM:SS'),
    endTime: z.string().regex(TIME_HH_MM_REGEX, 'endTime must be HH:MM or HH:MM:SS'),
  })
  .refine((data) => data.endTime > data.startTime, {
    message: 'endTime must be strictly greater than startTime.',
    path: ['endTime'],
  });

export const createClosureSchema = z
  .object({
    resourceId: z.string().uuid().optional(),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(2).max(200),
  })
  .refine((data) => new Date(data.endAt).getTime() > new Date(data.startAt).getTime(), {
    message: 'endAt must be strictly greater than startAt (DB-003).',
    path: ['endAt'],
  });

export type CreateBranchInput = z.infer<typeof createBranchSchema>;
export type CreateResourceInput = z.infer<typeof createResourceSchema>;
export type CreateBusinessHourInput = z.infer<typeof createBusinessHourSchema>;
export type CreateClosureInput = z.infer<typeof createClosureSchema>;

export interface BranchRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly name: string;
  readonly timeZone: string;
  readonly currency: CurrencyCode;
  readonly status: 'active' | 'inactive';
  readonly createdAt: string;
}

export interface ResourceRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly resourceType: 'barber' | 'chair' | 'room';
  readonly name: string;
  readonly active: boolean;
  readonly createdAt: string;
}

export interface BusinessHourRecord {
  readonly id: string;
  readonly branchId: string;
  readonly resourceId: string | null;
  readonly dayOfWeek: number;
  readonly startTime: string;
  readonly endTime: string;
}

export interface ClosureRecord {
  readonly id: string;
  readonly branchId: string;
  readonly resourceId: string | null;
  readonly startAt: string;
  readonly endAt: string;
  readonly reason: string;
}

export interface CoreAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

export async function listBranches(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly BranchRecord[]> {
  // Managers can read only the location assigned to their verified session.
  const assignedBranch = actor.role === 'manager' ? actor.branchId : undefined;
  if (actor.role === 'manager' && !assignedBranch) throw new AppError('FORBIDDEN');
  assertAuthorized(
    actor,
    assignedBranch
      ? { action: 'booking.read', tenantId: actor.tenantId, branchId: assignedBranch }
      : { action: 'branch.manage', tenantId: actor.tenantId },
  );

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string;
        code: string;
        name: string;
        time_zone: string;
        currency: CurrencyCode;
        status: 'active' | 'inactive';
        created_at: Date;
      }>(
        `SELECT id, tenant_id, code, name, time_zone, currency, status, created_at
       FROM core.branches
       WHERE deleted_at IS NULL AND ($1::uuid IS NULL OR (id = $1 AND EXISTS (
         SELECT 1 FROM iam.staff_credentials sc
         WHERE sc.tenant_id = core.branches.tenant_id AND sc.branch_id = core.branches.id
           AND sc.user_id = $2 AND sc.role_code = 'manager' AND sc.active
       )))
       ORDER BY created_at ASC, id ASC`,
        [assignedBranch ?? null, actor.userId],
      );

      return res.rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        code: r.code,
        name: r.name,
        timeZone: r.time_zone,
        currency: r.currency,
        status: r.status,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function createBranch(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateBranchInput,
  meta: CoreAuditMeta,
): Promise<BranchRecord> {
  if (resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp') {
    throw new AppError('FORBIDDEN');
  }
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string;
        code: string;
        name: string;
        time_zone: string;
        currency: CurrencyCode;
        status: 'active' | 'inactive';
        created_at: Date;
      }>(
        `INSERT INTO core.branches (tenant_id, code, name, time_zone, currency)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, tenant_id, code, name, time_zone, currency, status, created_at`,
        [actor.tenantId, input.code, input.name, input.timeZone, input.currency],
      );

      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.branch.created',
        targetType: 'branch',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { code: row.code, timeZone: row.time_zone, currency: row.currency },
      });

      return {
        id: row.id,
        tenantId: row.tenant_id,
        code: row.code,
        name: row.name,
        timeZone: row.time_zone,
        currency: row.currency,
        status: row.status,
        createdAt: row.created_at.toISOString(),
      };
    },
  );
}

export async function listResources(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<readonly ResourceRecord[]> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string;
        branch_id: string;
        resource_type: 'barber' | 'chair' | 'room';
        name: string;
        active: boolean;
        created_at: Date;
      }>(
        `SELECT id, tenant_id, branch_id, resource_type, name, active, created_at
       FROM core.resources
       WHERE branch_id = $1 AND deleted_at IS NULL
       ORDER BY created_at ASC, id ASC`,
        [branchId],
      );

      return res.rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        branchId: r.branch_id,
        resourceType: r.resource_type,
        name: r.name,
        active: r.active,
        createdAt: r.created_at.toISOString(),
      }));
    },
  );
}

export async function createResource(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
  input: CreateResourceInput,
  meta: CoreAuditMeta,
): Promise<ResourceRecord> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string;
        branch_id: string;
        resource_type: 'barber' | 'chair' | 'room';
        name: string;
        active: boolean;
        created_at: Date;
      }>(
        `INSERT INTO core.resources (tenant_id, branch_id, resource_type, name)
       VALUES ($1, $2, $3, $4)
       RETURNING id, tenant_id, branch_id, resource_type, name, active, created_at`,
        [actor.tenantId, branchId, input.resourceType, input.name],
      );

      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.resource.created',
        targetType: 'resource',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { branchId, resourceType: row.resource_type },
      });

      return {
        id: row.id,
        tenantId: row.tenant_id,
        branchId: row.branch_id,
        resourceType: row.resource_type,
        name: row.name,
        active: row.active,
        createdAt: row.created_at.toISOString(),
      };
    },
  );
}

/**
 * Soft-deactivates a resource without deleting historical records (BR-006).
 */
export async function deactivateResource(
  pool: Pool,
  actor: VerifiedActorContext,
  resourceId: string,
  meta: CoreAuditMeta,
): Promise<void> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query(
        `UPDATE core.resources SET active = false WHERE id = $1 AND active = true`,
        [resourceId],
      );
      if ((res.rowCount ?? 0) === 0) {
        throw new AppError('NOT_FOUND');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.resource.deactivated',
        targetType: 'resource',
        targetId: resourceId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
      });
    },
  );
}

export async function listBusinessHours(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<readonly BusinessHourRecord[]> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        branch_id: string;
        resource_id: string | null;
        day_of_week: number;
        start_time: string;
        end_time: string;
      }>(
        `SELECT id, branch_id, resource_id, day_of_week, start_time::text, end_time::text
       FROM core.business_hours
       WHERE branch_id = $1
       ORDER BY day_of_week ASC, start_time ASC`,
        [branchId],
      );

      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        resourceId: r.resource_id,
        dayOfWeek: r.day_of_week,
        startTime: r.start_time,
        endTime: r.end_time,
      }));
    },
  );
}

export async function createBusinessHour(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
  input: CreateBusinessHourInput,
  meta: CoreAuditMeta,
): Promise<BusinessHourRecord> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        branch_id: string;
        resource_id: string | null;
        day_of_week: number;
        start_time: string;
        end_time: string;
      }>(
        `INSERT INTO core.business_hours (tenant_id, branch_id, resource_id, day_of_week, start_time, end_time)
       VALUES ($1, $2, $3, $4, $5::time, $6::time)
       RETURNING id, branch_id, resource_id, day_of_week, start_time::text, end_time::text`,
        [
          actor.tenantId,
          branchId,
          input.resourceId ?? null,
          input.dayOfWeek,
          input.startTime,
          input.endTime,
        ],
      );

      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.business_hours.created',
        targetType: 'business_hour',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { branchId, dayOfWeek: row.day_of_week },
      });

      return {
        id: row.id,
        branchId: row.branch_id,
        resourceId: row.resource_id,
        dayOfWeek: row.day_of_week,
        startTime: row.start_time,
        endTime: row.end_time,
      };
    },
  );
}

export async function listClosures(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
): Promise<readonly ClosureRecord[]> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        branch_id: string;
        resource_id: string | null;
        start_at: Date;
        end_at: Date;
        reason: string;
      }>(
        `SELECT id, branch_id, resource_id, start_at, end_at, reason
       FROM core.closures
       WHERE branch_id = $1
       ORDER BY start_at ASC`,
        [branchId],
      );

      return res.rows.map((r) => ({
        id: r.id,
        branchId: r.branch_id,
        resourceId: r.resource_id,
        startAt: r.start_at.toISOString(),
        endAt: r.end_at.toISOString(),
        reason: r.reason,
      }));
    },
  );
}

export async function createClosure(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId: string,
  input: CreateClosureInput,
  meta: CoreAuditMeta,
): Promise<ClosureRecord> {
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        branch_id: string;
        resource_id: string | null;
        start_at: Date;
        end_at: Date;
        reason: string;
      }>(
        `INSERT INTO core.closures (tenant_id, branch_id, resource_id, start_at, end_at, reason)
       VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, $6)
       RETURNING id, branch_id, resource_id, start_at, end_at, reason`,
        [
          actor.tenantId,
          branchId,
          input.resourceId ?? null,
          input.startAt,
          input.endAt,
          input.reason,
        ],
      );

      const row = res.rows[0];
      if (!row) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.closure.created',
        targetType: 'closure',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          branchId,
          startAt: row.start_at.toISOString(),
          endAt: row.end_at.toISOString(),
        },
      });

      return {
        id: row.id,
        branchId: row.branch_id,
        resourceId: row.resource_id,
        startAt: row.start_at.toISOString(),
        endAt: row.end_at.toISOString(),
        reason: row.reason,
      };
    },
  );
}
