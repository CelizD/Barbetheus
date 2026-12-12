-- ============================================================================
-- Migration 0022: Branch-scope enforcement in PostgreSQL (defense in depth)
--   Branch-scoped roles (manager, receptionist, barber) may only see/write rows
--   of THEIR branch. The branch is derived server-side from
--   iam.staff_credentials, never from a client header (SEC-001, SEC-002).
-- Reference: MASTER_SPECIFICATION §3, SECURITY_SPECIFICATION §2 (SEC-002)
-- Locks: ALTER TABLE ... CREATE POLICY takes ACCESS EXCLUSIVE briefly per table
--        (metadata only, no table rewrite, no backfill).
-- Recovery: DROP POLICY p_<schema>_<table>_branch_scope on each table and
--           DROP FUNCTION iam.resolve_branch_scope / iam.branch_visible.
-- Note: owner/admin/support roles are unrestricted ('all'). A branch-scoped role
--       WITHOUT a staff credential/branch resolves to 'none' (fail closed).
-- ============================================================================

-- Returns 'all' | 'none' | '<branch uuid>' for the (tenant, user) pair.
CREATE OR REPLACE FUNCTION iam.resolve_branch_scope(p_tenant_id uuid, p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT COALESCE(
    (
      SELECT CASE
               WHEN r.code IN ('manager', 'receptionist', 'barber')
                 THEN COALESCE(sc.branch_id::text, 'none')
               ELSE 'all'
             END
      FROM iam.memberships m
      JOIN iam.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      LEFT JOIN iam.staff_credentials sc
        ON sc.tenant_id = m.tenant_id AND sc.user_id = m.user_id AND sc.active = true
      WHERE m.tenant_id = p_tenant_id
        AND m.user_id = p_user_id
        AND m.status = 'active'
      LIMIT 1
    ),
    'all'
  );
$$;

REVOKE ALL ON FUNCTION iam.resolve_branch_scope(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.resolve_branch_scope(uuid, uuid) TO barbetheus_app;

-- Row visibility predicate driven by the transaction-local `app.branch_scope`.
-- Unset/empty/'all' => unrestricted (tenant isolation is enforced separately).
CREATE OR REPLACE FUNCTION iam.branch_visible(p_branch_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT CASE
           WHEN COALESCE(pg_catalog.current_setting('app.branch_scope', true), '') IN ('', 'all')
             THEN true
           WHEN p_branch_id IS NULL THEN true
           WHEN pg_catalog.current_setting('app.branch_scope', true) = 'none' THEN false
           ELSE p_branch_id::text = pg_catalog.current_setting('app.branch_scope', true)
         END;
$$;

REVOKE ALL ON FUNCTION iam.branch_visible(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.branch_visible(uuid) TO barbetheus_app;

-- RESTRICTIVE policies are AND-ed with the existing tenant-isolation policies.
DO $$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.table_schema AS s, c.table_name AS t
    FROM information_schema.columns c
    JOIN pg_catalog.pg_class cl
      ON cl.relname = c.table_name
     AND cl.relnamespace = c.table_schema::regnamespace
     AND cl.relkind = 'r'
     AND cl.relrowsecurity
    WHERE c.column_name = 'branch_id'
      AND c.data_type = 'uuid'
      AND c.table_schema IN (
        'core', 'catalog', 'crm', 'booking', 'sales', 'finance',
        'commission', 'inventory', 'messaging', 'audit'
      )
  LOOP
    EXECUTE format(
      'CREATE POLICY %I ON %I.%I AS RESTRICTIVE FOR ALL TO barbetheus_app
         USING (iam.branch_visible(branch_id))
         WITH CHECK (iam.branch_visible(branch_id))',
      'p_' || r.s || '_' || r.t || '_branch_scope', r.s, r.t
    );
  END LOOP;
END
$$;

-- core.branches is keyed by `id` rather than `branch_id`.
CREATE POLICY p_core_branches_branch_scope ON core.branches
  AS RESTRICTIVE FOR ALL TO barbetheus_app
  USING (iam.branch_visible(id))
  WITH CHECK (iam.branch_visible(id));
