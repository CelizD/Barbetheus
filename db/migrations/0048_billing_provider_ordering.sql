-- Expand: track actual paid period and provider event ordering separately from trial dates.
ALTER TABLE core.saas_subscriptions
 ADD COLUMN provider_paid_period_end timestamptz,
 ADD COLUMN provider_payment_event_at timestamptz,
 ADD COLUMN provider_subscription_event_at timestamptz;

CREATE OR REPLACE FUNCTION core.billing_apply_event(p_provider text, p_event_id text, p_event jsonb) RETURNS text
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
  v_created timestamptz := (p_event->>'providerCreatedAt')::timestamptz;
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

  -- A valid signed provider event must not overwrite manual billing, a purged account,
  -- a different customer identity, or a newer already-settled billing period.
  IF s.manual_valid_until IS NOT NULL OR s.purged_at IS NOT NULL THEN
    v_outcome := 'ignored_manual_or_purged';
  ELSIF (p_event->>'tenantId') IS NOT NULL AND (p_event->>'tenantId')::uuid <> v_tenant THEN
    v_outcome := 'tenant_mismatch';
  ELSIF s.provider_customer_id IS NOT NULL AND v_customer IS NOT NULL AND s.provider_customer_id <> v_customer THEN
    v_outcome := 'customer_mismatch';
  ELSIF v_type='payment_succeeded' AND (v_plan IS NULL OR v_period_start IS NULL OR v_period_end IS NULL OR v_period_end<=v_period_start) THEN
    v_outcome := 'ignored_unverified_period';
  ELSIF v_type='payment_succeeded' AND (s.status='canceled' OR (s.provider_paid_period_end IS NOT NULL AND v_period_end<=s.provider_paid_period_end)) THEN
    v_outcome := 'ignored_stale_payment';
  ELSIF v_type='payment_failed' AND ((v_period_end IS NOT NULL AND s.provider_paid_period_end IS NOT NULL AND v_period_end<=s.provider_paid_period_end)
      OR (v_created IS NOT NULL AND s.provider_payment_event_at IS NOT NULL AND v_created<=s.provider_payment_event_at)) THEN
    v_outcome := 'ignored_stale_payment';
  ELSIF v_type IN ('subscription_updated','subscription_canceled') AND v_created IS NOT NULL AND s.provider_subscription_event_at IS NOT NULL AND v_created<s.provider_subscription_event_at THEN
    v_outcome := 'ignored_stale_subscription';
  END IF;
  IF v_outcome <> 'applied' THEN
    UPDATE core.billing_provider_events SET outcome=v_outcome,tenant_id=v_tenant WHERE provider=p_provider AND provider_event_id=p_event_id;
    RETURN v_outcome;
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
    provider_paid_period_end = CASE WHEN v_type='payment_succeeded' THEN greatest(provider_paid_period_end,v_period_end) ELSE provider_paid_period_end END,
    provider_payment_event_at = CASE WHEN v_type IN ('payment_succeeded','payment_failed') THEN greatest(provider_payment_event_at,v_created) ELSE provider_payment_event_at END,
    provider_subscription_event_at = CASE WHEN v_type IN ('subscription_updated','subscription_canceled') THEN greatest(provider_subscription_event_at,v_created) ELSE provider_subscription_event_at END,
    provider_subscription_id = COALESCE(provider_subscription_id, v_sub_id),
    provider_customer_id = COALESCE(v_customer, provider_customer_id),
    status = v_new_status,
    plan_code = COALESCE(v_plan, plan_code),
    max_branches = COALESCE((p_event->>'maxBranches')::int, max_branches),
    max_staff = COALESCE((p_event->>'maxStaff')::int, max_staff),
    monthly_price_minor = COALESCE((p_event->>'priceMinor')::bigint, monthly_price_minor),
    currency = COALESCE(p_event->>'currency', currency),
    -- never move the paid period backwards when events arrive out of order
    current_period_start = CASE WHEN v_type='payment_succeeded' AND v_period_end IS NOT NULL AND v_period_end > current_period_end
                                THEN COALESCE(v_period_start, current_period_start) ELSE current_period_start END,
    current_period_end = CASE WHEN v_type='payment_succeeded' AND v_period_end IS NOT NULL AND v_period_end > current_period_end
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


-- Bounded recovery of provider-linked tenants; no cross-tenant customer or contact data.
ALTER TABLE core.saas_subscriptions ADD COLUMN provider_reconcile_after timestamptz NOT NULL DEFAULT now();
CREATE INDEX idx_saas_reconcile_due ON core.saas_subscriptions(provider_reconcile_after)
 WHERE billing_provider='stripe' AND provider_subscription_id IS NOT NULL;
CREATE FUNCTION core.claim_due_stripe_subscriptions(p_limit integer)
RETURNS TABLE(tenant_id uuid,subscription_id text,customer_id text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH due AS (
   SELECT s.tenant_id FROM core.saas_subscriptions s
   WHERE s.billing_provider='stripe' AND s.provider_subscription_id IS NOT NULL
   AND s.manual_valid_until IS NULL AND s.purged_at IS NULL AND s.status<>'canceled'
   AND s.provider_reconcile_after<=now()
   ORDER BY s.provider_reconcile_after,s.tenant_id LIMIT greatest(0,least(p_limit,10)) FOR UPDATE SKIP LOCKED
 )
 UPDATE core.saas_subscriptions s SET provider_reconcile_after=now()+interval '6 hours'
 FROM due WHERE s.tenant_id=due.tenant_id RETURNING s.tenant_id,s.provider_subscription_id,s.provider_customer_id
$$;
REVOKE ALL ON FUNCTION core.claim_due_stripe_subscriptions(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.claim_due_stripe_subscriptions(integer) TO barbetheus_app;
