-- ============================================================================
-- Migration 0029: Billing provider linkage, idempotent billing events, trial /
--                 past-due / cancellation lifecycle and DB-enforced plan limits
-- Reference: FR-017; BR-003; BR-069; BR-070; ADR-011
-- Locks: ADD COLUMN (nullable/defaulted) on a small table, new tables, triggers
--        on core.branches and iam.memberships (row-level, no table rewrite).
-- Rollback: expand-only; triggers can be dropped without data loss.
-- ============================================================================

ALTER TABLE core.saas_subscriptions
  ADD COLUMN billing_provider text CHECK (billing_provider IN ('stripe')),
  ADD COLUMN provider_customer_id text,
  ADD COLUMN provider_subscription_id text,
  ADD COLUMN cancel_at_period_end boolean NOT NULL DEFAULT false,
  ADD COLUMN past_due_since timestamptz;

-- A hard tenant erasure (data-subject / retention expiry) must be able to remove the subscription row;
-- the immutable events history keeps its plain FK so an erasure still needs the audited purge path.
ALTER TABLE core.saas_subscriptions
  DROP CONSTRAINT saas_subscriptions_tenant_id_fkey,
  ADD CONSTRAINT saas_subscriptions_tenant_id_fkey
    FOREIGN KEY (tenant_id) REFERENCES iam.tenants(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX uq_saas_subscriptions_provider_subscription
  ON core.saas_subscriptions (billing_provider, provider_subscription_id)
  WHERE provider_subscription_id IS NOT NULL;

-- Provider events are deduplicated platform-wide; never exposed to tenants directly.
CREATE TABLE core.billing_provider_events (
  provider text NOT NULL CHECK (provider IN ('stripe')),
  provider_event_id text NOT NULL,
  event_type text NOT NULL,
  tenant_id uuid REFERENCES iam.tenants(id),
  outcome text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_event_id)
);
ALTER TABLE core.billing_provider_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.billing_provider_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON core.billing_provider_events FROM PUBLIC;
REVOKE ALL ON core.billing_provider_events FROM barbetheus_app;
-- Explicit deny-all: only the SECURITY DEFINER billing functions touch this table.
CREATE POLICY p_core_billing_provider_events_deny_all ON core.billing_provider_events
  FOR ALL TO barbetheus_app USING (false) WITH CHECK (false);

-- A trial that ended unpaid, or a past_due account beyond its 7-day grace, is suspended
-- even before the lifecycle cron persists the change (BR-070). Single source of truth.
CREATE FUNCTION core.effective_subscription_status(
  p_status text, p_period_end timestamptz, p_past_due_since timestamptz, p_now timestamptz DEFAULT now()
) RETURNS text
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE
    WHEN p_status = 'trialing' AND p_period_end < p_now THEN 'suspended'
    WHEN p_status = 'past_due' AND p_past_due_since IS NOT NULL
         AND p_past_due_since + interval '7 days' < p_now THEN 'suspended'
    ELSE p_status
  END
$$;
GRANT EXECUTE ON FUNCTION core.effective_subscription_status(text, timestamptz, timestamptz, timestamptz) TO barbetheus_app;

