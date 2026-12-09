-- ============================================================================
-- Migration 0014: Public booking portal safe branding tokens & public catalog
--                 read-only resolver (zero customer PII, no raw HTML/JS)
-- Reference: FR-015; UI_UX_DESIGN_SYSTEM.md §1, §5; SECURITY_SPECIFICATION.md §5
-- Locks: Additive table & function creation only
-- ============================================================================

CREATE TABLE core.portal_branding (
  tenant_id uuid PRIMARY KEY REFERENCES iam.tenants(id),
  display_name text NOT NULL CHECK (char_length(trim(display_name)) BETWEEN 2 AND 120),
  tagline text NOT NULL DEFAULT '' CHECK (char_length(tagline) <= 200),
  accent_hex char(7) NOT NULL DEFAULT '#7D6234' CHECK (accent_hex ~ '^#[0-9A-Fa-f]{6}$'),
  logo_url text CHECK (logo_url IS NULL OR logo_url ~ '^https://[^\s"<>]+$'),
  booking_policy_text text NOT NULL DEFAULT 'Cancela o reprograma con al menos 2 horas de anticipación.'
    CHECK (char_length(booking_policy_text) <= 500),
  public_enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_core_portal_branding_updated_at
  BEFORE UPDATE ON core.portal_branding
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

ALTER TABLE core.portal_branding ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.portal_branding FORCE ROW LEVEL SECURITY;

CREATE POLICY p_core_portal_branding_isolation ON core.portal_branding
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON core.portal_branding TO barbetheus_app;

-- Read-only SECURITY DEFINER resolver returning strictly public catalog & branding
-- for an enabled tenant slug. Never exposes draft services or customer PII.
CREATE OR REPLACE FUNCTION core.resolve_public_portal_catalog(p_slug text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
  SELECT jsonb_build_object(
    'tenantSlug', t.slug,
    'branding', jsonb_build_object(
      'displayName', pb.display_name,
      'tagline', pb.tagline,
      'accentHex', pb.accent_hex,
      'logoUrl', pb.logo_url,
      'bookingPolicyText', pb.booking_policy_text
    ),
    'branches', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', b.id,
          'code', b.code,
          'name', b.name,
          'timeZone', b.time_zone,
          'currency', b.currency
        )
        ORDER BY b.name ASC
      )
      FROM core.branches b
      WHERE b.tenant_id = t.id
        AND b.status = 'active'
        AND b.deleted_at IS NULL
    ), '[]'::jsonb),
    'services', COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object(
          'id', s.id,
          'code', s.code,
          'name', s.name,
          'description', s.description,
          'durationMinutes', sv.duration_minutes,
          'priceMinor', sv.price_minor,
          'currency', sv.currency,
          'branchIds', COALESCE((
            SELECT jsonb_agg(sb.branch_id ORDER BY sb.branch_id)
            FROM catalog.service_branches sb
            WHERE sb.tenant_id = t.id
              AND sb.service_id = s.id
              AND sb.enabled = true
          ), '[]'::jsonb)
        )
        ORDER BY s.name ASC
      )
      FROM catalog.services s
      JOIN catalog.service_versions sv
        ON sv.tenant_id = s.tenant_id
       AND sv.service_id = s.id
       AND sv.valid_to IS NULL
      WHERE s.tenant_id = t.id
        AND s.status = 'published'
        AND s.deleted_at IS NULL
    ), '[]'::jsonb)
  )
  FROM iam.tenants t
  JOIN core.portal_branding pb
    ON pb.tenant_id = t.id
   AND pb.public_enabled = true
  WHERE t.slug = p_slug
    AND t.status = 'active'
    AND t.deleted_at IS NULL
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION core.resolve_public_portal_catalog(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.resolve_public_portal_catalog(text) TO barbetheus_app;
