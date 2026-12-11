-- ============================================================================
-- Migration 0020: BARBETHEUS v1.4 Barber Profiles, Portfolio, Reviews & Deposits
--   1. catalog.barber_profiles (photo, specialization, traits, portfolio JSONB)
--   2. crm.barber_reviews (client ratings 1-5 & comments powering live ranking)
--   3. booking.deposit_policies (per-branch anti-no-show deposit rules)
--   4. booking.appointment_deposits (idempotent deposit holds in minor units)
-- Reference: FR-004, FR-010, FIN-001, SEC-001, DB-008
-- Locks: Additive table creation only (expand-migrate-contract)
-- ============================================================================

-- 1. Barber public profiles with specialization, characteristics & portfolio
CREATE TABLE catalog.barber_profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  resource_id uuid,
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 120),
  chair_label text NOT NULL DEFAULT 'Silla 1' CHECK (char_length(trim(chair_label)) BETWEEN 1 AND 40),
  photo_url text CHECK (photo_url IS NULL OR photo_url ~ '^(https://|/)[A-Za-z0-9._~:/?#\[\]@!$&''()*+,;=%-]+$'),
  specialization text NOT NULL CHECK (char_length(trim(specialization)) BETWEEN 2 AND 160),
  experience_years smallint NOT NULL DEFAULT 1 CHECK (experience_years BETWEEN 0 AND 60),
  bio text NOT NULL DEFAULT '' CHECK (char_length(bio) <= 500),
  characteristics jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(characteristics) = 'array'),
  portfolio_photos jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(portfolio_photos) = 'array'),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_catalog_barber_profiles_tenant_branch
  ON catalog.barber_profiles (tenant_id, branch_id)
  WHERE active = true;

CREATE TRIGGER trg_catalog_barber_profiles_updated_at
  BEFORE UPDATE ON catalog.barber_profiles
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE catalog.barber_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.barber_profiles FORCE ROW LEVEL SECURITY;

CREATE POLICY p_catalog_barber_profiles_isolation ON catalog.barber_profiles
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.barber_profiles TO barbetheus_app;

-- 2. Client reviews per barber powering live Ranking (#1..#N)
CREATE TABLE crm.barber_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  barber_profile_id uuid NOT NULL,
  author_name text NOT NULL CHECK (char_length(trim(author_name)) BETWEEN 2 AND 120),
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment text NOT NULL CHECK (char_length(trim(comment)) BETWEEN 4 AND 600),
  service_name text NOT NULL DEFAULT 'Servicio verificado' CHECK (char_length(trim(service_name)) BETWEEN 2 AND 120),
  verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, barber_profile_id) REFERENCES catalog.barber_profiles(tenant_id, id)
);

CREATE INDEX idx_crm_barber_reviews_tenant_barber
  ON crm.barber_reviews (tenant_id, barber_profile_id, created_at DESC);

ALTER TABLE crm.barber_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.barber_reviews FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_barber_reviews_isolation ON crm.barber_reviews
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT ON crm.barber_reviews TO barbetheus_app;

-- 3. Per-branch online booking deposit & anti-no-show policies (FIN-001 integer minor units + bps)
CREATE TABLE booking.deposit_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  mode text NOT NULL DEFAULT 'percent' CHECK (mode IN ('percent', 'fixed')),
  percent_bps integer NOT NULL DEFAULT 2500 CHECK (percent_bps BETWEEN 0 AND 10000),
  fixed_amount_minor bigint NOT NULL DEFAULT 0 CHECK (fixed_amount_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  free_cancel_hours smallint NOT NULL DEFAULT 4 CHECK (free_cancel_hours BETWEEN 0 AND 168),
  no_show_forfeit boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, branch_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE TRIGGER trg_booking_deposit_policies_updated_at
  BEFORE UPDATE ON booking.deposit_policies
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE booking.deposit_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.deposit_policies FORCE ROW LEVEL SECURITY;

CREATE POLICY p_booking_deposit_policies_isolation ON booking.deposit_policies
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON booking.deposit_policies TO barbetheus_app;

-- 4. Idempotent appointment deposit holds (minor units)
CREATE TABLE booking.appointment_deposits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  appointment_ref text NOT NULL CHECK (char_length(trim(appointment_ref)) BETWEEN 4 AND 128),
  service_total_minor bigint NOT NULL CHECK (service_total_minor >= 0),
  deposit_minor bigint NOT NULL CHECK (deposit_minor >= 0 AND deposit_minor <= service_total_minor),
  currency char(3) NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'applied', 'forfeited', 'refunded')),
  provider_intent_ref text,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, idempotency_key),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE TRIGGER trg_booking_appointment_deposits_updated_at
  BEFORE UPDATE ON booking.appointment_deposits
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE booking.appointment_deposits ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.appointment_deposits FORCE ROW LEVEL SECURITY;

CREATE POLICY p_booking_appointment_deposits_isolation ON booking.appointment_deposits
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON booking.appointment_deposits TO barbetheus_app;
