-- ============================================================================
-- Migration 0015: Notifications, versioned templates, outbox deliveries &
--                 signed provider webhooks with replay protection
-- Reference: FR-013; BR-060..BR-063; SEC-008; ADR-006; DATABASE_ARCHITECTURE.md
-- Locks: Additive table, index, trigger & RLS policy creation only
-- ============================================================================

CREATE TABLE messaging.templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  code text NOT NULL CHECK (code ~ '^[a-z0-9][a-z0-9._-]{1,63}$'),
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp', 'sms', 'webhook')),
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'marketing')),
  locale text NOT NULL CHECK (locale IN ('es', 'en')),
  version_number integer NOT NULL CHECK (version_number >= 1),
  subject text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 160),
  body_template text NOT NULL CHECK (char_length(body_template) BETWEEN 1 AND 2000),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, code, channel, locale, version_number)
);

CREATE TRIGGER trg_messaging_templates_updated_at
  BEFORE UPDATE ON messaging.templates
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

CREATE TABLE messaging.messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  template_id uuid NOT NULL,
  customer_id uuid,
  appointment_id uuid,
  channel text NOT NULL CHECK (channel IN ('email', 'whatsapp', 'sms', 'webhook')),
  purpose text NOT NULL CHECK (purpose IN ('transactional', 'marketing')),
  dedup_key text CHECK (dedup_key IS NULL OR char_length(dedup_key) BETWEEN 4 AND 160),
  recipient_masked text NOT NULL CHECK (char_length(recipient_masked) BETWEEN 2 AND 160),
  rendered_subject text NOT NULL DEFAULT '' CHECK (char_length(rendered_subject) <= 200),
  rendered_body text NOT NULL CHECK (char_length(rendered_body) BETWEEN 1 AND 2500),
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sent', 'delivered', 'failed', 'suppressed', 'invalidated')),
  suppression_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 10),
  next_retry_at timestamptz,
  last_error_code text,
  is_permanent_failure boolean NOT NULL DEFAULT false,
  outbox_event_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, template_id) REFERENCES messaging.templates(tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES crm.customers(tenant_id, id)
);

-- BR-061: Deduplicate reminders by appointment/type/window unless invalidated by reschedule
CREATE UNIQUE INDEX uq_messaging_messages_dedup_active
  ON messaging.messages (tenant_id, dedup_key)
  WHERE dedup_key IS NOT NULL AND status <> 'invalidated';

CREATE INDEX idx_messaging_messages_retry
  ON messaging.messages (tenant_id, status, next_retry_at)
  WHERE status = 'queued';

CREATE TRIGGER trg_messaging_messages_updated_at
  BEFORE UPDATE ON messaging.messages
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Immutable delivery attempt ledger (BR-062)
CREATE TABLE messaging.deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  message_id uuid NOT NULL,
  attempt_number integer NOT NULL CHECK (attempt_number >= 1),
  provider_name text NOT NULL CHECK (char_length(provider_name) BETWEEN 2 AND 60),
  provider_message_id text,
  outcome text NOT NULL CHECK (outcome IN ('sent', 'delivered', 'retryable_error', 'permanent_error')),
  error_detail text,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, message_id) REFERENCES messaging.messages(tenant_id, id),
  UNIQUE (tenant_id, message_id, attempt_number)
);

CREATE TRIGGER trg_messaging_deliveries_immutable
  BEFORE UPDATE OR DELETE ON messaging.deliveries
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- Signed inbound webhooks with replay protection & reconciliation (ADR-006, SEC-008)
CREATE TABLE messaging.webhook_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 2 AND 60),
  external_event_id text NOT NULL CHECK (char_length(external_event_id) BETWEEN 4 AND 160),
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 2 AND 100),
  signature_verified boolean NOT NULL DEFAULT false,
  payload_hash text NOT NULL CHECK (char_length(payload_hash) = 64),
  status text NOT NULL DEFAULT 'received'
    CHECK (status IN ('received', 'processed', 'duplicate', 'reconciled')),
  reconciled_entity_type text,
  reconciled_entity_id text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (tenant_id, provider, external_event_id)
);

-- ============================================================================
-- Enable & FORCE Row Level Security on all Phase 11 tables
-- ============================================================================
ALTER TABLE messaging.templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.templates FORCE ROW LEVEL SECURITY;
CREATE POLICY p_messaging_templates_isolation ON messaging.templates
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE messaging.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.messages FORCE ROW LEVEL SECURITY;
CREATE POLICY p_messaging_messages_isolation ON messaging.messages
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE messaging.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.deliveries FORCE ROW LEVEL SECURITY;
CREATE POLICY p_messaging_deliveries_isolation ON messaging.deliveries
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

ALTER TABLE messaging.webhook_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE messaging.webhook_events FORCE ROW LEVEL SECURITY;
CREATE POLICY p_messaging_webhook_events_isolation ON messaging.webhook_events
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON messaging.templates TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON messaging.messages TO barbetheus_app;
GRANT SELECT, INSERT ON messaging.deliveries TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON messaging.webhook_events TO barbetheus_app;
