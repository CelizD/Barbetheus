-- Expand only: provider payment identifiers and amounts are independent of SaaS billing.
-- No historical/demo rows are backfilled or treated as paid.
ALTER TABLE booking.deposit_policies ADD COLUMN paid_booking_opt_in boolean NOT NULL DEFAULT false;
ALTER TABLE booking.deposit_policies ADD CONSTRAINT chk_paid_booking_opt_in CHECK (NOT paid_booking_opt_in OR (enabled AND NOT public_booking_opt_in));
ALTER TABLE core.stripe_connect_accounts ADD CONSTRAINT uq_connect_tenant_account UNIQUE(tenant_id,stripe_account_id,livemode);

CREATE TABLE booking.stripe_deposit_orders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
 branch_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 stripe_account_id text NOT NULL,
 livemode boolean NOT NULL,
 currency char(3) NOT NULL CHECK (currency IN ('MXN','USD')),
 service_total_minor bigint NOT NULL CHECK (service_total_minor>0 AND service_total_minor<=100000000),
 amount_minor bigint NOT NULL CHECK (amount_minor>0 AND amount_minor<=service_total_minor),
 state text NOT NULL DEFAULT 'preparing' CHECK (state IN ('preparing','open','paid','applied','expired','refunded','review')),
 stripe_session_id text UNIQUE CHECK (stripe_session_id IS NULL OR stripe_session_id ~ '^cs_(test|live)_[A-Za-z0-9]+$'),
 stripe_payment_intent_id text UNIQUE CHECK (stripe_payment_intent_id IS NULL OR stripe_payment_intent_id ~ '^pi_[A-Za-z0-9]+$'),
 expires_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 paid_at timestamptz,
 applied_sale_id uuid,
 applied_payment_id uuid,
 CHECK (expires_at>created_at),
 CHECK ((applied_sale_id IS NULL) = (applied_payment_id IS NULL)),
 CHECK (state NOT IN ('paid','applied','refunded') OR (paid_at IS NOT NULL AND stripe_payment_intent_id IS NOT NULL AND stripe_session_id IS NOT NULL)),
 CHECK (state<>'applied' OR applied_sale_id IS NOT NULL),
 UNIQUE(tenant_id,id), UNIQUE(tenant_id,appointment_id), UNIQUE(tenant_id,applied_sale_id), UNIQUE(tenant_id,applied_payment_id),
 FOREIGN KEY(tenant_id,branch_id) REFERENCES core.branches(tenant_id,id),
 FOREIGN KEY(tenant_id,appointment_id) REFERENCES booking.appointments(tenant_id,id),
 FOREIGN KEY(tenant_id,stripe_account_id,livemode) REFERENCES core.stripe_connect_accounts(tenant_id,stripe_account_id,livemode),
 FOREIGN KEY(tenant_id,applied_sale_id) REFERENCES sales.sales(tenant_id,id),
 FOREIGN KEY(tenant_id,applied_payment_id) REFERENCES sales.payments(tenant_id,id)
);
CREATE INDEX idx_stripe_deposit_orders_pending ON booking.stripe_deposit_orders(tenant_id,state,expires_at);
ALTER TABLE booking.stripe_deposit_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.stripe_deposit_orders FORCE ROW LEVEL SECURITY;
CREATE POLICY p_stripe_deposit_orders ON booking.stripe_deposit_orders FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON booking.stripe_deposit_orders TO barbetheus_app;
CREATE TRIGGER trg_stripe_deposit_orders_updated_at BEFORE UPDATE ON booking.stripe_deposit_orders FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Separate public opt-in: the existing no-deposit resolver remains unchanged.
-- No provider credentials or account ids are returned to guests.
CREATE FUNCTION core.resolve_legacy_paid_booking(p_slug text,p_branch uuid,p_livemode boolean)
RETURNS TABLE(tenant_id uuid,branch_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT t.id,b.id FROM iam.tenants t
 JOIN core.portal_branding p ON p.tenant_id=t.id AND p.public_enabled
 JOIN core.saas_subscriptions s ON s.tenant_id=t.id AND s.manual_valid_until IS NULL
 JOIN core.branches b ON b.tenant_id=t.id AND b.status='active' AND b.deleted_at IS NULL
 JOIN booking.deposit_policies d ON d.tenant_id=t.id AND d.branch_id=b.id AND d.enabled AND d.paid_booking_opt_in AND d.currency=b.currency
 JOIN core.stripe_connect_accounts c ON c.tenant_id=t.id AND c.stripe_account_id IS NOT NULL AND c.livemode=p_livemode
 WHERE t.slug=p_slug AND t.status='active' AND t.deleted_at IS NULL
 AND (p_branch IS NULL OR b.id=p_branch)
 AND core.tenant_effective_subscription_status(t.id) IN ('trialing','active','past_due')
$$;
REVOKE ALL ON FUNCTION core.resolve_legacy_paid_booking(text,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_legacy_paid_booking(text,uuid,boolean) TO barbetheus_app;

-- Lookup for authenticated provider notifications. Exact account + internal order;
-- never expose a cross-tenant listing or raw customer data.
CREATE FUNCTION booking.resolve_stripe_deposit_order(p_account text,p_order uuid,p_livemode boolean)
RETURNS TABLE(tenant_id uuid,id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT o.tenant_id,o.id FROM booking.stripe_deposit_orders o
 WHERE o.id=p_order AND o.stripe_account_id=p_account AND o.livemode=p_livemode
$$;
REVOKE ALL ON FUNCTION booking.resolve_stripe_deposit_order(text,uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.resolve_stripe_deposit_order(text,uuid,boolean) TO barbetheus_app;

CREATE FUNCTION booking.resolve_stripe_deposit_payment(p_account text,p_payment text,p_livemode boolean)
RETURNS TABLE(tenant_id uuid,id uuid,session_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT o.tenant_id,o.id,o.stripe_session_id FROM booking.stripe_deposit_orders o
 WHERE o.stripe_payment_intent_id=p_payment AND o.stripe_account_id=p_account AND o.livemode=p_livemode
$$;
REVOKE ALL ON FUNCTION booking.resolve_stripe_deposit_payment(text,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.resolve_stripe_deposit_payment(text,text,boolean) TO barbetheus_app;

-- The prepayment is a credit, never a new card/cash capture.
ALTER TABLE sales.payments DROP CONSTRAINT payments_method_check;
ALTER TABLE sales.payments ADD CONSTRAINT payments_method_check CHECK (method IN ('cash','card_tokenized','transfer','gift_card','credit','deposit_credit'));
CREATE UNIQUE INDEX uq_payment_deposit_credit ON sales.payments(tenant_id,provider_ref) WHERE method='deposit_credit';
ALTER TABLE sales.payments ADD CONSTRAINT chk_deposit_credit_no_cash CHECK (method<>'deposit_credit' OR (provider_ref IS NOT NULL AND cash_session_id IS NULL AND tip_minor=0 AND status='captured'));

-- Block ordinary staff/portal transitions from bypassing provider confirmation.
CREATE FUNCTION booking.guard_stripe_deposit_appointment() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE v_state text;
BEGIN
 SELECT state INTO v_state FROM booking.stripe_deposit_orders
 WHERE tenant_id=OLD.tenant_id AND appointment_id=OLD.id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF (NEW.branch_id,NEW.start_at,NEW.end_at) IS DISTINCT FROM (OLD.branch_id,OLD.start_at,OLD.end_at)
 AND v_state NOT IN ('expired','refunded') THEN RAISE EXCEPTION 'Deposit appointment requires reconciliation' USING ERRCODE='23514'; END IF;
 IF NEW.status IS DISTINCT FROM OLD.status THEN
   IF OLD.status='pending' AND NOT ((NEW.status='confirmed' AND v_state='paid') OR (NEW.status='expired' AND v_state='expired') OR (NEW.status='cancelled' AND v_state='refunded'))
   THEN RAISE EXCEPTION 'Deposit awaiting verified provider state' USING ERRCODE='23514'; END IF;
   IF NEW.status IN ('cancelled','no_show','expired') AND v_state NOT IN ('expired','refunded')
   THEN RAISE EXCEPTION 'Deposit requires refund reconciliation' USING ERRCODE='23514'; END IF;
   IF v_state='review' THEN RAISE EXCEPTION 'Deposit requires reconciliation' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION booking.guard_stripe_deposit_appointment() FROM PUBLIC;
CREATE TRIGGER trg_guard_stripe_deposit_appointment BEFORE UPDATE OF branch_id,start_at,end_at,status ON booking.appointments
 FOR EACH ROW EXECUTE FUNCTION booking.guard_stripe_deposit_appointment();

-- A separate unique link makes the credit impossible to attach to a second sale.
ALTER TABLE sales.sales ADD COLUMN deposit_order_id uuid;
ALTER TABLE sales.sales ADD CONSTRAINT fk_sales_deposit_order FOREIGN KEY(tenant_id,deposit_order_id)
 REFERENCES booking.stripe_deposit_orders(tenant_id,id);
ALTER TABLE sales.sales ADD CONSTRAINT uq_sales_deposit_order UNIQUE(tenant_id,deposit_order_id);
ALTER TABLE sales.sales ADD CONSTRAINT chk_sales_deposit_appointment CHECK (deposit_order_id IS NULL OR appointment_id IS NOT NULL);
CREATE FUNCTION sales.guard_stripe_deposit_sale() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE o booking.stripe_deposit_orders%ROWTYPE;
BEGIN
 IF NEW.appointment_id IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO o FROM booking.stripe_deposit_orders WHERE tenant_id=NEW.tenant_id AND appointment_id=NEW.appointment_id;
 IF NOT FOUND THEN
   IF NEW.deposit_order_id IS NOT NULL THEN RAISE EXCEPTION 'Invalid deposit sale' USING ERRCODE='23514'; END IF;
   RETURN NEW;
 END IF;
 IF o.state<>'paid' OR NEW.deposit_order_id IS DISTINCT FROM o.id OR NEW.branch_id<>o.branch_id OR NEW.currency<>o.currency
    OR NEW.total_minor<>o.service_total_minor OR NEW.paid_minor<>o.amount_minor
 THEN RAISE EXCEPTION 'Use verified deposit checkout' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION sales.guard_stripe_deposit_sale() FROM PUBLIC;
CREATE TRIGGER trg_guard_stripe_deposit_sale BEFORE INSERT ON sales.sales FOR EACH ROW EXECUTE FUNCTION sales.guard_stripe_deposit_sale();
