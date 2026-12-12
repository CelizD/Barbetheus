-- ============================================================================
-- Migration 0028: Session revocation by token possession (SEC-001, SEC-005)
-- iam.revoke_session(token_hash, all_sessions): revokes the session proved by the
-- token hash, or every active session of the same user+tenant. Possession of the
-- token is the proof; nothing is revealed about other tenants.
-- Locks: function only. Recovery: DROP FUNCTION iam.revoke_session(text, boolean).
-- ============================================================================
CREATE FUNCTION iam.revoke_session(p_token_hash text, p_all boolean)
RETURNS TABLE (tenant_id uuid, user_id uuid, revoked_count integer)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog
AS $$
DECLARE
  v_tenant uuid;
  v_user uuid;
  v_count integer;
BEGIN
  SELECT s.tenant_id, s.user_id INTO v_tenant, v_user
  FROM iam.auth_sessions s
  WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL AND s.expires_at > now();

  IF v_tenant IS NULL THEN
    RETURN;
  END IF;

  IF p_all THEN
    UPDATE iam.auth_sessions s SET revoked_at = now()
    WHERE s.tenant_id = v_tenant AND s.user_id = v_user AND s.revoked_at IS NULL;
  ELSE
    UPDATE iam.auth_sessions s SET revoked_at = now()
    WHERE s.token_hash = p_token_hash AND s.revoked_at IS NULL;
  END IF;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN QUERY SELECT v_tenant, v_user, v_count;
END;
$$;

REVOKE ALL ON FUNCTION iam.revoke_session(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.revoke_session(text, boolean) TO barbetheus_app;
