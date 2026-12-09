import { describe, expect, it } from 'vitest';
import { contrastRatio, validateSafeBranding } from './branding';

describe('Public portal safe branding tokens (FR-015, NFR-006)', () => {
  it('computes WCAG 2.2 contrast ratios accurately and accepts high-contrast safe tokens', () => {
    expect(contrastRatio('#141414', '#FFFFFF')).toBeGreaterThan(18);

    const safe = validateSafeBranding({
      displayName: 'Barbería Clásica Roma',
      tagline: 'Cortes tradicionales y afeitado con navaja',
      accentHex: '#7D6234', // >= 4.5:1 on white
      logoUrl: 'https://cdn.example.com/logo.png',
      bookingPolicyText: 'Cancela con al menos 2 horas de anticipación.',
    });
    expect(safe.displayName).toBe('Barbería Clásica Roma');
  });

  it('rejects low-contrast accent colors, non-HTTPS logos, and HTML/script injection', () => {
    // Low contrast yellow on white -> RULE_VIOLATION
    expect(() =>
      validateSafeBranding({
        displayName: 'Barbería Sol',
        accentHex: '#F5E663',
        bookingPolicyText: 'Política válida de cancelación.',
      }),
    ).toThrow();

    // Script injection in displayName -> VALIDATION_ERROR
    expect(() =>
      validateSafeBranding({
        displayName: '<script>alert(1)</script>',
        accentHex: '#141414',
        bookingPolicyText: 'Política válida de cancelación.',
      }),
    ).toThrow();

    // Non-HTTPS logoUrl -> VALIDATION_ERROR
    expect(() =>
      validateSafeBranding({
        displayName: 'Barbería Segura',
        accentHex: '#141414',
        logoUrl: 'http://insecure.example.com/logo.png',
        bookingPolicyText: 'Política válida de cancelación.',
      }),
    ).toThrow();
  });
});
