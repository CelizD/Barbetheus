-- ============================================================================
-- Migration 0029: Password reset tokens + MFA recovery codes (SEC-004, SEC-005)
-- * iam.password_reset_tokens is reachable ONLY through the two SECURITY DEFINER functions
--   below (no grant to barbetheus_app): tokens are stored as SHA-256 hashes, single-use,
--   short-lived, and redeeming one revokes every session of the user.
-- * iam.mfa_recovery_codes stores HMAC hashes of one-time codes (never the codes).
-- Locks: additive tables/functions only. Recovery: DROP the two functions and tables.
-- ============================================================================
CREATE TABLE iam.password_reset_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX idx_iam_password_reset_user_pending
  ON iam.password_reset_tokens (user_id) WHERE used_at IS NULL;
ALTER TABLE iam.password_reset_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.password_reset_tokens FORCE ROW LEVEL SECURITY;
REVOKE ALL ON iam.password_reset_tokens FROM PUBLIC;
-- Standard tenant-isolation policy (global RLS invariant). barbetheus_app holds no table grant,
-- so access is possible only through the SECURITY DEFINER functions below.
CREATE POLICY p_iam_password_reset_tokens_isolation ON iam.password_reset_tokens
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE FUNCTION iam.create_password_reset(p_email text, p_token_hash text, p_expires_at timestamptz)
RETURNS TABLE (user_id uuid, tenant_id uuid, display_name text)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_user uuid;
  v_tenant uuid;
  v_name text;
BEGIN
  SELECT c.user_id, c.tenant_id, u.display_name INTO v_user, v_tenant, v_name
  FROM iam.staff_credentials c
  JOIN iam.users_profile u ON u.id = c.user_id
  JOIN iam.tenants t ON t.id = c.tenant_id AND t.status = 'active' AND t.deleted_at IS NULL
  WHERE lower(c.email) = lower(p_email) AND c.active = true
  LIMIT 1;

  IF v_user IS NULL THEN
    RETURN;
  END IF;

  -- Only the most recent link works.
  UPDATE iam.password_reset_tokens p SET used_at = now()
  WHERE p.user_id = v_user AND p.used_at IS NULL;

  INSERT INTO iam.password_reset_tokens (tenant_id, user_id, token_hash, expires_at)
  VALUES (v_tenant, v_user, p_token_hash, p_expires_at);

  RETURN QUERY SELECT v_user, v_tenant, v_name;
END;
$$;

CREATE FUNCTION iam.redeem_password_reset(p_token_hash text, p_new_password_hash text)
RETURNS TABLE (user_id uuid, tenant_id uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_id uuid;
  v_user uuid;
  v_tenant uuid;
BEGIN
  SELECT p.id, p.user_id, p.tenant_id INTO v_id, v_user, v_tenant
  FROM iam.password_reset_tokens p
  WHERE p.token_hash = p_token_hash AND p.used_at IS NULL AND p.expires_at > now()
  FOR UPDATE;

  IF v_id IS NULL THEN
    RETURN;
  END IF;

  UPDATE iam.password_reset_tokens p SET used_at = now() WHERE p.id = v_id;
  UPDATE iam.staff_credentials c
  SET password_hash = p_new_password_hash, failed_attempts = 0, locked_until = NULL
  WHERE c.tenant_id = v_tenant AND c.user_id = v_user;
  -- A reset invalidates every live session (an attacker's session included).
  UPDATE iam.auth_sessions s SET revoked_at = now()
  WHERE s.user_id = v_user AND s.revoked_at IS NULL;

  RETURN QUERY SELECT v_user, v_tenant;
END;
$$;

REVOKE ALL ON FUNCTION iam.create_password_reset(text, text, timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.redeem_password_reset(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.create_password_reset(text, text, timestamptz) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.redeem_password_reset(text, text) TO barbetheus_app;

CREATE TABLE iam.mfa_recovery_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id) ON DELETE CASCADE,
  code_hash text NOT NULL CHECK (char_length(code_hash) = 64),
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, code_hash)
);
CREATE INDEX idx_iam_mfa_recovery_codes_unused
  ON iam.mfa_recovery_codes (user_id) WHERE used_at IS NULL;
GRANT SELECT, INSERT, UPDATE, DELETE ON iam.mfa_recovery_codes TO barbetheus_app;
