-- ============================================================================
-- Migration 0024: POS integrity — manual discount permission, prepaid payment links
-- Reference: BR-032 (manual discounts need permission, reason and limits), BR-035..BR-037,
--            BR-055/056/058 (gift cards & membership credits), DB-006, AGENTS.md §4
-- Locks: ADD COLUMN (nullable) + NOT VALID constraints => metadata only, no table rewrite.
-- Recovery: roll-forward; columns are nullable and constraints are NOT VALID so legacy rows
--           (which could hold unlinked prepaid payments) keep working and stay auditable.
-- ============================================================================

-- 1. New permission `sales.discount` (> 20% manual discount) for owner/admin/manager roles.
INSERT INTO iam.permissions (code, description)
VALUES ('sales.discount', 'Apply manual discounts above the free limit (20% of gross) with reason')
ON CONFLICT (code) DO UPDATE SET description = EXCLUDED.description;

INSERT INTO iam.role_permissions (tenant_id, role_id, permission_code)
SELECT r.tenant_id, r.id, 'sales.discount'
FROM iam.roles r
WHERE r.code IN ('owner', 'admin', 'manager')
ON CONFLICT DO NOTHING;

-- 2. Sales record why a manual discount was applied (BR-032) — immutable with the sale.
ALTER TABLE sales.sales
  ADD COLUMN manual_discount_reason text
    CHECK (manual_discount_reason IS NULL OR char_length(trim(manual_discount_reason)) BETWEEN 2 AND 240);

-- 3. Prepaid payments must point to the instrument they consumed (BR-055/056/058).
ALTER TABLE sales.payments
  ADD COLUMN gift_card_id uuid,
  ADD COLUMN client_membership_id uuid,
  ADD CONSTRAINT fk_sales_payments_gift_card
    FOREIGN KEY (tenant_id, gift_card_id) REFERENCES sales.gift_cards(tenant_id, id),
  ADD CONSTRAINT fk_sales_payments_client_membership
    FOREIGN KEY (tenant_id, client_membership_id) REFERENCES crm.client_memberships(tenant_id, id),
  ADD CONSTRAINT chk_sales_payments_prepaid_link CHECK (
    (method = 'gift_card') = (gift_card_id IS NOT NULL)
    AND (method = 'credit') = (client_membership_id IS NOT NULL)
  ) NOT VALID;

CREATE INDEX idx_sales_payments_gift_card
  ON sales.payments (tenant_id, gift_card_id) WHERE gift_card_id IS NOT NULL;
