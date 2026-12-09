import { z } from 'zod';

/**
 * Operations explicitly permitted in the limited offline queue (FR-016, BR-064, OFFLINE_ARCHITECTURE.md §1).
 */
export const ALLOWED_OFFLINE_OPERATIONS = [
  'appointment.check_in',
  'customer.note_non_sensitive',
  'sale.draft_create',
] as const;

export type AllowedOfflineOperation = (typeof ALLOWED_OFFLINE_OPERATIONS)[number];

/**
 * Operations strictly prohibited offline (BR-064):
 * confirming/rescheduling appointments, remote payment capture, closing/reconciling cash,
 * approving/paying commissions, changing permissions, or exporting data.
 */
export const PROHIBITED_OFFLINE_OPERATIONS: ReadonlySet<string> = new Set([
  'appointment.confirm',
  'appointment.reschedule',
  'payment.capture',
  'cash.close',
  'cash.reconcile',
  'commission.approve',
  'commission.pay',
  'iam.change_permissions',
  'customer.export',
  'report.export',
]);

export const MAX_SYNC_PUSH_BATCH_SIZE = 50;

/**
 * Canonical offline command envelope (OFFLINE_ARCHITECTURE.md §3, BR-065).
 */
export const offlineCommandSchema = z.object({
  operationId: z.string().uuid(),
  type: z.string().trim().min(3).max(80),
  entityId: z.string().uuid(),
  baseVersion: z.number().int().min(0),
  payload: z.record(z.string(), z.unknown()).default({}),
  deviceId: z.string().uuid(),
  createdAt: z.string().min(10),
  dependsOnOperationIds: z.array(z.string().uuid()).max(10).default([]),
});

export const syncPushBatchSchema = z.object({
  commands: z.array(offlineCommandSchema).min(1).max(MAX_SYNC_PUSH_BATCH_SIZE),
});

export type OfflineCommand = z.infer<typeof offlineCommandSchema>;
export type SyncPushBatchInput = z.infer<typeof syncPushBatchSchema>;

export type SyncCommandOutcome =
  'accepted' | 'already_applied' | 'conflict' | 'validation_error' | 'forbidden' | 'retryable';

export interface SyncCommandResult {
  readonly operationId: string;
  readonly outcome: SyncCommandOutcome;
  readonly serverVersion: number | null;
  readonly detail: string | null;
}

export function isAllowedOfflineOperation(opType: string): opType is AllowedOfflineOperation {
  return (ALLOWED_OFFLINE_OPERATIONS as readonly string[]).includes(opType);
}

/**
 * Encodes/decodes opaque sync pull cursor (base64url ISO timestamp).
 */
export function encodeSyncCursor(timestampIso: string): string {
  return Buffer.from(JSON.stringify({ ts: timestampIso }), 'utf8').toString('base64url');
}

export function decodeSyncCursor(cursor: string | null | undefined): string {
  if (!cursor) {
    return '1970-01-01T00:00:00.000Z';
  }
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      ts?: unknown;
    };
    if (typeof parsed.ts === 'string' && !Number.isNaN(new Date(parsed.ts).getTime())) {
      return new Date(parsed.ts).toISOString();
    }
  } catch {
    // Fall through to epoch on invalid cursor
  }
  return '1970-01-01T00:00:00.000Z';
}

export type ConflictPolicyDecision =
  | 'explicit_user_resolution'
  | 'server_wins_reselect_slot'
  | 'invalid_state_transition'
  | 'discard_local_keep_receipt';

/**
 * Conflict resolution policy table (OFFLINE_ARCHITECTURE.md §5, BR-066).
 * NEVER returns last-write-wins for critical entities.
 */
export function resolveConflictPolicy(
  category: 'appointment_slot' | 'check_in_state' | 'money_or_inventory' | 'deleted_or_revoked',
): ConflictPolicyDecision {
  switch (category) {
    case 'appointment_slot':
      return 'server_wins_reselect_slot';
    case 'check_in_state':
      return 'invalid_state_transition';
    case 'money_or_inventory':
      return 'explicit_user_resolution';
    case 'deleted_or_revoked':
      return 'discard_local_keep_receipt';
  }
}
