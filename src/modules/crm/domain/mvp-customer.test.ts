import { describe, expect, it } from 'vitest';
import {
  createMvpCustomerSchema,
  updateMvpCustomerSchema,
  normalizePhone,
  normalizeEmail,
  mvpCustomerNoteSchema,
  mvpCustomerSearchSchema,
} from './mvp-customer';

describe('MVP customer boundaries', () => {
  const profile = {
    fullName: 'Synthetic Customer',
    email: 'test@example.test',
    phone: '+52 (555) 123-4567',
    preferredResourceId: null,
  };
  it('normalizes contact identity without guessing country code', () => {
    expect(normalizePhone('+52 (555) 123-4567')).toBe('525551234567');
    expect(normalizeEmail(' TEST@EXAMPLE.TEST ')).toBe('test@example.test');
  });
  it('requires a contact and rejects malformed or injected fields', () => {
    expect(createMvpCustomerSchema.safeParse(profile).success).toBe(true);
    expect(
      createMvpCustomerSchema.safeParse({ ...profile, email: null, phone: null }).success,
    ).toBe(false);
    expect(createMvpCustomerSchema.safeParse({ ...profile, phone: '--------' }).success).toBe(
      false,
    );
    expect(createMvpCustomerSchema.safeParse({ ...profile, tenantId: 'foreign' }).success).toBe(
      false,
    );
    expect(
      createMvpCustomerSchema.safeParse({ ...profile, preferredResourceId: 'foreign' }).success,
    ).toBe(false);
    expect(updateMvpCustomerSchema.safeParse({ ...profile, expectedVersion: 0 }).success).toBe(
      false,
    );
    expect(updateMvpCustomerSchema.safeParse({ ...profile, expectedVersion: 1 }).success).toBe(
      true,
    );
  });
  it('limits notes to declared non-sensitive categories and search size', () => {
    expect(
      mvpCustomerNoteSchema.safeParse({
        body: 'Synthetic note',
        purpose: 'operational',
        visibility: 'staff',
      }).success,
    ).toBe(true);
    expect(
      mvpCustomerNoteSchema.safeParse({ body: 'x', purpose: 'allergy_note', visibility: 'staff' })
        .success,
    ).toBe(false);
    expect(mvpCustomerSearchSchema.safeParse({ query: 'x'.repeat(121) }).success).toBe(false);
  });
});
