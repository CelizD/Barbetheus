-- ============================================================================
-- Migration 0010: CRM customers, channel/purpose consents, notes, loyalty accounts,
--                 immutable loyalty transactions, and forced RLS
-- Reference: FR-007, FR-012; BR-020..BR-023, BR-054, BR-055; SEC-007..SEC-009
-- Locks: Additive table creation only
-- ============================================================================

CREATE TABLE crm.customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) BETWEEN 1 AND 120),
  email text,
  phone text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'merged', 'anonymized')),
  merged_into_customer_id uuid,
  anonymized_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  -- BR-020: merge can only target another customer within the exact same tenant
  FOREIGN KEY (tenant_id, merged_into_customer_id) REFERENCES crm.customers(tenant_id, id)
);

CREATE INDEX idx_crm_customers_tenant_status
  ON crm.customers (tenant_id, status)
  WHERE deleted_at IS NULL;

CREATE INDEX idx_crm_customers_tenant_email
  ON crm.customers (tenant_id, lower(email))
  WHERE email IS NOT NULL AND deleted_at IS NULL;

CREATE TRIGGER trg_crm_customers_updated_at
  BEFORE UPDATE ON crm.customers
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- BR-022 & SEC-008: Independent consent per channel and purpose with evidence
CREATE TABLE crm.consents (
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp', 'sms')),
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'marketing')),
  granted boolean NOT NULL,
  evidence_source text NOT NULL CHECK (char_length(trim(evidence_source)) BETWEEN 2 AND 80),
  updated_by_user_id uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, customer_id, channel, purpose),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

-- BR-021: Notes require declared purpose and explicit visibility scope
CREATE TABLE crm.notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('service_preference', 'allergy_note', 'operational')),
  visibility text NOT NULL DEFAULT 'staff' CHECK (visibility IN ('staff', 'manager_only')),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 1000),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

CREATE INDEX idx_crm_notes_tenant_customer
  ON crm.notes (tenant_id, customer_id, created_at DESC);

-- FR-012 & BR-055: Loyalty balance can NEVER be negative
CREATE TABLE crm.loyalty_accounts (
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  points_balance integer NOT NULL DEFAULT 0 CHECK (points_balance >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

CREATE TRIGGER trg_crm_loyalty_accounts_updated_at
  BEFORE UPDATE ON crm.loyalty_accounts
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Immutable append-only loyalty ledger with idempotency key (FR-012, BR-054, BR-055)
CREATE TABLE crm.loyalty_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  tx_type text NOT NULL CHECK (tx_type IN ('earn', 'redeem', 'reversal', 'adjustment')),
  points_delta integer NOT NULL CHECK (points_delta <> 0),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 240),
  reference_type text,
  reference_id text,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.loyalty_accounts(tenant_id, customer_id)
);

CREATE INDEX idx_crm_loyalty_tx_tenant_customer
  ON crm.loyalty_transactions (tenant_id, customer_id, created_at DESC);

CREATE TRIGGER trg_crm_loyalty_transactions_immutable
  BEFORE UPDATE OR DELETE ON crm.loyalty_transactions
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- Enable and FORCE Row Level Security on all 5 CRM tables
ALTER TABLE crm.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.customers FORCE ROW LEVEL SECURITY;

ALTER TABLE crm.consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.consents FORCE ROW LEVEL SECURITY;

ALTER TABLE crm.notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.notes FORCE ROW LEVEL SECURITY;

ALTER TABLE crm.loyalty_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.loyalty_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE crm.loyalty_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.loyalty_transactions FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_customers_isolation ON crm.customers
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_crm_consents_isolation ON crm.consents
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_crm_notes_isolation ON crm.notes
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_crm_loyalty_accounts_isolation ON crm.loyalty_accounts
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_crm_loyalty_transactions_select ON crm.loyalty_transactions
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_crm_loyalty_transactions_insert ON crm.loyalty_transactions
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- Least-privilege grants for barbetheus_app (no UPDATE/DELETE on immutable loyalty_transactions)
GRANT SELECT, INSERT, UPDATE ON crm.customers TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON crm.consents TO barbetheus_app;
GRANT SELECT, INSERT, DELETE ON crm.notes TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON crm.loyalty_accounts TO barbetheus_app;
GRANT SELECT, INSERT ON crm.loyalty_transactions TO barbetheus_app;
