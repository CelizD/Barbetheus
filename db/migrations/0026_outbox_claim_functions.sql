-- ============================================================================
-- Migration 0026: Cross-tenant outbox claiming for the dispatcher (ADR-006)
-- Context: audit.outbox_events is FORCE-RLS per tenant, so the cron worker (no tenant context)
--          could never see pending events. These SECURITY DEFINER functions let it claim a
--          bounded batch with a lease and release/complete events, exposing nothing else.
-- Locks: ADD COLUMN nullable (metadata only). Recovery: roll-forward; drop functions/column if unused.
-- ============================================================================

ALTER TABLE audit.outbox_events ADD COLUMN claimed_at timestamptz;

-- Claims up to p_limit due events (pending, or 'processing' whose lease expired after 5 minutes).
CREATE FUNCTION audit.claim_outbox_events(p_limit integer)
RETURNS TABLE (id uuid, tenant_id uuid, event_type text, attempts integer, request_id text)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, audit
AS $$
  WITH due AS (
    SELECT o.id
    FROM audit.outbox_events o
    WHERE (o.status = 'pending' AND o.available_at <= now())
       OR (o.status = 'processing' AND o.claimed_at < now() - interval '5 minutes')
    ORDER BY o.created_at ASC
    LIMIT LEAST(GREATEST(p_limit, 1), 100)
    FOR UPDATE SKIP LOCKED
  )
  UPDATE audit.outbox_events o
  SET status = 'processing', claimed_at = now()
  FROM due
  WHERE o.id = due.id
  RETURNING o.id, o.tenant_id, o.event_type, o.attempts, o.request_id;
$$;

-- Finishes a claimed event: 'published', 'failed', or back to 'pending' with a retry time.
CREATE FUNCTION audit.finish_outbox_event(
  p_id uuid, p_status text, p_attempts integer, p_retry_at timestamptz
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, audit
AS $$
  UPDATE audit.outbox_events
  SET status = p_status,
      attempts = p_attempts,
      claimed_at = NULL,
      available_at = COALESCE(p_retry_at, available_at),
      published_at = CASE WHEN p_status = 'published' THEN now() ELSE published_at END
  WHERE id = p_id
    AND status = 'processing'
    AND p_status IN ('published', 'failed', 'pending');
$$;

REVOKE ALL ON FUNCTION audit.claim_outbox_events(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION audit.finish_outbox_event(uuid, text, integer, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.claim_outbox_events(integer) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION audit.finish_outbox_event(uuid, text, integer, timestamptz) TO barbetheus_app;
