import type { Pool } from 'pg';
import type { z } from 'zod';
import { withTenantTransaction } from '@/adapters/postgres/tenant-context';
import { assertAuthorized, assertBranchAccess, type VerifiedActorContext } from '@/modules/iam';
import { AppError } from '@/shared/http/errors';
import {
  rankStoredBarbers,
  type RankedBarberDto,
  type StoredBarberProfileRow,
  type StoredBarberReviewRow,
  type createBarberReviewSchema,
  type upsertBarberProfileSchema,
} from '../domain/barber-profiles';

interface RawProfileDbRow {
  readonly id: string;
  readonly branch_id: string;
  readonly display_name: string;
  readonly chair_label: string;
  readonly photo_url: string | null;
  readonly specialization: string;
  readonly experience_years: number;
  readonly bio: string;
  readonly characteristics: readonly string[];
  readonly portfolio_photos: StoredBarberProfileRow['portfolioPhotos'];
}

interface RawReviewDbRow {
  readonly id: string;
  readonly barber_profile_id: string;
  readonly author_name: string;
  readonly rating: number;
  readonly comment: string;
  readonly service_name: string;
  readonly created_at: Date | string;
}

function mapProfileRow(row: RawProfileDbRow): StoredBarberProfileRow {
  return {
    id: row.id,
    branchId: row.branch_id,
    displayName: row.display_name,
    chairLabel: row.chair_label,
    photoUrl: row.photo_url,
    specialization: row.specialization,
    experienceYears: Number(row.experience_years),
    bio: row.bio,
    characteristics: Array.isArray(row.characteristics) ? row.characteristics : [],
    portfolioPhotos: Array.isArray(row.portfolio_photos) ? row.portfolio_photos : [],
  };
}

function mapReviewRow(row: RawReviewDbRow): StoredBarberReviewRow {
  return {
    id: row.id,
    barberProfileId: row.barber_profile_id,
    authorName: row.author_name,
    rating: Number(row.rating),
    comment: row.comment,
    serviceName: row.service_name,
    createdAt:
      row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at),
  };
}

export async function listRankedBarberProfiles(
  pool: Pool,
  actor: VerifiedActorContext,
  branchId?: string,
): Promise<readonly RankedBarberDto[]> {
  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const profileQuery = branchId
        ? await client.query<RawProfileDbRow>(
            `SELECT id, branch_id, display_name, chair_label, photo_url, specialization,
                  experience_years, bio, characteristics, portfolio_photos
           FROM catalog.barber_profiles
           WHERE active = true AND branch_id = $1
           ORDER BY display_name ASC`,
            [branchId],
          )
        : await client.query<RawProfileDbRow>(
            `SELECT id, branch_id, display_name, chair_label, photo_url, specialization,
                  experience_years, bio, characteristics, portfolio_photos
           FROM catalog.barber_profiles
           WHERE active = true
           ORDER BY display_name ASC`,
          );

      const reviewQuery = await client.query<RawReviewDbRow>(
        `SELECT id, barber_profile_id, author_name, rating, comment, service_name, created_at
       FROM crm.barber_reviews
       ORDER BY created_at DESC`,
      );

      return rankStoredBarbers(
        profileQuery.rows.map(mapProfileRow),
        reviewQuery.rows.map(mapReviewRow),
      );
    },
  );
}

export async function upsertBarberProfile(
  pool: Pool,
  actor: VerifiedActorContext,
  input: z.infer<typeof upsertBarberProfileSchema>,
): Promise<StoredBarberProfileRow> {
  assertAuthorized(actor, { action: 'catalog.manage', tenantId: actor.tenantId });
  assertBranchAccess(actor, input.branchId);

  return withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      if (input.id) {
        const updated = await client.query<RawProfileDbRow>(
          `UPDATE catalog.barber_profiles
         SET display_name = $1,
             chair_label = $2,
             photo_url = $3,
             specialization = $4,
             experience_years = $5,
             bio = $6,
             characteristics = $7::jsonb,
             portfolio_photos = $8::jsonb
         WHERE id = $9 AND tenant_id = $10
         RETURNING id, branch_id, display_name, chair_label, photo_url, specialization,
                   experience_years, bio, characteristics, portfolio_photos`,
          [
            input.displayName,
            input.chairLabel,
            input.photoUrl ?? null,
            input.specialization,
            input.experienceYears,
            input.bio,
            JSON.stringify(input.characteristics),
            JSON.stringify(input.portfolioPhotos),
            input.id,
            actor.tenantId,
          ],
        );
        if (updated.rows[0]) {
          return mapProfileRow(updated.rows[0]);
        }
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Barber profile not found.' }] });
      }

      const inserted = await client.query<RawProfileDbRow>(
        `INSERT INTO catalog.barber_profiles (
         tenant_id, branch_id, resource_id, display_name, chair_label, photo_url,
         specialization, experience_years, bio, characteristics, portfolio_photos
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)
       RETURNING id, branch_id, display_name, chair_label, photo_url, specialization,
                 experience_years, bio, characteristics, portfolio_photos`,
        [
          actor.tenantId,
          input.branchId,
          input.resourceId ?? null,
          input.displayName,
          input.chairLabel,
          input.photoUrl ?? null,
          input.specialization,
          input.experienceYears,
          input.bio,
          JSON.stringify(input.characteristics),
          JSON.stringify(input.portfolioPhotos),
        ],
      );
      return mapProfileRow(inserted.rows[0]!);
    },
  );
}

export async function addBarberReview(
  pool: Pool,
  actor: VerifiedActorContext,
  barberProfileId: string,
  input: z.infer<typeof createBarberReviewSchema>,
): Promise<{
  readonly review: StoredBarberReviewRow;
  readonly ranking: readonly RankedBarberDto[];
}> {
  const review = await withTenantTransaction(
    pool,
    { tenantId: actor.tenantId, userId: actor.userId },
    async (client) => {
      const exists = await client.query<{ id: string }>(
        `SELECT id FROM catalog.barber_profiles WHERE id = $1`,
        [barberProfileId],
      );
      if (!exists.rows[0]) {
        throw new AppError('NOT_FOUND', { details: [{ issue: 'Barber profile not found.' }] });
      }

      const inserted = await client.query<RawReviewDbRow>(
        `INSERT INTO crm.barber_reviews (
           tenant_id, barber_profile_id, author_name, rating, comment, service_name, verified
         )
         VALUES ($1, $2, $3, $4, $5, $6, true)
         RETURNING id, barber_profile_id, author_name, rating, comment, service_name, created_at`,
        [
          actor.tenantId,
          barberProfileId,
          input.authorName,
          input.rating,
          input.comment,
          input.serviceName,
        ],
      );
      return mapReviewRow(inserted.rows[0]!);
    },
  );

  const ranking = await listRankedBarberProfiles(pool, actor);
  return { review, ranking };
}
