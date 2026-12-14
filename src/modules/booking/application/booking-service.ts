import { randomUUID, createHash } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { resolveBookingCustomer } from '@/modules/crm';
import { replaceBookingEmails, replaceBookingWhatsApp } from '@/modules/messaging';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, type VerifiedActorContext } from '@/modules/iam';
import { resolveProductProfile } from '@/shared/feature-flags/product-profile';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import { calculateDepositQuote, type AcceptedDeposit } from '../domain/deposits';
import { mapPolicyRow, type RawDepositPolicyRow } from './deposits-service';
import { SystemClock, type Clock } from '@/shared/kernel/time';
import {
  computeAvailableSlots,
  signSlotToken,
  verifySlotToken,
  type UtcInterval,
} from '../domain/availability';
import {
  assertAppointmentTransition,
  isTerminalAppointmentStatus,
  type AppointmentStatus,
} from '../domain/state-machine';

export const availabilityQuerySchema = z.object({
  branchId: z.string().uuid(),
  serviceId: z.string().uuid(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD')
    .refine((value) => {
      const ms = Date.parse(value + 'T00:00:00Z');
      return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
    }),
  resourceId: z.string().uuid().optional(),
  slotIncrementMinutes: z.number().int().min(5).max(60).default(15),
});

export const confirmAppointmentSchema = z
  .object({
    branchId: z.string().uuid(),
    resourceId: z.string().uuid(),
    serviceId: z.string().uuid(),
    customerName: z.string().trim().min(1).max(120),
    customerEmail: z.string().trim().email().max(254).optional(),
    customerPhone: z
      .string()
      .trim()
      .regex(/^\+?[0-9 ()-]{7,25}$/)
      .refine((v) => v.replace(/\D/g, '').length >= 7)
      .optional(),
    notifyEmail: z.boolean().optional(),
    slotToken: z.string().min(10).max(4096).optional(),
    source: z.enum(['staff', 'public', 'walk_in', 'waitlist']).default('staff'),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
    holdId: z.string().uuid().optional(),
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
    expectedVersion: z.number().int().positive().optional(),
  })
  .refine((d) => new Date(d.endAt).getTime() > new Date(d.startAt).getTime(), {
    message: 'endAt must be strictly greater than startAt (DB-003).',
    path: ['endAt'],
  });

export const cancelAppointmentSchema = z.object({
  reason: z.string().trim().min(2).max(240),
  expectedVersion: z.number().int().positive().optional(),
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
  readonly depositOrderId?: string;
}

export interface BookingCommandMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
  readonly publicSlug?: string;
  readonly expectedServiceVersionId?: string;
  readonly expectedVersion?: number;
  /** Internal only: HTTP guest input is a validated accepted quote, never an account or order id. */
  readonly depositCheckout?: { accountId: string; livemode: boolean; accepted: AcceptedDeposit };
}

function getPgErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code)
    : undefined;
}

/**
 * Racing inserts into the allocation exclusion constraint end either as `23P01` (exclusion
 * violation) or, when two racers wait on each other's tentative tuples, as `40P01` (deadlock
 * victim). Both mean "the slot was taken by a concurrent request" and the transaction already
 * rolled back, so both are the same 409 SLOT_UNAVAILABLE, never a 500.
 */
function isSlotRaceError(code: string | undefined): boolean {
  return code === '23P01' || code === '40P01';
}

function hashPayload(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload), 'utf8').digest('hex');
}

/** Serialize contenders across serverless instances, within the verified tenant only.
 * The GiST constraint remains authoritative for all writers, including older deployments.
 */
async function lockBookingResources(
  client: PoolClient,
  tenantId: string,
  resourceIds: readonly string[],
): Promise<void> {
  for (const resourceId of [...new Set(resourceIds.map((id) => id.toLowerCase()))].sort()) {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtextextended('booking:resource:' || $1::uuid::text || ':' || $2::uuid::text, 0))",
      [tenantId, resourceId],
    );
  }
}

