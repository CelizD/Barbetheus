-- ============================================================================
-- Migration 0031: Personal-data purge after the retention window (BR-070, SEC-007, SEC-008)
-- Reference: FR-017; ADR-013
-- Locks: ADD COLUMN on a small table, new tables/functions/trigger. No data is changed here.
-- Rollback: expand-only. The purge itself is IRREVERSIBLE and is gated in the application
--           (TENANT_PURGE_ENABLED) and by `legal_hold`; this migration purges nothing.
-- Scope: erases/anonymizes PERSONAL data and revokes all access. Closed financial, commission,
--        inventory, fiscal (CFDI) and audit records are NOT rewritten (AGENTS.md §4): they keep
--        their amounts but no longer link to a readable person.
-- ============================================================================

ALTER TABLE core.saas_subscriptions
  ADD COLUMN purged_at timestamptz,
  ADD COLUMN legal_hold boolean NOT NULL DEFAULT false,
  ADD COLUMN legal_hold_reason text;

-- Append-only record of every purge (counts only, never personal data). No FK on purpose: the
-- evidence must outlive any future hard deletion of the tenant row.
CREATE TABLE core.tenant_purge_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  purged_at timestamptz NOT NULL DEFAULT now(),
  retention_until timestamptz NOT NULL,
  counts jsonb NOT NULL
);
CREATE TRIGGER trg_core_tenant_purge_log_immutable
  BEFORE UPDATE OR DELETE ON core.tenant_purge_log
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();
ALTER TABLE core.tenant_purge_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE core.tenant_purge_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON core.tenant_purge_log FROM PUBLIC;
REVOKE ALL ON core.tenant_purge_log FROM barbetheus_app;
CREATE POLICY p_core_tenant_purge_log_deny_all ON core.tenant_purge_log
  FOR ALL TO barbetheus_app USING (false) WITH CHECK (false);

-- A purged tenant can never be revived (its personal data is gone): no code path may set it back
-- to a paying state, including provider webhooks.
CREATE FUNCTION core.trg_block_purged_revival() RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.purged_at IS NOT NULL AND NEW.status IN ('trialing', 'active', 'past_due') THEN
    RAISE EXCEPTION 'SUSPENDED:tenant data was purged and cannot be reactivated' USING ERRCODE = 'P0402';
  END IF;
  IF OLD.purged_at IS NOT NULL AND NEW.purged_at IS DISTINCT FROM OLD.purged_at THEN
    RAISE EXCEPTION 'purged_at is immutable';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER trg_core_saas_subscriptions_block_purged_revival
  BEFORE UPDATE ON core.saas_subscriptions
  FOR EACH ROW EXECUTE FUNCTION core.trg_block_purged_revival();

-- New notice kind: 7-day warning before the purge.
ALTER TABLE core.billing_notifications DROP CONSTRAINT billing_notifications_kind_check;
ALTER TABLE core.billing_notifications ADD CONSTRAINT billing_notifications_kind_check CHECK (kind IN (
  'payment_failed', 'payment_reminder_3d', 'payment_final_warning', 'suspended',
  'canceled', 'reactivated', 'trial_ending', 'purge_warning'
));

CREATE FUNCTION core.billing_enqueue_purge_warnings(p_now timestamptz DEFAULT now()) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
DECLARE
  v_n integer;
