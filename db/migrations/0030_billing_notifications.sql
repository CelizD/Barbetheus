-- ============================================================================
-- Migration 0030: Billing / dunning notifications to the tenant owner
-- Reference: FR-017; BR-062 (retry/backoff); BR-070; ADR-011, ADR-012
-- Locks: new table, trigger on core.saas_subscription_events (insert-only), new functions.
-- Rollback: expand-only; drop trigger + table without data loss to subscriptions.
-- ============================================================================

-- Transactional (service) notifications to the account owner. They are NOT marketing messages:
-- no consent is required, but they only ever go to the tenant's own active owner.
CREATE TABLE core.billing_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'payment_failed', 'payment_reminder_3d', 'payment_final_warning', 'suspended',
    'canceled', 'reactivated', 'trial_ending'
  )),
  dedupe_key text NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (tenant_id, kind, dedupe_key)
);
CREATE INDEX idx_billing_notifications_due
  ON core.billing_notifications (next_attempt_at) WHERE status IN ('pending', 'processing');

ALTER TABLE core.billing_notifications ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.billing_notifications FORCE ROW LEVEL SECURITY;
REVOKE ALL ON core.billing_notifications FROM PUBLIC;
REVOKE ALL ON core.billing_notifications FROM barbetheus_app;
-- Explicit deny-all: only the SECURITY DEFINER functions below touch this table.
CREATE POLICY p_core_billing_notifications_deny_all ON core.billing_notifications
  FOR ALL TO barbetheus_app USING (false) WITH CHECK (false);

-- Every subscription transition (provider webhook, lifecycle cron or tenant action) already writes
-- an immutable event; the notification is derived from it so no code path can forget it.
CREATE FUNCTION core.trg_enqueue_billing_notification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
DECLARE
  v_kind text;
BEGIN
  v_kind := CASE NEW.event_type
    WHEN 'past_due' THEN 'payment_failed'
    WHEN 'suspended' THEN 'suspended'
    WHEN 'canceled' THEN 'canceled'
    WHEN 'reactivated' THEN 'reactivated'
    ELSE NULL
  END;
  IF v_kind IS NOT NULL THEN
    INSERT INTO core.billing_notifications (tenant_id, kind, dedupe_key)
    VALUES (NEW.tenant_id, v_kind, NEW.id::text)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_core_saas_subscription_events_notify
  AFTER INSERT ON core.saas_subscription_events
  FOR EACH ROW EXECUTE FUNCTION core.trg_enqueue_billing_notification();

-- Time-based reminders (idempotent per episode): trial ends within 3 days; past_due day 3 and a
-- final warning on day 6 (suspension happens after the 7-day grace, see 0029).
CREATE FUNCTION core.billing_enqueue_reminders(p_now timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
DECLARE
  v_count integer := 0;
  v_n integer;
BEGIN
  INSERT INTO core.billing_notifications (tenant_id, kind, dedupe_key)
  SELECT tenant_id, 'trial_ending', to_char(current_period_end AT TIME ZONE 'UTC', 'YYYY-MM-DD')
  FROM core.saas_subscriptions
  WHERE status = 'trialing' AND current_period_end > p_now
    AND current_period_end <= p_now + interval '3 days'
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_count := v_count + v_n;

  INSERT INTO core.billing_notifications (tenant_id, kind, dedupe_key)
  SELECT tenant_id, 'payment_reminder_3d', to_char(past_due_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')
  FROM core.saas_subscriptions
  WHERE status = 'past_due' AND past_due_since IS NOT NULL
    AND past_due_since + interval '3 days' <= p_now AND past_due_since + interval '6 days' > p_now
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_count := v_count + v_n;

  INSERT INTO core.billing_notifications (tenant_id, kind, dedupe_key)
  SELECT tenant_id, 'payment_final_warning', to_char(past_due_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI')
  FROM core.saas_subscriptions
  WHERE status = 'past_due' AND past_due_since IS NOT NULL
    AND past_due_since + interval '6 days' <= p_now AND past_due_since + interval '7 days' > p_now
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT; v_count := v_count + v_n;
  RETURN v_count;
END;
$$;
REVOKE ALL ON FUNCTION core.billing_enqueue_reminders(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.billing_enqueue_reminders(timestamptz) TO barbetheus_app;

-- Leases due notifications across tenants (SKIP LOCKED) and resolves the recipient: the tenant's
-- own active owner credential. A tenant without an owner e-mail fails permanently (no guessing).
CREATE FUNCTION core.claim_billing_notifications(p_limit integer, p_lease interval DEFAULT interval '5 minutes')
RETURNS TABLE (
  id uuid, tenant_id uuid, kind text, attempts integer, owner_email text, tenant_name text,
  plan_code text, period_end timestamptz, retention_until timestamptz
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT n.id FROM core.billing_notifications n
    WHERE (n.status = 'pending' AND n.next_attempt_at <= now())
       OR (n.status = 'processing' AND n.locked_until < now())
    ORDER BY n.next_attempt_at
    LIMIT greatest(1, least(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  ), upd AS (
    UPDATE core.billing_notifications n
       SET status = 'processing', locked_until = now() + p_lease, attempts = n.attempts + 1
      FROM due WHERE n.id = due.id
    RETURNING n.id, n.tenant_id, n.kind, n.attempts
  )
  SELECT u.id, u.tenant_id, u.kind, u.attempts,
         (SELECT sc.email FROM iam.staff_credentials sc
           WHERE sc.tenant_id = u.tenant_id AND sc.role_code = 'owner' AND sc.active
           ORDER BY sc.created_at LIMIT 1),
         t.name, s.plan_code, s.current_period_end, s.retention_until
  FROM upd u
  JOIN iam.tenants t ON t.id = u.tenant_id
  LEFT JOIN core.saas_subscriptions s ON s.tenant_id = u.tenant_id;
END;
$$;
REVOKE ALL ON FUNCTION core.claim_billing_notifications(integer, interval) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.claim_billing_notifications(integer, interval) TO barbetheus_app;

-- outcome: 'sent' | 'retry' | 'failed'. Retries back off 5 min * 4^(attempt-1), max 5 attempts (BR-062).
CREATE FUNCTION core.settle_billing_notification(p_id uuid, p_outcome text, p_error text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
DECLARE
  n core.billing_notifications%ROWTYPE;
BEGIN
  SELECT * INTO n FROM core.billing_notifications WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR n.status <> 'processing' THEN
    RETURN;
  END IF;
  IF p_outcome = 'sent' THEN
    UPDATE core.billing_notifications SET status = 'sent', sent_at = now(), locked_until = NULL, last_error = NULL WHERE id = p_id;
  ELSIF p_outcome = 'retry' AND n.attempts < 5 THEN
    UPDATE core.billing_notifications
       SET status = 'pending', locked_until = NULL, last_error = left(p_error, 200),
           next_attempt_at = now() + (interval '5 minutes' * power(4, n.attempts - 1))
     WHERE id = p_id;
  ELSE
    UPDATE core.billing_notifications SET status = 'failed', locked_until = NULL, last_error = left(p_error, 200) WHERE id = p_id;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION core.settle_billing_notification(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.settle_billing_notification(uuid, text, text) TO barbetheus_app;
