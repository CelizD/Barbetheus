-- ============================================================================
-- Migration 0004: Booking allocation exclusion, immutable audit, outbox, idempotency
-- Reference: DATABASE_ARCHITECTURE.md §4 (DB-003, DB-008), §5, §7; API_SPECIFICATION.md §6
-- Locks: Additive table creation only
-- ============================================================================

CREATE TABLE booking.resource_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  status text NOT NULL CHECK (
    status IN (
      'hold',
      'pending',
      'confirmed',
      'checked_in',
      'in_service',
      'completed',
      'cancelled',
      'no_show',
      'expired'
    )
  ),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- DB-003: end_at must strictly follow start_at
  CONSTRAINT chk_booking_allocations_time_range CHECK (end_at > start_at),
  -- Composite FKs guarantee tenant isolation on all references
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id),
  -- DATABASE_ARCHITECTURE.md §5: PostgreSQL is authority against double-booking
  CONSTRAINT excl_booking_confirmed_resource_overlap EXCLUDE USING gist (
    tenant_id WITH =,
    resource_id WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  ) WHERE (status IN ('confirmed', 'checked_in', 'in_service'))
);

CREATE INDEX idx_booking_allocations_tenant_branch_start
  ON booking.resource_allocations (tenant_id, branch_id, start_at);

CREATE TRIGGER trg_booking_allocations_updated_at
  BEFORE UPDATE ON booking.resource_allocations
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Immutable audit trail (DB-008, SEC-012)
CREATE TABLE audit.events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid,
  actor_user_id uuid NOT NULL,
  action text NOT NULL CHECK (char_length(trim(action)) BETWEEN 2 AND 100),
  target_type text NOT NULL CHECK (char_length(trim(target_type)) BETWEEN 2 AND 80),
  target_id text NOT NULL CHECK (char_length(trim(target_id)) BETWEEN 1 AND 128),
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  request_id text NOT NULL CHECK (char_length(trim(request_id)) BETWEEN 8 AND 128),
  truncated_ip text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_audit_events_tenant_occurred
  ON audit.events (tenant_id, occurred_at DESC);

CREATE TRIGGER trg_audit_events_immutable
  BEFORE UPDATE OR DELETE ON audit.events
  FOR EACH ROW EXECUTE FUNCTION audit.prevent_mutation();

-- Transactional outbox for reliable event dispatch (ADR-001, ADR-002)
CREATE TABLE audit.outbox_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  request_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'published', 'failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_outbox_pending
  ON audit.outbox_events (status, available_at)
  WHERE status = 'pending';

-- Idempotency store scoped by tenant, actor, endpoint, and key (API_SPECIFICATION.md §6, SEC-006)
CREATE TABLE audit.idempotency_keys (
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  actor_user_id uuid NOT NULL,
  endpoint text NOT NULL,
  idempotency_key text NOT NULL CHECK (char_length(idempotency_key) BETWEEN 8 AND 128),
  payload_hash text NOT NULL,
  response_status integer NOT NULL CHECK (response_status BETWEEN 100 AND 599),
  response_body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (tenant_id, actor_user_id, endpoint, idempotency_key),
  CONSTRAINT chk_idempotency_expiry CHECK (expires_at > created_at)
);

CREATE INDEX idx_audit_idempotency_expires_at
  ON audit.idempotency_keys (expires_at);
