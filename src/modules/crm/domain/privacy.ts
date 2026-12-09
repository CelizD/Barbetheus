import type { SystemRole } from '@/modules/iam';

const FULL_CONTACT_ROLES: ReadonlySet<SystemRole> = new Set([
  'owner',
  'admin',
  'manager',
  'receptionist',
]);

export function maskEmail(email: string | null): string | null {
  if (!email) {
    return null;
  }
  const atIndex = email.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }
  const local = email.slice(0, atIndex);
  const domain = email.slice(atIndex + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}***@${domain}`;
}

export function maskPhone(phone: string | null): string | null {
  if (!phone) {
    return null;
  }
  const digits = phone.replace(/\D/g, '');
  if (digits.length <= 4) {
    return '****';
  }
  return `***-***-${digits.slice(-4)}`;
}

export interface RawCustomerRecord {
  readonly id: string;
  readonly tenantId: string;
  readonly fullName: string;
  readonly email: string | null;
  readonly phone: string | null;
  readonly status: 'active' | 'merged' | 'anonymized';
  readonly pointsBalance: number;
  readonly createdAt: string;
}

/**
 * Applies role-based PII minimization and masking (SEC-007, API_SPECIFICATION.md §7).
 */
export function maskCustomerForRole(
  customer: RawCustomerRecord,
  role: SystemRole,
): RawCustomerRecord {
  if (customer.status === 'anonymized') {
    return {
      ...customer,
      fullName: 'ANONYMIZED',
      email: null,
      phone: null,
    };
  }

  if (FULL_CONTACT_ROLES.has(role)) {
    return customer;
  }

  return {
    ...customer,
    email: maskEmail(customer.email),
    phone: maskPhone(customer.phone),
  };
}
