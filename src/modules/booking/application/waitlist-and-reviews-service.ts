import type { Pool } from 'pg';
import { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import { assertAuthorized, assertBranchAccess, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';

const HTML_PATTERN = /<[^>]*>|javascript:|on\w+\s*=/i;

export const addToWaitlistSchema = z.object({
  branchId: z.string().uuid(),
  serviceId: z.string().uuid(),
  customerName: z.string().trim().min(1).max(120),
  contactMasked: z.string().trim().min(2).max(160),
  preferredDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

export const offerWaitlistSlotSchema = z.object({
  offerTtlMinutes: z.number().int().min(5).max(240).default(30),
  slotStartUtc: z.string().datetime(),
});

export const submitReviewSchema = z.object({
  appointmentId: z.string().uuid(),
  rating: z.number().int().min(1).max(5),
  comment: z
    .string()
    .trim()
    .max(1000)
    .default('')
    .refine((v) => !HTML_PATTERN.test(v), 'HTML or executable content is prohibited.'),
});

export interface WaitlistAuditMeta {
  readonly requestId: RequestId;
  readonly clientIp?: string | null;
}

/**
 * Adds a customer to the branch waitlist (BOOKING_ENGINE.md §7).
 */
export async function addToWaitlist(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof addToWaitlistSchema>,
  meta: WaitlistAuditMeta,
): Promise<{ readonly id: string; readonly status: string }> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const res = await client.query<{ id: string; status: string }>(
        `INSERT INTO booking.waitlist_entries (
           tenant_id, branch_id, service_id, customer_name, contact_masked, preferred_date, status
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'waiting')
         RETURNING id, status`,
        [
          actor.tenantId,
          input.branchId,
          input.serviceId,
          input.customerName,
          input.contactMasked,
          input.preferredDate,
        ],
      );
      const row = res.rows[0]!;
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'booking.waitlist.added',
        targetType: 'waitlist_entry',
        targetId: row.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { branchId: input.branchId, preferredDate: input.preferredDate },
      });
      return row;
    },
  );
}

/**
 * Issues a time-bounded slot offer to a waitlisted customer and writes an outbox event
 * WITHOUT falsely confirming an appointment (BOOKING_ENGINE.md §7).
 */
export async function offerWaitlistSlot(
  pool: Pool,
  actor: VerifiedActorContext,
  entryId: string,
  input: z.infer<typeof offerWaitlistSlotSchema>,
  meta: WaitlistAuditMeta,
): Promise<{ readonly id: string; readonly status: 'offered'; readonly offerExpiresAt: string }> {
  assertAuthorized(actor, { action: 'booking.write', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const offerExpiresAt = new Date(Date.now() + input.offerTtlMinutes * 60_000).toISOString();
      const res = await client.query<{ id: string }>(
        `UPDATE booking.waitlist_entries
         SET status = 'offered', offer_expires_at = $3
         WHERE tenant_id = $1 AND id = $2 AND status = 'waiting'
         RETURNING id`,
        [actor.tenantId, entryId, offerExpiresAt],
      );
      if (!res.rows[0]) {
        throw new AppError('CONFLICT', {
          details: [
            { field: 'entryId', issue: 'Waitlist entry not found or not in waiting state.' },
          ],
        });
      }

      await client.query(
        `INSERT INTO audit.outbox_events (tenant_id, event_type, payload, request_id, status)
         VALUES ($1, 'booking.waitlist.slot_offered', $2::jsonb, $3, 'pending')`,
        [
          actor.tenantId,
          JSON.stringify({
            waitlistEntryId: entryId,
            slotStartUtc: input.slotStartUtc,
            offerExpiresAt,
          }),
          meta.requestId,
        ],
      );

      return { id: entryId, status: 'offered', offerExpiresAt };
    },
  );
}

/**
 * Records a post-visit review strictly for a completed appointment (1 review per visit).
 */
export async function submitPostVisitReview(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof submitReviewSchema>,
  meta: WaitlistAuditMeta,
): Promise<{ readonly id: string; readonly rating: number }> {
  assertAuthorized(actor, { action: 'booking.read', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const apptRes = await client.query<{ id: string; branch_id: string; status: string }>(
        `SELECT id, branch_id, status FROM booking.appointments
         WHERE tenant_id = $1 AND id = $2`,
        [actor.tenantId, input.appointmentId],
      );
      const appt = apptRes.rows[0];
      if (!appt) {
        throw new AppError('NOT_FOUND');
      }
      if (appt.status !== 'completed') {
        throw new AppError('RULE_VIOLATION', {
          details: [
            {
              field: 'appointmentId',
              issue: 'Reviews can only be submitted for completed visits.',
            },
          ],
        });
      }

      const res = await client.query<{ id: string; rating: number }>(
        `INSERT INTO booking.post_visit_reviews (
           tenant_id, branch_id, appointment_id, rating, comment, published
         )
         VALUES ($1, $2, $3, $4, $5, true)
         RETURNING id, rating`,
        [actor.tenantId, appt.branch_id, appt.id, input.rating, input.comment],
      );
      const review = res.rows[0]!;
      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'booking.review.submitted',
        targetType: 'post_visit_review',
        targetId: review.id,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { appointmentId: appt.id, rating: review.rating },
      });
      return review;
    },
  );
}
