-- ============================================================================
-- Migration 0025: Client-Reception In-App Chat, Service Consumable Recipes &
--                 Scheduled Email Reports (Wave 5)
-- Reference: FR-006, FR-009, FR-012, DB-001, DB-008
-- Locks: Additive tables only (zero locks on existing tables)
-- ============================================================================

-- 1. In-App Client <-> Reception Chat Messages
CREATE TABLE messaging.client_chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 2 AND 120),
  sender_role text NOT NULL CHECK (sender_role IN ('client', 'reception', 'barber')),
  sender_name text NOT NULL CHECK (char_length(trim(sender_name)) BETWEEN 2 AND 120),
  body text NOT NULL CHECK (char_length(trim(body)) BETWEEN 1 AND 1000),
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_messaging_client_chat_branch_created
  ON messaging.client_chat_messages (tenant_id, branch_id, created_at DESC);

ALTER TABLE messaging.client_chat_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.client_chat_messages FORCE ROW LEVEL SECURITY;

CREATE POLICY p_messaging_client_chat_isolation ON messaging.client_chat_messages
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON messaging.client_chat_messages TO barbetheus_app;

-- 2. Service Consumable Recipes (auto-deduct supplies when service completes)
CREATE TABLE inventory.service_consumables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  service_name text NOT NULL CHECK (char_length(trim(service_name)) BETWEEN 2 AND 160),
  product_sku text NOT NULL CHECK (char_length(trim(product_sku)) BETWEEN 2 AND 60),
  quantity_per_service integer NOT NULL CHECK (quantity_per_service BETWEEN 1 AND 10000),
  unit_label text NOT NULL DEFAULT 'ml' CHECK (char_length(trim(unit_label)) BETWEEN 1 AND 20),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, service_name, product_sku)
);

ALTER TABLE inventory.service_consumables ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.service_consumables FORCE ROW LEVEL SECURITY;

CREATE POLICY p_inventory_service_consumables_isolation ON inventory.service_consumables
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON inventory.service_consumables TO barbetheus_app;

-- 3. Scheduled Email Reports (Weekly / Monthly executive summaries)
CREATE TABLE core.scheduled_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  recipient_email text NOT NULL CHECK (char_length(trim(recipient_email)) BETWEEN 5 AND 254),
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly')),
  report_type text NOT NULL CHECK (report_type IN ('executive_pnl', 'commissions', 'inventory')),
  active boolean NOT NULL DEFAULT true,
  last_sent_at timestamptz,
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE core.scheduled_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.scheduled_reports FORCE ROW LEVEL SECURITY;

CREATE POLICY p_core_scheduled_reports_isolation ON core.scheduled_reports
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON core.scheduled_reports TO barbetheus_app;
