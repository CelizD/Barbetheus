import type { Pool, PoolClient } from 'pg';
import {
  withTenantTransaction,
  type VerifiedDbTenantContext,
} from '@/adapters/postgres/tenant-context';
import type { BranchId, RequestId, TenantId, UserId } from '@/shared/kernel/ids';
import { redactSensitiveData } from '@/shared/observability/logger';

export interface RecordAuditEventInput {
  readonly tenantId: TenantId;
  readonly branchId?: BranchId;
  readonly actorUserId: UserId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly outcome: 'success' | 'denied' | 'failure';
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
  readonly metadata?: Record<string, unknown>;
}

export interface StoredAuditEvent {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly actorUserId: string;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly outcome: 'success' | 'denied' | 'failure';
  readonly requestId: string;
  readonly truncatedIp: string | null;
  readonly metadata: Record<string, unknown>;
  readonly occurredAt: string;
}

/**
 * Truncates client IP addresses before persistence (SECURITY_SPECIFICATION.md §8).
 * IPv4: zeroes last octet (/24). IPv6: preserves first 3 hextets (/48).
 */
export function truncateIpAddress(rawIp?: string | null): string | null {
  if (!rawIp) {
    return null;
  }
  const first = rawIp.split(',')[0]?.trim();
  if (!first) {
    return null;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(first)) {
    const parts = first.split('.');
    return `${parts[0]}.${parts[1]}.${parts[2]}.0/24`;
  }
  if (first.includes(':')) {
    const segments = first.split(':').filter(Boolean);
    const prefix = segments.slice(0, 3).join(':');
    return prefix ? `${prefix}::/48` : '::/48';
  }
  return null;
}

/**
 * Inserts an append-only audit event inside an active tenant transaction (SEC-012).
 */
export async function recordAuditEvent(
  client: PoolClient,
  input: RecordAuditEventInput,
): Promise<string> {
  const safeMetadata = input.metadata
    ? (redactSensitiveData(input.metadata) as Record<string, unknown>)
    : {};
  const truncatedIp = truncateIpAddress(input.clientIp);

  const result = await client.query<{ id: string }>(
    `INSERT INTO audit.events (
       tenant_id,
       branch_id,
       actor_user_id,
       action,
       target_type,
       target_id,
       outcome,
       request_id,
       truncated_ip,
       metadata
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     RETURNING id`,
    [
      input.tenantId,
      input.branchId ?? null,
      input.actorUserId,
      input.action,
      input.targetType,
      input.targetId,
      input.outcome,
      input.requestId,
      truncatedIp,
      JSON.stringify(safeMetadata),
    ],
  );

  const id = result.rows[0]?.id;
  if (!id) {
    throw new Error('Failed to persist audit event.');
  }
  return id;
}

export interface ListAuditEventsOptions {
  readonly limit?: number;
  readonly cursor?: string | null;
}

/**
 * Read-only cursor-paginated audit query (SECURITY_SPECIFICATION.md §8, API_SPECIFICATION.md §3).
 */
export async function listAuditEvents(
  pool: Pool,
  context: VerifiedDbTenantContext,
  options: ListAuditEventsOptions = {},
): Promise<{
  readonly items: readonly StoredAuditEvent[];
  readonly nextCursor: string | null;
  readonly hasMore: boolean;
}> {
  const limit = Math.min(Math.max(options.limit ?? 25, 1), 100);
  const cursorDate = options.cursor ? new Date(options.cursor) : null;
  const hasValidCursor = cursorDate !== null && !Number.isNaN(cursorDate.getTime());

  const rows = await withTenantTransaction(pool, context, async (client) => {
    const query = hasValidCursor
      ? `SELECT id, tenant_id, branch_id, actor_user_id, action, target_type, target_id,
                outcome, request_id, truncated_ip, metadata, occurred_at
         FROM audit.events
         WHERE occurred_at < $1
         ORDER BY occurred_at DESC, id DESC
         LIMIT $2`
      : `SELECT id, tenant_id, branch_id, actor_user_id, action, target_type, target_id,
                outcome, request_id, truncated_ip, metadata, occurred_at
         FROM audit.events
         ORDER BY occurred_at DESC, id DESC
         LIMIT $1`;

    const params = hasValidCursor ? [cursorDate.toISOString(), limit + 1] : [limit + 1];
    const result = await client.query<{
      id: string;
      tenant_id: string;
      branch_id: string | null;
      actor_user_id: string;
      action: string;
      target_type: string;
      target_id: string;
      outcome: 'success' | 'denied' | 'failure';
      request_id: string;
      truncated_ip: string | null;
      metadata: Record<string, unknown>;
      occurred_at: Date;
    }>(query, params);
    return result.rows;
  });

  const hasMore = rows.length > limit;
  const slice = hasMore ? rows.slice(0, limit) : rows;
  const items: StoredAuditEvent[] = slice.map((row) => ({
    id: row.id,
    tenantId: row.tenant_id,
    branchId: row.branch_id,
    actorUserId: row.actor_user_id,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id,
    outcome: row.outcome,
    requestId: row.request_id,
    truncatedIp: row.truncated_ip,
    metadata: row.metadata,
    occurredAt: row.occurred_at.toISOString(),
  }));

  const lastItem = items[items.length - 1];
  return {
    items,
    nextCursor: hasMore && lastItem ? lastItem.occurredAt : null,
    hasMore,
  };
}
