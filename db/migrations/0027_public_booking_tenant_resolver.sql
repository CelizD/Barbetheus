-- ============================================================================
-- Migration 0027: Public booking tenant resolver (FR-015, SEC-003)
-- Returns the tenant id for an ACTIVE tenant whose portal is public; NULL otherwise.
-- Read-only SECURITY DEFINER; exposes nothing but the id of an already-public tenant.
-- Locks: none (function only). Recovery: DROP FUNCTION.
-- ============================================================================
CREATE FUNCTION core.resolve_public_tenant_id(p_slug text)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT t.id
  FROM iam.tenants t
  JOIN core.portal_branding pb ON pb.tenant_id = t.id AND pb.public_enabled = true
  WHERE t.slug = p_slug AND t.status = 'active' AND t.deleted_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION core.resolve_public_tenant_id(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_public_tenant_id(text) TO barbetheus_app;
