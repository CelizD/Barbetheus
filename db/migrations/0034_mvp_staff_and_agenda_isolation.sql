-- Additive staff/resource binding and database-level single-location and agenda constraints.
ALTER TABLE iam.staff_credentials ADD COLUMN resource_id uuid;
ALTER TABLE iam.staff_credentials ADD CONSTRAINT fk_staff_resource
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id);
CREATE UNIQUE INDEX uq_staff_resource_binding ON iam.staff_credentials (tenant_id, resource_id)
  WHERE resource_id IS NOT NULL;

CREATE FUNCTION core.enforce_manual_mvp_location() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
BEGIN
  PERFORM 1 FROM core.saas_subscriptions
    WHERE tenant_id = NEW.tenant_id AND manual_valid_until IS NOT NULL FOR UPDATE;
  IF FOUND AND EXISTS (
    SELECT 1 FROM core.branches WHERE tenant_id = NEW.tenant_id AND id <> NEW.id
  ) THEN
    RAISE EXCEPTION 'PLAN_LIMIT:MVP permits one physical location' USING ERRCODE = 'P0402';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION core.enforce_manual_mvp_location() FROM PUBLIC;
CREATE TRIGGER trg_manual_mvp_location
  BEFORE INSERT OR UPDATE OF tenant_id ON core.branches
  FOR EACH ROW EXECUTE FUNCTION core.enforce_manual_mvp_location();

CREATE FUNCTION iam.enforce_manual_mvp_role() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
DECLARE v_role text;
BEGIN
  IF EXISTS (SELECT 1 FROM core.saas_subscriptions WHERE tenant_id = NEW.tenant_id
    AND manual_valid_until IS NOT NULL) THEN
    SELECT code INTO v_role FROM iam.roles WHERE tenant_id = NEW.tenant_id AND id = NEW.role_id;
    IF v_role IS NULL OR v_role NOT IN ('owner', 'barber', 'receptionist') THEN
      RAISE EXCEPTION 'Unsupported role for manual MVP account' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION iam.enforce_manual_mvp_role() FROM PUBLIC;
CREATE TRIGGER trg_manual_mvp_role
  BEFORE INSERT OR UPDATE OF role_id, tenant_id ON iam.memberships
  FOR EACH ROW EXECUTE FUNCTION iam.enforce_manual_mvp_role();

CREATE FUNCTION iam.is_manual_mvp_barber(p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, iam, core
AS $$
  SELECT EXISTS (
    SELECT 1 FROM iam.memberships m JOIN iam.roles r ON r.tenant_id = m.tenant_id AND r.id = m.role_id
      JOIN core.saas_subscriptions s ON s.tenant_id = m.tenant_id
    WHERE m.tenant_id = p_tenant AND m.user_id = iam.current_user_id()
      AND r.code = 'barber' AND s.manual_valid_until IS NOT NULL
  );
$$;
REVOKE ALL ON FUNCTION iam.is_manual_mvp_barber(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.is_manual_mvp_barber(uuid) TO barbetheus_app;

CREATE POLICY p_mvp_barber_items_select ON booking.appointment_items AS RESTRICTIVE
  FOR SELECT TO barbetheus_app USING (
    NOT iam.is_manual_mvp_barber(tenant_id) OR EXISTS (
      SELECT 1 FROM iam.staff_credentials sc
      WHERE sc.tenant_id = appointment_items.tenant_id AND sc.user_id = iam.current_user_id()
        AND sc.active AND sc.role_code = 'barber' AND sc.resource_id = appointment_items.resource_id
    )
  );
CREATE POLICY p_mvp_barber_appointments_select ON booking.appointments AS RESTRICTIVE
  FOR SELECT TO barbetheus_app USING (
    NOT iam.is_manual_mvp_barber(tenant_id) OR EXISTS (
      SELECT 1 FROM booking.appointment_items i
      JOIN iam.staff_credentials sc ON sc.tenant_id = i.tenant_id AND sc.resource_id = i.resource_id
      WHERE i.tenant_id = appointments.tenant_id AND i.appointment_id = appointments.id
        AND sc.user_id = iam.current_user_id() AND sc.active
        AND sc.role_code = 'barber' AND sc.branch_id = appointments.branch_id
    )
  );
CREATE POLICY p_mvp_barber_appointments_insert ON booking.appointments AS RESTRICTIVE
  FOR INSERT TO barbetheus_app WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));
CREATE POLICY p_mvp_barber_appointments_update ON booking.appointments AS RESTRICTIVE
  FOR UPDATE TO barbetheus_app USING (NOT iam.is_manual_mvp_barber(tenant_id))
  WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));
CREATE POLICY p_mvp_barber_items_insert ON booking.appointment_items AS RESTRICTIVE
  FOR INSERT TO barbetheus_app WITH CHECK (NOT iam.is_manual_mvp_barber(tenant_id));

CREATE FUNCTION iam.enforce_manual_mvp_staff_binding() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM core.saas_subscriptions WHERE tenant_id = NEW.tenant_id
    AND manual_valid_until IS NOT NULL) THEN
    IF NEW.role_code NOT IN ('owner', 'barber', 'receptionist') OR
      (NEW.role_code = 'barber' AND (NEW.resource_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM core.resources r WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.resource_id
          AND r.branch_id = NEW.branch_id AND r.resource_type = 'barber'
      ))) OR (NEW.role_code <> 'barber' AND NEW.resource_id IS NOT NULL) THEN
      RAISE EXCEPTION 'Invalid manual MVP staff binding' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION iam.enforce_manual_mvp_staff_binding() FROM PUBLIC;
CREATE TRIGGER trg_manual_mvp_staff_binding
  BEFORE INSERT OR UPDATE OF resource_id, branch_id, role_code, tenant_id ON iam.staff_credentials
  FOR EACH ROW EXECUTE FUNCTION iam.enforce_manual_mvp_staff_binding();
