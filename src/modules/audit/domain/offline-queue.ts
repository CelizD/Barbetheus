import { AppError } from '@/shared/http/errors';
import {
  isAllowedOfflineOperation,
  type OfflineCommand,
  type SyncCommandOutcome,
} from './offline-sync';

export const AGENDA_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days (OFFLINE_ARCHITECTURE.md §2)
export const CATALOG_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours (OFFLINE_ARCHITECTURE.md §2)

const PROHIBITED_CACHE_ENTITIES: ReadonlySet<string> = new Set([
  'auth_token',
  'bearer_token',
  'payment_payload',
  'audit_event',
  'sensitive_note',
  'secret',
]);

export interface CachedOfflineRecord {
  readonly tenantId: string;
  readonly branchId: string | null;
  readonly entity: string;
  readonly id: string;
  readonly serverVersion: number;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export interface QueuedCommandEntry {
  readonly command: OfflineCommand;
  readonly status: 'queued' | 'sending' | 'accepted' | 'rejected' | 'conflict' | 'retryable';
  readonly serverVersion: number | null;
  readonly detail: string | null;
}

/**
 * Deterministic client-side offline cache & DAG command queue controller (FR-016, OFFLINE_ARCHITECTURE.md §2-4).
 * Enforces user+tenant partitioning, TTL expiration, zero caching of tokens/secrets/PII notes,
 * DAG dependency ordering, and immediate purge on logout/revocation/tenant switch.
 */
export class OfflineQueueController {
  private readonly caches = new Map<string, Map<string, CachedOfflineRecord>>();
  private readonly queues = new Map<string, Map<string, QueuedCommandEntry>>();
  private readonly cursors = new Map<string, string>();

  private partitionKey(userId: string, tenantId: string): string {
    return `${userId}:${tenantId}`;
  }

  public putCachedRecord(
    userId: string,
    record: Omit<CachedOfflineRecord, 'expiresAt'> & { readonly ttlMs?: number },
    now: Date = new Date(),
  ): void {
    if (PROHIBITED_CACHE_ENTITIES.has(record.entity)) {
      throw new AppError('FORBIDDEN', {
        details: [
          {
            field: 'entity',
            issue: `Entity '${record.entity}' is prohibited in offline cache (OFFLINE_ARCHITECTURE.md §2).`,
          },
        ],
      });
    }

    const defaultTtl = record.entity === 'catalog' ? CATALOG_CACHE_TTL_MS : AGENDA_CACHE_TTL_MS;
    const ttlMs = record.ttlMs ?? defaultTtl;
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const key = this.partitionKey(userId, record.tenantId);

    let store = this.caches.get(key);
    if (!store) {
      store = new Map();
      this.caches.set(key, store);
    }
    store.set(`${record.entity}:${record.id}`, {
      tenantId: record.tenantId,
      branchId: record.branchId,
      entity: record.entity,
      id: record.id,
      serverVersion: record.serverVersion,
      payload: record.payload,
      updatedAt: record.updatedAt,
      expiresAt,
    });
  }

  public getCachedRecords(
    userId: string,
    tenantId: string,
    now: Date = new Date(),
  ): readonly CachedOfflineRecord[] {
    const key = this.partitionKey(userId, tenantId);
    const store = this.caches.get(key);
    if (!store) {
      return [];
    }
    const nowMs = now.getTime();
    const valid: CachedOfflineRecord[] = [];
    for (const [recordKey, rec] of store.entries()) {
      if (new Date(rec.expiresAt).getTime() <= nowMs) {
        store.delete(recordKey);
      } else {
        valid.push(rec);
      }
    }
    return valid;
  }

  public enqueueCommand(userId: string, tenantId: string, command: OfflineCommand): void {
    if (!isAllowedOfflineOperation(command.type)) {
      throw new AppError('FORBIDDEN', {
        details: [
          {
            field: 'type',
            issue: `Operation '${command.type}' is prohibited offline (BR-064).`,
          },
        ],
      });
    }

    const key = this.partitionKey(userId, tenantId);
    let q = this.queues.get(key);
    if (!q) {
      q = new Map();
      this.queues.set(key, q);
    }
    if (!q.has(command.operationId)) {
      q.set(command.operationId, {
        command,
        status: 'queued',
        serverVersion: null,
        detail: null,
      });
    }
  }

  /**
   * Returns commands ready to push whose DAG dependencies are already accepted.
   */
  public getReadyCommands(userId: string, tenantId: string): readonly OfflineCommand[] {
    const key = this.partitionKey(userId, tenantId);
    const q = this.queues.get(key);
    if (!q) {
      return [];
    }

    const ready: OfflineCommand[] = [];
    for (const entry of q.values()) {
      if (entry.status !== 'queued' && entry.status !== 'retryable') {
        continue;
      }
      const depsSatisfied = entry.command.dependsOnOperationIds.every((depId) => {
        const dep = q.get(depId);
        return dep?.status === 'accepted';
      });
      if (depsSatisfied) {
        ready.push(entry.command);
      }
    }
    return ready;
  }

  public applyServerOutcome(
    userId: string,
    tenantId: string,
    operationId: string,
    outcome: SyncCommandOutcome,
    serverVersion: number | null,
    detail: string | null,
  ): void {
    const key = this.partitionKey(userId, tenantId);
    const q = this.queues.get(key);
    const existing = q?.get(operationId);
    if (!q || !existing) {
      return;
    }

    const mappedStatus: QueuedCommandEntry['status'] =
      outcome === 'accepted' || outcome === 'already_applied'
        ? 'accepted'
        : outcome === 'conflict'
          ? 'conflict'
          : outcome === 'retryable'
            ? 'retryable'
            : 'rejected';

    q.set(operationId, {
      ...existing,
      status: mappedStatus,
      serverVersion,
      detail,
    });
  }

  public setCursor(userId: string, tenantId: string, cursor: string): void {
    this.cursors.set(this.partitionKey(userId, tenantId), cursor);
  }

  public getCursor(userId: string, tenantId: string): string | null {
    return this.cursors.get(this.partitionKey(userId, tenantId)) ?? null;
  }

  /**
   * Immediately purges all local cache, queue, and cursor data for a user+tenant partition
   * on logout, tenant switch, or server access revocation (OFFLINE_ARCHITECTURE.md §2, §4).
   */
  public purgePartition(userId: string, tenantId: string): void {
    const key = this.partitionKey(userId, tenantId);
    this.caches.delete(key);
    this.queues.delete(key);
    this.cursors.delete(key);
  }
}
