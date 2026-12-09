-- ============================================================================
-- Migration 0017: Offline sync idempotent operation ledger with FORCE RLS
-- Reference: FR-016; BR-064..BR-066; OFFLINE_ARCHITECTURE.md §3-5
-- Locks: Additive table & RLS policy creation only
-- ============================================================================

CREATE TABLE audit.sync_operations (
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  operation_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  device_id uuid NOT NULL,
  operation_type text NOT NULL CHECK (char_length(operation_type) BETWEEN 3 AND 80),
  entity_id uuid NOT NULL,
  base_version integer NOT NULL CHECK (base_version >= 0),
  outcome text NOT NULL
    CHECK (outcome IN ('accepted', 'already_applied', 'conflict', 'validation_error', 'forbidden', 'retryable')),
  server_version integer,
  conflict_detail text,
  processed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, operation_id)
);

CREATE INDEX idx_audit_sync_operations_entity
  ON audit.sync_operations (tenant_id, entity_id, processed_at DESC);

ALTER TABLE audit.sync_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.sync_operations FORCE ROW LEVEL SECURITY;

CREATE POLICY p_audit_sync_operations_isolation ON audit.sync_operations
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT ON audit.sync_operations TO barbetheus_app;
