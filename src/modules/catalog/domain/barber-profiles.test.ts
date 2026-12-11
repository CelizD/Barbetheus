import { describe, expect, it } from 'vitest';
import {
  isSafeImageUrl,
  rankStoredBarbers,
  upsertBarberProfileSchema,
  type StoredBarberProfileRow,
  type StoredBarberReviewRow,
} from './barber-profiles';

describe('Catalog barber-profiles domain (validation & ranking)', () => {
  it('allows https:// and relative image paths while blocking unsafe schemes', () => {
    expect(isSafeImageUrl('https://cdn.example.com/barbers/mateo.jpg')).toBe(true);
    expect(isSafeImageUrl('/images/barbers/mateo.webp')).toBe(true);
    expect(isSafeImageUrl('javascript:alert(1)')).toBe(false);
    expect(isSafeImageUrl('data:text/html,<script>alert(1)</script>')).toBe(false);
    expect(isSafeImageUrl('')).toBe(false);
  });

  it('validates barber profile payloads with portfolio photos', () => {
    const parsed = upsertBarberProfileSchema.safeParse({
      branchId: '11111111-1111-4111-8111-111111111111',
      displayName: 'Mateo R.',
      specialization: 'Fade clásico & navaja',
      experienceYears: 8,
      characteristics: ['Navaja tradicional', 'Puntual'],
      portfolioPhotos: [
        {
          id: 'cut-1',
          title: 'Mid Fade',
          styleTag: 'Fade',
          imageUrl: 'https://cdn.example.com/cuts/mid-fade.jpg',
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it('ranks barbers by average rating desc, then review count desc, then name asc', () => {
    const profiles: readonly StoredBarberProfileRow[] = [
      {
        id: 'b-1',
        branchId: 'br-1',
        displayName: 'Carlos V.',
        chairLabel: 'Silla 2',
        photoUrl: null,
        specialization: 'Barba',
        experienceYears: 5,
        bio: '',
        characteristics: [],
        portfolioPhotos: [],
      },
      {
        id: 'b-2',
        branchId: 'br-1',
        displayName: 'Mateo R.',
        chairLabel: 'Silla 1',
        photoUrl: null,
        specialization: 'Fade',
        experienceYears: 8,
        bio: '',
        characteristics: [],
        portfolioPhotos: [],
      },
      {
        id: 'b-3',
        branchId: 'br-1',
        displayName: 'Sofía G.',
        chairLabel: 'Silla 3',
        photoUrl: null,
        specialization: 'Skin Fade',
        experienceYears: 6,
        bio: '',
        characteristics: [],
        portfolioPhotos: [],
      },
    ];

    const reviews: readonly StoredBarberReviewRow[] = [
      {
        id: 'r-1',
        barberProfileId: 'b-2',
        authorName: 'Diego',
        rating: 5,
        comment: 'Excelente fade',
        serviceName: 'Corte',
        createdAt: '2026-12-10T10:00:00Z',
      },
      {
        id: 'r-2',
        barberProfileId: 'b-2',
        authorName: 'Luis',
        rating: 5,
        comment: 'Muy bueno',
        serviceName: 'Corte',
        createdAt: '2026-12-10T11:00:00Z',
      },
      {
        id: 'r-3',
        barberProfileId: 'b-3',
        authorName: 'Ana',
        rating: 5,
        comment: 'Top!',
        serviceName: 'Fade',
        createdAt: '2026-12-10T12:00:00Z',
      },
    ];

    const ranked = rankStoredBarbers(profiles, reviews);
    expect(ranked.map((r) => `${r.rank}:${r.displayName}:${r.averageRating}`)).toEqual([
      '1:Mateo R.:5',
      '2:Sofía G.:5',
      '3:Carlos V.:0',
    ]);
  });
});
