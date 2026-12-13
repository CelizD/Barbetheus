-- Scoped, short-lived, hashed credentials, deliberately separate from staff IAM.
CREATE FUNCTION core.resolve_customer_portal(p_slug text)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
 SELECT t.id FROM iam.tenants t
 JOIN core.portal_branding p ON p.tenant_id=t.id AND p.public_enabled
 JOIN core.saas_subscriptions s ON s.tenant_id=t.id AND s.manual_valid_until IS NULL
 WHERE t.slug=p_slug AND t.status='active' AND t.deleted_at IS NULL
 AND core.tenant_effective_subscription_status(t.id) IN ('trialing','active','past_due')
$$;
REVOKE ALL ON FUNCTION core.resolve_customer_portal(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_customer_portal(text) TO barbetheus_app;

CREATE TABLE booking.customer_portal_access (
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
 token_hash text NOT NULL CHECK (char_length(token_hash)=64),
 kind text NOT NULL CHECK (kind IN ('challenge','session','checkin')),
 customer_id uuid,
 email_hash text NOT NULL CHECK (char_length(email_hash)=64),
 appointment_id uuid,
 expires_at timestamptz NOT NULL,
 consumed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,token_hash),
 FOREIGN KEY (tenant_id,customer_id) REFERENCES crm.customers(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY (tenant_id,appointment_id) REFERENCES booking.appointments(tenant_id,id) ON DELETE CASCADE,
 CHECK ((kind='checkin')=(appointment_id IS NOT NULL)),
 CHECK (kind <> 'checkin' OR customer_id IS NOT NULL)
);
CREATE INDEX idx_customer_portal_expiry ON booking.customer_portal_access(tenant_id,expires_at);
CREATE INDEX idx_customer_portal_history ON booking.appointments(tenant_id,customer_id,start_at DESC) WHERE customer_id IS NOT NULL;
ALTER TABLE booking.customer_portal_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.customer_portal_access FORCE ROW LEVEL SECURITY;
CREATE POLICY p_customer_portal_access ON booking.customer_portal_access FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON booking.customer_portal_access TO barbetheus_app;

CREATE TABLE booking.customer_portal_accounts (
 tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
 email_hash text NOT NULL CHECK (char_length(email_hash)=64),
 customer_id uuid,
 password_hash text NOT NULL CHECK (char_length(password_hash) BETWEEN 100 AND 250),
 verified_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (tenant_id,email_hash),
 FOREIGN KEY (tenant_id,customer_id) REFERENCES crm.customers(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE booking.customer_portal_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.customer_portal_accounts FORCE ROW LEVEL SECURITY;
CREATE POLICY p_customer_portal_accounts ON booking.customer_portal_accounts FOR ALL TO barbetheus_app
 USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON booking.customer_portal_accounts TO barbetheus_app;

-- Delete access data on a CRM identity change rather than silently reassigning a verified account.
CREATE FUNCTION booking.revoke_customer_portal_identity() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF old.email IS DISTINCT FROM new.email OR old.status IS DISTINCT FROM new.status OR old.deleted_at IS DISTINCT FROM new.deleted_at THEN
  DELETE FROM booking.customer_portal_access WHERE tenant_id=old.tenant_id AND customer_id=old.id;
  DELETE FROM booking.customer_portal_accounts WHERE tenant_id=old.tenant_id AND customer_id=old.id;
 END IF;
 RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION booking.revoke_customer_portal_identity() FROM PUBLIC;
CREATE TRIGGER trg_revoke_customer_portal_identity AFTER UPDATE OF email,status,deleted_at ON crm.customers
 FOR EACH ROW EXECUTE FUNCTION booking.revoke_customer_portal_identity();

-- The lifecycle retention purge also erases accounts/challenges not yet associated with a CRM record.
CREATE FUNCTION booking.purge_customer_portal_identity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF old.purged_at IS NULL AND new.purged_at IS NOT NULL THEN
  DELETE FROM booking.customer_portal_access WHERE tenant_id=new.tenant_id;
  DELETE FROM booking.customer_portal_accounts WHERE tenant_id=new.tenant_id;
 END IF;
 RETURN new;
END;
$$;
REVOKE ALL ON FUNCTION booking.purge_customer_portal_identity() FROM PUBLIC;
CREATE TRIGGER trg_purge_customer_portal_identity AFTER UPDATE OF purged_at ON core.saas_subscriptions
 FOR EACH ROW EXECUTE FUNCTION booking.purge_customer_portal_identity();
