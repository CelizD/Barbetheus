-- ============================================================================
-- Migration 0001: Extensions, domain schemas, and non-bypass application role
-- Reference: DATABASE_ARCHITECTURE.md §2, §5, §6; ADR-002, ADR-003
-- Locks: None (empty database / additive DDL)
-- Recovery: Roll-forward; schemas and extensions are idempotent
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE SCHEMA IF NOT EXISTS iam;
CREATE SCHEMA IF NOT EXISTS core;
CREATE SCHEMA IF NOT EXISTS catalog;
CREATE SCHEMA IF NOT EXISTS crm;
CREATE SCHEMA IF NOT EXISTS booking;
CREATE SCHEMA IF NOT EXISTS sales;
CREATE SCHEMA IF NOT EXISTS finance;
CREATE SCHEMA IF NOT EXISTS commission;
CREATE SCHEMA IF NOT EXISTS inventory;
CREATE SCHEMA IF NOT EXISTS messaging;
CREATE SCHEMA IF NOT EXISTS audit;

-- Non-superuser, NOBYPASSRLS role used by application runtime transactions
-- so PostgreSQL enforces RLS even when local/CI superuser owns the tables.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'barbetheus_app') THEN
    CREATE ROLE barbetheus_app NOLOGIN NOBYPASSRLS NOSUPERUSER NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA
  iam,
  core,
  catalog,
  crm,
  booking,
  sales,
  finance,
  commission,
  inventory,
  messaging,
  audit
TO barbetheus_app;