async function assertUnallocatedSlot(
  client: PoolClient,
  tenantId: string,
  resourceId: string,
  startAt: string,
  endAt: string,
  exceptAllocationId: string | null = null,
): Promise<void> {
  const result = await client.query<{ occupied: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM booking.resource_allocations
       WHERE tenant_id=$1 AND resource_id=$2
         AND status IN ('confirmed','checked_in','in_service')
         AND tstzrange(start_at,end_at,'[)') && tstzrange($3::timestamptz,$4::timestamptz,'[)')
         AND ($5::uuid IS NULL OR id<>$5)
     ) AS occupied`,
    [tenantId, resourceId, startAt, endAt, exceptAllocationId],
  );
  if (result.rows[0]?.occupied) throw new AppError('SLOT_UNAVAILABLE');
}

function mvpEnabled() {
  return resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE) === 'mvp';
}

/** Verify the authoritative schedule and assigned skills in the same transaction as the booking. */
async function assertMvpBookable(
  client: PoolClient,
  tenantId: string,
  branchId: string,
  resourceId: string,
  serviceId: string,
  startAt: string,
  endAt: string,
  durationMinutes: number,
  strictPublic = false,
) {
  if (!mvpEnabled() && !strictPublic) return;
  if (Date.parse(endAt) - Date.parse(startAt) !== durationMinutes * 60_000)
    throw new AppError('SLOT_UNAVAILABLE');
  const locked = await client.query(
    "SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL FOR UPDATE",
    [tenantId, branchId],
  );
  if (locked.rowCount !== 1) throw new AppError('SLOT_UNAVAILABLE');
  const eligible = await client.query(
    `SELECT r.id FROM core.resources r JOIN iam.staff_credentials sc ON sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id
      JOIN catalog.resource_skills sk ON sk.tenant_id=r.tenant_id AND sk.resource_id=r.id AND sk.service_id=$4
      JOIN catalog.services s ON s.tenant_id=sk.tenant_id AND s.id=sk.service_id
      JOIN catalog.service_branches sb ON sb.tenant_id=s.tenant_id AND sb.service_id=s.id AND sb.branch_id=r.branch_id
      WHERE r.tenant_id=$1 AND r.branch_id=$2 AND r.id=$3 AND r.active AND r.deleted_at IS NULL
        AND sc.active AND sc.role_code='barber' AND s.status='published' AND s.deleted_at IS NULL AND sb.enabled
      FOR SHARE OF r,sc`,
    [tenantId, branchId, resourceId, serviceId],
  );
  if (eligible.rowCount !== 1) throw new AppError('SLOT_UNAVAILABLE');
  const fits = await client.query<{ allowed: boolean }>(
    `WITH bounds AS (
       SELECT b.time_zone, ($4::timestamptz AT TIME ZONE b.time_zone)::date AS local_date FROM core.branches b WHERE b.tenant_id=$1 AND b.id=$2
     ), range_hours AS (
       SELECT h.resource_id, ((x.local_date+h.start_time) AT TIME ZONE x.time_zone) AS start_at,
         ((x.local_date+h.end_time) AT TIME ZONE x.time_zone) AS end_at
       FROM core.business_hours h CROSS JOIN bounds x
       WHERE h.tenant_id=$1 AND h.branch_id=$2 AND h.day_of_week=EXTRACT(DOW FROM x.local_date)
     )
     SELECT EXISTS(SELECT 1 FROM range_hours WHERE resource_id IS NULL AND start_at <= $4::timestamptz AND end_at >= $5::timestamptz)
       AND EXISTS(SELECT 1 FROM range_hours WHERE resource_id=$3 AND start_at <= $4::timestamptz AND end_at >= $5::timestamptz)
       AND NOT EXISTS(SELECT 1 FROM core.closures c WHERE c.tenant_id=$1 AND c.branch_id=$2 AND (c.resource_id IS NULL OR c.resource_id=$3) AND c.start_at < $5::timestamptz AND c.end_at > $4::timestamptz)
       AND NOT EXISTS(SELECT 1 FROM booking.holds h WHERE h.tenant_id=$1 AND h.branch_id=$2 AND h.resource_id=$3 AND h.status='active' AND h.expires_at>now() AND h.start_at < $5::timestamptz AND h.end_at > $4::timestamptz)
       AS allowed`,
    [tenantId, branchId, resourceId, startAt, endAt],
  );
  if (!fits.rows[0]?.allowed) throw new AppError('SLOT_UNAVAILABLE');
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

  const env = getServerEnv();
  const nowMs = clock.now().getTime();
  const dayOfWeek = new Date(`${query.date}T00:00:00Z`).getUTCDay();
  let dayStartIso = `${query.date}T00:00:00Z`;
  let dayEndIso = `${query.date}T23:59:59.999Z`;

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const mvp = mvpEnabled() || actor.sessionId === 'guest-booking';
      if (mvp) {
        const range = await client.query<{ start_at: Date; end_at: Date }>(
          "SELECT ($2::date::timestamp AT TIME ZONE time_zone) AS start_at, (($2::date+1)::timestamp AT TIME ZONE time_zone) AS end_at FROM core.branches WHERE id=$1 AND status='active' AND deleted_at IS NULL",
          [query.branchId, query.date],
        );
        const day = range.rows[0];
        if (!day) return [];
        dayStartIso = day.start_at.toISOString();
        dayEndIso = day.end_at.toISOString();
      }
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
           AND (NOT $4::boolean OR EXISTS (SELECT 1 FROM iam.staff_credentials sc WHERE sc.tenant_id=r.tenant_id AND sc.resource_id=r.id AND sc.branch_id=r.branch_id AND sc.active AND sc.role_code='barber'))
         ORDER BY r.name ASC, r.id ASC`,
        [query.branchId, query.serviceId, query.resourceId ?? null, mvp],
      );
      if (resourcesRes.rows.length === 0) {
        return [];
      }

      // 3. Load branch/resource hours, closures, confirmed allocations, and active non-expired holds
      const hoursRes = await client.query<{
        resource_id: string | null;
        start_time: string;
        end_time: string;
        local_start: Date;
        local_end: Date;
      }>(
        `SELECT h.resource_id, h.start_time::text, h.end_time::text,
          (($3::date+h.start_time) AT TIME ZONE b.time_zone) AS local_start,
          (($3::date+h.end_time) AT TIME ZONE b.time_zone) AS local_end
         FROM core.business_hours h JOIN core.branches b ON b.tenant_id=h.tenant_id AND b.id=h.branch_id
         WHERE h.branch_id=$1 AND h.day_of_week=$2`,
        [query.branchId, dayOfWeek, query.date],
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
        const workingWindows = mvp
          ? branchHours.flatMap((shop) =>
              resourceHours
                .map((person) => ({
                  startMs: Math.max(shop.local_start.getTime(), person.local_start.getTime()),
                  endMs: Math.min(shop.local_end.getTime(), person.local_end.getTime()),
                }))
                .filter((window) => window.endMs > window.startMs),
            )
          : effectiveHours.map((h) => buildUtcWindowForDay(query.date, h.start_time, h.end_time));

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

  if (meta.depositCheckout && (!meta.publicSlug || mvpEnabled() || meta.depositCheckout.livemode))
    throw new AppError('FORBIDDEN');
  if (!meta.idempotencyKey || meta.idempotencyKey.length < 8 || meta.idempotencyKey.length > 128) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        {
          field: 'Idempotency-Key',
          issue: 'Header Idempotency-Key (8-128 chars) is required for POST /appointments.',
        },
      ],
    });
  }

  const endpoint = meta.publicSlug
    ? meta.depositCheckout
      ? 'POST /api/v1/public/deposit-appointments'
      : 'POST /api/v1/public/appointments'
    : 'POST /api/v1/appointments';
  const payloadHash = hashPayload(
    meta.depositCheckout ? { input, quote: meta.depositCheckout.accepted } : input,
  );
  const nowIso = clock.now().toISOString();
  const expiresAtIso = new Date(clock.now().getTime() + 24 * 3_600_000).toISOString();

  try {
    return await withTenantTransaction(
      pool,
      { tenantId: actor.tenantId, userId: actor.userId },
      async (client) => {
        // Lock the key before reading its result: simultaneous retries must replay the
        // winner even if they target distinct resources or request execution instances.
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended('booking:idem:' || json_build_array($1::uuid,$2::uuid,$3::text,$4::text)::text, 0))",
          [actor.tenantId, actor.userId, endpoint, meta.idempotencyKey],
        );
        if (mvpEnabled() || meta.publicSlug) {
          if (actor.branchId && actor.branchId !== input.branchId) throw new AppError('FORBIDDEN');
          const branch = await client.query(
            "SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 AND status='active' AND deleted_at IS NULL FOR UPDATE",
            [actor.tenantId, input.branchId],
          );
          if (branch.rowCount !== 1) throw new AppError('NOT_FOUND');
          if (meta.publicSlug) {
            if (actor.role !== 'customer' || input.source !== 'public')
              throw new AppError('FORBIDDEN');
            const publicShop = await client.query(
              mvpEnabled()
                ? 'SELECT tenant_id FROM core.resolve_mvp_public_booking($1) WHERE tenant_id=$2 AND branch_id=$3'
                : meta.depositCheckout
                  ? 'SELECT tenant_id FROM core.resolve_legacy_paid_booking($1,$3,false) WHERE tenant_id=$2 AND branch_id=$3'
                  : 'SELECT tenant_id FROM core.resolve_legacy_public_booking($1,$3) WHERE tenant_id=$2 AND branch_id=$3',
              [meta.publicSlug, actor.tenantId, input.branchId],
            );
            if (publicShop.rowCount !== 1) throw new AppError('NOT_FOUND');
          } else if (!['owner', 'receptionist'].includes(actor.role) || input.source === 'public')
            throw new AppError('FORBIDDEN');
        } else {
          // Legacy staff writers also acquire the branch FK lock before any resource
          // lock; otherwise a public writer holding FOR UPDATE could deadlock with them.
          await client.query(
            'SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 FOR KEY SHARE',
            [actor.tenantId, input.branchId],
          );
        }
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

        if ((mvpEnabled() || meta.publicSlug) && Date.parse(input.startAt) < clock.now().getTime())
          throw new AppError('SLOT_UNAVAILABLE');
        // 2. Validate hold if provided (BR-013)
        if (input.holdId) {
          const holdRes = await client.query<{
            status: string;
            expires_at: Date;
            branch_id: string;
            resource_id: string;
            start_at: Date;
            end_at: Date;
          }>(
            `SELECT status, expires_at, branch_id,resource_id,start_at,end_at FROM booking.holds WHERE id = $1 FOR UPDATE`,
            [input.holdId],
          );
          const hold = holdRes.rows[0];
          if (
            !hold ||
            hold.status !== 'active' ||
            hold.expires_at.getTime() <= clock.now().getTime() ||
            (mvpEnabled() &&
              (hold.branch_id !== input.branchId ||
                hold.resource_id !== input.resourceId ||
                hold.start_at.getTime() !== Date.parse(input.startAt) ||
                hold.end_at.getTime() !== Date.parse(input.endAt)))
          ) {
            throw new AppError('SLOT_UNAVAILABLE');
          }
          await client.query(`UPDATE booking.holds SET status = 'converted' WHERE id = $1`, [
            input.holdId,
          ]);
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

        if (
          meta.expectedServiceVersionId &&
          svc.service_version_id !== meta.expectedServiceVersionId
        )
          throw new AppError('SLOT_UNAVAILABLE');
        if (mvpEnabled() && input.slotToken) {
          const token = verifySlotToken(
            input.slotToken,
            getServerEnv().TENANT_HASH_SALT,
            clock.now().getTime(),
          );
          if (
            !token ||
            token.tenantId !== actor.tenantId ||
            token.branchId !== input.branchId ||
            token.resourceId !== input.resourceId ||
            token.serviceId !== input.serviceId ||
            token.serviceVersionId !== svc.service_version_id ||
            Date.parse(token.startAt) !== Date.parse(input.startAt) ||
            Date.parse(token.endAt) !== Date.parse(input.endAt)
          )
            throw new AppError('SLOT_UNAVAILABLE');
        }
        await assertMvpBookable(
          client,
          actor.tenantId,
          input.branchId,
          input.resourceId,
          input.serviceId,
          input.startAt,
          input.endAt,
          svc.duration_minutes + svc.buffer_before_minutes + svc.buffer_after_minutes,
          Boolean(meta.publicSlug),
        );
        // A new SQL statement after the lock observes the winner's committed allocation.
        // Reject before creating a customer, appointment, outbox or deposit order.
        await lockBookingResources(client, actor.tenantId, [input.resourceId]);
        await assertUnallocatedSlot(
          client,
          actor.tenantId,
          input.resourceId,
          input.startAt,
          input.endAt,
        );
        const orderId = meta.depositCheckout ? randomUUID() : null;
        const orderExpiresAt = new Date(
          Math.floor(clock.now().getTime() / 1000) * 1000 + 45 * 60_000,
        );
        let accepted: AcceptedDeposit | null = null;
        if (meta.depositCheckout) {
          if (Date.parse(input.startAt) < clock.now().getTime() + 60 * 60_000)
            throw new AppError('SLOT_UNAVAILABLE');
          const policy = (
            await client.query<RawDepositPolicyRow>(
              'SELECT * FROM booking.deposit_policies WHERE tenant_id=$1 AND branch_id=$2 AND enabled AND paid_booking_opt_in',
              [actor.tenantId, input.branchId],
            )
          ).rows[0];
          const linked = (
            await client.query(
              'SELECT tenant_id FROM core.stripe_connect_accounts WHERE tenant_id=$1 AND stripe_account_id=$2 AND livemode=$3',
              [actor.tenantId, meta.depositCheckout.accountId, meta.depositCheckout.livemode],
            )
          ).rowCount;
          if (!policy || linked !== 1 || policy.currency !== svc.currency)
            throw new AppError('SERVICE_UNAVAILABLE');
          const quote = calculateDepositQuote(Number(svc.price_minor), mapPolicyRow(policy));
          const expected = meta.depositCheckout.accepted;
          if (
            !quote.depositRequired ||
            quote.depositMinor !== expected.depositMinor ||
            quote.serviceTotalMinor !== expected.serviceTotalMinor ||
            quote.currency !== expected.currency ||
            quote.freeCancelHours !== expected.freeCancelHours ||
            quote.noShowForfeit !== expected.noShowForfeit
          )
            throw new AppError('SLOT_UNAVAILABLE');
          accepted = expected;
        }
        const customerId =
          mvpEnabled() || meta.publicSlug || input.customerEmail || input.customerPhone
            ? await resolveBookingCustomer(client, actor.tenantId, {
                name: input.customerName,
                email: input.customerEmail,
                phone: input.customerPhone,
              })
            : null;
        // 5. Insert appointment header. The legacy public resolver already checked opt-in
        // under the branch lock; do not introduce a 0043-column dependency for staff/MVP.
        const aptRes = await client.query<{ id: string; version: number }>(
          `INSERT INTO booking.appointments (
             tenant_id, branch_id, customer_name, source, status, start_at, end_at, created_by_user_id, customer_id, notify_email, policy_snapshot
           )
           VALUES ($1, $2, $3, $4, $11, $5::timestamptz, $6::timestamptz, $7, $8, $9, COALESCE((SELECT jsonb_build_object('cancellation',booking_policy_text,'noShow',no_show_policy_text) FROM core.portal_branding WHERE tenant_id=$1),'{}'::jsonb) || CASE WHEN $10::boolean THEN COALESCE((SELECT jsonb_build_object('publicPayAtShop',true,'freeCancelHours',free_cancel_hours) FROM booking.deposit_policies WHERE tenant_id=$1 AND branch_id=$2 AND NOT enabled),'{}'::jsonb) ELSE '{}'::jsonb END || $12::jsonb)
           RETURNING id, version`,
          [
            actor.tenantId,
            input.branchId,
            input.customerName,
            input.source,
            input.startAt,
            input.endAt,
            meta.publicSlug ? null : actor.userId,
            customerId,
            Boolean(mvpEnabled() && customerId && input.customerEmail && input.notifyEmail),
            Boolean(!mvpEnabled() && meta.publicSlug && !meta.depositCheckout),
            meta.depositCheckout ? 'pending' : 'confirmed',
            JSON.stringify(accepted ? { ...accepted, onlineDeposit: true } : {}),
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

        if (orderId && accepted && meta.depositCheckout) {
          await client.query(
            `INSERT INTO booking.stripe_deposit_orders(id,tenant_id,branch_id,appointment_id,stripe_account_id,livemode,currency,service_total_minor,amount_minor,expires_at)
            VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
            [
              orderId,
              actor.tenantId,
              input.branchId,
              apt.id,
              meta.depositCheckout.accountId,
              meta.depositCheckout.livemode,
              accepted.currency,
              accepted.serviceTotalMinor,
              accepted.depositMinor,
              orderExpiresAt,
            ],
          );
        }
        if (!orderId) {
          if (mvpEnabled())
            await replaceBookingEmails(client, actor.tenantId, apt.id, meta.requestId, 'confirmed');
          else
            await replaceBookingWhatsApp(
              client,
              actor.tenantId,
              apt.id,
              meta.requestId,
              'confirmed',
            );
        }
        const view: AppointmentView = {
          id: apt.id,
          tenantId: actor.tenantId,
          branchId: input.branchId,
          resourceId: input.resourceId,
          customerName: input.customerName,
          source: input.source,
          status: orderId ? 'pending' : 'confirmed',
          ...(orderId ? { depositOrderId: orderId } : {}),
          startAt: new Date(input.startAt).toISOString(),
          endAt: new Date(input.endAt).toISOString(),
          version: apt.version,
          priceMinor: Number(svc.price_minor),
          currency: svc.currency,
        };

        // 8. Persist transactional outbox + immutable audit + idempotency key atomically
        await client.query(
          `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, available_at)
           VALUES ($1, $5, $2::jsonb, $3, $4::timestamptz)`,
          [
            actor.tenantId,
            JSON.stringify({ appointmentId: apt.id, branchId: input.branchId }),
            meta.requestId,
            nowIso,
            orderId ? 'appointment.deposit_pending' : 'appointment.confirmed',
          ],
        );

        await recordAuditEvent(client, {
          tenantId: actor.tenantId,
          actorUserId: actor.userId,
          action: orderId ? 'booking.appointment.deposit_pending' : 'booking.appointment.confirmed',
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
    if (isSlotRaceError(getPgErrorCode(error))) {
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
        }>(
          `SELECT id, branch_id, status, version
           FROM booking.appointments
           WHERE id = $1
           FOR UPDATE`,
          [appointmentId],
        );

        const apt = aptRes.rows[0];
        if (!apt) {
          throw new AppError('NOT_FOUND');
        }
        if (
          mvpEnabled() &&
          (!['owner', 'receptionist'].includes(actor.role) ||
            (actor.branchId && actor.branchId !== apt.branch_id))
        )
          throw new AppError('FORBIDDEN');
        if (mvpEnabled() && input.expectedVersion !== apt.version) throw new AppError('CONFLICT');
        if (isTerminalAppointmentStatus(apt.status)) {
          throw new AppError('INVALID_STATE_TRANSITION');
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

        if (mvpEnabled()) {
          const items = await client.query<{
            service_id: string;
            duration_minutes: number;
            buffer_before_minutes: number;
            buffer_after_minutes: number;
          }>(
            'SELECT service_id,duration_minutes,buffer_before_minutes,buffer_after_minutes FROM booking.appointment_items WHERE tenant_id=$1 AND appointment_id=$2',
            [actor.tenantId, appointmentId],
          );
          const item = items.rows[0];
          if (items.rows.length !== 1 || !item) throw new AppError('CONFLICT');
          await assertMvpBookable(
            client,
            actor.tenantId,
            apt.branch_id,
            targetResourceId,
            item.service_id,
            input.startAt,
            input.endAt,
            item.duration_minutes + item.buffer_before_minutes + item.buffer_after_minutes,
          );
          if (targetResourceId !== currentAlloc.resource_id)
            await client.query(
              'UPDATE booking.appointment_items SET resource_id=$3 WHERE tenant_id=$1 AND appointment_id=$2',
              [actor.tenantId, appointmentId, targetResourceId],
            );
        } else {
          await client.query(
            'SELECT id FROM core.branches WHERE tenant_id=$1 AND id=$2 FOR KEY SHARE',
            [actor.tenantId, apt.branch_id],
          );
        }
        // Lock both resources in stable order for moves across barbers. Keep the existing
        // allocation intact until the check succeeds; exclusion still protects the insert.
        await lockBookingResources(client, actor.tenantId, [
          currentAlloc.resource_id,
          targetResourceId,
        ]);
        await assertUnallocatedSlot(
          client,
          actor.tenantId,
          targetResourceId,
          input.startAt,
          input.endAt,
          currentAlloc.id,
        );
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
        if (mvpEnabled())
          await replaceBookingEmails(
            client,
            actor.tenantId,
            appointmentId,
            meta.requestId,
            'rescheduled',
          );
        else
          await replaceBookingWhatsApp(
            client,
            actor.tenantId,
            appointmentId,
            meta.requestId,
            'rescheduled',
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
          metadata: { startAt: input.startAt, endAt: input.endAt, resourceId: targetResourceId },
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
    if (isSlotRaceError(getPgErrorCode(error))) {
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
      const aptRes = await client.query<{ status: AppointmentStatus; version: number }>(
        `SELECT status, version FROM booking.appointments WHERE id = $1 FOR UPDATE`,
        [appointmentId],
      );
      const apt = aptRes.rows[0];
      if (!apt) {
        throw new AppError('NOT_FOUND');
      }

      if (mvpEnabled() && !['owner', 'receptionist'].includes(actor.role))
        throw new AppError('FORBIDDEN');
      if (
        mvpEnabled() &&
        meta.expectedVersion !== undefined &&
        meta.expectedVersion !== apt.version &&
        apt.status !== targetStatus
      )
        throw new AppError('CONFLICT');
      if (apt.status === targetStatus && mvpEnabled())
        return { id: appointmentId, status: targetStatus, version: apt.version };
      assertAppointmentTransition(apt.status, targetStatus);
      if (mvpEnabled() && targetStatus === 'confirmed') {
        const pending = await client.query<{
          branch_id: string;
          resource_id: string;
          service_id: string;
          start_at: Date;
          end_at: Date;
          duration_minutes: number;
          buffer_before_minutes: number;
          buffer_after_minutes: number;
        }>(
          `SELECT a.branch_id,i.resource_id,i.service_id,a.start_at,a.end_at,i.duration_minutes,i.buffer_before_minutes,i.buffer_after_minutes
           FROM booking.appointments a JOIN booking.appointment_items i ON i.tenant_id=a.tenant_id AND i.appointment_id=a.id
           JOIN booking.resource_allocations ra ON ra.tenant_id=a.tenant_id AND ra.appointment_id=a.id AND ra.resource_id=i.resource_id AND ra.status='pending'
           WHERE a.tenant_id=$1 AND a.id=$2`,
          [actor.tenantId, appointmentId],
        );
        const item = pending.rows[0];
        if (pending.rows.length !== 1 || !item) throw new AppError('CONFLICT');
        await assertMvpBookable(
          client,
          actor.tenantId,
          item.branch_id,
          item.resource_id,
          item.service_id,
          item.start_at.toISOString(),
          item.end_at.toISOString(),
          item.duration_minutes + item.buffer_before_minutes + item.buffer_after_minutes,
        );
      }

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

      if (
        mvpEnabled() &&
        (targetStatus === 'confirmed' ||
          targetStatus === 'cancelled' ||
          targetStatus === 'completed' ||
          targetStatus === 'no_show')
      )
        await replaceBookingEmails(
          client,
          actor.tenantId,
          appointmentId,
          meta.requestId,
          targetStatus === 'confirmed'
            ? 'confirmed'
            : targetStatus === 'cancelled'
              ? 'cancelled'
              : null,
        );
      if (!mvpEnabled())
        await replaceBookingWhatsApp(
          client,
          actor.tenantId,
          appointmentId,
          meta.requestId,
          targetStatus === 'confirmed'
            ? 'confirmed'
            : targetStatus === 'cancelled'
              ? 'cancelled'
              : null,
        );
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
        metadata: meta.reason ? { reason: meta.reason } : {},
      });

      return {
        id: appointmentId,
        status: targetStatus,
        version: updated.rows[0]?.version ?? apt.version + 1,
      };
    },
  );
}
