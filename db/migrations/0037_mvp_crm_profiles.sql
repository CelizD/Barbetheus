-- Additive MVP CRM profile metadata; existing customer IDs and legacy data remain unchanged.
-- New nullable FK and indexes; schedule migration during a quiet maintenance window.
ALTER TABLE crm.customers ADD COLUMN preferred_resource_id uuid;
ALTER TABLE crm.customers ADD COLUMN mvp_version integer NOT NULL DEFAULT 1 CHECK (mvp_version > 0);
ALTER TABLE crm.customers ADD CONSTRAINT fk_customer_preferred_resource
  FOREIGN KEY (tenant_id, preferred_resource_id) REFERENCES core.resources(tenant_id, id);
CREATE INDEX idx_crm_active_phone_normalized ON crm.customers
  (tenant_id, (regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g')))
  WHERE status='active' AND deleted_at IS NULL;
CREATE INDEX idx_crm_active_email_normalized ON crm.customers
  (tenant_id, (lower(trim(coalesce(email, '')))))
  WHERE status='active' AND deleted_at IS NULL;
CREATE INDEX idx_booking_appointment_customer ON booking.appointments
  (tenant_id, customer_id, start_at DESC, id DESC) WHERE customer_id IS NOT NULL;
-- Defense in depth: manual-MVP barbers have their agenda, not the CRM database.
CREATE POLICY p_mvp_crm_customers_staff ON crm.customers AS RESTRICTIVE
  FOR ALL TO barbetheus_app USING (NOT iam.is_manual_mvp_barber(tenant_id))
  WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));
CREATE POLICY p_mvp_crm_notes_staff ON crm.notes AS RESTRICTIVE
  FOR ALL TO barbetheus_app USING (NOT iam.is_manual_mvp_barber(tenant_id))
  WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));

-- Anonymization (including tenant purge) must discard newly introduced personal preferences.
CREATE FUNCTION crm.clear_mvp_customer_preferences() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,crm AS $$
BEGIN
  IF NEW.status='anonymized' THEN NEW.preferred_resource_id=NULL; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_clear_mvp_customer_preferences BEFORE UPDATE OF status,preferred_resource_id
  ON crm.customers FOR EACH ROW EXECUTE FUNCTION crm.clear_mvp_customer_preferences();
