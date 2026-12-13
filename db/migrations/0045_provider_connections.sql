-- Additive: provider identity is tenant-bound. No credentials or onboarding links are stored.
CREATE TABLE core.stripe_connect_accounts (
 tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id) ON DELETE CASCADE,
 operation_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 stripe_account_id text UNIQUE CHECK (stripe_account_id IS NULL OR stripe_account_id ~ '^acct_[A-Za-z0-9]+$'),
 country char(2) NOT NULL CHECK (country IN ('MX','US')),
 livemode boolean NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 linked_at timestamptz,
 CHECK ((stripe_account_id IS NULL) = (linked_at IS NULL))
);
ALTER TABLE core.stripe_connect_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.stripe_connect_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY p_stripe_connect_accounts ON core.stripe_connect_accounts FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON core.stripe_connect_accounts TO barbetheus_app;

-- Separate explicit opt-in by owner. Missing row means disabled.
CREATE TABLE messaging.booking_whatsapp_settings (
 tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE messaging.booking_whatsapp_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.booking_whatsapp_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_booking_whatsapp_settings ON messaging.booking_whatsapp_settings FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON messaging.booking_whatsapp_settings TO barbetheus_app;

ALTER TABLE messaging.messages ADD COLUMN booking_recipient_hash text CHECK (booking_recipient_hash IS NULL OR char_length(booking_recipient_hash)=64);
-- Auto WhatsApp is at-most-once: an ambiguous network/crash outcome is never resent blindly.
CREATE TABLE messaging.booking_whatsapp_claims (
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
 message_id uuid NOT NULL,
 claimed_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,message_id),
 FOREIGN KEY(tenant_id,message_id) REFERENCES messaging.messages(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE messaging.booking_whatsapp_claims ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.booking_whatsapp_claims FORCE ROW LEVEL SECURITY;
CREATE POLICY p_booking_whatsapp_claims ON messaging.booking_whatsapp_claims FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT ON messaging.booking_whatsapp_claims TO barbetheus_app;

CREATE FUNCTION messaging.clear_booking_recipient_hash() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.status<>'queued' OR NEW.rendered_body='[erased]' THEN NEW.booking_recipient_hash=NULL; END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION messaging.clear_booking_recipient_hash() FROM PUBLIC;
CREATE TRIGGER trg_clear_booking_recipient_hash BEFORE UPDATE OF status,rendered_body ON messaging.messages
 FOR EACH ROW EXECUTE FUNCTION messaging.clear_booking_recipient_hash();

-- A changed phone number is not proof of consent from the new recipient.
CREATE FUNCTION crm.revoke_whatsapp_on_contact_change() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF OLD.phone IS DISTINCT FROM NEW.phone OR OLD.status IS DISTINCT FROM NEW.status OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at THEN
  UPDATE crm.consents SET granted=false,evidence_source='contact_changed',updated_by_user_id=NULL,updated_at=now()
  WHERE tenant_id=OLD.tenant_id AND customer_id=OLD.id AND channel='whatsapp' AND granted;
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION crm.revoke_whatsapp_on_contact_change() FROM PUBLIC;
CREATE TRIGGER trg_revoke_whatsapp_on_contact_change AFTER UPDATE OF phone,status,deleted_at ON crm.customers
 FOR EACH ROW EXECUTE FUNCTION crm.revoke_whatsapp_on_contact_change();
