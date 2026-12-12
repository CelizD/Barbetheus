import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { invalidateQueuedAppointmentMessages } from '@/modules/messaging';
import { assertAuthorized, assertBranchAccess, type VerifiedActorContext } from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import { computeAvailableSlots, signSlotToken, type UtcInterval } from '../domain/availability';
import { assertAppointmentTransition, type AppointmentStatus } from '../domain/state-machine';

export const availabilityQuerySchema = z.object({
  branchId: z.string().uuid(),
  serviceId: z.string().uuid(),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  resourceId: z.string().uuid().optional(),
  slotIncrementMinutes: z.number().int().min(5).max(60).default(15),
});

export const confirmAppointmentSchema = z
  .object({
    branchId: z.string().uuid(),
    resourceId: z.string().uuid(),
    serviceId: z.string().uuid(),
    customerName: z.string().trim().min(1).max(120),
    source: z.enum(['staff', 'public', 'walk_in', 'waitlist']).default('staff'),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    holdId: z.string().uuid().optional(),
    customerId: z.string().uuid().optional(),
  })
  .refine((d) => new Date(d.endAt).getTime() > new Date(d.startAt).getTime(), {
    message: 'endAt must be strictly greater than startAt (DB-003).',
    path: ['endAt'],
  });

export const rescheduleAppointmentSchema = z
  .object({
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    resourceId: z.string().uuid().optional(),
    /** Optimistic concurrency token (ETag / If-Match). Required by the HTTP route. */
    expectedVersion: z.number().int().min(1).optional(),
  })
  .refine((d) => new Date(d.endAt).getTime() > new Date(d.startAt).getTime(), {
    message: 'endAt must be strictly greater than startAt (DB-003).',
    path: ['endAt'],
  });

export const cancelAppointmentSchema = z.object({
  reason: z.string().trim().min(2).max(240),
});

export type AvailabilityQueryInput = z.infer<typeof availabilityQuerySchema>;
export type ConfirmAppointmentInput = z.infer<typeof confirmAppointmentSchema>;
export type RescheduleAppointmentInput = z.infer<typeof rescheduleAppointmentSchema>;
export type CancelAppointmentInput = z.infer<typeof cancelAppointmentSchema>;

export interface AvailableSlotView {
  readonly resourceId: string;
  readonly resourceName: string;
  readonly serviceId: string;
  readonly serviceVersionId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly slotToken: string;
}

export interface AppointmentView {
  readonly id: string;
  readonly tenantId: string;
  readonly branchId: string;
  readonly resourceId: string;
  readonly customerName: string;
  readonly source: 'staff' | 'public' | 'walk_in' | 'waitlist';
  readonly status: AppointmentStatus;
  readonly startAt: string;
  readonly endAt: string;
  readonly version: number;
  readonly priceMinor: number;
  readonly currency: CurrencyCode;
}

export interface BookingCommandMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

function buildUtcWindowForDay(dateYmd: string, startTime: string, endTime: string): UtcInterval {
  const startIso = `${dateYmd}T${startTime.length === 5 ? `${startTime}:00` : startTime}Z`;
  const endIso = `${dateYmd}T${endTime.length === 5 ? `${endTime}:00` : endTime}Z`;
  return {
    startMs: new Date(startIso).getTime(),
    endMs: new Date(endIso).getTime(),
  };
}

/**
 * Deterministic availability search (BOOKING_ENGINE.md §2-§3, BR-010, BR-011).
 * Never exposes other customers' personal data and never promises availability.
 */
