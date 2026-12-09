import type { Pool } from 'pg';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import type { RequestId } from '@/shared/kernel/ids';
import {
  PROHIBITED_OFFLINE_OPERATIONS,
  decodeSyncCursor,
  encodeSyncCursor,
  isAllowedOfflineOperation,
  resolveConflictPolicy,
  type OfflineCommand,
  type SyncCommandResult,
} from '../domain/offline-sync';
import { recordAuditEvent } from './audit-service';

export interface SyncChangeItem {
  readonly entity: 'branch' | 'service' | 'appointment';
  readonly id: string;
  readonly serverVersion: number;
  readonly tombstone: boolean;
  readonly updatedAt: string;
  readonly data: Readonly<Record<string, unknown>> | null;
}

export interface SyncPullResponse {
  readonly changes: readonly SyncChangeItem[];
  readonly nextCursor: string;
  readonly hasMore: boolean;
}

export interface SyncAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

/**
 * Pulls ordered, minimal non-sensitive changes & tombstones since opaque cursor (FR-016, OFFLINE_ARCHITECTURE.md §4).
 */
export async function pullSyncChanges(
  pool: Pool,
  actor: VerifiedActorContext,
  params: { readonly cursor?: string | null; readonly limit?: number },
): Promise<SyncPullResponse> {
  assertAuthorized(actor, { action: 'offline.sync', tenantId: actor.tenantId });

  const sinceIso = decodeSyncCursor(params.cursor);
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 100);

  return withTenantTransaction(
    pool,
    {
      tenantId: actor.tenantId,
      userId: actor.userId,
      ...(actor.branchId ? { branchId: actor.branchId } : {}),
    },
    async (client) => {
      const branches = await client.query<{
        id: string;
        code: string;
        name: string;
        time_zone: string;
        currency: string;
        status: string;
        deleted_at: Date | null;
        updated_at: Date;
      }>(
        `SELECT id, code, name, time_zone, currency, status, deleted_at, updated_at
         FROM core.branches
         WHERE tenant_id = $1 AND updated_at > $2
         ORDER BY updated_at ASC
         LIMIT $3`,
        [actor.tenantId, sinceIso, limit],
      );

      const appts = await client.query<{
        id: string;
        branch_id: string;
        status: string;
        start_at: Date;
        end_at: Date;
        version: number;
        updated_at: Date;
      }>(
        `SELECT id, branch_id, status, start_at, end_at, version, updated_at
         FROM booking.appointments
         WHERE tenant_id = $1
           AND updated_at > $2
           AND ($3::uuid IS NULL OR branch_id = $3::uuid)
         ORDER BY updated_at ASC
         LIMIT $4`,
        [actor.tenantId, sinceIso, actor.branchId ?? null, limit],
      );

      const items: SyncChangeItem[] = [
        ...branches.rows.map((b) => ({
          entity: 'branch' as const,
          id: b.id,
          serverVersion: 1,
          tombstone: b.deleted_at !== null || b.status !== 'active',
          updatedAt: b.updated_at.toISOString(),
          data:
            b.deleted_at !== null
              ? null
              : {
                  code: b.code,
                  name: b.name,
                  timeZone: b.time_zone,
                  currency: b.currency,
                  status: b.status,
                },
        })),
        ...appts.rows.map((a) => ({
          entity: 'appointment' as const,
          id: a.id,
          serverVersion: a.version,
          tombstone: a.status === 'cancelled' || a.status === 'expired',
          updatedAt: a.updated_at.toISOString(),
          data: {
            branchId: a.branch_id,
            status: a.status,
            startAt: a.start_at.toISOString(),
            endAt: a.end_at.toISOString(),
          },
        })),
      ].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));

      const sliced = items.slice(0, limit);
      const lastTs = sliced.at(-1)?.updatedAt ?? sinceIso;

      return {
        changes: sliced,
        nextCursor: encodeSyncCursor(lastTs),
        hasMore: items.length > limit,
      };
    },
  );
}

