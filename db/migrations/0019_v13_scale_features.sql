-- ============================================================================
-- Migration 0019: BARBETHEUS v1.3 Scale & Enterprise Suite
--   1. Web Push subscriptions (messaging.push_subscriptions)
--   2. Fiscal invoices / CFDI 4.0 receipts (sales.fiscal_invoices)
-- Reference: FR-008, FR-013, SEC-001, DB-008
-- Locks: Additive table creation only (expand-migrate-contract)
-- ============================================================================

-- 1. Multi-tenant Web Push subscriptions (PWA notifications)
CREATE TABLE messaging.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  endpoint text NOT NULL CHECK (endpoint ~ '^https://[^\s]+$'),
  p256dh text NOT NULL CHECK (char_length(p256dh) BETWEEN 16 AND 512),
  auth text NOT NULL CHECK (char_length(auth) BETWEEN 8 AND 256),
  user_agent text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, endpoint)
);

CREATE TRIGGER trg_messaging_push_subscriptions_updated_at
  BEFORE UPDATE ON messaging.push_subscriptions
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE messaging.push_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.push_subscriptions FORCE ROW LEVEL SECURITY;

CREATE POLICY p_messaging_push_subscriptions_isolation ON messaging.push_subscriptions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON messaging.push_subscriptions TO barbetheus_app;

-- 2. Immutable fiscal invoices / CFDI 4.0 records
CREATE TABLE sales.fiscal_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  sale_id uuid NOT NULL,
  fiscal_regime_country char(2) NOT NULL DEFAULT 'MX' CHECK (fiscal_regime_country IN ('MX', 'US')),
  issuer_rfc text NOT NULL CHECK (issuer_rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
  recipient_rfc text NOT NULL CHECK (recipient_rfc ~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$'),
  recipient_name text NOT NULL CHECK (char_length(trim(recipient_name)) BETWEEN 2 AND 200),
  recipient_postal_code char(5) NOT NULL CHECK (recipient_postal_code ~ '^[0-9]{5}$'),
  cfdi_use text NOT NULL CHECK (char_length(trim(cfdi_use)) BETWEEN 3 AND 10),
  fiscal_regime text NOT NULL CHECK (fiscal_regime ~ '^[0-9]{3}$'),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  tax_minor bigint NOT NULL CHECK (tax_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'stamped', 'cancelled')),
  pac_uuid text,
  xml_payload text NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  issued_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales.sales(tenant_id, id)
);

CREATE OR REPLACE FUNCTION sales.guard_fiscal_invoice_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Fiscal invoices are immutable and cannot be deleted'
      USING ERRCODE = '55000';
  END IF;
  IF OLD.status = 'stamped' AND (
    NEW.xml_payload <> OLD.xml_payload
    OR NEW.total_minor <> OLD.total_minor
    OR NEW.recipient_rfc <> OLD.recipient_rfc
  ) THEN
    RAISE EXCEPTION 'Stamped fiscal invoices cannot be modified; issue a credit note/cancellation instead'
      USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_sales_fiscal_invoices_immutable
  BEFORE UPDATE OR DELETE ON sales.fiscal_invoices
  FOR EACH ROW EXECUTE FUNCTION sales.guard_fiscal_invoice_immutability();

ALTER TABLE sales.fiscal_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.fiscal_invoices FORCE ROW LEVEL SECURITY;

CREATE POLICY p_sales_fiscal_invoices_isolation ON sales.fiscal_invoices
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON sales.fiscal_invoices TO barbetheus_app;
