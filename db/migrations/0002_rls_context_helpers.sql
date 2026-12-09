-- ============================================================================
-- Migration 0002: Verified tenant context helpers and immutability triggers
-- Reference: DATABASE_ARCHITECTURE.md §6, §7 (DB-008); SECURITY_SPECIFICATION.md (SEC-001, SEC-012)
-- Locks: None (function definitions only)
-- ============================================================================

-- Returns the transaction-local verified tenant_id, or NULL when unset (deny-by-default).
CREATE OR REPLACE FUNCTION iam.current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION iam.current_user_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('app.current_user_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION iam.current_branch_id()
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT NULLIF(pg_catalog.current_setting('app.current_branch_id', true), '')::uuid;
$$;

REVOKE ALL ON FUNCTION iam.current_tenant_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.current_user_id() FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.current_branch_id() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION iam.current_tenant_id() TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.current_user_id() TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.current_branch_id() TO barbetheus_app;

-- Standard updated_at maintenance trigger for mutable tables.
CREATE OR REPLACE FUNCTION core.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

-- Append-only immutability guard for audit, ledger, and stock movements (DB-008, SEC-012).
CREATE OR REPLACE FUNCTION audit.prevent_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $$
BEGIN
  RAISE EXCEPTION 'Immutable table %.% does not allow % operations (DB-008 / SEC-012)',
    TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP
    USING ERRCODE = '55000';
END;
$$;