export async function searchAvailability(
  pool: Pool,
  actor: VerifiedActorContext,
  query: AvailabilityQueryInput,
  clock: Clock = new SystemClock(),
): Promise<readonly AvailableSlotView[]> {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  assertBranchAccess(actor, query.branchId);

  const env = getServerEnv();
  const nowMs = clock.now().getTime();
  const dayOfWeek = new Date(`${query.date}T00:00:00Z`).getUTCDay();
  const dayStartIso = `${query.date}T00:00:00Z`;
  const dayEndIso = `${query.date}T23:59:59.999Z`;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      // 1. Validate published service + active version enabled at this branch
      const svcRes = await client.query<{
        service_version_id: string;
        duration_minutes: number;
        buffer_before_minutes: number;
        buffer_after_minutes: number;
      }>(
        `SELECT sv.id AS service_version_id, sv.duration_minutes, sv.buffer_before_minutes, sv.buffer_after_minutes
         FROM catalog.services s
         JOIN catalog.service_versions sv
           ON sv.tenant_id = s.tenant_id AND sv.service_id = s.id AND sv.valid_to IS NULL
         JOIN catalog.service_branches sb
           ON sb.tenant_id = s.tenant_id AND sb.service_id = s.id AND sb.branch_id = $2 AND sb.enabled = true
         WHERE s.id = $1 AND s.status = 'published' AND s.deleted_at IS NULL`,
        [query.serviceId, query.branchId],
      );
      const service = svcRes.rows[0];
      if (!service) {
        return [];
      }

      // 2. Resolve eligible active resources with required skill (BR-006, BR-010)
      const resourcesRes = await client.query<{ id: string; name: string }>(
        `SELECT r.id, r.name
         FROM core.resources r
         JOIN catalog.resource_skills rs
           ON rs.tenant_id = r.tenant_id AND rs.resource_id = r.id AND rs.service_id = $2
         WHERE r.branch_id = $1
           AND r.active = true
           AND r.deleted_at IS NULL
           AND ($3::uuid IS NULL OR r.id = $3::uuid)
         ORDER BY r.name ASC, r.id ASC`,
        [query.branchId, query.serviceId, query.resourceId ?? null],
      );
      if (resourcesRes.rows.length === 0) {
        return [];
      }

      // 3. Load branch/resource hours, closures, confirmed allocations, and active non-expired holds
      const hoursRes = await client.query<{
        resource_id: string | null;
        start_time: string;
        end_time: string;
      }>(
        `SELECT resource_id, start_time::text, end_time::text
         FROM core.business_hours
         WHERE branch_id = $1 AND day_of_week = $2`,
        [query.branchId, dayOfWeek],
      );

      const closuresRes = await client.query<{
        resource_id: string | null;
        start_at: Date;
        end_at: Date;
      }>(
        `SELECT resource_id, start_at, end_at
         FROM core.closures
         WHERE branch_id = $1 AND end_at > $2::timestamptz AND start_at < $3::timestamptz`,
        [query.branchId, dayStartIso, dayEndIso],
      );

      const allocsRes = await client.query<{
        resource_id: string;
        start_at: Date;
        end_at: Date;
      }>(
        `SELECT resource_id, start_at, end_at
         FROM booking.resource_allocations
         WHERE branch_id = $1
           AND status IN ('confirmed', 'checked_in', 'in_service')
           AND end_at > $2::timestamptz
           AND start_at < $3::timestamptz`,
        [query.branchId, dayStartIso, dayEndIso],
      );

      const holdsRes = await client.query<{
        resource_id: string;
        start_at: Date;
        end_at: Date;
      }>(
        `SELECT resource_id, start_at, end_at
         FROM booking.holds
         WHERE branch_id = $1
           AND status = 'active'
           AND expires_at > $2::timestamptz
           AND end_at > $3::timestamptz
           AND start_at < $4::timestamptz`,
        [query.branchId, clock.now().toISOString(), dayStartIso, dayEndIso],
      );

      const branchHours = hoursRes.rows.filter((h) => h.resource_id === null);
      const slots: AvailableSlotView[] = [];

      for (const resource of resourcesRes.rows) {
        const resourceHours = hoursRes.rows.filter((h) => h.resource_id === resource.id);
        const effectiveHours = resourceHours.length > 0 ? resourceHours : branchHours;
        const workingWindows = effectiveHours.map((h) =>
          buildUtcWindowForDay(query.date, h.start_time, h.end_time),
        );

        const blockedIntervals: UtcInterval[] = [
          ...closuresRes.rows
            .filter((c) => c.resource_id === null || c.resource_id === resource.id)
            .map((c) => ({ startMs: c.start_at.getTime(), endMs: c.end_at.getTime() })),
          ...allocsRes.rows
            .filter((a) => a.resource_id === resource.id)
            .map((a) => ({ startMs: a.start_at.getTime(), endMs: a.end_at.getTime() })),
          ...holdsRes.rows
            .filter((h) => h.resource_id === resource.id)
            .map((h) => ({ startMs: h.start_at.getTime(), endMs: h.end_at.getTime() })),
        ];

        const candidates = computeAvailableSlots({
          workingWindows,
          blockedIntervals,
          serviceDurationMinutes: service.duration_minutes,
          bufferBeforeMinutes: service.buffer_before_minutes,
          bufferAfterMinutes: service.buffer_after_minutes,
          slotIncrementMinutes: query.slotIncrementMinutes,
          earliestStartMs: nowMs,
        });

        for (const candidate of candidates) {
          const startAt = new Date(candidate.occupiedStartMs).toISOString();
          const endAt = new Date(candidate.occupiedEndMs).toISOString();
          const slotToken = signSlotToken(
            {
              tenantId: actor.tenantId,
              branchId: query.branchId,
              resourceId: resource.id,
              serviceId: query.serviceId,
              serviceVersionId: service.service_version_id,
              startAt,
              endAt,
              exp: nowMs + 10 * 60_000,
            },
            env.TENANT_HASH_SALT,
          );

          slots.push({
            resourceId: resource.id,
            resourceName: resource.name,
            serviceId: query.serviceId,
            serviceVersionId: service.service_version_id,
            startAt,
            endAt,
            slotToken,
          });
        }
      }

      return slots.sort(
        (a, b) => a.startAt.localeCompare(b.startAt) || a.resourceId.localeCompare(b.resourceId),
      );
    },
  );
}

