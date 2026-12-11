-- ============================================================================
-- Migration 0023: Staff Attendance (Clock-in/out), Leave Requests, Operating
--                 Expenses & Supplier Purchase Orders (Wave 2)
-- Reference: FR-002, FR-008, FR-009, FIN-001, DB-001, DB-008
-- Locks: Additive tables only (zero locks on existing tables)
-- ============================================================================

-- 1. Staff Attendance / Time Clock
CREATE TABLE core.staff_attendance_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  user_id uuid REFERENCES iam.users_profile(id),
  staff_name text NOT NULL CHECK (char_length(trim(staff_name)) BETWEEN 2 AND 120),
  clock_in_at timestamptz NOT NULL DEFAULT now(),
  clock_out_at timestamptz,
  break_minutes integer NOT NULL DEFAULT 0 CHECK (break_minutes BETWEEN 0 AND 480),
  worked_minutes integer NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
  status text NOT NULL DEFAULT 'clocked_in' CHECK (status IN ('clocked_in', 'clocked_out')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_core_staff_attendance_branch_in
  ON core.staff_attendance_logs (tenant_id, branch_id, clock_in_at DESC);

ALTER TABLE core.staff_attendance_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.staff_attendance_logs FORCE ROW LEVEL SECURITY;

CREATE POLICY p_core_staff_attendance_isolation ON core.staff_attendance_logs
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON core.staff_attendance_logs TO barbetheus_app;

-- 2. Staff Vacation & Leave Requests (with Owner/Manager Approval)
CREATE TABLE core.staff_leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  user_id uuid REFERENCES iam.users_profile(id),
  staff_name text NOT NULL CHECK (char_length(trim(staff_name)) BETWEEN 2 AND 120),
  leave_type text NOT NULL CHECK (leave_type IN ('vacation', 'sick', 'personal')),
  start_date date NOT NULL,
  end_date date NOT NULL,
  reason text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by uuid REFERENCES iam.users_profile(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

ALTER TABLE core.staff_leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.staff_leave_requests FORCE ROW LEVEL SECURITY;

CREATE POLICY p_core_staff_leave_isolation ON core.staff_leave_requests
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON core.staff_leave_requests TO barbetheus_app;

-- 3. Operating Expenses (Integer Minor Units + Currency, FIN-001)
CREATE TABLE finance.operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  category text NOT NULL CHECK (category IN ('rent', 'supplies', 'utilities', 'payroll', 'marketing', 'other')),
  description text NOT NULL CHECK (char_length(trim(description)) BETWEEN 2 AND 240),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  expense_date date NOT NULL DEFAULT current_date,
  receipt_ref text NOT NULL DEFAULT '',
  recorded_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_finance_operating_expenses_branch_date
  ON finance.operating_expenses (tenant_id, branch_id, expense_date DESC);

ALTER TABLE finance.operating_expenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance.operating_expenses FORCE ROW LEVEL SECURITY;

CREATE POLICY p_finance_operating_expenses_isolation ON finance.operating_expenses
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT ON finance.operating_expenses TO barbetheus_app;

-- 4. Supplier Purchase Orders
CREATE TABLE inventory.purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  supplier_name text NOT NULL CHECK (char_length(trim(supplier_name)) BETWEEN 2 AND 160),
  order_code text NOT NULL CHECK (char_length(trim(order_code)) BETWEEN 3 AND 40),
  items_summary text NOT NULL CHECK (char_length(trim(items_summary)) BETWEEN 2 AND 400),
  total_cost_minor bigint NOT NULL CHECK (total_cost_minor >= 0),
  currency text NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('draft', 'ordered', 'received', 'cancelled')),
  ordered_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz,
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, order_code),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

ALTER TABLE inventory.purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.purchase_orders FORCE ROW LEVEL SECURITY;

CREATE POLICY p_inventory_purchase_orders_isolation ON inventory.purchase_orders
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON inventory.purchase_orders TO barbetheus_app;
