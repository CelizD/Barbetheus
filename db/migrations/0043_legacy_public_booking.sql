-- Public reservations are limited to active, published legacy branches with an explicit
-- persisted opt-out from deposits. Missing configuration is not permission to bypass payments.
CREATE FUNCTION core.resolve_legacy_public_booking(p_slug text, p_branch uuid)
RETURNS TABLE(tenant_id uuid, branch_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog
AS $$
  SELECT t.id, b.id
  FROM iam.tenants t
  JOIN core.portal_branding p ON p.tenant_id=t.id AND p.public_enabled
  JOIN core.saas_subscriptions s ON s.tenant_id=t.id AND s.manual_valid_until IS NULL
  JOIN core.branches b ON b.tenant_id=t.id AND b.status='active' AND b.deleted_at IS NULL
  JOIN booking.deposit_policies d ON d.tenant_id=t.id AND d.branch_id=b.id AND NOT d.enabled
  WHERE t.slug=p_slug AND t.status='active' AND t.deleted_at IS NULL
    AND (p_branch IS NULL OR b.id=p_branch)
    AND core.tenant_effective_subscription_status(t.id) IN ('trialing','active','past_due')
$$;
REVOKE ALL ON FUNCTION core.resolve_legacy_public_booking(text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_legacy_public_booking(text,uuid) TO barbetheus_app;
