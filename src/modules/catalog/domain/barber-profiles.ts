import { z } from 'zod';

const SAFE_IMAGE_URL_REGEX = /^(https:\/\/|\/)[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+$/;

export function isSafeImageUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length === 0 || trimmed.length > 500) return false;
  return SAFE_IMAGE_URL_REGEX.test(trimmed);
}

export const portfolioPhotoSchema = z.object({
  id: z.string().min(2).max(64),
  title: z.string().trim().min(2).max(80),
  styleTag: z.string().trim().min(2).max(40),
  imageUrl: z
    .string()
    .trim()
    .refine(isSafeImageUrl, 'Image URL must start with https:// or /')
    .optional(),
});

export const upsertBarberProfileSchema = z.object({
  id: z.string().uuid().optional(),
  branchId: z.string().uuid(),
  resourceId: z.string().uuid().optional(),
  displayName: z.string().trim().min(2).max(120),
  chairLabel: z.string().trim().min(1).max(40).default('Silla 1'),
  photoUrl: z
    .string()
    .trim()
    .refine(isSafeImageUrl, 'Photo URL must start with https:// or /')
    .nullable()
    .optional(),
  specialization: z.string().trim().min(2).max(160),
  experienceYears: z.number().int().min(0).max(60).default(1),
  bio: z.string().trim().max(500).default(''),
  characteristics: z.array(z.string().trim().min(2).max(60)).max(12).default([]),
  portfolioPhotos: z.array(portfolioPhotoSchema).max(12).default([]),
});

export const createBarberReviewSchema = z.object({
  authorName: z.string().trim().min(2).max(120),
  rating: z.number().int().min(1).max(5),
  comment: z.string().trim().min(4).max(600),
  serviceName: z.string().trim().min(2).max(120).default('Servicio verificado'),
});

export interface StoredBarberProfileRow {
  readonly id: string;
  readonly branchId: string;
  readonly displayName: string;
  readonly chairLabel: string;
  readonly photoUrl: string | null;
  readonly specialization: string;
  readonly experienceYears: number;
  readonly bio: string;
  readonly characteristics: readonly string[];
  readonly portfolioPhotos: readonly z.infer<typeof portfolioPhotoSchema>[];
}

export interface StoredBarberReviewRow {
  readonly id: string;
  readonly barberProfileId: string;
  readonly authorName: string;
  readonly rating: number;
  readonly comment: string;
  readonly serviceName: string;
  readonly createdAt: string;
}

export interface RankedBarberDto extends StoredBarberProfileRow {
  readonly rank: number;
  readonly averageRating: number;
  readonly reviewCount: number;
  readonly reviews: readonly StoredBarberReviewRow[];
}

export function rankStoredBarbers(
  profiles: readonly StoredBarberProfileRow[],
  reviews: readonly StoredBarberReviewRow[],
): readonly RankedBarberDto[] {
  const byBarber = new Map<string, StoredBarberReviewRow[]>();
  for (const rev of reviews) {
    const list = byBarber.get(rev.barberProfileId) ?? [];
    list.push(rev);
    byBarber.set(rev.barberProfileId, list);
  }

  const enriched = profiles.map((p) => {
    const list = byBarber.get(p.id) ?? [];
    const reviewCount = list.length;
    const averageRating =
      reviewCount === 0
        ? 0
        : Math.round((list.reduce((acc, r) => acc + r.rating, 0) / reviewCount) * 10) / 10;
    return {
      ...p,
      averageRating,
      reviewCount,
      reviews: list,
    };
  });

  enriched.sort((a, b) => {
    if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
    if (b.reviewCount !== a.reviewCount) return b.reviewCount - a.reviewCount;
    return a.displayName.localeCompare(b.displayName);
  });

  return enriched.map((item, idx) => ({
    ...item,
    rank: idx + 1,
  }));
}
