-- ============================================================================
-- Migration 0013: Inventory locations, suppliers, stock items, immutable stock
--                 movements, linked transfers (in-transit), and forced RLS
-- Reference: FR-011; BR-050..BR-053; DB-008; DATABASE_ARCHITECTURE.md §2
-- Locks: Additive table creation only
-- ============================================================================

CREATE TABLE inventory.suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  contact_email text,
  contact_phone text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE TRIGGER trg_inventory_suppliers_updated_at
  BEFORE UPDATE ON inventory.suppliers
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE inventory.locations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  allow_negative_stock boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, branch_id, code),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE TRIGGER trg_inventory_locations_updated_at
  BEFORE UPDATE ON inventory.locations
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE inventory.stock_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  sku text NOT NULL CHECK (sku ~ '^[A-Za-z0-9][A-Za-z0-9_.-]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  item_kind text NOT NULL CHECK (item_kind IN ('retail_product', 'consumable')),
  supplier_id uuid,
  reorder_point integer NOT NULL DEFAULT 0 CHECK (reorder_point >= 0),
  unit_cost_minor bigint NOT NULL DEFAULT 0 CHECK (unit_cost_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, sku),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, supplier_id) REFERENCES inventory.suppliers(tenant_id, id)
);

CREATE TRIGGER trg_inventory_stock_items_updated_at
  BEFORE UPDATE ON inventory.stock_items
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Immutable append-only stock movement ledger (FR-011, BR-050, DB-008)
CREATE TABLE inventory.stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  location_id uuid NOT NULL,
  stock_item_id uuid NOT NULL,
  movement_type text NOT NULL CHECK (
    movement_type IN (
      'receipt',
      'sale_consumption',
      'adjustment',
      'transfer_out',
      'transfer_in',
      'refund_restock'
    )
  ),
  quantity_delta integer NOT NULL CHECK (quantity_delta <> 0),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 240),
  reference_type text,
  reference_id text,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_by_user_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, location_id) REFERENCES inventory.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, stock_item_id) REFERENCES inventory.stock_items(tenant_id, id)
);

CREATE INDEX idx_inventory_movements_loc_item
  ON inventory.stock_movements (tenant_id, location_id, stock_item_id, created_at ASC);

CREATE TRIGGER trg_inventory_stock_movements_immutable
  BEFORE UPDATE OR DELETE ON inventory.stock_movements
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- Linked two-phase transfers: in-transit goods do NOT count at destination (BR-053)
CREATE TABLE inventory.transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  from_location_id uuid NOT NULL,
  to_location_id uuid NOT NULL,
  stock_item_id uuid NOT NULL,
  quantity integer NOT NULL CHECK (quantity > 0),
  status text NOT NULL DEFAULT 'in_transit' CHECK (status IN ('in_transit', 'received', 'cancelled')),
  out_movement_id uuid NOT NULL,
  in_movement_id uuid,
  created_by_user_id uuid NOT NULL,
  received_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  received_at timestamptz,
  CONSTRAINT chk_inventory_transfers_distinct_locations CHECK (from_location_id <> to_location_id),
  FOREIGN KEY (tenant_id, from_location_id) REFERENCES inventory.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, to_location_id) REFERENCES inventory.locations(tenant_id, id),
  FOREIGN KEY (tenant_id, stock_item_id) REFERENCES inventory.stock_items(tenant_id, id),
  FOREIGN KEY (tenant_id, out_movement_id) REFERENCES inventory.stock_movements(tenant_id, id),
  FOREIGN KEY (tenant_id, in_movement_id) REFERENCES inventory.stock_movements(tenant_id, id)
);

-- Enable and FORCE Row Level Security on all 5 inventory tables
ALTER TABLE inventory.suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.suppliers FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory.locations ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.locations FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory.stock_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_items FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory.stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.stock_movements FORCE ROW LEVEL SECURITY;

ALTER TABLE inventory.transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE inventory.transfers FORCE ROW LEVEL SECURITY;

CREATE POLICY p_inventory_suppliers_isolation ON inventory.suppliers
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_inventory_locations_isolation ON inventory.locations
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_inventory_stock_items_isolation ON inventory.stock_items
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_inventory_stock_movements_select ON inventory.stock_movements
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_inventory_stock_movements_insert ON inventory.stock_movements
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_inventory_transfers_isolation ON inventory.transfers
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- Least-privilege grants for barbetheus_app (no UPDATE/DELETE on immutable stock_movements)
GRANT SELECT, INSERT, UPDATE ON inventory.suppliers TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON inventory.locations TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON inventory.stock_items TO barbetheus_app;
GRANT SELECT, INSERT ON inventory.stock_movements TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON inventory.transfers TO barbetheus_app;
