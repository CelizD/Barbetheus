import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  retentionSettingsSchema,
  retentionPreferenceSchema,
  retentionActionSchema,
  retentionPhone,
  retentionMessage,
} from './retention';

describe('manual retention policies', () => {
  it('requires explicit cadence and a unique selected service before enabling', () => {
    const id = randomUUID();
    expect(
      retentionSettingsSchema.safeParse({ enabled: true, intervalDays: 15, serviceIds: [id] })
        .success,
    ).toBe(true);
    for (const value of [
      { enabled: true, intervalDays: 15, serviceIds: [] },
      { enabled: true, intervalDays: 0, serviceIds: [id] },
      { enabled: true, intervalDays: 366, serviceIds: [id] },
      { enabled: true, intervalDays: 15, serviceIds: [id, id] },
    ])
      expect(retentionSettingsSchema.safeParse(value).success).toBe(false);
  });
  it('does not guess an international number or accept a URL or malformed contact', () => {
    expect(retentionPhone('+52 (55) 0000-0001')).toBe('525500000001');
    expect(retentionPhone('+1 555 000 0001')).toBe('15550000001');
    for (const p of [
      null,
      '5500000001',
      '+52 1 5500000001',
      'abc+525500000001',
      '525500000001?text=hi',
      '++525500000001',
    ])
      expect(retentionPhone(p)).toBeNull();
    expect(
      retentionPreferenceSchema.safeParse({
        customerId: randomUUID(),
        intervalDays: null,
        expectedVersion: 1,
        phone: 'not a phone',
        marketingConsent: true,
        consentConfirmed: true,
      }).success,
    ).toBe(false);
  });
  it('requires an explicit confirmation before recording contact and generates localized editable nudge text', () => {
    const ids = { customerId: randomUUID(), appointmentId: randomUUID() };
    expect(
      retentionActionSchema.safeParse({ action: 'contacted', ...ids, confirmed: false }).success,
    ).toBe(false);
    expect(
      retentionActionSchema.safeParse({ action: 'contacted', ...ids, confirmed: true }).success,
    ).toBe(true);
    expect(retentionActionSchema.safeParse({ action: 'snooze', ...ids, days: 31 }).success).toBe(
      false,
    );
    expect(retentionMessage('Synthetic Test', 15, 'Test Shop', 'es')).toContain('15 días');
    expect(retentionMessage('Synthetic Test', 15, 'Test Shop', 'en')).toContain('15 days');
  });
});
