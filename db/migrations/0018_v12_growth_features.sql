-- ============================================================================
-- Migration 0018: v1.2 Growth Suite — Gift cards (liability), promotions,
--                 client memberships, interactive waitlist & post-visit reviews
-- Reference: BR-056, BR-057, BR-058; BOOKING_ENGINE.md §7; SEC-001
-- Locks: Additive table, trigger & RLS policy creation only
-- ============================================================================

-- 1. Gift Cards as Liability (BR-056)
CREATE TABLE sales.gift_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9-]{6,32}$'),
  initial_amount_minor bigint NOT NULL CHECK (initial_amount_minor > 0),
  balance_minor bigint NOT NULL CHECK (balance_minor >= 0 AND balance_minor <= initial_amount_minor),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'redeemed', 'expired', 'void')),
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code)
);

CREATE TRIGGER trg_sales_gift_cards_updated_at
  BEFORE UPDATE ON sales.gift_cards
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE sales.gift_card_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  gift_card_id uuid NOT NULL,
  tx_type text NOT NULL CHECK (tx_type IN ('issue', 'redeem', 'expire', 'void')),
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  reference_sale_id uuid,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, gift_card_id) REFERENCES sales.gift_cards(tenant_id, id)
);

CREATE TRIGGER trg_sales_gift_card_transactions_immutable
  BEFORE UPDATE OR DELETE ON sales.gift_card_transactions
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- 2. Promotions (BR-057: non-stackable unless explicitly compatible)
CREATE TABLE catalog.promotions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[A-Z0-9_-]{3,32}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  discount_type text NOT NULL CHECK (discount_type IN ('percentage_bps', 'fixed_minor')),
  discount_value bigint NOT NULL CHECK (discount_value > 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  stackable boolean NOT NULL DEFAULT false,
  min_subtotal_minor bigint NOT NULL DEFAULT 0 CHECK (min_subtotal_minor >= 0),
  active boolean NOT NULL DEFAULT true,
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TRIGGER trg_catalog_promotions_updated_at
  BEFORE UPDATE ON catalog.promotions
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 3. Client Memberships with Versioned Benefits & Immutable Consumption History (BR-058)
CREATE TABLE crm.client_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  customer_id uuid NOT NULL,
  plan_name text NOT NULL CHECK (char_length(trim(plan_name)) BETWEEN 2 AND 120),
  version_number integer NOT NULL DEFAULT 1 CHECK (version_number >= 1),
  monthly_credits integer NOT NULL CHECK (monthly_credits >= 1),
  remaining_credits integer NOT NULL CHECK (remaining_credits >= 0),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'cancelled')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

CREATE TRIGGER trg_crm_client_memberships_updated_at
  BEFORE UPDATE ON crm.client_memberships
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE crm.client_membership_usages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  membership_id uuid NOT NULL,
  appointment_id uuid,
  credits_used integer NOT NULL CHECK (credits_used >= 1),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES crm.client_memberships(tenant_id, id)
);

CREATE TRIGGER trg_crm_client_membership_usages_immutable
  BEFORE UPDATE OR DELETE ON crm.client_membership_usages
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- 4. Interactive Waitlist & Post-Visit Reviews (BOOKING_ENGINE.md §7)
CREATE TABLE booking.waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  service_id uuid NOT NULL,
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 1 AND 120),
  contact_masked text NOT NULL CHECK (char_length(contact_masked) BETWEEN 2 AND 160),
  preferred_date date NOT NULL,
  status text NOT NULL DEFAULT 'waiting'
    CHECK (status IN ('waiting', 'offered', 'accepted', 'expired', 'cancelled')),
  offer_expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog.services(tenant_id, id)
);

CREATE TRIGGER trg_booking_waitlist_entries_updated_at
  BEFORE UPDATE ON booking.waitlist_entries
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE booking.post_visit_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  rating integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '' CHECK (char_length(comment) <= 1000),
  published boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, appointment_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES booking.appointments(tenant_id, id)
);

-- ============================================================================
-- Enable & FORCE Row Level Security on all 7 new tables
-- ============================================================================
ALTER TABLE sales.gift_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.gift_cards FORCE ROW LEVEL SECURITY;
CREATE POLICY p_sales_gift_cards_isolation ON sales.gift_cards
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE sales.gift_card_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales.gift_card_transactions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_sales_gift_card_transactions_isolation ON sales.gift_card_transactions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE catalog.promotions ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.promotions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_catalog_promotions_isolation ON catalog.promotions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE crm.client_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.client_memberships FORCE ROW LEVEL SECURITY;
CREATE POLICY p_crm_client_memberships_isolation ON crm.client_memberships
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE crm.client_membership_usages ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.client_membership_usages FORCE ROW LEVEL SECURITY;
CREATE POLICY p_crm_client_membership_usages_isolation ON crm.client_membership_usages
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE booking.waitlist_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.waitlist_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY p_booking_waitlist_entries_isolation ON booking.waitlist_entries
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE booking.post_visit_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.post_visit_reviews FORCE ROW LEVEL SECURITY;
CREATE POLICY p_booking_post_visit_reviews_isolation ON booking.post_visit_reviews
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON sales.gift_cards TO barbetheus_app;
GRANT SELECT, INSERT ON sales.gift_card_transactions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON catalog.promotions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON crm.client_memberships TO barbetheus_app;
GRANT SELECT, INSERT ON crm.client_membership_usages TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON booking.waitlist_entries TO barbetheus_app;
GRANT SELECT, INSERT ON booking.post_visit_reviews TO barbetheus_app;
