-- Additive metadata for appointment-specific transactional notification consent.
ALTER TABLE booking.appointments ADD COLUMN notify_email boolean NOT NULL DEFAULT false;

-- Only an enabled, active, contracted, single-location shop may receive guest bookings.
CREATE FUNCTION core.resolve_mvp_public_booking(p_slug text)
RETURNS TABLE(tenant_id uuid, branch_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core, iam
AS $$
  SELECT t.id,b.id
  FROM iam.tenants t
  JOIN core.portal_branding p ON p.tenant_id=t.id AND p.public_enabled
  JOIN core.saas_subscriptions s ON s.tenant_id=t.id AND s.manual_valid_until > now()
  JOIN core.branches b ON b.tenant_id=t.id AND b.status='active' AND b.deleted_at IS NULL
  WHERE t.slug=p_slug AND t.status='active' AND t.deleted_at IS NULL
    AND core.tenant_effective_subscription_status(t.id)='active'
    AND (SELECT count(*) FROM core.branches x WHERE x.tenant_id=t.id AND x.deleted_at IS NULL)=1
$$;
REVOKE ALL ON FUNCTION core.resolve_mvp_public_booking(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_mvp_public_booking(text) TO barbetheus_app;

-- Bounded public request counters. No raw IP address is stored.
CREATE TABLE booking.public_rate_buckets (
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id) ON DELETE CASCADE,
  key_hash text NOT NULL CHECK (char_length(key_hash)=64),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL DEFAULT 1 CHECK (hits > 0),
  PRIMARY KEY(tenant_id,key_hash,window_start)
);
ALTER TABLE booking.public_rate_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.public_rate_buckets FORCE ROW LEVEL SECURITY;
CREATE POLICY p_public_rate_buckets ON booking.public_rate_buckets FOR ALL TO barbetheus_app
  USING (tenant_id=iam.current_tenant_id()) WITH CHECK (tenant_id=iam.current_tenant_id());
GRANT SELECT,INSERT,UPDATE,DELETE ON booking.public_rate_buckets TO barbetheus_app;
