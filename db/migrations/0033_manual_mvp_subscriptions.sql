-- A manually contracted MVP has explicit validity and no automated billing provider.
-- Additive: historical subscriptions keep NULL and retain their existing behavior.
ALTER TABLE core.saas_subscriptions
  ADD COLUMN manual_valid_until timestamptz,
  ADD CONSTRAINT chk_saas_manual_no_provider CHECK (
    manual_valid_until IS NULL OR (billing_provider IS NULL AND provider_subscription_id IS NULL)
  );

CREATE OR REPLACE FUNCTION core.tenant_effective_subscription_status(p_tenant uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
  SELECT CASE
    WHEN manual_valid_until IS NOT NULL AND manual_valid_until <= now() THEN 'suspended'
    ELSE core.effective_subscription_status(status, current_period_end, past_due_since)
  END
  FROM core.saas_subscriptions WHERE tenant_id = p_tenant
$$;

CREATE OR REPLACE FUNCTION core.assert_plan_allows(p_tenant uuid, p_operation text) RETURNS void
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
  IF s.manual_valid_until IS NOT NULL AND s.manual_valid_until <= now() THEN
    v_status := 'suspended';
  END IF;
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
