import { z } from 'zod';
import { AppError } from '@/shared/http/errors';

const HTML_OR_SCRIPT_PATTERN = /<[^>]*>|javascript:|data:|vbscript:|on\w+\s*=/i;

export const safeBrandingSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(2)
    .max(120)
    .refine(
      (v) => !HTML_OR_SCRIPT_PATTERN.test(v),
      'HTML or executable content is prohibited (FR-015).',
    ),
  tagline: z
    .string()
    .trim()
    .max(200)
    .default('')
    .refine(
      (v) => !HTML_OR_SCRIPT_PATTERN.test(v),
      'HTML or executable content is prohibited (FR-015).',
    ),
  accentHex: z.string().regex(/^#[0-9A-Fa-f]{6}$/, 'accentHex must be a 6-digit hex color.'),
  logoUrl: z
    .string()
    .url()
    .refine((url) => url.startsWith('https://'), 'logoUrl must use HTTPS.')
    .nullable()
    .optional(),
  bookingPolicyText: z
    .string()
    .trim()
    .min(5)
    .max(500)
    .refine(
      (v) => !HTML_OR_SCRIPT_PATTERN.test(v),
      'HTML or executable content is prohibited (FR-015).',
    ),
});

export type SafeBrandingInput = z.infer<typeof safeBrandingSchema>;

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function channelLuminance(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * channelLuminance(r) + 0.7152 * channelLuminance(g) + 0.0722 * channelLuminance(b);
}

/**
 * Computes WCAG 2.2 contrast ratio between two hex colors (1.0 to 21.0).
 */
export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Validates tenant branding tokens and enforces WCAG 2.2 AA contrast >= 4.5:1 against white surface
 * so tenant customization can never inject code or break accessibility (FR-015, NFR-006).
 */
export function validateSafeBranding(input: unknown): SafeBrandingInput {
  const parsed = safeBrandingSchema.safeParse(input);
  if (!parsed.success) {
    throw new AppError('VALIDATION_ERROR', {
      details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), issue: i.message })),
    });
  }

  const ratioOnWhite = contrastRatio(parsed.data.accentHex, '#FFFFFF');
  if (ratioOnWhite < 4.5) {
    throw new AppError('RULE_VIOLATION', {
      details: [
        {
          field: 'accentHex',
          issue: `Accent color contrast on white (${ratioOnWhite.toFixed(2)}:1) must be >= 4.5:1 (WCAG 2.2 AA).`,
        },
      ],
    });
  }

  return parsed.data;
}
