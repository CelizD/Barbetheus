-- Additive MVP indicators; legacy sales and sessions are not rewritten.
ALTER TABLE sales.cash_sessions ADD COLUMN mvp_business_date date;
CREATE UNIQUE INDEX uq_mvp_cash_business_day ON sales.cash_sessions(tenant_id,branch_id,mvp_business_date) WHERE mvp_business_date IS NOT NULL;
ALTER TABLE sales.sales ADD COLUMN mvp_checkout boolean NOT NULL DEFAULT false;
ALTER TABLE sales.sales ADD CONSTRAINT chk_mvp_checkout_paid CHECK (NOT mvp_checkout OR (appointment_id IS NOT NULL AND cash_session_id IS NOT NULL AND status='paid' AND paid_minor=total_minor AND refunded_minor=0));
CREATE UNIQUE INDEX uq_mvp_sale_appointment ON sales.sales(tenant_id,appointment_id) WHERE mvp_checkout;
ALTER TABLE commission.calculations ADD COLUMN mvp_calculation boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX uq_mvp_commission_line ON commission.calculations(tenant_id,sale_line_id,beneficiary_resource_id) WHERE mvp_calculation;
ALTER TABLE messaging.messages ADD COLUMN receipt_recipient_hash text CHECK (receipt_recipient_hash IS NULL OR char_length(receipt_recipient_hash)=64);

-- Keep direct RLS access consistent with the manual MVP role boundary.
DO $$
DECLARE item text;
BEGIN
  FOREACH item IN ARRAY ARRAY['sales.cash_sessions','sales.cash_movements','sales.sales','sales.sale_lines','sales.payments','sales.refunds','finance.ledger_accounts','finance.journal_entries','finance.journal_lines','commission.plans','commission.plan_versions','commission.batches','commission.batch_items']
  LOOP
    EXECUTE format('CREATE POLICY p_mvp_no_barber_finance ON %s AS RESTRICTIVE FOR ALL TO barbetheus_app USING (NOT iam.is_manual_mvp_barber(tenant_id)) WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id))',item);
  END LOOP;
END $$;
CREATE POLICY p_mvp_barber_own_commission ON commission.calculations AS RESTRICTIVE FOR SELECT TO barbetheus_app
  USING (NOT iam.is_manual_mvp_barber(tenant_id) OR EXISTS (
    SELECT 1 FROM iam.staff_credentials sc WHERE sc.tenant_id=calculations.tenant_id
      AND sc.user_id=iam.current_user_id() AND sc.active AND sc.role_code='barber'
      AND sc.resource_id=calculations.beneficiary_resource_id
  ));
CREATE POLICY p_mvp_barber_no_commission_insert ON commission.calculations AS RESTRICTIVE FOR INSERT TO barbetheus_app
  WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));
CREATE POLICY p_mvp_barber_no_commission_update ON commission.calculations AS RESTRICTIVE FOR UPDATE TO barbetheus_app
  USING (NOT iam.is_manual_mvp_barber(tenant_id)) WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));

-- The recipient fingerprint exists only while a receipt can be dispatched.
CREATE FUNCTION messaging.clear_receipt_recipient_hash() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,messaging AS $$
BEGIN
  IF NEW.status<>'queued' OR NEW.rendered_body='[erased]' THEN NEW.receipt_recipient_hash=NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_clear_receipt_recipient_hash BEFORE UPDATE OF status,rendered_body ON messaging.messages
  FOR EACH ROW EXECUTE FUNCTION messaging.clear_receipt_recipient_hash();
