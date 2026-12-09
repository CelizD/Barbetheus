import type { BranchId, RequestId, TenantId, UserId } from '@/shared/kernel/ids';

/**
 * Immutable audit event contract (SECURITY_SPECIFICATION.md §8, SEC-012).
 */
export interface AuditEventRecord {
  readonly actorUserId: UserId;
  readonly tenantId: TenantId;
  readonly branchId?: BranchId;
  readonly action: string;
  readonly targetType: string;
  readonly targetId: string;
  readonly outcome: 'success' | 'denied' | 'failure';
  readonly requestId: RequestId;
  readonly occurredAtUtc: string;
  readonly truncatedIp?: string;
}

export {
  listAuditEvents,
  recordAuditEvent,
  truncateIpAddress,
  type ListAuditEventsOptions,
  type RecordAuditEventInput,
  type StoredAuditEvent,
} from './application/audit-service';
