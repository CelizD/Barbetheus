-- ============================================================================
-- Migration 0021: Staff Email/Password Credentials for Role-Based Login
--   Allows each barbershop branch to create real Owner, Receptionist, and
--   Barber accounts that sign in via /login and route to their own workspace.
-- Reference: FR-001, SEC-001, DB-001, DB-008
-- Locks: Additive table creation only
-- ============================================================================

CREATE TABLE iam.staff_credentials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  branch_id uuid,
  email text NOT NULL CHECK (char_length(trim(email)) BETWEEN 5 AND 254),
  password_hash text NOT NULL CHECK (char_length(password_hash) >= 32),
  role_code text NOT NULL CHECK (role_code IN ('owner', 'manager', 'receptionist', 'barber')),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, user_id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

-- Globally unique lowercase email so /login resolves tenant + role unambiguously
CREATE UNIQUE INDEX uq_iam_staff_credentials_email_lower
  ON iam.staff_credentials (lower(email));

CREATE INDEX idx_iam_staff_credentials_tenant_branch
  ON iam.staff_credentials (tenant_id, branch_id)
  WHERE active = true;

CREATE TRIGGER trg_iam_staff_credentials_updated_at
  BEFORE UPDATE ON iam.staff_credentials
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE iam.staff_credentials ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.staff_credentials FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_staff_credentials_isolation ON iam.staff_credentials
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON iam.staff_credentials TO barbetheus_app;

-- Exact-email lookup for /api/v1/iam/login (cannot enumerate; preserves FORCE RLS)
CREATE OR REPLACE FUNCTION iam.resolve_staff_login_by_email(p_email text)
RETURNS TABLE (
  tenant_id uuid,
  user_id uuid,
  branch_id uuid,
  password_hash text,
  role_code text,
  active boolean,
  display_name text,
  business_name text,
  slug text,
  branch_name text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, iam, core
AS $$
  SELECT sc.tenant_id,
         sc.user_id,
         sc.branch_id,
         sc.password_hash,
         sc.role_code,
         sc.active,
         up.display_name,
         t.name AS business_name,
         t.slug,
         b.name AS branch_name
  FROM iam.staff_credentials sc
  JOIN iam.users_profile up ON up.id = sc.user_id
  JOIN iam.tenants t ON t.id = sc.tenant_id
  LEFT JOIN core.branches b ON b.tenant_id = sc.tenant_id AND b.id = sc.branch_id
  WHERE lower(sc.email) = lower(trim(p_email))
    AND t.status = 'active'
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION iam.resolve_staff_login_by_email(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.resolve_staff_login_by_email(text) TO barbetheus_app;
