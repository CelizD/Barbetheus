-- ============================================================================
-- Migration 0012: Double-entry finance ledger (DB-005, FIN-003) and versioned
--                 commission plans, explainable calculations, batches, and RLS
-- Reference: FR-010; BR-040..BR-047; DB-005, DB-008; FINANCIAL_ENGINE.md §4;
--            COMMISSION_ENGINE.md
-- Locks: Additive table & trigger creation only
-- ============================================================================

-- 1. Finance double-entry ledger
CREATE TABLE finance.ledger_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_.-]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  account_type text NOT NULL CHECK (
    account_type IN ('asset', 'liability', 'equity', 'revenue', 'expense', 'contra_revenue')
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE finance.journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid,
  effective_at timestamptz NOT NULL DEFAULT now(),
  source_type text NOT NULL CHECK (char_length(trim(source_type)) BETWEEN 2 AND 60),
  source_id text NOT NULL CHECK (char_length(trim(source_id)) BETWEEN 1 AND 128),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  description text NOT NULL CHECK (char_length(trim(description)) BETWEEN 2 AND 240),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  reverses_entry_id uuid,
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_entry_id) REFERENCES finance.journal_entries(tenant_id, id)
);

CREATE INDEX idx_finance_journal_entries_tenant_effective
  ON finance.journal_entries (tenant_id, effective_at DESC);

CREATE TRIGGER trg_finance_journal_entries_immutable
  BEFORE UPDATE OR DELETE ON finance.journal_entries
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

CREATE TABLE finance.journal_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  journal_entry_id uuid NOT NULL,
  account_code text NOT NULL CHECK (account_code ~ '^[a-z0-9][a-z0-9_.-]{1,49}$'),
  side text NOT NULL CHECK (side IN ('debit', 'credit')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, journal_entry_id) REFERENCES finance.journal_entries(tenant_id, id)
);

CREATE INDEX idx_finance_journal_lines_entry
  ON finance.journal_lines (tenant_id, journal_entry_id);

CREATE TRIGGER trg_finance_journal_lines_immutable
  BEFORE UPDATE OR DELETE ON finance.journal_lines
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- DB-005 / FIN-003: Deferred constraint trigger ensuring debits === credits and matching currency at COMMIT
CREATE OR REPLACE FUNCTION finance.assert_journal_entry_balanced()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_entry_currency char(3);
  v_debits bigint;
  v_credits bigint;
  v_mismatched_currency integer;
BEGIN
  SELECT currency INTO v_entry_currency
  FROM finance.journal_entries
  WHERE tenant_id = NEW.tenant_id AND id = NEW.journal_entry_id;

  SELECT
    COALESCE(SUM(CASE WHEN side = 'debit' THEN amount_minor ELSE 0 END), 0),
    COALESCE(SUM(CASE WHEN side = 'credit' THEN amount_minor ELSE 0 END), 0),
    COUNT(*) FILTER (WHERE currency <> v_entry_currency)
  INTO v_debits, v_credits, v_mismatched_currency
  FROM finance.journal_lines
  WHERE tenant_id = NEW.tenant_id AND journal_entry_id = NEW.journal_entry_id;

  IF v_mismatched_currency > 0 THEN
    RAISE EXCEPTION 'Journal line currency mismatch with entry currency (DB-004)'
      USING ERRCODE = '23514';
  END IF;

  IF v_debits = 0 OR v_debits <> v_credits THEN
    RAISE EXCEPTION 'Unbalanced journal entry %: debits (%) <> credits (%) (DB-005 / FIN-003)',
      NEW.journal_entry_id, v_debits, v_credits
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER trg_finance_journal_balanced
  AFTER INSERT ON finance.journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION finance.assert_journal_entry_balanced();

-- 2. Commission plans, immutable versions, calculations, and payout batches
CREATE TABLE commission.plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  scope_type text NOT NULL CHECK (scope_type IN ('tenant', 'branch', 'resource')),
  branch_id uuid,
  resource_id uuid,
  priority integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id)
);

