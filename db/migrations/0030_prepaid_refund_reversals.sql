-- ============================================================================
-- Migration 0030: Reembolso de pagos prepagados (gift card y crédito de membresía)
-- Reference: BR-036, BR-056, BR-058; ADR-011 (enmienda)
-- Locks: ALTER de CHECK sobre tabla pequeña (ACCESS EXCLUSIVE breve); tabla nueva.
-- Rollback: el código previo rechaza estos reembolsos; las filas nuevas son inertes.
-- ============================================================================

-- 1. Movimiento compensatorio de gift card (el libro es inmutable: se agrega, no se reescribe).
ALTER TABLE sales.gift_card_transactions
  DROP CONSTRAINT gift_card_transactions_tx_type_check,
  ADD CONSTRAINT gift_card_transactions_tx_type_check
    CHECK (tx_type IN ('issue', 'redeem', 'expire', 'void', 'refund'));

-- 2. Restitución de crédito de membresía, inmutable y única por reembolso.
CREATE TABLE crm.client_membership_credit_restorations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  membership_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  refund_id uuid NOT NULL,
  credits_restored integer NOT NULL CHECK (credits_restored >= 1),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, payment_id),
  UNIQUE (tenant_id, refund_id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES crm.client_memberships(tenant_id, id)
);

CREATE TRIGGER trg_crm_client_membership_credit_restorations_immutable
  BEFORE UPDATE OR DELETE ON crm.client_membership_credit_restorations
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

ALTER TABLE crm.client_membership_credit_restorations ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.client_membership_credit_restorations FORCE ROW LEVEL SECURITY;
CREATE POLICY p_crm_client_membership_credit_restorations_isolation
  ON crm.client_membership_credit_restorations
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT ON crm.client_membership_credit_restorations TO barbetheus_app;
