-- ============================================================================
-- Migration 0024: Password Recovery / Magic Link Tokens, Scoped Tenant API
--                 Keys & Outbound Webhooks (Wave 4)
-- Reference: FR-001, FR-012, SEC-001, SEC-005, DB-001, DB-008
-- Locks: Additive tables only (zero locks on existing tables)
-- ============================================================================

-- 1. One-time hashed tokens for Password Reset & Client Magic Links
CREATE TABLE iam.auth_action_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid REFERENCES iam.users_profile(id),
  email text NOT NULL CHECK (char_length(trim(email)) BETWEEN 5 AND 254),
  token_type text NOT NULL CHECK (token_type IN ('password_reset', 'magic_link')),
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_iam_auth_action_tokens_email_type
  ON iam.auth_action_tokens (lower(email), token_type, created_at DESC);

ALTER TABLE iam.auth_action_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.auth_action_tokens FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_auth_action_tokens_isolation ON iam.auth_action_tokens
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON iam.auth_action_tokens TO barbetheus_app;

-- 2. Scoped Tenant API Keys (stores only key_prefix + SHA-256 hash)
CREATE TABLE iam.tenant_api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  key_prefix text NOT NULL CHECK (char_length(key_prefix) BETWEEN 8 AND 24),
  key_hash text NOT NULL UNIQUE CHECK (char_length(key_hash) = 64),
  scopes text[] NOT NULL DEFAULT ARRAY['booking.read']::text[],
  created_by uuid REFERENCES iam.users_profile(id),
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE iam.tenant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.tenant_api_keys FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_tenant_api_keys_isolation ON iam.tenant_api_keys
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON iam.tenant_api_keys TO barbetheus_app;

-- 3. Outbound Tenant Webhooks (Zapier / Make / n8n automations)
CREATE TABLE messaging.outbound_webhooks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  target_url text NOT NULL CHECK (target_url LIKE 'https://%'),
  events text[] NOT NULL DEFAULT ARRAY['appointment.created']::text[],
  signing_secret_hash text NOT NULL CHECK (char_length(signing_secret_hash) = 64),
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE messaging.outbound_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.outbound_webhooks FORCE ROW LEVEL SECURITY;

CREATE POLICY p_messaging_outbound_webhooks_isolation ON messaging.outbound_webhooks
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON messaging.outbound_webhooks TO barbetheus_app;
