import { describe, expect, it } from 'vitest';
import { maskCustomerForRole, maskEmail, maskPhone, type RawCustomerRecord } from './privacy';

const sampleCustomer: RawCustomerRecord = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  tenantId: '550e8400-e29b-41d4-a716-446655440001',
  fullName: 'Juan Pérez',
  email: 'juan.perez@example.com',
  phone: '+52 55 1234 5678',
  status: 'active',
  pointsBalance: 120,
  createdAt: '2026-12-08T18:00:00.000Z',
};

describe('CRM privacy masking (SEC-007, T-PRIV)', () => {
  it('masks email and phone cleanly', () => {
    expect(maskEmail('juan.perez@example.com')).toBe('ju***@example.com');
    expect(maskEmail(null)).toBeNull();
    expect(maskPhone('+52 55 1234 5678')).toBe('***-***-5678');
    expect(maskPhone('1234')).toBe('****');
    expect(maskPhone(null)).toBeNull();
  });

  it('masks PII for barber role while preserving operational contact for receptionist/owner', () => {
    const forBarber = maskCustomerForRole(sampleCustomer, 'barber');
    expect(forBarber.email).toBe('ju***@example.com');
    expect(forBarber.phone).toBe('***-***-5678');

    const forReceptionist = maskCustomerForRole(sampleCustomer, 'receptionist');
    expect(forReceptionist.email).toBe('juan.perez@example.com');
    expect(forReceptionist.phone).toBe('+52 55 1234 5678');

    const anonymized = maskCustomerForRole({ ...sampleCustomer, status: 'anonymized' }, 'owner');
    expect(anonymized.fullName).toBe('ANONYMIZED');
    expect(anonymized.email).toBeNull();
    expect(anonymized.phone).toBeNull();
  });
});
