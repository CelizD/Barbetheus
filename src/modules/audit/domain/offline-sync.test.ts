import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AppError } from '@/shared/http/errors';
import { CATALOG_CACHE_TTL_MS, OfflineQueueController } from './offline-queue';
import {
  PROHIBITED_OFFLINE_OPERATIONS,
  decodeSyncCursor,
  encodeSyncCursor,
  isAllowedOfflineOperation,
  resolveConflictPolicy,
} from './offline-sync';

describe('Phase 14 Offline & Sync Domain (FR-016, BR-064..BR-066)', () => {
  it('enforces BR-064 allow/prohibit lists and never uses last-write-wins for conflicts (BR-066)', () => {
    expect(isAllowedOfflineOperation('appointment.check_in')).toBe(true);
    expect(isAllowedOfflineOperation('customer.note_non_sensitive')).toBe(true);
    expect(isAllowedOfflineOperation('sale.draft_create')).toBe(true);

    expect(isAllowedOfflineOperation('appointment.confirm')).toBe(false);
    expect(PROHIBITED_OFFLINE_OPERATIONS.has('payment.capture')).toBe(true);
    expect(PROHIBITED_OFFLINE_OPERATIONS.has('cash.close')).toBe(true);

    expect(resolveConflictPolicy('appointment_slot')).toBe('server_wins_reselect_slot');
    expect(resolveConflictPolicy('check_in_state')).toBe('invalid_state_transition');
    expect(resolveConflictPolicy('money_or_inventory')).toBe('explicit_user_resolution');
    expect(resolveConflictPolicy('deleted_or_revoked')).toBe('discard_local_keep_receipt');
  });

  it('encodes and decodes opaque sync cursors safely', () => {
    const ts = '2026-06-01T12:30:00.000Z';
    const cursor = encodeSyncCursor(ts);
    expect(decodeSyncCursor(cursor)).toBe(ts);
    expect(decodeSyncCursor(null)).toBe('1970-01-01T00:00:00.000Z');
    expect(decodeSyncCursor('not-valid-base64!!!')).toBe('1970-01-01T00:00:00.000Z');
  });

  it('enforces user+tenant isolation, prohibited cache entities, TTL eviction, DAG order, and revocation purge', () => {
    const ctrl = new OfflineQueueController();
    const now = new Date('2026-06-01T10:00:00.000Z');

    // Prohibited entities (tokens, secrets, payment payloads, sensitive notes) cannot be cached
    expect(() =>
      ctrl.putCachedRecord(
        'u1',
        {
          tenantId: 't1',
          branchId: null,
          entity: 'bearer_token',
          id: 'tok-1',
          serverVersion: 1,
          payload: { token: 'secret' },
          updatedAt: now.toISOString(),
        },
        now,
      ),
    ).toThrow(AppError);

    // Cache catalog item (24h TTL) and verify tenant isolation + TTL expiry
    ctrl.putCachedRecord(
      'u1',
      {
        tenantId: 't1',
        branchId: null,
        entity: 'catalog',
        id: 'svc-1',
        serverVersion: 1,
        payload: { name: 'Corte' },
        updatedAt: now.toISOString(),
      },
      now,
    );
    expect(ctrl.getCachedRecords('u1', 't1', now)).toHaveLength(1);
    expect(ctrl.getCachedRecords('u1', 't2', now)).toHaveLength(0);

    const after25h = new Date(now.getTime() + CATALOG_CACHE_TTL_MS + 3_600_000);
    expect(ctrl.getCachedRecords('u1', 't1', after25h)).toHaveLength(0);

    // DAG command ordering: op2 depends on op1
    const op1 = randomUUID();
    const op2 = randomUUID();
    const deviceId = randomUUID();
    const entityId = randomUUID();

    ctrl.enqueueCommand('u1', 't1', {
      operationId: op1,
      type: 'appointment.check_in',
      entityId,
      baseVersion: 1,
      payload: {},
      deviceId,
      createdAt: now.toISOString(),
      dependsOnOperationIds: [],
    });
    ctrl.enqueueCommand('u1', 't1', {
      operationId: op2,
      type: 'customer.note_non_sensitive',
      entityId,
      baseVersion: 2,
      payload: { content: 'Prefiere tijera' },
      deviceId,
      createdAt: now.toISOString(),
      dependsOnOperationIds: [op1],
    });

    // Only op1 is ready before op1 is accepted
    expect(ctrl.getReadyCommands('u1', 't1').map((c) => c.operationId)).toEqual([op1]);

    ctrl.applyServerOutcome('u1', 't1', op1, 'accepted', 2, null);
    expect(ctrl.getReadyCommands('u1', 't1').map((c) => c.operationId)).toEqual([op2]);

    // Prohibited command cannot even be enqueued
    expect(() =>
      ctrl.enqueueCommand('u1', 't1', {
        operationId: randomUUID(),
        type: 'payment.capture',
        entityId,
        baseVersion: 1,
        payload: {},
        deviceId,
        createdAt: now.toISOString(),
        dependsOnOperationIds: [],
      }),
    ).toThrow(AppError);

    // Purge on logout / revocation clears cache, queue, and cursor
    ctrl.setCursor('u1', 't1', encodeSyncCursor(now.toISOString()));
    expect(ctrl.getCursor('u1', 't1')).toBeTruthy();
    ctrl.purgePartition('u1', 't1');
    expect(ctrl.getCursor('u1', 't1')).toBeNull();
    expect(ctrl.getReadyCommands('u1', 't1')).toHaveLength(0);
  });
});