/**
 * Processes a bounded batch of offline commands idempotently with explicit server conflict
 * detection and transactional outbox recording (FR-016, BR-064..BR-066).
 */
export async function pushSyncBatch(
  pool: Pool,
  actor: VerifiedActorContext,
  commands: readonly OfflineCommand[],
  meta: SyncAuditMeta,
): Promise<{ readonly results: readonly SyncCommandResult[] }> {
  assertAuthorized(actor, { action: 'offline.sync', tenantId: actor.tenantId });

  const results: SyncCommandResult[] = [];

  for (const cmd of commands) {
    const result = await withTenantTransaction(
      pool,
      {
        tenantId: actor.tenantId,
        userId: actor.userId,
        ...(actor.branchId ? { branchId: actor.branchId } : {}),
      },
      async (client): Promise<SyncCommandResult> => {
        // 1. Idempotency check by (tenant_id, operation_id) (BR-065)
        const existingRes = await client.query<{
          outcome: SyncCommandResult['outcome'];
          server_version: number | null;
          conflict_detail: string | null;
        }>(
          `SELECT outcome, server_version, conflict_detail
           FROM audit.sync_operations
           WHERE tenant_id = $1 AND operation_id = $2
           LIMIT 1`,
          [actor.tenantId, cmd.operationId],
        );
        const existing = existingRes.rows[0];
        if (existing) {
          return {
            operationId: cmd.operationId,
            outcome: existing.outcome === 'accepted' ? 'already_applied' : existing.outcome,
            serverVersion: existing.server_version,
            detail: existing.conflict_detail,
          };
        }

        // 2. Enforce BR-064: prohibited offline operations are rejected
        if (PROHIBITED_OFFLINE_OPERATIONS.has(cmd.type) || !isAllowedOfflineOperation(cmd.type)) {
          const detail = `Operation '${cmd.type}' is prohibited offline (BR-064).`;
          await client.query(
            `INSERT INTO audit.sync_operations (
               tenant_id, operation_id, actor_user_id, device_id, operation_type,
               entity_id, base_version, outcome, server_version, conflict_detail
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'forbidden', NULL, $8)`,
            [
              actor.tenantId,
              cmd.operationId,
              actor.userId,
              cmd.deviceId,
              cmd.type,
              cmd.entityId,
              cmd.baseVersion,
              detail,
            ],
          );
          return {
            operationId: cmd.operationId,
            outcome: 'forbidden',
            serverVersion: null,
            detail,
          };
        }

        // 3. Process allowed operation types
        if (cmd.type === 'appointment.check_in') {
          if (!actor.permissions.has('booking.write')) {
            return {
              operationId: cmd.operationId,
              outcome: 'forbidden',
              serverVersion: null,
              detail: 'Missing booking.write permission.',
            };
          }

          const apptRes = await client.query<{
            id: string;
            status: string;
            version: number;
          }>(
            `SELECT id, status, version
             FROM booking.appointments
             WHERE tenant_id = $1 AND id = $2
             FOR UPDATE`,
            [actor.tenantId, cmd.entityId],
          );
          const appt = apptRes.rows[0];
          if (!appt) {
            const policy = resolveConflictPolicy('deleted_or_revoked');
            const detail = `Appointment not found; policy=${policy}`;
            await client.query(
              `INSERT INTO audit.sync_operations (
                 tenant_id, operation_id, actor_user_id, device_id, operation_type,
                 entity_id, base_version, outcome, server_version, conflict_detail
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, 'conflict', NULL, $8)`,
              [
                actor.tenantId,
                cmd.operationId,
                actor.userId,
                cmd.deviceId,
                cmd.type,
                cmd.entityId,
                cmd.baseVersion,
                detail,
              ],
            );
            return {
              operationId: cmd.operationId,
              outcome: 'conflict',
              serverVersion: null,
              detail,
            };
          }

          // BR-066: Never last-write-wins; reject stale baseVersion or invalid state transition explicitly
          if (appt.version !== cmd.baseVersion || appt.status !== 'confirmed') {
            const policy = resolveConflictPolicy('check_in_state');
            const detail = `Conflict (policy=${policy}): server version=${appt.version}, status=${appt.status}, client baseVersion=${cmd.baseVersion}`;
            await client.query(
              `INSERT INTO audit.sync_operations (
                 tenant_id, operation_id, actor_user_id, device_id, operation_type,
                 entity_id, base_version, outcome, server_version, conflict_detail
               )
               VALUES ($1, $2, $3, $4, $5, $6, $7, 'conflict', $8, $9)`,
              [
                actor.tenantId,
                cmd.operationId,
                actor.userId,
                cmd.deviceId,
                cmd.type,
                cmd.entityId,
                cmd.baseVersion,
                appt.version,
                detail,
              ],
            );
            return {
              operationId: cmd.operationId,
              outcome: 'conflict',
              serverVersion: appt.version,
              detail,
            };
          }

          const newVersion = appt.version + 1;
          await client.query(
            `UPDATE booking.appointments
             SET status = 'checked_in', version = $3
             WHERE tenant_id = $1 AND id = $2`,
            [actor.tenantId, appt.id, newVersion],
          );

          await client.query(
            `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, status)
             VALUES ($1, 'booking.appointment.checked_in_offline', $2::jsonb, $3, 'pending')`,
            [
              actor.tenantId,
              JSON.stringify({
                appointmentId: appt.id,
                operationId: cmd.operationId,
                deviceId: cmd.deviceId,
                serverVersion: newVersion,
              }),
              meta.requestId,
            ],
          );

          await client.query(
            `INSERT INTO audit.sync_operations (
               tenant_id, operation_id, actor_user_id, device_id, operation_type,
               entity_id, base_version, outcome, server_version, conflict_detail
             )
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, NULL)`,
            [
              actor.tenantId,
              cmd.operationId,
              actor.userId,
              cmd.deviceId,
              cmd.type,
              cmd.entityId,
              cmd.baseVersion,
              newVersion,
            ],
          );

          await recordAuditEvent(client, {
            tenantId: actor.tenantId,
            actorUserId: actor.userId,
            action: 'sync.appointment.check_in',
            targetType: 'appointment',
            targetId: appt.id,
            outcome: 'success',
            requestId: meta.requestId,
            clientIp: meta.clientIp ?? null,
            metadata: {
              operationId: cmd.operationId,
              deviceId: cmd.deviceId,
              serverVersion: newVersion,
            },
          });

          return {
            operationId: cmd.operationId,
            outcome: 'accepted',
            serverVersion: newVersion,
            detail: null,
          };
        }

        // Non-sensitive note or draft sale recorded idempotently for server workflow
        const nextVer = cmd.baseVersion + 1;
        await client.query(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, status)
           VALUES ($1, $2, $3::jsonb, $4, 'pending')`,
          [
            actor.tenantId,
            `sync.${cmd.type}`,
            JSON.stringify({
              operationId: cmd.operationId,
              entityId: cmd.entityId,
              deviceId: cmd.deviceId,
            }),
            meta.requestId,
          ],
        );

        await client.query(
          `INSERT INTO audit.sync_operations (
             tenant_id, operation_id, actor_user_id, device_id, operation_type,
             entity_id, base_version, outcome, server_version, conflict_detail
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'accepted', $8, NULL)`,
          [
            actor.tenantId,
            cmd.operationId,
            actor.userId,
            cmd.deviceId,
            cmd.type,
            cmd.entityId,
            cmd.baseVersion,
            nextVer,
          ],
        );

        return {
          operationId: cmd.operationId,
          outcome: 'accepted',
          serverVersion: nextVer,
          detail: null,
        };
      },
    );

    results.push(result);
  }

  return { results };
}
