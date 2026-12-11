import { describe, expect, it } from 'vitest';
import { validateTrackingConfig } from './tracking';

describe('GA4 & Meta Pixel Tracking Validator (Wave 5)', () => {
  it('accepts valid GA4 and Meta Pixel IDs and rejects XSS/malformed payloads', () => {
    expect(
      validateTrackingConfig({
        ga4MeasurementId: 'g-ab12cd34ef',
        metaPixelId: '123456789012345',
      }),
    ).toEqual({
      ga4MeasurementId: 'G-AB12CD34EF',
      metaPixelId: '123456789012345',
    });

    expect(validateTrackingConfig({})).toEqual({});
    expect(() =>
      validateTrackingConfig({ ga4MeasurementId: '<script>alert(1)</script>' }),
    ).toThrow();
    expect(() => validateTrackingConfig({ metaPixelId: 'not-numeric-123' })).toThrow();
  });
});
