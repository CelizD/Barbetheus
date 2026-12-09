-- ============================================================================
-- Migration 0006: Canonical permission catalog upsert (no demo data)
-- Reference: DATABASE_ARCHITECTURE.md §9; API_SPECIFICATION.md §4
-- ============================================================================

INSERT INTO iam.permissions (code, description)
VALUES
  ('tenant.manage', 'Read and update tenant-wide settings'),
  ('branch.manage', 'Create, read, and update branches and operational resources'),
  ('iam.manage', 'Invite users, assign roles, and revoke memberships'),
  ('catalog.manage', 'Manage versioned services, variants, products, and prices'),
  ('customer.read', 'Read customer profiles and visit history'),
  ('customer.write', 'Create, update, and merge customer records'),
  ('customer.export', 'Export or anonymize customer personal data'),
  ('booking.read', 'Read availability and appointments'),
  ('booking.write', 'Create, reschedule, transition, and cancel appointments'),
  ('sales.read', 'Read POS sales and payment records'),
  ('sales.write', 'Create sales, register payments, and apply authorized discounts'),
  ('sales.refund', 'Issue refunds or void eligible sales with reason'),
  ('cash.operate', 'Open cash sessions and record cash movements'),
  ('cash.close', 'Close and reconcile cash sessions'),
  ('commission.read', 'View own or authorized commission calculations'),
  ('commission.manage', 'Manage versioned commission plans, batches, and payouts'),
  ('inventory.read', 'View stock levels and movements'),
  ('inventory.write', 'Record stock receipts, counts, adjustments, and transfers'),
  ('loyalty.manage', 'Manage loyalty points, promotions, and gift cards'),
  ('messaging.manage', 'Manage notification templates, preferences, and deliveries'),
  ('report.read', 'View authorized operational and financial reports'),
  ('report.export', 'Request asynchronous report exports'),
  ('audit.read', 'Read immutable audit trail records'),
  ('offline.sync', 'Synchronize bounded offline queue operations')
ON CONFLICT (code) DO UPDATE
SET description = EXCLUDED.description;
