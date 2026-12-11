-- ============================================================================
-- Migration 0022: Digital Stamp Cards, Referral Program, Recurring Rules &
--                 Barber Time Blocks (Wave 1)
-- Reference: FR-004, FR-006, BR-015, DB-001, DB-008
-- Locks: Additive tables only (zero locks on existing tables)
-- ============================================================================

-- 1. Digital Stamp Cards (e.g., 10 cuts = 1 free cut)
CREATE TABLE crm.stamp_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  customer_id uuid NOT NULL,
  stamps_collected integer NOT NULL DEFAULT 0 CHECK (stamps_collected >= 0),
  stamps_required integer NOT NULL DEFAULT 10 CHECK (stamps_required BETWEEN 2 AND 50),
  free_cuts_available integer NOT NULL DEFAULT 0 CHECK (free_cuts_available >= 0),
  total_redeemed integer NOT NULL DEFAULT 0 CHECK (total_redeemed >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, customer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

CREATE TRIGGER trg_crm_stamp_cards_updated_at
  BEFORE UPDATE ON crm.stamp_cards
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE crm.stamp_cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.stamp_cards FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_stamp_cards_isolation ON crm.stamp_cards
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON crm.stamp_cards TO barbetheus_app;

-- 2. Customer Referral Codes ("Trae a un amigo")
CREATE TABLE crm.referral_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  customer_id uuid NOT NULL,
  code text NOT NULL CHECK (char_length(trim(code)) BETWEEN 4 AND 32),
  reward_points integer NOT NULL DEFAULT 150 CHECK (reward_points >= 0),
  redemptions_count integer NOT NULL DEFAULT 0 CHECK (redemptions_count >= 0),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, customer_id),
  UNIQUE (tenant_id, code),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

ALTER TABLE crm.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.referral_codes FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_referral_codes_isolation ON crm.referral_codes
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON crm.referral_codes TO barbetheus_app;

-- 3. Immutable Referral Redemptions Ledger
CREATE TABLE crm.referral_redemptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  referral_code_id uuid NOT NULL REFERENCES crm.referral_codes(id),
  referrer_customer_id uuid NOT NULL,
  referred_customer_id uuid NOT NULL,
  reward_points_awarded integer NOT NULL CHECK (reward_points_awarded >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (referrer_customer_id <> referred_customer_id),
  UNIQUE (tenant_id, referred_customer_id),
  FOREIGN KEY (tenant_id, referrer_customer_id) REFERENCES crm.customers(tenant_id, id),
  FOREIGN KEY (tenant_id, referred_customer_id) REFERENCES crm.customers(tenant_id, id)
);

ALTER TABLE crm.referral_redemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.referral_redemptions FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_referral_redemptions_isolation ON crm.referral_redemptions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT ON crm.referral_redemptions TO barbetheus_app;

-- 4. Barber Time Blocks (Breaks, Lunch, Internal Tasks)
CREATE TABLE booking.staff_time_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  barber_name text NOT NULL CHECK (char_length(trim(barber_name)) BETWEEN 2 AND 120),
  block_type text NOT NULL CHECK (block_type IN ('break', 'lunch', 'internal')),
  reason text NOT NULL DEFAULT '',
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_booking_staff_time_blocks_branch_window
  ON booking.staff_time_blocks (tenant_id, branch_id, starts_at);

ALTER TABLE booking.staff_time_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.staff_time_blocks FORCE ROW LEVEL SECURITY;

CREATE POLICY p_booking_staff_time_blocks_isolation ON booking.staff_time_blocks
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, DELETE ON booking.staff_time_blocks TO barbetheus_app;
