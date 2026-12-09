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

export {
  ALLOWED_OFFLINE_OPERATIONS,
  MAX_SYNC_PUSH_BATCH_SIZE,
  PROHIBITED_OFFLINE_OPERATIONS,
  decodeSyncCursor,
  encodeSyncCursor,
  isAllowedOfflineOperation,
  offlineCommandSchema,
  resolveConflictPolicy,
  syncPushBatchSchema,
  type AllowedOfflineOperation,
  type ConflictPolicyDecision,
  type OfflineCommand,
  type SyncCommandOutcome,
  type SyncCommandResult,
  type SyncPushBatchInput,
} from './domain/offline-sync';

export {
  AGENDA_CACHE_TTL_MS,
  CATALOG_CACHE_TTL_MS,
  OfflineQueueController,
  type CachedOfflineRecord,
  type QueuedCommandEntry,
} from './domain/offline-queue';

export {
  pullSyncChanges,
  pushSyncBatch,
  type SyncAuditMeta,
  type SyncChangeItem,
  type SyncPullResponse,
} from './application/sync-service';
