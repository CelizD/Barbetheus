-- ============================================================================
-- Migration 0005: Forced Row Level Security (RLS) policies and role grants
-- Reference: DATABASE_ARCHITECTURE.md §6; SECURITY_SPECIFICATION.md (SEC-001, SEC-002)
-- ============================================================================

-- 1. Enable AND FORCE RLS on every multi-tenant table
ALTER TABLE iam.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.tenants FORCE ROW LEVEL SECURITY;

ALTER TABLE iam.roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.roles FORCE ROW LEVEL SECURITY;

ALTER TABLE iam.role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.role_permissions FORCE ROW LEVEL SECURITY;

ALTER TABLE iam.memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.memberships FORCE ROW LEVEL SECURITY;

ALTER TABLE core.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.branches FORCE ROW LEVEL SECURITY;

ALTER TABLE core.resources ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.resources FORCE ROW LEVEL SECURITY;

ALTER TABLE core.settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.settings FORCE ROW LEVEL SECURITY;

ALTER TABLE booking.resource_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.resource_allocations FORCE ROW LEVEL SECURITY;

ALTER TABLE audit.events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.events FORCE ROW LEVEL SECURITY;

ALTER TABLE audit.outbox_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.outbox_events FORCE ROW LEVEL SECURITY;

ALTER TABLE audit.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.idempotency_keys FORCE ROW LEVEL SECURITY;

-- 2. Strict tenant isolation policies (deny-by-default when current_tenant_id() IS NULL)
CREATE POLICY p_iam_tenants_isolation ON iam.tenants
  FOR ALL TO barbetheus_app
  USING (id = iam.current_tenant_id())
  WITH CHECK (id = iam.current_tenant_id());

CREATE POLICY p_iam_roles_isolation ON iam.roles
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_iam_role_permissions_isolation ON iam.role_permissions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_iam_memberships_isolation ON iam.memberships
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_core_branches_isolation ON core.branches
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_core_resources_isolation ON core.resources
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_core_settings_isolation ON core.settings
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_booking_allocations_isolation ON booking.resource_allocations
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_audit_events_select ON audit.events
  FOR SELECT TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id());

CREATE POLICY p_audit_events_insert ON audit.events
  FOR INSERT TO barbetheus_app
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_audit_outbox_isolation ON audit.outbox_events
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_audit_idempotency_isolation ON audit.idempotency_keys
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

-- 3. Principle of least privilege grants for barbetheus_app
GRANT SELECT ON iam.permissions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON iam.users_profile TO barbetheus_app;
GRANT SELECT, UPDATE ON iam.tenants TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON iam.roles TO barbetheus_app;
GRANT SELECT, INSERT, DELETE ON iam.role_permissions TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON iam.memberships TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.branches TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.resources TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON core.settings TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON booking.resource_allocations TO barbetheus_app;
-- Append-only: no UPDATE or DELETE granted on audit.events (SEC-012)
GRANT SELECT, INSERT ON audit.events TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON audit.outbox_events TO barbetheus_app;
GRANT SELECT, INSERT, DELETE ON audit.idempotency_keys TO barbetheus_app;
