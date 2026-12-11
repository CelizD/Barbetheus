import { AppError } from '@/shared/http/errors';

const GA4_ID_REGEX = /^G-[A-Z0-9]{6,16}$/;
const META_PIXEL_REGEX = /^\d{12,18}$/;

export interface TrackingConfig {
  readonly ga4MeasurementId?: string;
  readonly metaPixelId?: string;
}

/**
 * Strictly validates GA4 Measurement IDs and Meta Pixel IDs to prevent XSS/injection.
 */
export function validateTrackingConfig(input: {
  readonly ga4MeasurementId?: string;
  readonly metaPixelId?: string;
}): TrackingConfig {
  const ga4 = input.ga4MeasurementId?.trim().toUpperCase() || undefined;
  const pixel = input.metaPixelId?.trim() || undefined;

  if (ga4 && !GA4_ID_REGEX.test(ga4)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'ga4MeasurementId', issue: 'Invalid GA4 ID (expected G-XXXXXXXXXX).' }],
    });
  }
  if (pixel && !META_PIXEL_REGEX.test(pixel)) {
    throw new AppError('VALIDATION_ERROR', {
      details: [{ field: 'metaPixelId', issue: 'Invalid Meta Pixel ID (expected 12-18 digits).' }],
    });
  }
  return {
    ...(ga4 ? { ga4MeasurementId: ga4 } : {}),
    ...(pixel ? { metaPixelId: pixel } : {}),
  };
}
