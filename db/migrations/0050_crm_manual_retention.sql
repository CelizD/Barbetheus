-- Expand only: opt-in manual retention. No messages are queued or sent by this module.
CREATE TABLE crm.retention_settings (
 tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 interval_days integer NOT NULL DEFAULT 30 CHECK(interval_days BETWEEN 1 AND 365),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE crm.retention_services (
 tenant_id uuid NOT NULL REFERENCES crm.retention_settings(tenant_id) ON DELETE CASCADE,
 service_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,service_id),
 FOREIGN KEY(tenant_id,service_id) REFERENCES catalog.services(tenant_id,id)
);
ALTER TABLE crm.customers ADD COLUMN retention_interval_days integer
 CHECK(retention_interval_days BETWEEN 1 AND 365);

-- One follow-up per completed visit. Do not store message contents, phone numbers or delivery claims.
CREATE TABLE crm.retention_followups (
 tenant_id uuid NOT NULL,
 customer_id uuid NOT NULL,
 appointment_id uuid NOT NULL,
 state text NOT NULL CHECK(state IN ('snoozed','contacted')),
 snoozed_until timestamptz,
 updated_by_user_id uuid NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,customer_id,appointment_id),
 FOREIGN KEY(tenant_id,customer_id) REFERENCES crm.customers(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,appointment_id) REFERENCES booking.appointments(tenant_id,id) ON DELETE CASCADE,
 CHECK((state='snoozed')=(snoozed_until IS NOT NULL))
);

ALTER TABLE crm.retention_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.retention_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY p_retention_settings ON crm.retention_settings FOR ALL TO barbetheus_app
 USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE ON crm.retention_settings TO barbetheus_app;
ALTER TABLE crm.retention_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.retention_services FORCE ROW LEVEL SECURITY;
CREATE POLICY p_retention_services ON crm.retention_services FOR ALL TO barbetheus_app
 USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,DELETE ON crm.retention_services TO barbetheus_app;
ALTER TABLE crm.retention_followups ENABLE ROW LEVEL SECURITY;
ALTER TABLE crm.retention_followups FORCE ROW LEVEL SECURITY;
CREATE POLICY p_retention_followups ON crm.retention_followups FOR ALL TO barbetheus_app
 USING(tenant_id=iam.current_tenant_id()) WITH CHECK(tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON crm.retention_followups TO barbetheus_app;

CREATE FUNCTION crm.clear_retention_preferences() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.status<>'active' OR NEW.deleted_at IS NOT NULL THEN
   NEW.retention_interval_days=NULL;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER trg_clear_retention_preferences BEFORE UPDATE OF status,deleted_at,retention_interval_days ON crm.customers
 FOR EACH ROW EXECUTE FUNCTION crm.clear_retention_preferences();

CREATE FUNCTION crm.clear_retention_followups() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.status<>'active' OR NEW.deleted_at IS NOT NULL THEN
  DELETE FROM crm.retention_followups WHERE tenant_id=NEW.tenant_id AND customer_id=NEW.id;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER trg_clear_retention_followups AFTER UPDATE OF status,deleted_at ON crm.customers
 FOR EACH ROW EXECUTE FUNCTION crm.clear_retention_followups();