/**
 * Atomic, idempotent appointment confirmation protected by PostgreSQL GiST exclusion (BR-014, SEC-006).
 * Concurrent racers targeting the same slot get `409 SLOT_UNAVAILABLE` (PG 23P01).
 */
export async function confirmAppointment(
  pool: Pool,
  actor: VerifiedActorContext,
  input: ConfirmAppointmentInput,
  meta: BookingCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<{
  readonly status: number;
  readonly body: AppointmentView;
  readonly replayed: boolean;
}> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);

  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        {
          field: 'Idempotency-Key',
          issue: 'Header Idempotency-Key (8-128 chars) is required for POST /appointments.',
        },
      ],
    });
  }

  const endpoint = 'POST /api/v1/appointments';
  const payloadHash = hashPayload(input);
  const nowIso = clock.now().toISOString();
  const expiresAtIso = new Date(clock.now().getTime() + 24 * 3_600_000).toISOString();

  try {
    return await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        // 1. Check idempotency key (API_SPECIFICATION.md §6)
        const existingIdem = await client.query<{
          payload_hash: string;
          response_status: number;
          response_body: AppointmentView;
        }>(
          `SELECT payload_hash, response_status, response_body
           FROM audit.idempotency_keys
           WHERE actor_user_id = $1 AND endpoint = $2 AND idempotency_key = $3`,
          [actor.userId, endpoint, meta.idempotencyKey],
        );

        const prior = existingIdem.rows[0];
        if (prior) {
          if (prior.payload_hash !== payloadHash) {
            throw new AppError('IDEMPOTENCY_MISMATCH');
          }
          return {
            status: prior.response_status,
            body: prior.response_body,
            replayed: true,
          };
        }

        // 2. Validate hold if provided (BR-013)
        if (input.holdId) {
          const holdRes = await client.query<{ status: string; expires_at: Date }>(
            `SELECT status, expires_at FROM booking.holds WHERE id = $1 FOR UPDATE`,
            [input.holdId],
          );
          const hold = holdRes.rows[0];
          if (
            !hold ||
            hold.status !== 'active' ||
            hold.expires_at.getTime() <= clock.now().getTime()
          ) {
            throw new AppError('SLOT_UNAVAILABLE');
          }
          await client.query(`UPDATE booking.holds SET status = 'converted' WHERE id = $1`, [
            input.holdId,
          ]);
        }

        if (input.customerId) {
          const cust = await client.query(
            `SELECT 1 FROM crm.customers WHERE tenant_id = $1 AND id = $2 AND status = 'active'`,
            [actor.tenantId, input.customerId],
          );
          if (cust.rowCount === 0) {
            throw new AppError('VALIDATION_ERROR', {
              details: [{ field: 'customerId', issue: 'Customer not found.' }],
            });
          }
        }

        // 3. Validate active resource (BR-006)
        const resourceRes = await client.query<{ active: boolean }>(
          `SELECT active FROM core.resources WHERE id = $1 AND branch_id = $2 AND deleted_at IS NULL`,
          [input.resourceId, input.branchId],
        );
        if (!resourceRes.rows[0]?.active) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              { field: 'resourceId', issue: 'Resource is inactive or unavailable (BR-006).' },
            ],
          });
        }

        // 4. Freeze active service version snapshot (BR-005)
        const svcRes = await client.query<{
          service_name: string;
          service_version_id: string;
          duration_minutes: number;
          buffer_before_minutes: number;
          buffer_after_minutes: number;
          price_minor: string;
          currency: CurrencyCode;
        }>(
          `SELECT s.name AS service_name, sv.id AS service_version_id,
                  sv.duration_minutes, sv.buffer_before_minutes, sv.buffer_after_minutes,
                  sv.price_minor::text, sv.currency
           FROM catalog.services s
           JOIN catalog.service_versions sv
             ON sv.tenant_id = s.tenant_id AND sv.service_id = s.id AND sv.valid_to IS NULL
           WHERE s.id = $1 AND s.deleted_at IS NULL`,
          [input.serviceId],
        );
        const svc = svcRes.rows[0];
        if (!svc) {
          throw new AppError('NOT_FOUND');
        }

        // 5. Insert appointment header
        const aptRes = await client.query<{ id: string; version: number }>(
          `INSERT INTO booking.appointments (
             tenant_id, branch_id, customer_name, source, status, start_at, end_at, created_by_user_id,
             customer_id
           )
           VALUES ($1, $2, $3, $4, 'confirmed', $5::timestamptz, $6::timestamptz, $7, $8)
           RETURNING id, version`,
          [
            actor.tenantId,
            input.branchId,
            input.customerName,
            input.source,
            input.startAt,
            input.endAt,
            actor.userId,
            input.customerId ?? null,
          ],
        );
        const apt = aptRes.rows[0];
        if (!apt) {
          throw new AppError('INTERNAL_ERROR');
        }

        // 6. Insert frozen appointment item
        await client.query(
          `INSERT INTO booking.appointment_items (
             tenant_id, appointment_id, service_id, service_version_id, resource_id,
             service_name, duration_minutes, buffer_before_minutes, buffer_after_minutes,
             price_minor, currency
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            actor.tenantId,
            apt.id,
            input.serviceId,
            svc.service_version_id,
            input.resourceId,
            svc.service_name,
            svc.duration_minutes,
            svc.buffer_before_minutes,
            svc.buffer_after_minutes,
            svc.price_minor,
            svc.currency,
          ],
        );

        // 7. Insert confirmed resource allocation — GiST exclusion constraint guards concurrency!
        await client.query(
          `INSERT INTO booking.resource_allocations (
             tenant_id, branch_id, resource_id, appointment_id, start_at, end_at, status
           )
           VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, 'confirmed')`,
          [actor.tenantId, input.branchId, input.resourceId, apt.id, input.startAt, input.endAt],
        );

        const view: AppointmentView = {
          id: apt.id,
          tenantId: actor.tenantId,
          branchId: input.branchId,
          resourceId: input.resourceId,
          customerName: input.customerName,
          source: input.source,
          status: 'confirmed',
          startAt: new Date(input.startAt).toISOString(),
          endAt: new Date(input.endAt).toISOString(),
          version: apt.version,
          priceMinor: Number(svc.price_minor),
          currency: svc.currency,
        };

        // 8. Persist transactional outbox + immutable audit + idempotency key atomically
        await client.query(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, available_at)
           VALUES ($1, 'appointment.confirmed', $2::jsonb, $3, $4::timestamptz)`,
          [
            actor.tenantId,
            JSON.stringify({ appointmentId: apt.id, branchId: input.branchId }),
            meta.requestId,
            nowIso,
          ],
        );

        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'booking.appointment.confirmed',
          targetType: 'appointment',
          targetId: apt.id,
          outcome: 'success',
          requestId: meta.requestId,
          clientIp: meta.clientIp ?? null,
          metadata: {
            branchId: input.branchId,
            resourceId: input.resourceId,
            source: input.source,
          },
        });

        await client.query(
          `INSERT INTO audit.idempotency_keys (
             tenant_id, actor_user_id, endpoint, idempotency_key,
             payload_hash, response_status, response_body, expires_at
           )
           VALUES ($1, $2, $3, $4, $5, 201, $6::jsonb, $7::timestamptz)`,
          [
            actor.tenantId,
            actor.userId,
            endpoint,
            meta.idempotencyKey,
            payloadHash,
            JSON.stringify(view),
            expiresAtIso,
          ],
        );

        return { status: 201, body: view, replayed: false };
      },
    );
  } catch (error) {
    if (getPgErrorCode(error) === '23P01') {
      throw new AppError('SLOT_UNAVAILABLE');
    }
    throw error;
  }
}

