-- ============================================================================
-- Migration 0027: WebAuthn Biometric Passkeys & Client Gamification Badges (Wave 7)
-- Reference: FR-001, FR-006, SEC-001, DB-001, DB-008
-- Locks: Additive tables only (zero locks on existing tables)
-- ============================================================================

-- 1. WebAuthn / Passkey Biometric Credentials (Face ID / Touch ID / Windows Hello)
CREATE TABLE iam.webauthn_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  credential_id text NOT NULL CHECK (char_length(trim(credential_id)) BETWEEN 16 AND 512),
  public_key_b64 text NOT NULL CHECK (char_length(trim(public_key_b64)) BETWEEN 32 AND 2048),
  device_name text NOT NULL DEFAULT 'Dispositivo Biométrico' CHECK (char_length(trim(device_name)) BETWEEN 2 AND 120),
  sign_count integer NOT NULL DEFAULT 0 CHECK (sign_count >= 0),
  last_used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, credential_id)
);

CREATE INDEX idx_iam_webauthn_tenant_user
  ON iam.webauthn_credentials (tenant_id, user_id);

ALTER TABLE iam.webauthn_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.webauthn_credentials FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_webauthn_credentials_isolation ON iam.webauthn_credentials
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON iam.webauthn_credentials TO barbetheus_app;

-- 2. Gamified Client Loyalty Achievements & Challenges
CREATE TABLE crm.loyalty_achievements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 2 AND 120),
  badge_code text NOT NULL CHECK (badge_code ~ '^[a-z0-9_-]{3,40}$'),
  title text NOT NULL CHECK (char_length(trim(title)) BETWEEN 2 AND 120),
  points_bonus integer NOT NULL DEFAULT 0 CHECK (points_bonus BETWEEN 0 AND 10000),
  unlocked_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, customer_name, badge_code)
);

ALTER TABLE crm.loyalty_achievements ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.loyalty_achievements FORCE ROW LEVEL SECURITY;

CREATE POLICY p_crm_loyalty_achievements_isolation ON crm.loyalty_achievements
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON crm.loyalty_achievements TO barbetheus_app;
