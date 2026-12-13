-- Additive owner tools; no seed data or automatic billing. RLS on all new tables.
CREATE TABLE crm.loyalty_program_settings (
 tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 points_per_visit integer NOT NULL CHECK(points_per_visit BETWEEN 1 AND 1000),
 reward_points integer NOT NULL CHECK(reward_points BETWEEN 1 AND 100000),
 reward_name text NOT NULL CHECK(char_length(trim(reward_name)) BETWEEN 2 AND 120),
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE crm.loyalty_program_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.loyalty_program_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_loyalty_program_settings ON crm.loyalty_program_settings FOR ALL TO barbetheus_app
 USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON crm.loyalty_program_settings TO barbetheus_app;

-- Commercial offer catalogue, not a paid subscription or an entitlement.
CREATE TABLE crm.membership_offers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
 name text NOT NULL CHECK(char_length(trim(name)) BETWEEN 2 AND 120),
 monthly_credits integer NOT NULL CHECK(monthly_credits BETWEEN 1 AND 100),
 price_minor bigint NOT NULL CHECK(price_minor BETWEEN 1 AND 100000000),
 currency char(3) NOT NULL CHECK(currency IN ('MXN','USD')),
 active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,name)
);
ALTER TABLE crm.membership_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.membership_offers FORCE ROW LEVEL SECURITY;
CREATE POLICY p_membership_offers ON crm.membership_offers FOR ALL TO barbetheus_app
 USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON crm.membership_offers TO barbetheus_app;

ALTER TABLE booking.waitlist_entries ADD COLUMN customer_id uuid;
ALTER TABLE booking.waitlist_entries ADD CONSTRAINT fk_waitlist_customer
 FOREIGN KEY(tenant_id,customer_id) REFERENCES crm.customers(tenant_id,id);
CREATE UNIQUE INDEX uq_waitlist_active_customer_date ON booking.waitlist_entries
 (tenant_id,branch_id,customer_id,service_id,preferred_date) WHERE customer_id IS NOT NULL AND status='waiting';
-- Distinguish actual verified-client feedback from pre-existing staff submissions.
ALTER TABLE booking.post_visit_reviews ADD COLUMN verified_customer boolean NOT NULL DEFAULT false;
-- A staff-entered legacy review must not prevent the customer's own feedback.
ALTER TABLE booking.post_visit_reviews DROP CONSTRAINT post_visit_reviews_tenant_id_appointment_id_key;
ALTER TABLE booking.post_visit_reviews ADD CONSTRAINT uq_review_source UNIQUE(tenant_id,appointment_id,verified_customer);