BEGIN
  INSERT INTO core.billing_notifications (tenant_id, kind, dedupe_key)
  SELECT tenant_id, 'purge_warning', to_char(retention_until AT TIME ZONE 'UTC', 'YYYY-MM-DD')
  FROM core.saas_subscriptions
  WHERE status IN ('suspended', 'canceled') AND purged_at IS NULL AND NOT legal_hold
    AND retention_until IS NOT NULL
    AND retention_until > p_now AND retention_until <= p_now + interval '7 days'
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END;
$$;
REVOKE ALL ON FUNCTION core.billing_enqueue_purge_warnings(timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.billing_enqueue_purge_warnings(timestamptz) TO barbetheus_app;

-- Tenants whose retention window has fully elapsed. The purge function re-verifies everything.
CREATE FUNCTION core.billing_purge_candidates(p_now timestamptz DEFAULT now(), p_limit integer DEFAULT 10)
RETURNS TABLE (tenant_id uuid, retention_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, core
AS $$
  SELECT s.tenant_id, s.retention_until
  FROM core.saas_subscriptions s
  WHERE s.status IN ('suspended', 'canceled') AND s.purged_at IS NULL AND NOT s.legal_hold
    AND s.retention_until IS NOT NULL AND s.retention_until <= p_now
    AND EXISTS (SELECT 1 FROM core.billing_notifications n
                WHERE n.tenant_id = s.tenant_id AND n.kind = 'purge_warning' AND n.status IN ('sent', 'failed'))
  ORDER BY s.retention_until
  LIMIT greatest(1, least(p_limit, 50))
$$;
REVOKE ALL ON FUNCTION core.billing_purge_candidates(timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.billing_purge_candidates(timestamptz, integer) TO barbetheus_app;

-- Erases personal data of ONE tenant in a single transaction. Idempotent, and it re-checks every
-- precondition under a row lock (never trusts the caller): not paying, retention elapsed, no legal hold.
CREATE FUNCTION core.purge_tenant_personal_data(p_tenant uuid, p_now timestamptz DEFAULT now()) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, core, iam, crm, messaging, inventory, catalog, booking, audit
AS $$
DECLARE
  s core.saas_subscriptions%ROWTYPE;
  c jsonb := '{}'::jsonb;
  n integer;
  v_users uuid[];
BEGIN
  SELECT * INTO s FROM core.saas_subscriptions WHERE tenant_id = p_tenant FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('skipped', 'no_subscription'); END IF;
  IF s.purged_at IS NOT NULL THEN RETURN jsonb_build_object('skipped', 'already_purged'); END IF;
  IF s.legal_hold THEN RETURN jsonb_build_object('skipped', 'legal_hold'); END IF;
  IF s.status NOT IN ('suspended', 'canceled') THEN RETURN jsonb_build_object('skipped', 'not_inactive'); END IF;
  IF s.retention_until IS NULL OR s.retention_until > p_now THEN
    RETURN jsonb_build_object('skipped', 'retention_not_elapsed');
  END IF;
  -- Due process: the owner must have been warned (sent) or be unreachable (failed) before erasure.
  IF NOT EXISTS (SELECT 1 FROM core.billing_notifications n
                 WHERE n.tenant_id = p_tenant AND n.kind = 'purge_warning' AND n.status IN ('sent', 'failed')) THEN
    RETURN jsonb_build_object('skipped', 'no_warning');
  END IF;

  -- Users that exist ONLY in this tenant (a person shared with another tenant keeps their profile).
  SELECT coalesce(array_agg(DISTINCT m.user_id), '{}') INTO v_users
  FROM iam.memberships m
  WHERE m.tenant_id = p_tenant
    AND NOT EXISTS (SELECT 1 FROM iam.memberships o WHERE o.user_id = m.user_id AND o.tenant_id <> p_tenant);

  -- 1. Revoke every way in
  UPDATE iam.memberships SET status = 'revoked' WHERE tenant_id = p_tenant AND status <> 'revoked';
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('memberships_revoked', n);
  DELETE FROM iam.auth_sessions WHERE tenant_id = p_tenant;
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('sessions_deleted', n);
  DELETE FROM iam.auth_action_tokens WHERE tenant_id = p_tenant;
  UPDATE iam.tenant_api_keys SET revoked_at = coalesce(revoked_at, p_now), key_hash = md5(random()::text || id::text) || md5(clock_timestamp()::text || id::text)
    WHERE tenant_id = p_tenant;
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('api_keys_revoked', n);
  DELETE FROM iam.user_mfa_factors WHERE user_id = ANY (v_users);
  UPDATE iam.staff_credentials
     SET active = false, email = 'purged-' || id::text || '@purged.invalid',
         password_hash = repeat('0', 64)
   WHERE tenant_id = p_tenant;
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('staff_credentials_erased', n);
  UPDATE iam.users_profile SET display_name = 'ERASED' WHERE id = ANY (v_users);
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('profiles_erased', n);

  -- 2. Customers and everything free-text about them
  UPDATE crm.customers SET full_name = 'ANONYMIZED', email = NULL, phone = NULL,
         status = 'anonymized', anonymized_at = coalesce(anonymized_at, p_now)
   WHERE tenant_id = p_tenant AND (status <> 'anonymized' OR email IS NOT NULL OR phone IS NOT NULL OR full_name <> 'ANONYMIZED');
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('customers_anonymized', n);
  UPDATE crm.notes SET body = '[erased]' WHERE tenant_id = p_tenant AND body <> '[erased]';
  UPDATE crm.barber_reviews SET comment = '[erased]' WHERE tenant_id = p_tenant AND comment <> '[erased]';
  UPDATE booking.post_visit_reviews SET comment = '[erased]' WHERE tenant_id = p_tenant AND comment <> '[erased]';
  UPDATE messaging.client_chat_messages SET body = '[erased]' WHERE tenant_id = p_tenant AND body <> '[erased]';
  UPDATE messaging.messages
     SET rendered_body = '[erased]', rendered_subject = '[erased]', recipient_masked = '[erased]'
   WHERE tenant_id = p_tenant AND rendered_body <> '[erased]';
  GET DIAGNOSTICS n = ROW_COUNT; c := c || jsonb_build_object('messages_erased', n);
  DELETE FROM audit.idempotency_keys WHERE tenant_id = p_tenant;
  UPDATE audit.outbox_events SET payload = '{}'::jsonb WHERE tenant_id = p_tenant AND payload <> '{}'::jsonb;

  -- 3. Outbound integrations and device endpoints
  UPDATE messaging.outbound_webhooks
     SET active = false, target_url = 'https://purged.invalid/', signing_secret_encrypted = NULL,
         signing_secret_hash = md5(random()::text || id::text) || md5(clock_timestamp()::text || id::text)
   WHERE tenant_id = p_tenant;
  UPDATE messaging.webhook_deliveries SET payload = '{}'::jsonb WHERE tenant_id = p_tenant AND payload <> '{}'::jsonb;
  DELETE FROM messaging.push_subscriptions WHERE tenant_id = p_tenant;
  UPDATE core.scheduled_reports SET active = false, recipient_email = 'purged@purged.invalid' WHERE tenant_id = p_tenant;

  -- 4. Contacts of third parties and personal presentation data
  UPDATE inventory.suppliers SET contact_email = NULL, contact_phone = NULL WHERE tenant_id = p_tenant;
  UPDATE catalog.barber_profiles SET display_name = 'ERASED', photo_url = NULL WHERE tenant_id = p_tenant;
  UPDATE core.portal_branding SET logo_url = NULL WHERE tenant_id = p_tenant;

  UPDATE iam.tenants SET status = 'archived' WHERE id = p_tenant AND status <> 'archived';
  UPDATE core.saas_subscriptions SET purged_at = p_now WHERE tenant_id = p_tenant;
  INSERT INTO core.tenant_purge_log (tenant_id, retention_until, counts) VALUES (p_tenant, s.retention_until, c);
  RETURN jsonb_build_object('purged', true) || c;
END;
$$;
REVOKE ALL ON FUNCTION core.purge_tenant_personal_data(uuid, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION core.purge_tenant_personal_data(uuid, timestamptz) TO barbetheus_app;
