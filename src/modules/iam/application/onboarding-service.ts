import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { SAAS_PLAN_CATALOG } from '@/modules/core';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { isValidIanaTimeZone } from '@/shared/kernel/time';
import { ROLE_PERMISSION_TEMPLATES, SYSTEM_ROLES, type VerifiedActorContext } from '../domain/rbac';
import { assertPlatformOperator } from '../domain/platform-operator';
import { issueOwnerInvitation, type OwnerInvitation } from './private-invitation';
import { hashStaffPassword, newPasswordSchema } from '../domain/password';
import { generateOpaqueSessionToken, hashSessionToken } from '../domain/session';

export const onboardingSchema = z.object({
  planCode: z.enum(['starter', 'growth', 'enterprise']).default('starter'),
  businessName: z.string().trim().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{2,48}[a-z0-9]$/),
  ownerName: z.string().trim().min(2).max(120),
  ownerEmail: z.string().trim().email().max(254).optional(),
  ownerPassword: newPasswordSchema.optional(),
  branchName: z.string().trim().min(2).max(120),
  branchCode: z.string().regex(/^[a-z0-9][a-z0-9-]{1,31}$/),
  timeZone: z.string().trim().min(2).max(64).default('America/Mexico_City'),
  currency: z.enum(['MXN', 'USD']).default('MXN'),
  firstServiceName: z.string().trim().min(2).max(120),
  firstServiceDurationMinutes: z.number().int().min(10).max(240).default(45),
  firstServicePriceMinor: z.number().int().min(0).default(35_000),
});

export type OnboardingInput = z.infer<typeof onboardingSchema>;

export const privateTenantSchema = onboardingSchema
  .pick({
    businessName: true,
    slug: true,
    ownerName: true,
    branchName: true,
    branchCode: true,
    timeZone: true,
    currency: true,
  })
  .extend({
    ownerEmail: z.string().trim().email().max(254),
    validUntil: z.string().datetime({ offset: true }),
    maxStaff: z.number().int().min(1).max(1000).default(5),
  })
  .strict();

export type PrivateTenantInput = z.infer<typeof privateTenantSchema>;

export interface PrivateTenantResult {
  readonly tenantId: string;
  readonly slug: string;
  readonly ownerUserId: string;
  readonly branchId: string;
  readonly validUntil: string;
  readonly invitation: OwnerInvitation;
}

type ProvisionRequest =
  | { readonly kind: 'legacy'; readonly input: OnboardingInput }
  | {
      readonly kind: 'private';
      readonly input: PrivateTenantInput;
      readonly actor: VerifiedActorContext;
    };

type ProvisionResult =
  | { readonly kind: 'legacy'; readonly result: OnboardingResult }
  | { readonly kind: 'private'; readonly result: PrivateTenantResult };

export interface OnboardingResult {
  readonly tenantId: string;
  readonly slug: string;
  readonly ownerUserId: string;
  readonly branchId: string;
  readonly serviceId: string;
  readonly sessionToken: string;
  readonly publicPortalPath: string;
  readonly adminConsolePath: string;
}

/**
 * Atomically provisions a new barbershop tenant, owner profile, canonical RBAC roles,
 * active membership, initial non-MFA session, first branch, safe portal branding,
 * and first published service in a single transaction.
 */
export async function provisionTenantOnboarding(
  pool: Pool,
  input: OnboardingInput,
  meta: { readonly requestId: RequestId },
): Promise<OnboardingResult> {
  const result = await provisionTenant(pool, { kind: 'legacy', input }, meta);
  if (result.kind !== 'legacy') throw new AppError('INTERNAL_ERROR');
  return result.result;
}

export async function provisionPrivateTenant(
  pool: Pool,
  actor: VerifiedActorContext,
  input: PrivateTenantInput,
  meta: { readonly requestId: RequestId; readonly allowedUserIds: string | undefined },
): Promise<PrivateTenantResult> {
  assertPlatformOperator(actor, meta.allowedUserIds, true);
  const result = await provisionTenant(pool, { kind: 'private', input, actor }, meta);
  if (result.kind !== 'private') throw new AppError('INTERNAL_ERROR');
  return result.result;
}

