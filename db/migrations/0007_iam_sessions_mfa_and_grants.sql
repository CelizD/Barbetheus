-- ============================================================================
-- Migration 0007: IAM MFA factors, operational sessions, support grants,
--                 and server-side verified session resolution
-- Reference: SECURITY_SPECIFICATION.md (SEC-001..SEC-005, SEC-009, SEC-012)
-- Locks: Additive table & function creation only
-- ============================================================================

CREATE TABLE iam.user_mfa_factors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id) ON DELETE CASCADE,
  factor_type text NOT NULL CHECK (factor_type IN ('totp', 'webauthn')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'verified', 'revoked')),
  label text NOT NULL CHECK (char_length(trim(label)) BETWEEN 1 AND 80),
  verified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_iam_user_mfa_factors_user_status
  ON iam.user_mfa_factors (user_id, status);

CREATE TRIGGER trg_iam_user_mfa_factors_updated_at
  BEFORE UPDATE ON iam.user_mfa_factors
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Operational sessions bound to verified user + tenant + optional branch
CREATE TABLE iam.auth_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  branch_id uuid,
  token_hash text NOT NULL UNIQUE CHECK (char_length(token_hash) = 64),
  mfa_verified_at timestamptz,
  reauthenticated_at timestamptz,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_iam_auth_sessions_expiry CHECK (expires_at > created_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_iam_auth_sessions_tenant_user_active
  ON iam.auth_sessions (tenant_id, user_id)
  WHERE revoked_at IS NULL;

CREATE TRIGGER trg_iam_auth_sessions_updated_at
  BEFORE UPDATE ON iam.auth_sessions
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Temporary, approved, expiring Volantius support grants (SEC-009)
CREATE TABLE audit.access_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  support_user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  approved_by_user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  purpose text NOT NULL CHECK (char_length(trim(purpose)) BETWEEN 10 AND 500),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_audit_access_grants_expiry CHECK (expires_at > created_at),
  CONSTRAINT chk_audit_access_grants_distinct_actors CHECK (support_user_id <> approved_by_user_id)
);

CREATE INDEX idx_audit_access_grants_tenant_active
  ON audit.access_grants (tenant_id, support_user_id, expires_at)
  WHERE revoked_at IS NULL;

-- Enable and FORCE RLS on new multi-tenant tables
ALTER TABLE iam.auth_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.auth_sessions FORCE ROW LEVEL SECURITY;

ALTER TABLE audit.access_grants ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.access_grants FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_auth_sessions_isolation ON iam.auth_sessions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_audit_access_grants_isolation ON audit.access_grants
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- Least-privilege grants for barbetheus_app
GRANT SELECT, INSERT, UPDATE ON iam.user_mfa_factors TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON iam.auth_sessions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON audit.access_grants TO barbetheus_app;

-- Server-side verified session & membership resolver (SEC-001, SEC-002).
-- Never trusts client X-Tenant-Id without matching an active session + active membership.
CREATE OR REPLACE FUNCTION iam.resolve_verified_session(
  p_token_hash text,
  p_tenant_id uuid,
  p_now timestamptz DEFAULT now()
)
RETURNS TABLE (
  session_id uuid,
  user_id uuid,
  tenant_id uuid,
  branch_id uuid,
  role_code text,
  mfa_verified_at timestamptz,
  reauthenticated_at timestamptz,
  permissions text[]
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT
    s.id AS session_id,
    s.user_id,
    s.tenant_id,
    s.branch_id,
    r.code AS role_code,
    s.mfa_verified_at,
    s.reauthenticated_at,
    COALESCE(
      ARRAY(
        SELECT rp.permission_code
        FROM iam.role_permissions rp
        WHERE rp.tenant_id = m.tenant_id
          AND rp.role_id = m.role_id
        ORDER BY rp.permission_code
      ),
      ARRAY[]::text[]
    ) AS permissions
  FROM iam.auth_sessions s
  JOIN iam.tenants t
    ON t.id = s.tenant_id
   AND t.status = 'active'
   AND t.deleted_at IS NULL
  JOIN iam.memberships m
    ON m.tenant_id = s.tenant_id
   AND m.user_id = s.user_id
   AND m.status = 'active'
  JOIN iam.roles r
    ON r.tenant_id = m.tenant_id
   AND r.id = m.role_id
  WHERE s.token_hash = p_token_hash
    AND s.tenant_id = p_tenant_id
    AND s.revoked_at IS NULL
    AND s.expires_at > p_now
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION iam.resolve_verified_session(text, uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.resolve_verified_session(text, uuid, timestamptz) TO barbetheus_app;
