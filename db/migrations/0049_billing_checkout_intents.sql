-- Expand only. Serialize SaaS Checkout initiation per tenant before issuing any Stripe request.
CREATE TABLE core.billing_checkout_intents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
 plan_code text NOT NULL CHECK(plan_code IN ('starter','growth','enterprise')),
 price_id text NOT NULL CHECK(price_id ~ '^price_[A-Za-z0-9_]+$'),
 customer_id text,
 created_at timestamptz NOT NULL DEFAULT now(),
 expires_at timestamptz NOT NULL,
 stripe_session_id text UNIQUE CHECK(stripe_session_id IS NULL OR stripe_session_id ~ '^cs_(test|live)_[A-Za-z0-9_]+$'),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','expired')),
 CHECK(expires_at>created_at)
);
CREATE UNIQUE INDEX uq_billing_checkout_pending ON core.billing_checkout_intents(tenant_id) WHERE state='pending';
ALTER TABLE core.billing_checkout_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.billing_checkout_intents FORCE ROW LEVEL SECURITY;
CREATE POLICY p_billing_checkout_intents ON core.billing_checkout_intents FOR ALL TO barbetheus_app USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON core.billing_checkout_intents TO barbetheus_app;
