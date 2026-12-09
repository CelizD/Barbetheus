-- ============================================================================
-- Migration 0016: SaaS subscriptions, server-enforced plan limits, billing
--                 lifecycle & data-preserving suspension/retention
-- Reference: FR-017; BR-003; BR-069; BR-070; DATABASE_ARCHITECTURE.md
-- Locks: Additive table, trigger & RLS policy creation only
-- ============================================================================

CREATE TABLE core.saas_subscriptions (
  tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id),
  plan_code text NOT NULL CHECK (plan_code IN ('starter', 'growth', 'enterprise')),
  status text NOT NULL DEFAULT 'active'
    CHECK (status IN ('trialing', 'active', 'past_due', 'suspended', 'canceled')),
  max_branches integer NOT NULL CHECK (max_branches >= 1),
  max_staff integer NOT NULL CHECK (max_staff >= 1),
  monthly_price_minor bigint NOT NULL CHECK (monthly_price_minor >= 0),
  currency char(3) NOT NULL DEFAULT 'MXN' CHECK (currency IN ('MXN', 'USD')),
  current_period_start timestamptz NOT NULL DEFAULT now(),
  current_period_end timestamptz NOT NULL,
  retention_until timestamptz,
  suspended_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_saas_subscription_period CHECK (current_period_end > current_period_start)
);

CREATE TRIGGER trg_core_saas_subscriptions_updated_at
  BEFORE UPDATE ON core.saas_subscriptions
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Immutable subscription & billing state-transition history
CREATE TABLE core.saas_subscription_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  event_type text NOT NULL
    CHECK (event_type IN ('created', 'upgraded', 'downgraded', 'suspended', 'reactivated', 'canceled', 'past_due')),
  from_plan_code text,
  to_plan_code text NOT NULL,
  from_status text,
  to_status text NOT NULL,
  reason text,
  actor_user_id uuid NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_core_saas_subscription_events_immutable
  BEFORE UPDATE OR DELETE ON core.saas_subscription_events
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

ALTER TABLE core.saas_subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.saas_subscriptions FORCE ROW LEVEL SECURITY;
CREATE POLICY p_core_saas_subscriptions_isolation ON core.saas_subscriptions
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE core.saas_subscription_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.saas_subscription_events FORCE ROW LEVEL SECURITY;
CREATE POLICY p_core_saas_subscription_events_isolation ON core.saas_subscription_events
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON core.saas_subscriptions TO barbetheus_app;
GRANT SELECT, INSERT ON core.saas_subscription_events TO barbetheus_app;
