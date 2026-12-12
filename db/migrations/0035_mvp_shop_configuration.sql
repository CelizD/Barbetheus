-- Additive, no destructive backfill; existing records retain their values.
ALTER TABLE core.portal_branding
  ADD COLUMN contact_phone text NOT NULL DEFAULT '' CHECK (char_length(contact_phone) <= 40),
  ADD COLUMN contact_address text NOT NULL DEFAULT '' CHECK (char_length(contact_address) <= 300),
  ADD COLUMN no_show_policy_text text NOT NULL DEFAULT '' CHECK (char_length(no_show_policy_text) <= 500);

ALTER TABLE catalog.services
  ADD COLUMN category text NOT NULL DEFAULT 'other'
    CHECK (category IN ('haircut', 'beard', 'combo', 'other'));

-- Resource reassignment must keep appointment items consistent with allocations (MVP-03).
GRANT UPDATE (resource_id) ON booking.appointment_items TO barbetheus_app;
CREATE POLICY p_mvp_barber_items_update ON booking.appointment_items AS RESTRICTIVE
  FOR UPDATE TO barbetheus_app USING (NOT iam.is_manual_mvp_barber(tenant_id))
  WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));
