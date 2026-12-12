import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { SUPPORTED_CURRENCIES, type CurrencyCode, type Money } from '@/shared/kernel/money';

export const createServiceSchema = z.object({
  code: z.string().regex(/^[a-z0-9][a-z0-9_-]{1,49}$/),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(500).default(''),
  status: z.enum(['draft', 'published']).default('draft'),
  durationMinutes: z.number().int().min(1).max(480),
  bufferBeforeMinutes: z.number().int().min(0).max(120).default(0),
  bufferAfterMinutes: z.number().int().min(0).max(120).default(0),
  price: z.object({
    amount: z.number().int().min(0),
    currency: z.enum(SUPPORTED_CURRENCIES),
  }),
  branchIds: z.array(z.string().uuid()).default([]),
});

export const createServiceVersionSchema = z.object({
  durationMinutes: z.number().int().min(1).max(480),
  bufferBeforeMinutes: z.number().int().min(0).max(120).default(0),
  bufferAfterMinutes: z.number().int().min(0).max(120).default(0),
  price: z.object({
    amount: z.number().int().min(0),
    currency: z.enum(SUPPORTED_CURRENCIES),
  }),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type CreateServiceVersionInput = z.infer<typeof createServiceVersionSchema>;

export interface ServiceVersionView {
  readonly id: string;
  readonly versionNumber: number;
  readonly durationMinutes: number;
  readonly bufferBeforeMinutes: number;
  readonly bufferAfterMinutes: number;
  readonly price: Money;
  readonly validFrom: string;
  readonly validTo: string | null;
}

export interface ServiceView {
  readonly id: string;
  readonly tenantId: string;
  readonly code: string;
  readonly name: string;
  readonly description: string;
  readonly status: 'draft' | 'published' | 'archived';
  readonly activeVersion: ServiceVersionView;
  readonly enabledBranchIds: readonly string[];
}

export interface CatalogAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

export async function listServices(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<readonly ServiceView[]> {
  // Read-only: catalog managers, and POS operators who must price service lines (BR-030).
  assertAuthorized(actor, {
    action: actor.permissions.has('catalog.manage') ? 'catalog.manage' : 'sales.write',
    tenantId: actor.tenantId,
  });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{
        id: string;
        tenant_id: string;
        code: string;
        name: string;
        description: string;
        status: 'draft' | 'published' | 'archived';
        version_id: string;
        version_number: number;
        duration_minutes: number;
        buffer_before_minutes: number;
        buffer_after_minutes: number;
        price_minor: string;
        currency: CurrencyCode;
        valid_from: Date;
        valid_to: Date | null;
        enabled_branch_ids: string[];
      }>(
        `SELECT
         s.id,
         s.tenant_id,
         s.code,
         s.name,
         s.description,
         s.status,
         sv.id AS version_id,
         sv.version_number,
         sv.duration_minutes,
         sv.buffer_before_minutes,
         sv.buffer_after_minutes,
         sv.price_minor::text,
         sv.currency,
         sv.valid_from,
         sv.valid_to,
         COALESCE(
           ARRAY(
             SELECT sb.branch_id::text
             FROM catalog.service_branches sb
             WHERE sb.tenant_id = s.tenant_id
               AND sb.service_id = s.id
               AND sb.enabled = true
             ORDER BY sb.branch_id
           ),
           ARRAY[]::text[]
         ) AS enabled_branch_ids
       FROM catalog.services s
       JOIN catalog.service_versions sv
         ON sv.tenant_id = s.tenant_id
        AND sv.service_id = s.id
        AND sv.valid_to IS NULL
       WHERE s.deleted_at IS NULL
       ORDER BY s.created_at ASC, s.id ASC`,
      );

      return res.rows.map((r) => ({
        id: r.id,
        tenantId: r.tenant_id,
        code: r.code,
        name: r.name,
        description: r.description,
        status: r.status,
        activeVersion: {
          id: r.version_id,
          versionNumber: r.version_number,
          durationMinutes: r.duration_minutes,
          bufferBeforeMinutes: r.buffer_before_minutes,
          bufferAfterMinutes: r.buffer_after_minutes,
          price: { amount: Number(r.price_minor), currency: r.currency },
          validFrom: r.valid_from.toISOString(),
          validTo: r.valid_to ? r.valid_to.toISOString() : null,
        },
        enabledBranchIds: r.enabled_branch_ids,
      }));
    },
  );
}

/**
 * Creates a logical service + initial immutable version 1 + branch enablements (FR-003, BR-004).
 */
export async function createService(
  pool: Pool,
  actor: VerifiedActorContext,
  input: CreateServiceInput,
  meta: CatalogAuditMeta,
): Promise<ServiceView> {
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });

  const uniqueBranchIds = [...new Set(input.branchIds)];
  // BR-004: publishable service requires at least one enabled branch
  if (input.status === 'published' && uniqueBranchIds.length === 0) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'branchIds',
          issue: 'A published service must have at least one enabled branch (BR-004).',
        },
      ],
    });
  }

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const svcRes = await client.query<{
        id: string;
        tenant_id: string;
        code: string;
        name: string;
        description: string;
        status: 'draft' | 'published' | 'archived';
      }>(
        `INSERT INTO catalog.services (tenant_id, code, name, description, status)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, tenant_id, code, name, description, status`,
        [actor.tenantId, input.code, input.name, input.description, input.status],
      );
      const svc = svcRes.rows[0];
      if (!svc) {
        throw new AppError('INTERNAL_ERROR');
      }

      const verRes = await client.query<{
        id: string;
        version_number: number;
        duration_minutes: number;
        buffer_before_minutes: number;
        buffer_after_minutes: number;
        price_minor: string;
        currency: CurrencyCode;
        valid_from: Date;
      }>(
        `INSERT INTO catalog.service_versions (
         tenant_id, service_id, version_number, duration_minutes,
         buffer_before_minutes, buffer_after_minutes, price_minor, currency
       )
       VALUES ($1, $2, 1, $3, $4, $5, $6, $7)
       RETURNING id, version_number, duration_minutes, buffer_before_minutes,
                 buffer_after_minutes, price_minor::text, currency, valid_from`,
        [
          actor.tenantId,
          svc.id,
          input.durationMinutes,
          input.bufferBeforeMinutes,
          input.bufferAfterMinutes,
          input.price.amount,
          input.price.currency,
        ],
      );
      const ver = verRes.rows[0];
      if (!ver) {
        throw new AppError('INTERNAL_ERROR');
      }

      for (const branchId of uniqueBranchIds) {
        await client.query(
          `INSERT INTO catalog.service_branches (tenant_id, service_id, branch_id, enabled)
         VALUES ($1, $2, $3, true)`,
          [actor.tenantId, svc.id, branchId],
        );
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'catalog.service.created',
        targetType: 'service',
        targetId: svc.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          code: svc.code,
          status: svc.status,
          versionNumber: 1,
          priceMinor: input.price.amount,
          currency: input.price.currency,
        },
      });

      return {
        id: svc.id,
        tenantId: svc.tenant_id,
        code: svc.code,
        name: svc.name,
        description: svc.description,
        status: svc.status,
        activeVersion: {
          id: ver.id,
          versionNumber: ver.version_number,
          durationMinutes: ver.duration_minutes,
          bufferBeforeMinutes: ver.buffer_before_minutes,
          bufferAfterMinutes: ver.buffer_after_minutes,
          price: { amount: Number(ver.price_minor), currency: ver.currency },
          validFrom: ver.valid_from.toISOString(),
          validTo: null,
        },
        enabledBranchIds: uniqueBranchIds,
      };
    },
  );
}

