-- ============================================================================
-- Migration 0028: Functional scoped API keys, signed outbound webhook delivery,
--                 and custom roles backed by real iam.roles rows
-- Reference: SEC-001, SEC-002, SEC-008, BR-062, FR-002, ADR-009
-- Locks: Additive columns (nullable), new table and functions only.
-- Rollback: DROP the new table/functions and columns; no existing data is rewritten.
-- ============================================================================

-- 1. API key authentication (hash lookup, tenant-bound, throttled last_used_at touch)
CREATE OR REPLACE FUNCTION iam.resolve_api_key(p_key_hash text, p_tenant_id uuid)
RETURNS TABLE (key_id uuid, tenant_id uuid, scopes text[], created_by uuid)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
BEGIN
  RETURN QUERY
  SELECT k.id, k.tenant_id, k.scopes, k.created_by
  FROM iam.tenant_api_keys k
  JOIN iam.tenants t ON t.id = k.tenant_id AND t.status = 'active'
  WHERE k.key_hash = p_key_hash
    AND k.tenant_id = p_tenant_id
    AND k.revoked_at IS NULL
    AND k.created_by IS NOT NULL;

  UPDATE iam.tenant_api_keys k
  SET last_used_at = now()
  WHERE k.key_hash = p_key_hash
    AND k.tenant_id = p_tenant_id
    AND (k.last_used_at IS NULL OR k.last_used_at < now() - interval '1 minute');
END;
$$;

REVOKE ALL ON FUNCTION iam.resolve_api_key(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.resolve_api_key(text, uuid) TO barbetheus_app;

-- 2. Outbound webhooks: recoverable signing secret (AES-GCM envelope, never the plain value)
ALTER TABLE messaging.outbound_webhooks
  ADD COLUMN signing_secret_encrypted text;

CREATE TABLE messaging.webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  webhook_id uuid NOT NULL REFERENCES messaging.outbound_webhooks(id) ON DELETE CASCADE,
  outbox_event_id uuid NOT NULL,
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'delivered', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code integer,
  last_error text CHECK (last_error IS NULL OR char_length(last_error) <= 300),
  delivered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (webhook_id, outbox_event_id)
);

CREATE INDEX idx_messaging_webhook_deliveries_due
  ON messaging.webhook_deliveries (status, next_attempt_at)
  WHERE status IN ('pending', 'processing');

ALTER TABLE messaging.webhook_deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.webhook_deliveries FORCE ROW LEVEL SECURITY;

CREATE POLICY p_messaging_webhook_deliveries_isolation ON messaging.webhook_deliveries
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON messaging.webhook_deliveries TO barbetheus_app;

-- Cross-tenant lease-based claim (same pattern as audit.claim_due_outbox)
CREATE OR REPLACE FUNCTION messaging.claim_due_webhook_deliveries(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (id uuid, tenant_id uuid, webhook_id uuid, event_type text, payload jsonb, attempts integer, outbox_event_id uuid, created_at timestamptz)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, messaging
AS $$
  WITH due AS (
    SELECT d.id
    FROM messaging.webhook_deliveries d
    WHERE d.status IN ('pending', 'processing')
      AND d.next_attempt_at <= now()
    ORDER BY d.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE messaging.webhook_deliveries d
  SET status = 'processing',
      next_attempt_at = now() + make_interval(secs => p_lease_seconds)
  FROM due
  WHERE d.id = due.id
  RETURNING d.id, d.tenant_id, d.webhook_id, d.event_type, d.payload, d.attempts, d.outbox_event_id, d.created_at;
$$;

REVOKE ALL ON FUNCTION messaging.claim_due_webhook_deliveries(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION messaging.claim_due_webhook_deliveries(integer, integer) TO barbetheus_app;

-- 3. Custom roles become real roles (so memberships/permission resolution work unchanged)
ALTER TABLE iam.custom_roles
  ADD COLUMN role_id uuid;
