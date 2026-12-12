import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import { isValidIanaTimeZone } from '@/shared/kernel/time';
import { ROLE_PERMISSION_TEMPLATES, SYSTEM_ROLES } from '../domain/rbac';
import { hashStaffPassword, newPasswordSchema } from '../domain/password';
import { generateOpaqueSessionToken, hashSessionToken } from '../domain/session';

export const onboardingSchema = z.object({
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
 * active membership, initial MFA-verified session, first branch, safe portal branding,
 * and first published service in a single transaction.
 */
export async function provisionTenantOnboarding(
  pool: Pool,
  input: OnboardingInput,
  meta: { readonly requestId: RequestId },
): Promise<OnboardingResult> {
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
    const sessionToken = generateOpaqueSessionToken();
    const tokenHash = hashSessionToken(sessionToken);

    try {
      await client.query(
        `INSERT INTO iam.tenants (id, slug, name, status) VALUES ($1, $2, $3, 'active')`,
        [tenantId, input.slug, input.businessName],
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

    // Every tenant starts on a 14-day trial of the entry plan (limits mirror SAAS_PLAN_CATALOG.starter;
    // a DB test keeps both in sync). Payment through the billing provider activates it (ADR-011).
    await client.query(
      `INSERT INTO core.saas_subscriptions (
         tenant_id, plan_code, status, max_branches, max_staff, monthly_price_minor, currency,
         current_period_start, current_period_end
       ) VALUES ($1, 'starter', 'trialing', 1, 5, 49900, 'MXN', now(), now() + interval '14 days')`,
      [tenantId],
    );

    await client.query(
      `INSERT INTO iam.memberships (tenant_id, user_id, role_id, status)
       VALUES ($1, $2, $3, 'active')`,
      [tenantId, ownerUserId, ownerRoleId],
    );

    const nowIso = new Date().toISOString();
    const expiresIso = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
    await client.query(
      `INSERT INTO iam.auth_sessions (tenant_id, user_id, token_hash, mfa_verified_at, reauthenticated_at, expires_at)
       VALUES ($1, $2, $3, NULL, $4, $5)`,
      [tenantId, ownerUserId, tokenHash, nowIso, expiresIso],
    );

    await client.query(
      `INSERT INTO core.branches (id, tenant_id, code, name, time_zone, currency, status)
       VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
      [branchId, tenantId, input.branchCode, input.branchName, input.timeZone, input.currency],
    );

    if (input.ownerEmail && input.ownerPassword) {
      await client.query(
        `INSERT INTO iam.staff_credentials (tenant_id, user_id, branch_id, email, password_hash, role_code, active)
         VALUES ($1, $2, $3, $4, $5, 'owner', true)`,
        [
          tenantId,
          ownerUserId,
          branchId,
          input.ownerEmail.trim().toLowerCase(),
          hashStaffPassword(input.ownerPassword),
        ],
      );
    }

    await client.query(
      `INSERT INTO core.portal_branding (tenant_id, display_name, tagline, accent_hex, booking_policy_text, public_enabled)
       VALUES ($1, $2, '', '#7D6234', 'Cancela o reprograma con al menos 2 horas de anticipación.', true)`,
      [tenantId, input.businessName],
    );

    await client.query(
      `INSERT INTO catalog.services (id, tenant_id, code, name, description, status)
       VALUES ($1, $2, 'srv-inicial', $3, $3, 'published')`,
      [serviceId, tenantId, input.firstServiceName],
    );

    await client.query(
      `INSERT INTO catalog.service_versions (
         tenant_id, service_id, version_number, duration_minutes, buffer_before_minutes, buffer_after_minutes, price_minor, currency
       )
       VALUES ($1, $2, 1, $3, 0, 5, $4, $5)`,
      [
        tenantId,
        serviceId,
        input.firstServiceDurationMinutes,
        input.firstServicePriceMinor,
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
      tenantId,
      slug: input.slug,
      ownerUserId,
      branchId,
      serviceId,
      sessionToken,
      publicPortalPath: `/book/${input.slug}`,
      adminConsolePath: '/admin',
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