async function provisionTenant(
  pool: Pool,
  request: ProvisionRequest,
  meta: { readonly requestId: RequestId },
): Promise<ProvisionResult> {
  const input = request.input;
  if (request.kind === 'private' && Date.parse(request.input.validUntil) <= Date.now()) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'validUntil', issue: 'Validity must end in the future.' }],
    });
  }
  if (!isValidIanaTimeZone(input.timeZone)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'timeZone', issue: `Invalid IANA time zone: ${input.timeZone}` }],
    });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const tenantId = randomUUID();
    const ownerUserId = randomUUID();
    const branchId = randomUUID();
    const serviceId = randomUUID();
    const sessionToken = request.kind === 'legacy' ? generateOpaqueSessionToken() : null;

    try {
      await client.query(
        `INSERT INTO iam.tenants (id, slug, name, status, default_currency) VALUES ($1, $2, $3, 'active', $4)`,
        [tenantId, input.slug, input.businessName, input.currency],
      );
    } catch (err: unknown) {
      if ((err as { code?: string }).code === '23505') {
        throw new AppError('CONFLICT', {
          details: [{ field: 'slug', issue: 'Tenant slug is already in use.' }],
        });
      }
      throw err;
    }

    await client.query(`INSERT INTO iam.users_profile (id, display_name) VALUES ($1, $2)`, [
      ownerUserId,
      input.ownerName,
    ]);

    let ownerRoleId = '';
    for (const roleCode of SYSTEM_ROLES) {
      const roleId = randomUUID();
      if (roleCode === 'owner') ownerRoleId = roleId;
      await client.query(
        `INSERT INTO iam.roles (id, tenant_id, code, name, is_system)
         VALUES ($1, $2, $3, $4, true)`,
        [roleId, tenantId, roleCode, roleCode],
      );
      for (const perm of ROLE_PERMISSION_TEMPLATES[roleCode]) {
        await client.query(
          `INSERT INTO iam.permissions (code, description)
           VALUES ($1, $1)
           ON CONFLICT (code) DO NOTHING`,
          [perm],
        );
        await client.query(
          `INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
           VALUES ($1, $2, $3)`,
          [tenantId, roleId, perm],
        );
      }
    }

    if (request.kind === 'private') {
      await client.query(
        `INSERT INTO core.saas_subscriptions (
           tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor, currency,
           current_period_start, current_period_end, manual_valid_until
         ) VALUES ($1, 'starter', 'active', 1, $2, 0, $3, now(), $4, $4)`,
        [tenantId, request.input.maxStaff, input.currency, request.input.validUntil],
      );
    } else {
      // The chosen catalog plan starts a 14-day trial, never a paid subscription (ADR-011).
      const plan = SAAS_PLAN_CATALOG[request.input.planCode];
      await client.query(
        `INSERT INTO core.saas_subscriptions (
           tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor, currency,
           current_period_start, current_period_end
         ) VALUES ($1, $2, 'trialing', $3, $4, $5, $6, now(), now() + interval '14 days')`,
        [
          tenantId,
          plan.code,
          plan.maxBranches,
          plan.maxStaff,
          plan.monthlyPriceMinor,
          plan.currency,
        ],
      );
    }

    await client.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active')`,
      [tenantId, ownerUserId, ownerRoleId],
    );

    if (sessionToken) {
      const nowIso = new Date().toISOString();
      const expiresIso = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
      await client.query(
        `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
         VALUES ($1, $2, $3, NULL, $4, $5)`,
        [tenantId, ownerUserId, hashSessionToken(sessionToken), nowIso, expiresIso],
      );
    }

    await client.query(
      `INSERT INTO core.branches (id, tenant_id, code, name, time_zone, currency, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
      [branchId, tenantId, input.branchCode, input.branchName, input.timeZone, input.currency],
    );

    const ownerPassword =
      request.kind === 'private' ? randomUUID() + randomUUID() : request.input.ownerPassword;
    if (input.ownerEmail && ownerPassword) {
      await client.query(
        `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code, active)
         VALUES ($1, $2, $3, $4, $5, 'owner', true)`,
        [
          tenantId,
          ownerUserId,
          branchId,
          input.ownerEmail.trim().toLowerCase(),
          hashStaffPassword(ownerPassword),
        ],
      );
    }

    await client.query(
      `INSERT INTO core.portal_branding (tenant_id, display_name, tagline, accent_hex, booking_policy_text, public_enabled)
       VALUES ($1, $2, '', '#7D6234', 'Cancela o reprograma con al menos 2 horas de anticipación.', $3)`,
      [tenantId, input.businessName, request.kind === 'legacy'],
    );

    if (request.kind === 'private') {
      const invitation = await issueOwnerInvitation(
        client,
        tenantId,
        ownerUserId,
        request.input.ownerEmail.trim().toLowerCase(),
      );
      await client.query(
        `INSERT INTO audit.events (
           tenant_id, actor_user_id, action, target_type, target_id, outcome, request_id, metadata
         ) VALUES ($1, $2, 'iam.tenant.private_created', 'tenant', $1::uuid::text, 'success', $3, $4::jsonb)`,
        [tenantId, request.actor.userId, meta.requestId, JSON.stringify({ slug: input.slug })],
      );
      await client.query('COMMIT');
      return {
        kind: 'private',
        result: {
          tenantId,
          slug: input.slug,
          ownerUserId,
          branchId,
          validUntil: request.input.validUntil,
          invitation,
        },
      };
    }

    const legacy = request.input;
    if (!sessionToken) throw new AppError('INTERNAL_ERROR');
    await client.query(
      `INSERT INTO catalog.services (id, tenant_id, code, name, description, status)
       VALUES ($1, $2, 'srv-inicial', $3, $3, 'published')`,
      [serviceId, tenantId, legacy.firstServiceName],
    );

    await client.query(
      `INSERT INTO catalog.service_versions (
         tenant_id, service_id, version_number, duration_minutes, buffer_before_minutes, buffer_after_minutes, price_minor, currency
       )
       VALUES ($1, $2, 1, $3, 0, 5, $4, $5)`,
      [
        tenantId,
        serviceId,
        legacy.firstServiceDurationMinutes,
        legacy.firstServicePriceMinor,
        input.currency,
      ],
    );

    await client.query(
      `INSERT INTO catalog.service_branches (tenant_id, service_id, branch_id, enabled)
       VALUES ($1, $2, $3, true)`,
      [tenantId, serviceId, branchId],
    );

    await client.query(
      `INSERT INTO audit.events (
         tenant_id, actor_user_id, action, target_type, target_id, outcome, request_id, metadata
       )
       VALUES ($1, $2, 'iam.tenant.onboarded', 'tenant', $3, 'success', $4, $5::jsonb)`,
      [tenantId, ownerUserId, tenantId, meta.requestId, JSON.stringify({ slug: input.slug })],
    );

    await client.query('COMMIT');

    return {
      kind: 'legacy',
      result: {
        tenantId,
        slug: input.slug,
        ownerUserId,
        branchId,
        serviceId,
        sessionToken,
        publicPortalPath: `/book/${input.slug}`,
        adminConsolePath: '/admin',
      },
    };
  } catch (err) {
    await client.query('ROLLBACK');
    if ((err as { code?: string }).code === '23505') throw new AppError('CONFLICT');
    throw err;
  } finally {
    client.release();
  }
}
