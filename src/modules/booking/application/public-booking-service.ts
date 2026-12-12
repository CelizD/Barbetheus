import type { Pool } from 'pg';
import { z } from 'zod';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { enforceRateLimit, type VerifiedActorContext } from '@/modules/iam';
import { getServerEnv } from '@/shared/config/env';
import { AppError } from '@/shared/http/errors';
import { parseTenantId, parseUserId, type RequestId, type TenantId } from '@/shared/kernel/ids';
import { verifySlotToken } from '../domain/availability';
import {
  availabilityQuerySchema,
  confirmAppointment,
  searchAvailability,
  type AvailableSlotView,
} from './booking-service';

/** Pseudo-user stamped on appointments/audit created through the anonymous public portal. */
export const PUBLIC_PORTAL_USER_ID = parseUserId('00000000-0000-4000-8000-0000000000a1');

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
const E164 = /^\+[1-9]\d{7,14}$/;

export const publicAvailabilityQuerySchema = availabilityQuerySchema;

export const publicBookingSchema = z
  .object({
    slotToken: z.string().min(20).max(2048),
    customerName: z.string().trim().min(2).max(120),
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    phone: z.string().trim().regex(E164, 'phone must be E.164 (+5215512345678)').optional(),
    transactionalConsent: z.literal(true, {
      error: 'Transactional consent is required to confirm a booking (BR-022).',
    }),
    marketingConsent: z.boolean().default(false),
  })
  .refine((d) => d.email || d.phone, {
    message: 'Provide an email or phone so we can confirm your booking.',
    path: ['email'],
  });

export type PublicBookingInput = z.infer<typeof publicBookingSchema>;

export interface PublicBookingMeta {
  readonly requestId: RequestId;
  readonly idempotencyKey?: string;
  readonly clientIp?: string | null;
}

export interface PublicBookingResult {
  readonly appointmentId: string;
  readonly status: 'confirmed';
  readonly branchId: string;
  readonly startAt: string;
  readonly endAt: string;
  readonly replayed: boolean;
}

async function resolvePublicActor(pool: Pool, slug: string): Promise<VerifiedActorContext> {
  if (!SLUG_REGEX.test(slug)) throw new AppError('NOT_FOUND');
  const tenantId = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ id: string | null }>(
      'SELECT core.resolve_public_tenant_id($1) AS id',
      [slug],
    );
    return res.rows[0]?.id ?? null;
  });
  if (!tenantId) throw new AppError('NOT_FOUND');

  // Least privilege: the anonymous visitor may only read availability and create 'public' bookings.
  return {
    sessionId: 'public-portal',
    userId: PUBLIC_PORTAL_USER_ID,
    tenantId: parseTenantId(tenantId),
    role: 'customer',
    permissions: new Set(['booking.read', 'booking.write']),
    mfaVerifiedAt: null,
    reauthenticatedAt: null,
  };
}

/** Anonymous availability search for an enabled public tenant (FR-015). */
export async function listPublicAvailability(
  pool: Pool,
  slug: string,
  query: z.infer<typeof publicAvailabilityQuerySchema>,
  meta: { readonly clientIp?: string | null },
): Promise<readonly AvailableSlotView[]> {
  if (meta.clientIp) {
    await enforceRateLimit(pool, {
      scope: 'public-availability:ip',
      subject: meta.clientIp,
      windowSeconds: 60,
      limit: 60,
    });
  }
  const actor = await resolvePublicActor(pool, slug);
  return searchAvailability(pool, actor, query);
}

/**
 * Anonymous booking: the slot MUST come from a server-signed, unexpired token issued by the
 * availability engine (hours, closures, buffers, skills already enforced); PostgreSQL's GiST
 * exclusion remains the authority against double-booking (BR-014).
 */
