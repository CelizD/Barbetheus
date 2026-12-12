import { describe, expect, it } from 'vitest';
import { renderBillingEmail, type BillingNotificationKind } from './billing-email';

const ctx = {
  tenantName: 'Barbería "Don Pepe"\r\nBcc: evil@example.test',
  billingUrl: 'https://app.example.test/billing',
  periodEnd: new Date('2030-01-15T00:00:00Z'),
  retentionUntil: new Date('2030-04-01T00:00:00Z'),
};
const KINDS: BillingNotificationKind[] = [
  'payment_failed',
  'payment_reminder_3d',
  'payment_final_warning',
  'suspended',
  'canceled',
  'reactivated',
  'trial_ending',
];

describe('renderBillingEmail', () => {
  it.each(KINDS)(
    '%s is bilingual, links only to the billing page and has no header injection',
    (kind) => {
      const mail = renderBillingEmail(kind, ctx);
      expect(mail.subject).toContain(' / ');
      expect(mail.subject).not.toMatch(/[\r\n]/);
      expect(mail.textBody).toContain('Plan y facturación: https://app.example.test/billing');
      expect(mail.textBody).toContain('Plan & billing: https://app.example.test/billing');
      expect(mail.textBody).not.toContain('\r');
      expect(mail.textBody.split('\n').some((l) => l.startsWith('Bcc:'))).toBe(false);
      expect((mail.textBody.match(/https?:\/\//g) ?? []).length).toBe(2);
    },
  );

  it('states the retention date on suspension and the trial end date on trial_ending', () => {
    expect(renderBillingEmail('suspended', ctx).textBody).toContain('1 de abril de 2030');
    expect(renderBillingEmail('trial_ending', ctx).textBody).toContain('January 15, 2030');
  });
});
