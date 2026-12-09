-- ============================================================================
-- Migration 0008: Operational schedules, closures, versioned service catalog,
--                 branch enablement, and resource skills
-- Reference: FR-001, FR-003, FR-004; BR-001, BR-004, BR-005, BR-006, BR-010;
--            DATABASE_ARCHITECTURE.md §2, §7; ADR-003, ADR-004, ADR-005
-- Locks: Additive table creation only
-- ============================================================================

-- 1. Weekly recurring business / staff hours (evaluated in branch IANA timezone)
CREATE TABLE core.business_hours (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  resource_id uuid,
  day_of_week smallint NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  start_time time NOT NULL,
  end_time time NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_core_business_hours_range CHECK (end_time > start_time),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id)
);

CREATE INDEX idx_core_business_hours_tenant_branch_day
  ON core.business_hours (tenant_id, branch_id, day_of_week);

CREATE TRIGGER trg_core_business_hours_updated_at
  BEFORE UPDATE ON core.business_hours
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 2. One-off closures, blocks, and staff absences persisted in UTC (DB-003, ADR-005)
CREATE TABLE core.closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  resource_id uuid,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  reason text NOT NULL CHECK (char_length(trim(reason)) BETWEEN 2 AND 200),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_core_closures_time_range CHECK (end_at > start_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id)
);

CREATE INDEX idx_core_closures_tenant_branch_range
  ON core.closures (tenant_id, branch_id, start_at, end_at);

CREATE TRIGGER trg_core_closures_updated_at
  BEFORE UPDATE ON core.closures
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 3. Logical service catalog entries
CREATE TABLE catalog.services (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, code),
  UNIQUE (tenant_id, id)
);

CREATE INDEX idx_catalog_services_tenant_status
  ON catalog.services (tenant_id, status)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_catalog_services_updated_at
  BEFORE UPDATE ON catalog.services
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- 4. Immutable price & duration versions (BR-005, ADR-004)
CREATE TABLE catalog.service_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  service_id uuid NOT NULL,
  version_number integer NOT NULL CHECK (version_number >= 1),
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0 AND duration_minutes <= 480),
  buffer_before_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_before_minutes >= 0 AND buffer_before_minutes <= 120),
  buffer_after_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_after_minutes >= 0 AND buffer_after_minutes <= 120),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  valid_from timestamptz NOT NULL DEFAULT now(),
  valid_to timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_service_version_validity CHECK (valid_to IS NULL OR valid_to > valid_from),
  UNIQUE (tenant_id, service_id, version_number),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog.services(tenant_id, id)
);

CREATE UNIQUE INDEX uq_catalog_service_versions_active
  ON catalog.service_versions (tenant_id, service_id)
  WHERE valid_to IS NULL;

-- Immutability guard: historical price, currency, and duration snapshots cannot be rewritten (BR-005)
CREATE OR REPLACE FUNCTION catalog.guard_service_version_immutability()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Service versions are immutable and cannot be deleted (BR-005)'
      USING ERRCODE = '55000';
  END IF;

  IF NEW.price_minor <> OLD.price_minor
     OR NEW.currency <> OLD.currency
     OR NEW.duration_minutes <> OLD.duration_minutes
     OR NEW.buffer_before_minutes <> OLD.buffer_before_minutes
     OR NEW.buffer_after_minutes <> OLD.buffer_after_minutes
     OR NEW.version_number <> OLD.version_number
     OR NEW.valid_from <> OLD.valid_from
  THEN
    RAISE EXCEPTION 'Historical service version price/duration cannot be modified; create a new version instead (BR-005)'
      USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_catalog_service_versions_immutable
  BEFORE UPDATE OR DELETE ON catalog.service_versions
  FOR EACH ROW EXECUTE FUNCTION catalog.guard_service_version_immutability();

-- 5. Branch enablement for services (BR-004)
CREATE TABLE catalog.service_branches (
  tenant_id uuid NOT NULL,
  service_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, service_id, branch_id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog.services(tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

-- 6. Resource skills (staff aptitude per service — BR-010)
CREATE TABLE catalog.resource_skills (
  tenant_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  service_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, resource_id, service_id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog.services(tenant_id, id)
);

-- 7. Enable and FORCE Row Level Security on all new multi-tenant tables
ALTER TABLE core.business_hours ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.business_hours FORCE ROW LEVEL SECURITY;

ALTER TABLE core.closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.closures FORCE ROW LEVEL SECURITY;

ALTER TABLE catalog.services ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.services FORCE ROW LEVEL SECURITY;

ALTER TABLE catalog.service_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.service_versions FORCE ROW LEVEL SECURITY;

ALTER TABLE catalog.service_branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.service_branches FORCE ROW LEVEL SECURITY;

ALTER TABLE catalog.resource_skills ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog.resource_skills FORCE ROW LEVEL SECURITY;

CREATE POLICY p_core_business_hours_isolation ON core.business_hours
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_core_closures_isolation ON core.closures
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_catalog_services_isolation ON catalog.services
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_catalog_service_versions_isolation ON catalog.service_versions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_catalog_service_branches_isolation ON catalog.service_branches
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_catalog_resource_skills_isolation ON catalog.resource_skills
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- 8. Least-privilege grants for barbetheus_app
GRANT SELECT, INSERT, UPDATE, DELETE ON core.business_hours TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.closures TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON catalog.services TO barbetheus_app;
-- No DELETE on catalog.service_versions (BR-005)
GRANT SELECT, INSERT, UPDATE ON catalog.service_versions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON catalog.service_branches TO barbetheus_app;
GRANT SELECT, INSERT, DELETE ON catalog.resource_skills TO barbetheus_app;
