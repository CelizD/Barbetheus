-- ============================================================================
-- Migration 0011: POS sales, frozen sale lines, payments, refunds,
--                 cash sessions, cash movements, and forced RLS
-- Reference: FR-008, FR-009; BR-030..BR-039; DB-004, DB-006, DB-008; FIN-001..002
-- Locks: Additive table creation only
-- ============================================================================

-- 1. Cash register sessions (BR-038, BR-039)
CREATE TABLE sales.cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  drawer_code text NOT NULL CHECK (drawer_code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closing', 'closed', 'reconciled')),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  opening_float_minor bigint NOT NULL CHECK (opening_float_minor >= 0),
  expected_cash_minor bigint,
  counted_cash_minor bigint,
  difference_minor bigint,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  opened_by_user_id uuid NOT NULL,
  closed_by_user_id uuid,
  close_reason text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

-- BR-038: At most one open/closing session per drawer per branch
CREATE UNIQUE INDEX uq_sales_cash_sessions_open_drawer
  ON sales.cash_sessions (tenant_id, branch_id, drawer_code)
  WHERE status IN ('open', 'closing');

CREATE TRIGGER trg_sales_cash_sessions_updated_at
  BEFORE UPDATE ON sales.cash_sessions
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 2. Immutable cash movements (DB-008)
CREATE TABLE sales.cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  cash_session_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (
    movement_type IN ('sale_cash', 'cash_in', 'cash_out', 'refund_cash', 'deposit')
  ),
  amount_minor bigint NOT NULL CHECK (amount_minor <> 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 240),
  reference_type text,
  reference_id text,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES sales.cash_sessions(tenant_id, id)
);

CREATE INDEX idx_sales_cash_movements_session
  ON sales.cash_movements (tenant_id, cash_session_id, created_at ASC);

CREATE TRIGGER trg_sales_cash_movements_immutable
  BEFORE UPDATE OR DELETE ON sales.cash_movements
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- 3. POS sales header (FIN-001, DB-006)
CREATE TABLE sales.sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  customer_id uuid,
  appointment_id uuid,
  cash_session_id uuid,
  status text NOT NULL DEFAULT 'open' CHECK (
    status IN ('draft', 'open', 'paid', 'partially_refunded', 'refunded', 'voided')
  ),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  subtotal_minor bigint NOT NULL CHECK (subtotal_minor >= 0),
  discount_minor bigint NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  tip_minor bigint NOT NULL DEFAULT 0 CHECK (tip_minor >= 0),
  total_minor bigint NOT NULL CHECK (total_minor >= 0),
  paid_minor bigint NOT NULL DEFAULT 0 CHECK (paid_minor >= 0),
  refunded_minor bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  created_by_user_id uuid NOT NULL,
  paid_at timestamptz,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_sales_fin_001 CHECK (total_minor = subtotal_minor - discount_minor + tax_minor),
  CONSTRAINT chk_sales_db_006_refund_bound CHECK (refunded_minor <= paid_minor),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES sales.cash_sessions(tenant_id, id)
);

CREATE INDEX idx_sales_sales_tenant_branch_occurred
  ON sales.sales (tenant_id, branch_id, occurred_at DESC);

CREATE TRIGGER trg_sales_sales_updated_at
  BEFORE UPDATE ON sales.sales
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 4. Frozen sale line snapshots (BR-030)
CREATE TABLE sales.sale_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  item_type text NOT NULL CHECK (item_type IN ('service', 'product')),
  service_version_id uuid,
  provider_resource_id uuid,
  description text NOT NULL CHECK (char_length(trim(description)) BETWEEN 1 AND 200),
  quantity integer NOT NULL CHECK (quantity > 0),
  unit_price_minor bigint NOT NULL CHECK (unit_price_minor >= 0),
  gross_minor bigint NOT NULL CHECK (gross_minor >= 0),
  line_discount_minor bigint NOT NULL DEFAULT 0 CHECK (line_discount_minor >= 0),
  order_discount_share_minor bigint NOT NULL DEFAULT 0 CHECK (order_discount_share_minor >= 0),
  tax_rate_bps integer NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 10000),
  tax_mode text NOT NULL DEFAULT 'exclusive' CHECK (tax_mode IN ('exclusive', 'inclusive')),
  tax_minor bigint NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
  line_total_minor bigint NOT NULL CHECK (line_total_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales.sales(tenant_id, id)
);

CREATE INDEX idx_sales_sale_lines_sale
  ON sales.sale_lines (tenant_id, sale_id);

-- 5. Payments (idempotent, never edited once captured — BR-035, BR-037)
CREATE TABLE sales.payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  cash_session_id uuid,
  method text NOT NULL CHECK (method IN ('cash', 'card_tokenized', 'transfer', 'gift_card', 'credit')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  tip_minor bigint NOT NULL DEFAULT 0 CHECK (tip_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'captured' CHECK (
    status IN ('pending', 'authorized', 'captured', 'failed', 'cancelled')
  ),
  provider_ref text,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales.sales(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES sales.cash_sessions(tenant_id, id)
);

CREATE INDEX idx_sales_payments_sale
  ON sales.payments (tenant_id, sale_id);

-- 6. Immutable refunds (BR-036, BR-037, DB-008)
CREATE TABLE sales.refunds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  sale_id uuid NOT NULL,
  payment_id uuid NOT NULL,
  cash_session_id uuid,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 240),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, sale_id) REFERENCES sales.sales(tenant_id, id),
  FOREIGN KEY (tenant_id, payment_id) REFERENCES sales.payments(tenant_id, id),
  FOREIGN KEY (tenant_id, cash_session_id) REFERENCES sales.cash_sessions(tenant_id, id)
);

CREATE INDEX idx_sales_refunds_sale
  ON sales.refunds (tenant_id, sale_id);

CREATE TRIGGER trg_sales_refunds_immutable
  BEFORE UPDATE OR DELETE ON sales.refunds
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- 7. Enable and FORCE Row Level Security on all 6 sales tables
ALTER TABLE sales.cash_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.cash_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.cash_movements FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.sales ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.sales FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.sale_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.sale_lines FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.payments FORCE ROW LEVEL SECURITY;

ALTER TABLE sales.refunds ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.refunds FORCE ROW LEVEL SECURITY;

CREATE POLICY p_sales_cash_sessions_isolation ON sales.cash_sessions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_cash_movements_select ON sales.cash_movements
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_cash_movements_insert ON sales.cash_movements
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_sales_isolation ON sales.sales
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_sale_lines_isolation ON sales.sale_lines
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_payments_isolation ON sales.payments
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_refunds_select ON sales.refunds
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_sales_refunds_insert ON sales.refunds
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- 8. Least-privilege grants for barbetheus_app
GRANT SELECT, INSERT, UPDATE ON sales.cash_sessions TO barbetheus_app;
GRANT SELECT, INSERT ON sales.cash_movements TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON sales.sales TO barbetheus_app;
GRANT SELECT, INSERT ON sales.sale_lines TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON sales.payments TO barbetheus_app;
GRANT SELECT, INSERT ON sales.refunds TO barbetheus_app;