/**
 * Atomic reschedule: secures the new interval BEFORE releasing the previous one (BR-015).
 * If the new interval conflicts (23P01), the entire transaction rolls back and the old slot stays intact.
 */
export async function rescheduleAppointment(
  pool: Pool,
  actor: VerifiedActorContext,
  appointmentId: string,
  input: RescheduleAppointmentInput,
  meta: BookingCommandMeta,
  clock: Clock = new SystemClock(),
): Promise<{
  readonly id: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly version: number;
}> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });

  try {
    return await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        const aptRes = await client.query<{
          id: string;
          branch_id: string;
          status: AppointmentStatus;
          version: number;
          start_at: Date;
          end_at: Date;
        }>(
          `SELECT id, branch_id, status, version, start_at, end_at
           FROM booking.appointments
           WHERE id = $1
           FOR UPDATE`,
          [appointmentId],
        );

        const apt = aptRes.rows[0];
        if (!apt) {
          throw new AppError('NOT_FOUND');
        }
        assertBranchAccess(actor, apt.branch_id);
        if (input.expectedVersion !== undefined && apt.version !== input.expectedVersion) {
          throw new AppError('CONFLICT', {
            details: [{ field: 'If-Match', issue: 'Appointment version mismatch.' }],
          });
        }
        // Only a confirmed appointment can move; checked-in/in-service ones are already underway.
        if (apt.status !== 'confirmed') {
          throw new AppError('INVALID_STATE_TRANSITION');
        }

        const newStartMs = new Date(input.startAt).getTime();
        const newEndMs = new Date(input.endAt).getTime();
        if (newStartMs <= clock.now().getTime()) {
          throw new AppError('RULE_VIOLATION', {
            details: [{ field: 'startAt', issue: 'Cannot reschedule into the past.' }],
          });
        }
        if (newEndMs - newStartMs !== apt.end_at.getTime() - apt.start_at.getTime()) {
          throw new AppError('RULE_VIOLATION', {
            details: [{ field: 'endAt', issue: 'Duration must match the booked service.' }],
          });
        }

        const allocRes = await client.query<{
          id: string;
          resource_id: string;
          status: AppointmentStatus;
        }>(
          `SELECT id, resource_id, status
           FROM booking.resource_allocations
           WHERE appointment_id = $1 AND status IN ('confirmed', 'checked_in', 'in_service')
           FOR UPDATE`,
          [appointmentId],
        );
        const currentAlloc = allocRes.rows[0];
        if (!currentAlloc) {
          throw new AppError('CONFLICT');
        }

        const targetResourceId = input.resourceId ?? currentAlloc.resource_id;

        // Target resource must be active, in this branch and skilled for every booked service (BR-006, BR-010).
        const skillRes = await client.query<{ ok: boolean }>(
          `SELECT (r.active
                   AND NOT EXISTS (
                     SELECT 1 FROM booking.appointment_items ai
                     WHERE ai.appointment_id = $3
                       AND NOT EXISTS (
                         SELECT 1 FROM catalog.resource_skills rs
                         WHERE rs.tenant_id = r.tenant_id AND rs.resource_id = r.id
                           AND rs.service_id = ai.service_id))) AS ok
           FROM core.resources r
           WHERE r.id = $1 AND r.branch_id = $2 AND r.deleted_at IS NULL`,
          [targetResourceId, apt.branch_id, appointmentId],
        );
        if (!skillRes.rows[0]?.ok) {
          throw new AppError('RULE_VIOLATION', {
            details: [
              { field: 'resourceId', issue: 'Resource cannot perform this service (BR-006).' },
            ],
          });
        }

        // Working hours and closures apply exactly as in availability search (BR-010, BR-011).
        const dateYmd = new Date(newStartMs).toISOString().slice(0, 10);
        const hoursRes = await client.query<{
          resource_id: string | null;
          start_time: string;
          end_time: string;
        }>(
          `SELECT resource_id, start_time::text, end_time::text
           FROM core.business_hours
           WHERE branch_id = $1 AND day_of_week = $2`,
          [apt.branch_id, new Date(`${dateYmd}T00:00:00Z`).getUTCDay()],
        );
        const ownHours = hoursRes.rows.filter((h) => h.resource_id === targetResourceId);
        const effectiveHours =
          ownHours.length > 0 ? ownHours : hoursRes.rows.filter((h) => h.resource_id === null);
        const insideHours = effectiveHours.some((h) => {
          const w = buildUtcWindowForDay(dateYmd, h.start_time, h.end_time);
          return newStartMs >= w.startMs && newEndMs <= w.endMs;
        });
        if (!insideHours) {
          throw new AppError('RULE_VIOLATION', {
            details: [{ field: 'startAt', issue: 'Outside working hours (BR-010).' }],
          });
        }
        const closureRes = await client.query(
          `SELECT 1 FROM core.closures
           WHERE branch_id = $1 AND (resource_id IS NULL OR resource_id = $2)
             AND start_at < $4::timestamptz AND end_at > $3::timestamptz
           LIMIT 1`,
          [apt.branch_id, targetResourceId, input.startAt, input.endAt],
        );
        if ((closureRes.rowCount ?? 0) > 0) {
          throw new AppError('SLOT_UNAVAILABLE');
        }

        // Release old allocation inside the transaction first (if new insert fails with 23P01, ROLLBACK restores old!)
        await client.query(
          `UPDATE booking.resource_allocations SET status = 'cancelled' WHERE id = $1`,
          [currentAlloc.id],
        );

        // Secure new allocation (GiST exclusion validates no overlap!)
        await client.query(
          `INSERT INTO booking.resource_allocations (
             tenant_id, branch_id, resource_id, appointment_id, start_at, end_at, status
           )
           VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7)`,
          [
            actor.tenantId,
            apt.branch_id,
            targetResourceId,
            appointmentId,
            input.startAt,
            input.endAt,
            currentAlloc.status,
          ],
        );

        const updatedRes = await client.query<{ version: number }>(
          `UPDATE booking.appointments
           SET start_at = $1::timestamptz, end_at = $2::timestamptz, version = version + 1
           WHERE id = $3
           RETURNING version`,
          [input.startAt, input.endAt, appointmentId],
        );

        const nextVersion = updatedRes.rows[0]?.version ?? apt.version + 1;

        // Reminders for the old time must never fire (BR-061).
        const invalidatedReminders = await invalidateQueuedAppointmentMessages(
          client,
          actor.tenantId,
          appointmentId,
        );

        await client.query(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
           VALUES ($1, 'appointment.rescheduled', $2::jsonb, $3)`,
          [
            actor.tenantId,
            JSON.stringify({ appointmentId, startAt: input.startAt, endAt: input.endAt }),
            meta.requestId,
          ],
        );

        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: 'booking.appointment.rescheduled',
          targetType: 'appointment',
          targetId: appointmentId,
          outcome: 'success',
          requestId: meta.requestId,
          clientIp: meta.clientIp ?? null,
          metadata: {
            startAt: input.startAt,
            endAt: input.endAt,
            resourceId: targetResourceId,
            invalidatedReminders,
          },
        });

        return {
          id: appointmentId,
          startAt: new Date(input.startAt).toISOString(),
          endAt: new Date(input.endAt).toISOString(),
          version: nextVersion,
        };
      },
    );
  } catch (error) {
    if (getPgErrorCode(error) === '23P01') {
      throw new AppError('SLOT_UNAVAILABLE');
    }
    throw error;
  }
}

/**
 * Transitions an appointment through canonical states (BOOKING_ENGINE.md §5, BR-018).
 */
export async function transitionAppointmentStatus(
  pool: Pool,
  actor: VerifiedActorContext,
  appointmentId: string,
  targetStatus: AppointmentStatus,
  meta: BookingCommandMeta & { readonly reason?: string },
): Promise<{ readonly id: string; readonly status: AppointmentStatus; readonly version: number }> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const aptRes = await client.query<{
        status: AppointmentStatus;
        version: number;
        branch_id: string;
      }>(`SELECT status, version, branch_id FROM booking.appointments WHERE id = $1 FOR UPDATE`, [
        appointmentId,
      ]);
      const apt = aptRes.rows[0];
      if (!apt) {
        throw new AppError('NOT_FOUND');
      }
      assertBranchAccess(actor, apt.branch_id);

      assertAppointmentTransition(apt.status, targetStatus);

      const updated = await client.query<{ version: number }>(
        `UPDATE booking.appointments
         SET status = $1,
             cancellation_reason = COALESCE($2, cancellation_reason),
             version = version + 1
         WHERE id = $3
         RETURNING version`,
        [targetStatus, meta.reason ?? null, appointmentId],
      );

      await client.query(
        `UPDATE booking.resource_allocations
         SET status = $1
         WHERE appointment_id = $2 AND status NOT IN ('cancelled', 'expired')`,
        [targetStatus, appointmentId],
      );

      // Pending reminders are void once the appointment is cancelled/expired/no-show (BR-061).
      const invalidatedReminders = ['cancelled', 'expired', 'no_show', 'completed'].includes(
        targetStatus,
      )
        ? await invalidateQueuedAppointmentMessages(client, actor.tenantId, appointmentId)
        : 0;

      await client.query(
        `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id)
         VALUES ($1, $2, $3::jsonb, $4)`,
        [
          actor.tenantId,
          `appointment.${targetStatus}`,
          JSON.stringify({ appointmentId, status: targetStatus }),
          meta.requestId,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: `booking.appointment.${targetStatus}`,
        targetType: 'appointment',
        targetId: appointmentId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: {
          ...(meta.reason ? { reason: meta.reason } : {}),
          invalidatedReminders,
        },
      });

      return {
        id: appointmentId,
        status: targetStatus,
        version: updated.rows[0]?.version ?? apt.version + 1,
      };
    },
  );
}
