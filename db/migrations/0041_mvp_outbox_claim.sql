-- MVP-11: claim only approved transactional email work. Deferred events remain intact.
-- Same trusted application role and bounded SKIP LOCKED lease as migration 0028.
CREATE OR REPLACE FUNCTION audit.claim_mvp_due_outbox(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (id uuid, tenant_id uuid, event_type text, payload jsonb, attempts integer)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, audit
AS $$
  WITH due AS (
    SELECT o.id
    FROM audit.outbox_events o
    WHERE o.status IN ('pending', 'processing')
      AND o.available_at <= now()
      AND o.event_type = 'messaging.dispatch_requested'
      AND EXISTS (
        SELECT 1
        FROM messaging.messages m
        JOIN messaging.templates t
          ON t.tenant_id = m.tenant_id AND t.id = m.template_id
        WHERE m.tenant_id = o.tenant_id AND m.outbox_event_id = o.id
          AND m.channel = 'email' AND m.purpose = 'transactional'
          AND t.channel = 'email' AND t.purpose = 'transactional'
          AND t.code IN ('mvp-booking-confirmed', 'mvp-booking-rescheduled',
                         'mvp-booking-cancelled', 'mvp-booking-reminder', 'mvp-receipt')
      )
    ORDER BY o.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE audit.outbox_events o
  SET status = 'processing',
      available_at = now() + make_interval(secs => p_lease_seconds)
  FROM due
  WHERE o.id = due.id
  RETURNING o.id, o.tenant_id, o.event_type, o.payload, o.attempts;
$$;

REVOKE ALL ON FUNCTION audit.claim_mvp_due_outbox(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.claim_mvp_due_outbox(integer, integer) TO barbetheus_app;