export async function createPublicBooking(
  pool: Pool,
  slug: string,
  input: PublicBookingInput,
  meta: PublicBookingMeta,
): Promise<PublicBookingResult> {
  const key = meta.idempotencyKey;
  if (!key || key.length < 8 || key.length > 128) {
    throw new AppError('VALIDATION_ERROR', {
      details: [
        { field: 'Idempotency-Key', issue: 'Header Idempotency-Key (8-128 chars) is required.' },
      ],
    });
  }

  if (meta.clientIp) {
    await enforceRateLimit(pool, {
      scope: 'public-booking:ip',
      subject: meta.clientIp,
      windowSeconds: 3600,
      limit: 10,
    });
  }
  const contact = input.email ?? input.phone ?? '';
  await enforceRateLimit(pool, {
    scope: `public-booking:contact:${slug}`,
    subject: contact,
    windowSeconds: 86_400,
    limit: 5,
  });

  const actor = await resolvePublicActor(pool, slug);
  const env = getServerEnv();
  const slot = verifySlotToken(input.slotToken, env.TENANT_HASH_SALT, Date.now());
  if (!slot || slot.tenantId !== actor.tenantId) {
    throw new AppError('SLOT_UNAVAILABLE', {
      details: [{ field: 'slotToken', issue: 'The selected time expired. Please choose another.' }],
    });
  }

  const customerId = await upsertPublicCustomer(pool, actor.tenantId, input);

  const result = await confirmAppointment(
    pool,
    actor,
    {
      branchId: slot.branchId,
      resourceId: slot.resourceId,
      serviceId: slot.serviceId,
      customerName: input.customerName,
      source: 'public',
      startAt: slot.startAt,
      endAt: slot.endAt,
      customerId,
    },
    {
      requestId: meta.requestId,
      idempotencyKey: key,
      clientIp: meta.clientIp ?? null,
    },
  );

  return {
    appointmentId: result.body.id,
    status: 'confirmed',
    branchId: result.body.branchId,
    startAt: result.body.startAt,
    endAt: result.body.endAt,
    replayed: result.replayed,
  };
}

/**
 * Finds or creates the CRM customer by contact and records explicit consents (BR-021, BR-022).
 * Existing customer data is never overwritten by anonymous input.
 */
async function upsertPublicCustomer(
  pool: Pool,
  tenantId: TenantId,
  input: PublicBookingInput,
): Promise<string> {
  return withTenantTransaction(
    pool,
    { tenantId, userId: PUBLIC_PORTAL_USER_ID },
    async (client) => {
      const found = await client.query<{ id: string }>(
        `SELECT id FROM crm.customers
         WHERE tenant_id = $1 AND status = 'active' AND deleted_at IS NULL
           AND (($2::text IS NOT NULL AND lower(email) = $2) OR ($3::text IS NOT NULL AND phone = $3))
         ORDER BY created_at ASC LIMIT 1`,
        [tenantId, input.email ?? null, input.phone ?? null],
      );
      let customerId = found.rows[0]?.id;
      if (!customerId) {
        const created = await client.query<{ id: string }>(
          `INSERT INTO crm.customers (tenant_id, full_name, email, phone)
           VALUES ($1, $2, $3, $4) RETURNING id`,
          [tenantId, input.customerName, input.email ?? null, input.phone ?? null],
        );
        customerId = created.rows[0]?.id;
      }
      if (!customerId) throw new AppError('INTERNAL_ERROR');

      const channels: readonly ('email' | 'whatsapp')[] = [
        ...(input.email ? (['email'] as const) : []),
        ...(input.phone ? (['whatsapp'] as const) : []),
      ];
      for (const channel of channels) {
        // Transactional consent is recorded as granted; marketing only opts IN when explicitly
        // requested and never downgrades an existing grant from anonymous input.
        await client.query(
          `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source, updated_by_user_id)
           VALUES ($1, $2, $3, 'transactional', true, 'public_portal', $4)
           ON CONFLICT (tenant_id, customer_id, channel, purpose) DO NOTHING`,
          [tenantId, customerId, channel, PUBLIC_PORTAL_USER_ID],
        );
        if (input.marketingConsent) {
          await client.query(
            `INSERT INTO crm.consents (tenant_id, customer_id, channel, purpose, granted, evidence_source, updated_by_user_id)
             VALUES ($1, $2, $3, 'marketing', true, 'public_portal', $4)
             ON CONFLICT (tenant_id, customer_id, channel, purpose) DO NOTHING`,
            [tenantId, customerId, channel, PUBLIC_PORTAL_USER_ID],
          );
        }
      }
      return customerId;
    },
  );
}