/**
 * Supersedes the active service version with a new immutable version (BR-005).
 * Historical snapshots are never mutated.
 */
export async function createServiceVersion(
  pool: Pool,
  actor: VerifiedActorContext,
  serviceId: string,
  input: CreateServiceVersionInput,
  meta: CatalogAuditMeta,
): Promise<ServiceVersionView> {
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const currentRes = await client.query<{
        id: string;
        version_number: number;
        valid_from: Date;
      }>(
        `SELECT id, version_number, valid_from
       FROM catalog.service_versions
       WHERE service_id = $1 AND valid_to IS NULL
       FOR UPDATE`,
        [serviceId],
      );

      const current = currentRes.rows[0];
      if (!current) {
        throw new AppError('NOT_FOUND');
      }

      const effectiveNow = new Date(
        Math.max(Date.now(), current.valid_from.getTime() + 1),
      ).toISOString();

      await client.query(
        `UPDATE catalog.service_versions SET valid_to = $1::timestamptz WHERE id = $2`,
        [effectiveNow, current.id],
      );

      const nextVersionNumber = current.version_number + 1;
      const insertedRes = await client.query<{
        id: string;
        version_number: number;
        duration_minutes: number;
        buffer_before_minutes: number;
        buffer_after_minutes: number;
        price_minor: string;
        currency: CurrencyCode;
        valid_from: Date;
      }>(
        `INSERT INTO catalog.service_versions (
         tenant_id, service_id, version_number, duration_minutes,
         buffer_before_minutes, buffer_after_minutes, price_minor, currency, valid_from
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz)
       RETURNING id, version_number, duration_minutes, buffer_before_minutes,
                 buffer_after_minutes, price_minor::text, currency, valid_from`,
        [
          actor.tenantId,
          serviceId,
          nextVersionNumber,
          input.durationMinutes,
          input.bufferBeforeMinutes,
          input.bufferAfterMinutes,
          input.price.amount,
          input.price.currency,
          effectiveNow,
        ],
      );

      const next = insertedRes.rows[0];
      if (!next) {
        throw new AppError('INTERNAL_ERROR');
      }

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'catalog.service_version.created',
        targetType: 'service',
        targetId: serviceId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          versionNumber: nextVersionNumber,
          priceMinor: input.price.amount,
          currency: input.price.currency,
          durationMinutes: input.durationMinutes,
        },
      });

      return {
        id: next.id,
        versionNumber: next.version_number,
        durationMinutes: next.duration_minutes,
        bufferBeforeMinutes: next.buffer_before_minutes,
        bufferAfterMinutes: next.buffer_after_minutes,
        price: { amount: Number(next.price_minor), currency: next.currency },
        validFrom: next.valid_from.toISOString(),
        validTo: null,
      };
    },
  );
}

export async function assignResourceSkill(
  pool: Pool,
  actor: VerifiedActorContext,
  input: { readonly resourceId: string; readonly serviceId: string },
  meta: CatalogAuditMeta,
): Promise<void> {
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await client.query(
        `INSERT INTO catalog.resource_skills (tenant_id, resource_id, service_id)
       VALUES ($1, $2, $3)
       ON CONFLICT (tenant_id, resource_id, service_id) DO NOTHING`,
        [actor.tenantId, input.resourceId, input.serviceId],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'catalog.resource_skill.assigned',
        targetType: 'resource',
        targetId: input.resourceId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { serviceId: input.serviceId },
      });
    },
  );
}
