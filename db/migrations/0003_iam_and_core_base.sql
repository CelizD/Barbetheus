-- ============================================================================
-- Migration 0003: Base IAM and Core multi-tenant tables
-- Reference: DATABASE_ARCHITECTURE.md §2, §3, §4 (DB-001, DB-002), §8
-- Locks: Additive table creation only
-- ============================================================================

CREATE TABLE iam.tenants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  default_currency char(3) NOT NULL DEFAULT 'MXN' CHECK (default_currency IN ('MXN', 'USD')),
  default_timezone text NOT NULL DEFAULT 'America/Mexico_City',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);

CREATE TRIGGER trg_iam_tenants_updated_at
  BEFORE UPDATE ON iam.tenants
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE iam.users_profile (
  id uuid PRIMARY KEY,
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 1 AND 120),
  preferred_locale text NOT NULL DEFAULT 'es' CHECK (preferred_locale IN ('es', 'en')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_iam_users_profile_updated_at
  BEFORE UPDATE ON iam.users_profile
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE iam.permissions (
  code text PRIMARY KEY CHECK (code ~ '^[a-z]+(\.[a-z_]+)+$'),
  description text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE iam.roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{1,49}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 80),
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- DB-001: natural keys scoped by tenant_id
  UNIQUE (tenant_id, code),
  -- Composite key target for tenant-safe foreign keys
  UNIQUE (tenant_id, id)
);

CREATE TRIGGER trg_iam_roles_updated_at
  BEFORE UPDATE ON iam.roles
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE iam.role_permissions (
  tenant_id uuid NOT NULL,
  role_id uuid NOT NULL,
  permission_code text NOT NULL REFERENCES iam.permissions(code),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, role_id, permission_code),
  FOREIGN KEY (tenant_id, role_id) REFERENCES iam.roles(tenant_id, id) ON DELETE CASCADE
);

CREATE TABLE iam.memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  user_id uuid NOT NULL REFERENCES iam.users_profile(id),
  role_id uuid NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('invited', 'active', 'suspended', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Prevents assigning a role from another tenant
  FOREIGN KEY (tenant_id, role_id) REFERENCES iam.roles(tenant_id, id)
);

-- DB-002: At most one active membership per (tenant_id, user_id)
CREATE UNIQUE INDEX uq_iam_memberships_active_tenant_user
  ON iam.memberships (tenant_id, user_id)
  WHERE status = 'active';

CREATE INDEX idx_iam_memberships_tenant_status
  ON iam.memberships (tenant_id, status);

CREATE TRIGGER trg_iam_memberships_updated_at
  BEFORE UPDATE ON iam.memberships
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE core.branches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9_-]{1,39}$'),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 2 AND 120),
  time_zone text NOT NULL DEFAULT 'America/Mexico_City',
  currency char(3) NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  -- DB-001: branch code unique within tenant
  UNIQUE (tenant_id, code),
  -- Composite key target for tenant-safe foreign keys
  UNIQUE (tenant_id, id)
);

CREATE INDEX idx_core_branches_tenant_status
  ON core.branches (tenant_id, status)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_core_branches_updated_at
  BEFORE UPDATE ON core.branches
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE core.resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  resource_type text NOT NULL CHECK (resource_type IN ('barber', 'chair', 'room')),
  name text NOT NULL CHECK (char_length(trim(name)) BETWEEN 1 AND 120),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  UNIQUE (tenant_id, id),
  -- Composite FK prevents referencing a branch belonging to another tenant
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_core_resources_tenant_branch
  ON core.resources (tenant_id, branch_id)
  WHERE deleted_at IS NULL;

CREATE TRIGGER trg_core_resources_updated_at
  BEFORE UPDATE ON core.resources
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE core.settings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid,
  setting_key text NOT NULL CHECK (setting_key ~ '^[a-z][a-z0-9_.-]{1,79}$'),
  setting_value jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE UNIQUE INDEX uq_core_settings_tenant_scope_key
  ON core.settings (tenant_id, COALESCE(branch_id, '00000000-0000-0000-0000-000000000000'::uuid), setting_key);

CREATE TRIGGER trg_core_settings_updated_at
  BEFORE UPDATE ON core.settings
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();
