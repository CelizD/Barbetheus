-- ============================================================================
-- Migration 0025: Fixed-window rate limiting + staff login lockout (SEC-004, SEC-010)
-- Reference: AGENTS.md §10 (abuse protection), ADR-005
-- Locks: new table + functions only (no rewrite of existing tables).
-- Recovery: roll-forward; DROP FUNCTION/TABLE is safe, nothing else depends on them.
-- Privacy: bucket keys are SHA-256 hashes; no email/IP is stored in clear.
-- ============================================================================

CREATE TABLE iam.rate_limit_buckets (
  bucket_hash text NOT NULL CHECK (char_length(bucket_hash) = 64),
  window_start timestamptz NOT NULL,
  hits integer NOT NULL CHECK (hits >= 0),
  PRIMARY KEY (bucket_hash, window_start)
);

CREATE INDEX idx_iam_rate_limit_buckets_window ON iam.rate_limit_buckets (window_start);

-- The app role never touches the table directly: only the SECURITY DEFINER function below.
REVOKE ALL ON iam.rate_limit_buckets FROM PUBLIC;

-- Registers one hit and returns 0 when allowed, otherwise the seconds until the window resets.
CREATE FUNCTION iam.rate_limit_hit(p_key text, p_window_seconds integer, p_limit integer)
RETURNS integer
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
DECLARE
  v_hash text := encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  v_start timestamptz;
  v_hits integer;
BEGIN
  IF p_window_seconds < 1 OR p_limit < 1 THEN
    RAISE EXCEPTION 'invalid rate limit parameters';
  END IF;
  v_start := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);

  INSERT INTO iam.rate_limit_buckets AS b (bucket_hash, window_start, hits)
  VALUES (v_hash, v_start, 1)
  ON CONFLICT (bucket_hash, window_start) DO UPDATE SET hits = b.hits + 1
  RETURNING b.hits INTO v_hits;

  -- Opportunistic pruning keeps the table small without a scheduled job.
  IF random() < 0.01 THEN
    DELETE FROM iam.rate_limit_buckets WHERE window_start < now() - interval '1 day';
  END IF;

  IF v_hits > p_limit THEN
    RETURN GREATEST(1, ceil(extract(epoch FROM (v_start + make_interval(secs => p_window_seconds) - now())))::integer);
  END IF;
  RETURN 0;
END;
$$;

REVOKE ALL ON FUNCTION iam.rate_limit_hit(text, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.rate_limit_hit(text, integer, integer) TO barbetheus_app;

-- Lockout state for password logins (columns added in 0023).
CREATE FUNCTION iam.staff_login_locked_until(p_tenant uuid, p_user uuid)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  SELECT CASE WHEN locked_until > now() THEN locked_until END
  FROM iam.staff_credentials WHERE tenant_id = p_tenant AND user_id = p_user;
$$;

-- Records a failed password; the 5th consecutive failure locks the account for 15 minutes.
CREATE FUNCTION iam.staff_login_register_failure(p_tenant uuid, p_user uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  UPDATE iam.staff_credentials
  SET failed_attempts = CASE WHEN failed_attempts + 1 >= 5 THEN 0 ELSE failed_attempts + 1 END,
      locked_until = CASE WHEN failed_attempts + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
  WHERE tenant_id = p_tenant AND user_id = p_user;
$$;

CREATE FUNCTION iam.staff_login_register_success(p_tenant uuid, p_user uuid)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  UPDATE iam.staff_credentials
  SET failed_attempts = 0, locked_until = NULL
  WHERE tenant_id = p_tenant AND user_id = p_user;
$$;

REVOKE ALL ON FUNCTION iam.staff_login_locked_until(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.staff_login_register_failure(uuid, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.staff_login_register_success(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.staff_login_locked_until(uuid, uuid) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.staff_login_register_failure(uuid, uuid) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.staff_login_register_success(uuid, uuid) TO barbetheus_app;
