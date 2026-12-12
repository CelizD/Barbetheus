-- ============================================================================
-- Migration 0023: Real TOTP MFA storage + brute-force lockout counters
-- Reference: SEC-004 (recent reauth), SEC-005 (MFA), FR-001
-- Locks: ADD COLUMN with constant/NULL defaults (metadata only on PG >= 11);
--        a partial unique index on a small, new table (no backfill required).
-- Recovery: roll-forward. Columns are additive; the application tolerates NULLs.
-- Data: secrets are stored ONLY as AES-256-GCM ciphertext (key lives in env, never in DB).
-- ============================================================================

ALTER TABLE iam.user_mfa_factors
  ADD COLUMN secret_ciphertext text,
  ADD COLUMN last_used_step bigint,
  ADD COLUMN failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  ADD COLUMN locked_until timestamptz;

-- At most one live (pending or verified) TOTP factor per user.
CREATE UNIQUE INDEX uq_iam_user_mfa_factors_live_totp
  ON iam.user_mfa_factors (user_id)
  WHERE factor_type = 'totp' AND status IN ('pending', 'verified');

-- A verified TOTP factor must carry an encrypted secret.
ALTER TABLE iam.user_mfa_factors
  ADD CONSTRAINT chk_iam_user_mfa_factors_totp_secret
  CHECK (factor_type <> 'totp' OR status = 'revoked' OR secret_ciphertext IS NOT NULL);

-- Password re-entry (reauthentication, SEC-004) lockout counters.
ALTER TABLE iam.staff_credentials
  ADD COLUMN failed_attempts integer NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  ADD COLUMN locked_until timestamptz;

GRANT DELETE ON iam.user_mfa_factors TO barbetheus_app;