CREATE TRIGGER trg_commission_plans_updated_at
  BEFORE UPDATE ON commission.plans
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE commission.plan_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  plan_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  base_type text NOT NULL CHECK (base_type IN ('gross', 'net_of_discount', 'net_of_tax', 'fixed')),
  formula_type text NOT NULL CHECK (formula_type IN ('percentage', 'fixed', 'tiered_marginal')),
  rate_bps integer NOT NULL DEFAULT 0 CHECK (rate_bps BETWEEN 0 AND 10000),
  fixed_minor bigint NOT NULL DEFAULT 0 CHECK (fixed_minor >= 0),
  tiers_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'retired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_commission_plan_version_validity CHECK (valid_to IS NULL OR valid_to > valid_from),
  UNIQUE (tenant_id, plan_id, version_number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, plan_id) REFERENCES commission.plans(tenant_id, id)
);

CREATE TABLE commission.calculations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  sale_id uuid NOT NULL,
  sale_line_id uuid NOT NULL,
  beneficiary_resource_id uuid NOT NULL,
  plan_version_id uuid NOT NULL,
  share_bps integer NOT NULL DEFAULT 10000 CHECK (share_bps BETWEEN 1 AND 10000),
  base_minor bigint NOT NULL,
  commission_minor bigint NOT NULL,
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'approved', 'payable', 'paid', 'reversed')
  ),
  reverses_calculation_id uuid,
  explanation_json jsonb NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales.sales(tenant_id, id),
  FOREIGN KEY (tenant_id, beneficiary_resource_id) REFERENCES core.resources(tenant_id, id),
  FOREIGN KEY (tenant_id, plan_version_id) REFERENCES commission.plan_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, reverses_calculation_id) REFERENCES commission.calculations(tenant_id, id)
);

CREATE INDEX idx_commission_calculations_beneficiary
  ON commission.calculations (tenant_id, beneficiary_resource_id, created_at DESC);

CREATE TABLE commission.batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid,
  period_start timestamptz NOT NULL,
  period_end timestamptz NOT NULL,
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  total_minor bigint NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'paid')),
  payout_ref text,
  created_by_user_id uuid NOT NULL,
  approved_by_user_id uuid,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_commission_batches_period CHECK (period_end > period_start),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE TRIGGER trg_commission_batches_updated_at
  BEFORE UPDATE ON commission.batches
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- BR-046: A calculation can be included in at most one payout batch
CREATE TABLE commission.batch_items (
  tenant_id uuid NOT NULL,
  batch_id uuid NOT NULL,
  calculation_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, batch_id, calculation_id),
  UNIQUE (tenant_id, calculation_id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES commission.batches(tenant_id, id),
  FOREIGN KEY (tenant_id, calculation_id) REFERENCES commission.calculations(tenant_id, id)
);

-- 3. Enable and FORCE Row Level Security on all 8 new tables
ALTER TABLE finance.ledger_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.ledger_accounts FORCE ROW LEVEL SECURITY;

ALTER TABLE finance.journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.journal_entries FORCE ROW LEVEL SECURITY;

ALTER TABLE finance.journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.journal_lines FORCE ROW LEVEL SECURITY;

ALTER TABLE commission.plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission.plans FORCE ROW LEVEL SECURITY;

ALTER TABLE commission.plan_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission.plan_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE commission.calculations ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission.calculations FORCE ROW LEVEL SECURITY;

ALTER TABLE commission.batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission.batches FORCE ROW LEVEL SECURITY;

ALTER TABLE commission.batch_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE commission.batch_items FORCE ROW LEVEL SECURITY;

CREATE POLICY p_finance_ledger_accounts_isolation ON finance.ledger_accounts
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_finance_journal_entries_select ON finance.journal_entries
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_finance_journal_entries_insert ON finance.journal_entries
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_finance_journal_lines_select ON finance.journal_lines
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_finance_journal_lines_insert ON finance.journal_lines
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_commission_plans_isolation ON commission.plans
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_commission_plan_versions_isolation ON commission.plan_versions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_commission_calculations_isolation ON commission.calculations
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_commission_batches_isolation ON commission.batches
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_commission_batch_items_isolation ON commission.batch_items
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- 4. Least-privilege grants for barbetheus_app
GRANT SELECT, INSERT, UPDATE ON finance.ledger_accounts TO barbetheus_app;
GRANT SELECT, INSERT ON finance.journal_entries TO barbetheus_app;
GRANT SELECT, INSERT ON finance.journal_lines TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON commission.plans TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON commission.plan_versions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON commission.calculations TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON commission.batches TO barbetheus_app;
GRANT SELECT, INSERT ON commission.batch_items TO barbetheus_app;