-- Server-side plan gate (BR-069/BR-070). A tenant without a subscription row is treated as
-- a fresh trial (no limits enforced yet). Locks the row to serialize concurrent creations.
CREATE FUNCTION core.assert_plan_allows(p_tenant uuid, p_operation text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
DECLARE
  s core.saas_subscriptions%ROWTYPE;
  v_status text;
  v_count integer;
BEGIN
  SELECT * INTO s FROM core.saas_subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  v_status := core.effective_subscription_status(s.status, s.current_period_end, s.past_due_since);
  IF v_status IN ('suspended', 'canceled') THEN
    RAISE EXCEPTION 'SUSPENDED:subscription is % (BR-070)', v_status USING ERRCODE = 'P0402';
  END IF;
  IF p_operation = 'branch.create' THEN
    SELECT count(*) INTO v_count FROM core.branches
      WHERE tenant_id = p_tenant AND status = 'active' AND deleted_at IS NULL;
    IF v_count >= s.max_branches THEN
      RAISE EXCEPTION 'PLAN_LIMIT:branch limit reached (%/%) (BR-069)', v_count, s.max_branches
        USING ERRCODE = 'P0402';
    END IF;
  ELSIF p_operation = 'staff.create' THEN
    SELECT count(*) INTO v_count FROM iam.memberships
      WHERE tenant_id = p_tenant AND status = 'active';
    IF v_count >= s.max_staff THEN
      RAISE EXCEPTION 'PLAN_LIMIT:staff limit reached (%/%) (BR-069)', v_count, s.max_staff
        USING ERRCODE = 'P0402';
    END IF;
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION core.assert_plan_allows(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.assert_plan_allows(uuid, text) TO barbetheus_app;

-- Cheap per-request lookup (one round trip, no tenant transaction) used by the API write guard.
CREATE FUNCTION core.tenant_effective_subscription_status(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
  SELECT core.effective_subscription_status(status, current_period_end, past_due_since)
  FROM core.saas_subscriptions WHERE tenant_id = p_tenant
$$;
REVOKE ALL ON FUNCTION core.tenant_effective_subscription_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.tenant_effective_subscription_status(uuid) TO barbetheus_app;

CREATE FUNCTION core.trg_enforce_plan_limit() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.status = 'active' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'active') THEN
    PERFORM core.assert_plan_allows(
      NEW.tenant_id,
      CASE TG_TABLE_NAME WHEN 'branches' THEN 'branch.create' ELSE 'staff.create' END
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER trg_core_branches_plan_limit
  BEFORE INSERT OR UPDATE OF status ON core.branches
  FOR EACH ROW EXECUTE FUNCTION core.trg_enforce_plan_limit();
CREATE TRIGGER trg_iam_memberships_plan_limit
  BEFORE INSERT OR UPDATE OF status ON iam.memberships
  FOR EACH ROW EXECUTE FUNCTION core.trg_enforce_plan_limit();

-- Applies ONE verified provider event, idempotently and across tenants (no tenant session
-- exists for provider webhooks). The tenant is resolved from the stored provider link or from
-- the tenant_id we ourselves attached as metadata at checkout (the payload is signature-verified).
CREATE FUNCTION core.billing_apply_event(p_provider text, p_event_id text, p_event jsonb) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
DECLARE
  v_type text := p_event->>'type';
  v_sub_id text := p_event->>'providerSubscriptionId';
  v_customer text := p_event->>'providerCustomerId';
  v_tenant uuid;
  s core.saas_subscriptions%ROWTYPE;
  v_new_status text;
  v_plan text := p_event->>'planCode';
  v_period_end timestamptz := (p_event->>'periodEnd')::timestamptz;
  v_period_start timestamptz := (p_event->>'periodStart')::timestamptz;
  v_event_type text;
  v_outcome text := 'applied';
BEGIN
  INSERT INTO core.billing_provider_events (provider, provider_event_id, event_type, outcome)
  VALUES (p_provider, p_event_id, v_type, 'received')
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN
    RETURN 'duplicate';
  END IF;

  IF v_sub_id IS NOT NULL THEN
    SELECT tenant_id INTO v_tenant FROM core.saas_subscriptions
      WHERE billing_provider = p_provider AND provider_subscription_id = v_sub_id;
  END IF;
  IF v_tenant IS NULL AND (p_event->>'tenantId') IS NOT NULL THEN
    SELECT id INTO v_tenant FROM iam.tenants WHERE id = (p_event->>'tenantId')::uuid;
  END IF;
  IF v_tenant IS NULL THEN
    UPDATE core.billing_provider_events SET outcome = 'unknown_tenant'
      WHERE provider = p_provider AND provider_event_id = p_event_id;
    RETURN 'unknown_tenant';
  END IF;

  SELECT * INTO s FROM core.saas_subscriptions WHERE tenant_id = v_tenant FOR UPDATE;
  IF NOT FOUND THEN
    UPDATE core.billing_provider_events SET outcome = 'no_subscription', tenant_id = v_tenant
      WHERE provider = p_provider AND provider_event_id = p_event_id;
    RETURN 'no_subscription';
  END IF;
  -- A subscription already linked to a different provider subscription is never re-pointed.
  IF s.provider_subscription_id IS NOT NULL AND v_sub_id IS NOT NULL
     AND s.provider_subscription_id <> v_sub_id THEN
    UPDATE core.billing_provider_events SET outcome = 'subscription_mismatch', tenant_id = v_tenant
      WHERE provider = p_provider AND provider_event_id = p_event_id;
    RETURN 'subscription_mismatch';
  END IF;

  v_new_status := s.status;
  IF v_type = 'linked' THEN
    v_outcome := 'linked';
  ELSIF v_type = 'payment_succeeded' THEN
    v_new_status := 'active';
  ELSIF v_type = 'payment_failed' THEN
    IF s.status IN ('canceled', 'suspended') THEN
      v_outcome := 'ignored_terminal';
    ELSE
      v_new_status := 'past_due';
    END IF;
  ELSIF v_type = 'subscription_updated' THEN
    v_outcome := 'updated';
  ELSIF v_type = 'subscription_canceled' THEN
    v_new_status := 'canceled';
  ELSE
    v_outcome := 'ignored_type';
  END IF;

  IF v_outcome IN ('ignored_type', 'ignored_terminal') THEN
    UPDATE core.billing_provider_events SET outcome = v_outcome, tenant_id = v_tenant
      WHERE provider = p_provider AND provider_event_id = p_event_id;
    RETURN v_outcome;
  END IF;

  UPDATE core.saas_subscriptions SET
    billing_provider = p_provider,
    provider_subscription_id = COALESCE(provider_subscription_id, v_sub_id),
    provider_customer_id = COALESCE(v_customer, provider_customer_id),
    status = v_new_status,
    plan_code = COALESCE(v_plan, plan_code),
    max_branches = COALESCE((p_event->>'maxBranches')::int, max_branches),
    max_staff = COALESCE((p_event->>'maxStaff')::int, max_staff),
    monthly_price_minor = COALESCE((p_event->>'priceMinor')::bigint, monthly_price_minor),
    currency = COALESCE(p_event->>'currency', currency),
    -- never move the paid period backwards when events arrive out of order
    current_period_start = CASE WHEN v_period_end IS NOT NULL AND v_period_end > current_period_end
                                THEN COALESCE(v_period_start, current_period_start) ELSE current_period_start END,
    current_period_end = CASE WHEN v_period_end IS NOT NULL AND v_period_end > current_period_end
                              THEN v_period_end ELSE current_period_end END,
    cancel_at_period_end = COALESCE((p_event->>'cancelAtPeriodEnd')::boolean, cancel_at_period_end),
    past_due_since = CASE WHEN v_new_status = 'past_due' THEN COALESCE(past_due_since, now())
                          WHEN v_new_status = 'active' THEN NULL ELSE past_due_since END,
    retention_until = CASE WHEN v_new_status = 'canceled' THEN COALESCE(retention_until, now() + interval '90 days')
                           WHEN v_new_status = 'active' THEN NULL ELSE retention_until END,
    suspended_reason = CASE WHEN v_new_status = 'canceled' THEN 'provider_canceled'
                            WHEN v_new_status = 'active' THEN NULL ELSE suspended_reason END
  WHERE tenant_id = v_tenant;

  IF v_new_status IS DISTINCT FROM s.status OR (v_plan IS NOT NULL AND v_plan <> s.plan_code) THEN
    v_event_type := CASE
      WHEN v_new_status = 'canceled' THEN 'canceled'
      WHEN v_new_status = 'past_due' THEN 'past_due'
      WHEN v_new_status = 'active' AND s.status IN ('suspended', 'past_due', 'canceled') THEN 'reactivated'
      WHEN array_position(ARRAY['starter','growth','enterprise'], v_plan)
           < array_position(ARRAY['starter','growth','enterprise'], s.plan_code) THEN 'downgraded'
      ELSE 'upgraded' END;
    INSERT INTO core.saas_subscription_events (
      tenant_id, event_type, from_plan_code, to_plan_code, from_status, to_status, reason, actor_user_id
    ) VALUES (
      v_tenant, v_event_type, s.plan_code, COALESCE(v_plan, s.plan_code), s.status, v_new_status,
      'provider:' || p_provider || ':' || v_type, '00000000-0000-0000-0000-000000000000'
    );
  END IF;

  UPDATE core.billing_provider_events SET outcome = v_outcome, tenant_id = v_tenant
    WHERE provider = p_provider AND provider_event_id = p_event_id;
  RETURN v_outcome;
END;
$$;
REVOKE ALL ON FUNCTION core.billing_apply_event(text, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.billing_apply_event(text, text, jsonb) TO barbetheus_app;

-- Persists time-based transitions (cron): unpaid expired trial -> suspended, past_due beyond
-- grace -> suspended, cancel-at-period-end reached -> canceled. Data is never deleted (BR-070).
CREATE FUNCTION core.billing_enforce_lifecycle(p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
DECLARE
  r record;
  v_target text;
  v_reason text;
  v_suspended int := 0;
  v_canceled int := 0;
BEGIN
  FOR r IN
    SELECT * FROM core.saas_subscriptions
    WHERE status IN ('trialing', 'past_due', 'active')
    FOR UPDATE SKIP LOCKED
  LOOP
    v_target := NULL;
    IF r.status = 'active' AND r.cancel_at_period_end AND r.current_period_end < p_now THEN
      v_target := 'canceled'; v_reason := 'cancel_at_period_end';
    ELSIF r.status IN ('trialing', 'past_due')
          AND core.effective_subscription_status(r.status, r.current_period_end, r.past_due_since, p_now) = 'suspended' THEN
      v_target := 'suspended';
      v_reason := CASE r.status WHEN 'trialing' THEN 'trial_expired' ELSE 'payment_overdue' END;
    END IF;
    CONTINUE WHEN v_target IS NULL;

    UPDATE core.saas_subscriptions
      SET status = v_target, suspended_reason = v_reason,
          retention_until = COALESCE(retention_until, p_now + interval '90 days')
      WHERE tenant_id = r.tenant_id;
    INSERT INTO core.saas_subscription_events (
      tenant_id, event_type, from_plan_code, to_plan_code, from_status, to_status, reason, actor_user_id
    ) VALUES (
      r.tenant_id, CASE v_target WHEN 'canceled' THEN 'canceled' ELSE 'suspended' END,
      r.plan_code, r.plan_code, r.status, v_target, v_reason, '00000000-0000-0000-0000-000000000000'
    );
    IF v_target = 'canceled' THEN v_canceled := v_canceled + 1; ELSE v_suspended := v_suspended + 1; END IF;
  END LOOP;
  RETURN jsonb_build_object('suspended', v_suspended, 'canceled', v_canceled);
END;
$$;
REVOKE ALL ON FUNCTION core.billing_enforce_lifecycle(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.billing_enforce_lifecycle(timestamptz) TO barbetheus_app;
