-- ============================================================================
-- Migration 0026: Custom Roles, Audited SuperAdmin Impersonation, Marketing
--                 A/B Campaigns, and Public Marketplace Directory (Wave 6)
-- Reference: FR-002, FR-011, FR-013, DB-001, DB-008
-- Locks: Additive tables + SECURITY DEFINER read-only directory function
-- ============================================================================

-- 1. Tenant Custom Roles (granular RBAC per barbershop)
CREATE TABLE iam.custom_roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  role_name text NOT NULL CHECK (char_length(trim(role_name)) BETWEEN 2 AND 60),
  description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 240),
  permissions text[] NOT NULL CHECK (cardinality(permissions) BETWEEN 1 AND 30),
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, role_name)
);

ALTER TABLE iam.custom_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.custom_roles FORCE ROW LEVEL SECURITY;

CREATE POLICY p_iam_custom_roles_isolation ON iam.custom_roles
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON iam.custom_roles TO barbetheus_app;

-- 2. Audited SuperAdmin Impersonation Sessions (time-boxed 15 min)
CREATE TABLE iam.impersonation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  target_tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 5 AND 240),
  expires_at timestamptz NOT NULL,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_iam_impersonation_actor_created
  ON iam.impersonation_sessions (actor_user_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE ON iam.impersonation_sessions TO barbetheus_app;

-- 3. Marketing Campaigns with A/B Variants & Attribution Metrics
CREATE TABLE messaging.marketing_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  channel text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp', 'push')),
  segment text NOT NULL DEFAULT 'all' CHECK (char_length(trim(segment)) BETWEEN 2 AND 60),
  subject_a text NOT NULL CHECK (char_length(trim(subject_a)) BETWEEN 2 AND 160),
  subject_b text CHECK (subject_b IS NULL OR char_length(trim(subject_b)) BETWEEN 2 AND 160),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'scheduled', 'sent', 'archived')),
  sent_count integer NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  open_count integer NOT NULL DEFAULT 0 CHECK (open_count >= 0),
  click_count integer NOT NULL DEFAULT 0 CHECK (click_count >= 0),
  conversion_count integer NOT NULL DEFAULT 0 CHECK (conversion_count >= 0),
  attributed_revenue_minor bigint NOT NULL DEFAULT 0 CHECK (attributed_revenue_minor >= 0),
  created_by uuid REFERENCES iam.users_profile(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_messaging_marketing_campaigns_tenant_created
  ON messaging.marketing_campaigns (tenant_id, created_at DESC);

ALTER TABLE messaging.marketing_campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.marketing_campaigns FORCE ROW LEVEL SECURITY;

CREATE POLICY p_messaging_marketing_campaigns_isolation ON messaging.marketing_campaigns
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE, DELETE ON messaging.marketing_campaigns TO barbetheus_app;

-- 4. Public Marketplace Directory (non-PII, SECURITY DEFINER read-only)
CREATE OR REPLACE FUNCTION core.list_public_marketplace_shops(p_query text DEFAULT '')
RETURNS TABLE (
  slug text,
  brand_name text,
  default_currency char(3),
  default_timezone text,
  branch_count integer,
  service_count integer
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    t.slug,
    t.name AS brand_name,
    t.default_currency,
    t.default_timezone,
    (
      SELECT count(*)::integer
      FROM core.branches b
      WHERE b.tenant_id = t.id AND b.status = 'active' AND b.deleted_at IS NULL
    ) AS branch_count,
    (
      SELECT count(*)::integer
      FROM catalog.services s
      WHERE s.tenant_id = t.id AND s.deleted_at IS NULL
    ) AS service_count
  FROM iam.tenants t
  WHERE t.status = 'active'
    AND t.deleted_at IS NULL
    AND (
      coalesce(trim(p_query), '') = ''
      OR lower(t.name) LIKE '%' || lower(trim(p_query)) || '%'
      OR lower(t.slug) LIKE '%' || lower(trim(p_query)) || '%'
    )
  ORDER BY t.created_at DESC
  LIMIT 50;
$$;

REVOKE ALL ON FUNCTION core.list_public_marketplace_shops(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.list_public_marketplace_shops(text) TO barbetheus_app;
