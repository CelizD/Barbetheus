export interface DomainModuleDescriptor {
  readonly id:
    | 'iam'
    | 'core'
    | 'catalog'
    | 'crm'
    | 'booking'
    | 'sales'
    | 'finance'
    | 'commission'
    | 'inventory'
    | 'messaging'
    | 'audit';
  readonly schema: string;
  readonly targetPhase: number;
  readonly responsibility: string;
}

export const DOMAIN_MODULES: readonly DomainModuleDescriptor[] = Object.freeze([
  {
    id: 'iam',
    schema: 'iam',
    targetPhase: 3,
    responsibility: 'Identity, tenants, memberships, RBAC, MFA, and support grants',
  },
  {
    id: 'core',
    schema: 'core',
    targetPhase: 4,
    responsibility: 'Branches, resources, business hours, closures, and tenant settings',
  },
  {
    id: 'catalog',
    schema: 'catalog',
    targetPhase: 4,
    responsibility: 'Versioned services, variants, products, and price versions',
  },
  {
    id: 'crm',
    schema: 'crm',
    targetPhase: 6,
    responsibility: 'Customer profiles, contacts, consents, notes, and loyalty accounts',
  },
  {
    id: 'booking',
    schema: 'booking',
    targetPhase: 5,
    responsibility: 'Availability, holds, appointments, resource allocations, and waitlist',
  },
  {
    id: 'sales',
    schema: 'sales',
    targetPhase: 7,
    responsibility: 'POS sales, lines, adjustments, payments, refunds, and cash sessions',
  },
  {
    id: 'finance',
    schema: 'finance',
    targetPhase: 8,
    responsibility: 'Immutable double-entry ledger, journal entries, and tax snapshots',
  },
  {
    id: 'commission',
    schema: 'commission',
    targetPhase: 8,
    responsibility: 'Versioned commission plans, rules, explainable calculations, and payouts',
  },
  {
    id: 'inventory',
    schema: 'inventory',
    targetPhase: 9,
    responsibility: 'Locations, immutable stock movements, counts, transfers, and suppliers',
  },
  {
    id: 'messaging',
    schema: 'messaging',
    targetPhase: 11,
    responsibility: 'Notification templates, preferences, deliveries, and webhooks',
  },
  {
    id: 'audit',
    schema: 'audit',
    targetPhase: 2,
    responsibility: 'Immutable audit events, access grants, and transactional outbox',
  },
]);
