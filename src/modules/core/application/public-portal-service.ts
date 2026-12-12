import type { Pool } from 'pg';
import {
  withTenantTransaction,
  withUnscopedAppTransaction,
} from '@/adapters/postgres/tenant-context';
import { recordAuditEvent } from '@/modules/audit';
import {
  assertAuthorized,
  assertInteractiveSession,
  type VerifiedActorContext,
} from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import type { RequestId } from '@/shared/kernel/ids';
import type { CurrencyCode } from '@/shared/kernel/money';
import { validateSafeBranding, type SafeBrandingInput } from '../domain/branding';

export interface PublicPortalCatalog {
  readonly tenantSlug: string;
  readonly branding: {
    readonly displayName: string;
    readonly tagline: string;
    readonly accentHex: string;
    readonly logoUrl: string | null;
    readonly bookingPolicyText: string;
  };
  readonly branches: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly timeZone: string;
    readonly currency: CurrencyCode;
  }[];
  readonly services: readonly {
    readonly id: string;
    readonly code: string;
    readonly name: string;
    readonly description: string;
    readonly durationMinutes: number;
    readonly priceMinor: number;
    readonly currency: CurrencyCode;
    readonly branchIds: readonly string[];
  }[];
}

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;

/**
 * Resolves public-only catalog & safe branding for an enabled tenant slug.
 * Never returns draft services or customer PII (FR-015, SEC-003).
 */
export async function getPublicPortalCatalog(
  pool: Pool,
  slug: string,
): Promise<PublicPortalCatalog> {
  if (!SLUG_REGEX.test(slug)) {
    throw new AppError('NOT_FOUND');
  }

  const catalog = await withUnscopedAppTransaction(pool, async (client) => {
    const res = await client.query<{ catalog: PublicPortalCatalog | null }>(
      'SELECT core.resolve_public_portal_catalog($1) AS catalog',
      [slug],
    );
    return res.rows[0]?.catalog ?? null;
  });

  if (!catalog) {
    throw new AppError('NOT_FOUND');
  }

  return catalog;
}

export interface OwnerPortalSettings extends SafeBrandingInput {
  readonly slug: string;
  readonly publicEnabled: boolean;
}

/** Read only the verified owner's tenant profile, including unpublished portals. */
export async function getOwnerPortalSettings(
  pool: Pool,
  actor: VerifiedActorContext,
): Promise<OwnerPortalSettings> {
  assertInteractiveSession(actor);
  if (actor.role !== 'owner') throw new AppError('FORBIDDEN');
  assertAuthorized(actor, { action: 'branch.manage', tenantId: actor.tenantId });
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const result = await client.query<OwnerPortalSettings>(
        `SELECT t.slug, p.display_name AS "displayName", p.tagline, p.accent_hex AS "accentHex",
              p.logo_url AS "logoUrl", p.booking_policy_text AS "bookingPolicyText",
              p.public_enabled AS "publicEnabled"
       FROM iam.tenants t JOIN core.portal_branding p ON p.tenant_id = t.id
       WHERE t.id = $1`,
        [actor.tenantId],
      );
      if (!result.rows[0]) throw new AppError('NOT_FOUND');
      return result.rows[0];
    },
  );
}

/**
 * Updates tenant portal branding using strictly validated safe tokens (FR-015, NFR-006).
 */
export async function upsertPortalBranding(
  pool: Pool,
  actor: VerifiedActorContext,
  input: SafeBrandingInput & { readonly publicEnabled?: boolean },
  meta: { readonly requestId: RequestId; readonly clientIp?: string | null },
): Promise<{ readonly tenantId: string; readonly publicEnabled: boolean }> {
  assertAuthorized(actor, { action: 'tenant.manage', tenantId: actor.tenantId });
  const safe = validateSafeBranding(input);
  const publicEnabled = input.publicEnabled ?? true;

  await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      await client.query(
        `INSERT INTO core.portal_branding (
           tenant_id, display_name, tagline, accent_hex, logo_url, booking_policy_text, public_enabled
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (tenant_id) DO UPDATE
         SET display_name = EXCLUDED.display_name,
             tagline = EXCLUDED.tagline,
             accent_hex = EXCLUDED.accent_hex,
             logo_url = EXCLUDED.logo_url,
             booking_policy_text = EXCLUDED.booking_policy_text,
             public_enabled = EXCLUDED.public_enabled`,
        [
          actor.tenantId,
          safe.displayName,
          safe.tagline,
          safe.accentHex,
          safe.logoUrl ?? null,
          safe.bookingPolicyText,
          publicEnabled,
        ],
      );

      await recordAuditEvent(client, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'core.portal_branding.updated',
        targetType: 'tenant',
        targetId: actor.tenantId,
        outcome: 'success',
        requestId: meta.requestId,
        clientIp: meta.clientIp ?? null,
        metadata: { accentHex: safe.accentHex, publicEnabled },
      });
    },
  );

  return { tenantId: actor.tenantId, publicEnabled };
}
