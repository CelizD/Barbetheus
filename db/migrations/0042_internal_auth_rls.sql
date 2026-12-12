-- Migration 0042: least-privilege RLS for internal support sessions and authentication throttle.
-- Existing migration checksums stay unchanged.
ALTER TABLE iam.impersonation_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE iam.impersonation_sessions FORCE ROW LEVEL SECURITY;

-- An actor can inspect only their own support history across authorized tenants.
-- Opening a session also requires a matching, live tenant-approved grant.
CREATE POLICY p_impersonation_actor_select ON iam.impersonation_sessions
  FOR SELECT TO barbetheus_app
  USING (actor_user_id = iam.current_user_id());

CREATE POLICY p_impersonation_actor_insert ON iam.impersonation_sessions
  FOR INSERT TO barbetheus_app
  WITH CHECK (
    actor_user_id = iam.current_user_id()
    AND target_tenant_id = iam.current_tenant_id()
    AND ended_at IS NULL
    AND expires_at > now()
    AND expires_at <= now() + interval '60 minutes'
    AND EXISTS (
      SELECT 1 FROM audit.access_grants AS g
      WHERE g.tenant_id = target_tenant_id
        AND g.support_user_id = actor_user_id
        AND g.revoked_at IS NULL
        AND g.expires_at >= impersonation_sessions.expires_at
        AND g.expires_at > now()
    )
  );

CREATE POLICY p_impersonation_actor_end ON iam.impersonation_sessions
  FOR UPDATE TO barbetheus_app
  USING (actor_user_id = iam.current_user_id() AND ended_at IS NULL)
  WITH CHECK (actor_user_id = iam.current_user_id() AND ended_at IS NOT NULL);

REVOKE ALL ON iam.impersonation_sessions FROM PUBLIC, barbetheus_app;
GRANT SELECT ON iam.impersonation_sessions TO barbetheus_app;
GRANT INSERT (actor_user_id, target_tenant_id, reason, expires_at)
  ON iam.impersonation_sessions TO barbetheus_app;
GRANT UPDATE (ended_at) ON iam.impersonation_sessions TO barbetheus_app;

-- Global throttle is intentionally not tenant-scoped. Only its existing SECURITY
-- DEFINER functions may access it; the table owner must retain RLS exemption.
ALTER TABLE iam.auth_throttle ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON iam.auth_throttle FROM PUBLIC, barbetheus_app;

-- Supabase client roles may exist even when the ordinary PostgreSQL CI roles do not.
DO $block$
DECLARE
  client_role text;
BEGIN
  FOREACH client_role IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = client_role) THEN
      EXECUTE format('REVOKE ALL ON TABLE iam.impersonation_sessions, iam.auth_throttle FROM %I', client_role);
      EXECUTE format('REVOKE ALL ON FUNCTION iam.throttle_locked_until(text), iam.throttle_register_failure(text, integer, integer, integer), iam.throttle_reset(text) FROM %I', client_role);
    END IF;
  END LOOP;
END;
$block$;
