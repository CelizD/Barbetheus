-- ============================================================================
-- Migration 0027: Authentication hardening (throttling, TOTP factors) and
--                 cross-tenant outbox claiming for the real dispatcher
-- Reference: SEC-001, SEC-004, SEC-005, SEC-008, BR-062, ADR-002
-- Locks: Additive table/column/function changes only. ALTER TABLE ... ADD COLUMN
--        without default takes a brief ACCESS EXCLUSIVE lock on a tiny table.
-- Rollback: DROP the new functions/table and columns (no data is rewritten).
-- ============================================================================

-- 1. Generic brute-force throttle. Keys are SHA-256 hashes (never raw e-mail/IP).
--    Not tenant data: reachable ONLY through the SECURITY DEFINER functions below.
CREATE TABLE iam.auth_throttle (
  throttle_key text PRIMARY KEY CHECK (char_length(throttle_key) BETWEEN 8 AND 160),
  failures integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  locked_until timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON iam.auth_throttle FROM PUBLIC;

CREATE OR REPLACE FUNCTION iam.throttle_locked_until(p_key text)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  SELECT t.locked_until
  FROM iam.auth_throttle t
  WHERE t.throttle_key = p_key AND t.locked_until > now();
$$;

-- Registers one failure; locks the key once `p_max` failures happen inside the window.
CREATE OR REPLACE FUNCTION iam.throttle_register_failure(
  p_key text,
  p_max integer,
  p_window_seconds integer,
  p_lock_seconds integer
)
RETURNS timestamptz
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
DECLARE
  v_locked timestamptz;
BEGIN
  INSERT INTO iam.auth_throttle AS t (throttle_key, failures, window_started_at, updated_at)
  VALUES (p_key, 1, now(), now())
  ON CONFLICT (throttle_key) DO UPDATE
    SET failures = CASE
          WHEN t.window_started_at < now() - make_interval(secs => p_window_seconds) THEN 1
          ELSE t.failures + 1
        END,
        window_started_at = CASE
          WHEN t.window_started_at < now() - make_interval(secs => p_window_seconds) THEN now()
          ELSE t.window_started_at
        END,
        updated_at = now();

  UPDATE iam.auth_throttle t
  SET locked_until = now() + make_interval(secs => p_lock_seconds)
  WHERE t.throttle_key = p_key AND t.failures >= p_max
  RETURNING t.locked_until INTO v_locked;

  RETURN v_locked;
END;
$$;

CREATE OR REPLACE FUNCTION iam.throttle_reset(p_key text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  DELETE FROM iam.auth_throttle WHERE throttle_key = p_key;
$$;

REVOKE ALL ON FUNCTION iam.throttle_locked_until(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.throttle_register_failure(text, integer, integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.throttle_reset(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.throttle_locked_until(text) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.throttle_register_failure(text, integer, integer, integer) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.throttle_reset(text) TO barbetheus_app;

-- 2. TOTP factors: encrypted secret + replay guard. user_mfa_factors is user-scoped (no tenant
--    column), so direct grants are removed and access goes through narrow functions.
ALTER TABLE iam.user_mfa_factors
  ADD COLUMN secret_encrypted text,
  ADD COLUMN last_used_step bigint;

REVOKE ALL ON iam.user_mfa_factors FROM barbetheus_app;

CREATE OR REPLACE FUNCTION iam.mfa_get_factor(p_user_id uuid, p_status text)
RETURNS TABLE (id uuid, secret_encrypted text, last_used_step bigint)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
  SELECT f.id, f.secret_encrypted, f.last_used_step
  FROM iam.user_mfa_factors f
  WHERE f.user_id = p_user_id
    AND f.factor_type = 'totp'
    AND f.status = p_status
    AND f.secret_encrypted IS NOT NULL
  ORDER BY f.created_at DESC
  LIMIT 1;
$$;

-- Starts (or restarts) enrollment. Refuses when a verified factor already exists.
CREATE OR REPLACE FUNCTION iam.mfa_begin_enrollment(
  p_user_id uuid,
  p_label text,
  p_secret_encrypted text
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF EXISTS (
    SELECT 1 FROM iam.user_mfa_factors
    WHERE user_id = p_user_id AND factor_type = 'totp' AND status = 'verified'
  ) THEN
    RAISE EXCEPTION 'mfa_already_enrolled' USING ERRCODE = 'P0001';
  END IF;

  UPDATE iam.user_mfa_factors
  SET status = 'revoked'
  WHERE user_id = p_user_id AND factor_type = 'totp' AND status = 'pending';

  INSERT INTO iam.user_mfa_factors (user_id, factor_type, status, label, secret_encrypted)
  VALUES (p_user_id, 'totp', 'pending', p_label, p_secret_encrypted)
  RETURNING iam.user_mfa_factors.id INTO v_id;

  RETURN v_id;
END;
$$;

-- Atomically consumes a TOTP time step; returns false when it was already used (replay).
CREATE OR REPLACE FUNCTION iam.mfa_consume_step(p_factor_id uuid, p_step bigint, p_confirm boolean)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, iam
AS $$
DECLARE
  v_rows integer;
BEGIN
  UPDATE iam.user_mfa_factors f
  SET last_used_step = p_step,
      status = CASE WHEN p_confirm THEN 'verified' ELSE f.status END,
      verified_at = CASE WHEN p_confirm THEN now() ELSE f.verified_at END
  WHERE f.id = p_factor_id
    AND f.status = CASE WHEN p_confirm THEN 'pending' ELSE 'verified' END
    AND (f.last_used_step IS NULL OR f.last_used_step < p_step);
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$$;

REVOKE ALL ON FUNCTION iam.mfa_get_factor(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.mfa_begin_enrollment(uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION iam.mfa_consume_step(uuid, bigint, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION iam.mfa_get_factor(uuid, text) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.mfa_begin_enrollment(uuid, text, text) TO barbetheus_app;
GRANT EXECUTE ON FUNCTION iam.mfa_consume_step(uuid, bigint, boolean) TO barbetheus_app;

-- 3. Cross-tenant outbox claim with a lease (crash-safe: an abandoned 'processing' row becomes
--    claimable again once its lease `available_at` passes). Dispatch itself runs per-tenant.
CREATE OR REPLACE FUNCTION audit.claim_due_outbox(p_limit integer, p_lease_seconds integer)
RETURNS TABLE (id uuid, tenant_id uuid, event_type text, payload jsonb, attempts integer)
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, audit
AS $$
  WITH due AS (
    SELECT o.id
    FROM audit.outbox_events o
    WHERE o.status IN ('pending', 'processing')
      AND o.available_at <= now()
    ORDER BY o.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 200))
    FOR UPDATE SKIP LOCKED
  )
  UPDATE audit.outbox_events o
  SET status = 'processing',
      available_at = now() + make_interval(secs => p_lease_seconds)
  FROM due
  WHERE o.id = due.id
  RETURNING o.id, o.tenant_id, o.event_type, o.payload, o.attempts;
$$;

REVOKE ALL ON FUNCTION audit.claim_due_outbox(integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.claim_due_outbox(integer, integer) TO barbetheus_app;

-- Marks a non-message event as consumed (no downstream subscriber yet) inside its own tenant scope.
CREATE OR REPLACE FUNCTION audit.settle_outbox_event(p_id uuid, p_status text)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, audit
AS $$
  UPDATE audit.outbox_events
  SET status = p_status,
      published_at = CASE WHEN p_status = 'published' THEN now() ELSE published_at END
  WHERE id = p_id AND status = 'processing' AND p_status IN ('published', 'failed');
$$;

REVOKE ALL ON FUNCTION audit.settle_outbox_event(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION audit.settle_outbox_event(uuid, text) TO barbetheus_app;
