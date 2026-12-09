-- ============================================================================
-- Migration 0009: Booking appointments, appointment items, holds, and forced RLS
-- Reference: FR-005, FR-006; BR-010..BR-019; BOOKING_ENGINE.md; DB-003
-- Locks: Additive table creation and nullable column addition on booking.resource_allocations
-- ============================================================================

CREATE TABLE booking.appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES iam.tenants(id),
  branch_id uuid NOT NULL,
  customer_id uuid,
  customer_name text NOT NULL CHECK (char_length(trim(customer_name)) BETWEEN 1 AND 120),
  source text NOT NULL DEFAULT 'staff' CHECK (source IN ('staff', 'public', 'walk_in', 'waitlist')),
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
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  policy_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  cancellation_reason text,
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_booking_appointments_time_range CHECK (end_at > start_at),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id)
);

CREATE INDEX idx_booking_appointments_tenant_branch_start
  ON booking.appointments (tenant_id, branch_id, start_at);

CREATE TRIGGER trg_booking_appointments_updated_at
  BEFORE UPDATE ON booking.appointments
  FOR EACH ROW EXECUTE FUNCTION core.touch_updated_at();

-- Link existing booking.resource_allocations to appointments (expand-migrate-contract)
ALTER TABLE booking.resource_allocations
  ADD COLUMN IF NOT EXISTS appointment_id uuid;

ALTER TABLE booking.resource_allocations
  ADD CONSTRAINT fk_booking_allocations_appointment
  FOREIGN KEY (tenant_id, appointment_id)
  REFERENCES booking.appointments(tenant_id, id);

CREATE INDEX idx_booking_allocations_appointment
  ON booking.resource_allocations (tenant_id, appointment_id)
  WHERE appointment_id IS NOT NULL;

CREATE TABLE booking.appointment_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  appointment_id uuid NOT NULL,
  service_id uuid NOT NULL,
  service_version_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  service_name text NOT NULL,
  duration_minutes integer NOT NULL CHECK (duration_minutes > 0),
  buffer_before_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_before_minutes >= 0),
  buffer_after_minutes integer NOT NULL DEFAULT 0 CHECK (buffer_after_minutes >= 0),
  price_minor bigint NOT NULL CHECK (price_minor >= 0),
  currency char(3) NOT NULL CHECK (currency IN ('MXN', 'USD')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, appointment_id) REFERENCES booking.appointments(tenant_id, id),
  FOREIGN KEY (tenant_id, service_id) REFERENCES catalog.services(tenant_id, id),
  FOREIGN KEY (tenant_id, service_version_id) REFERENCES catalog.service_versions(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id)
);

CREATE INDEX idx_booking_appointment_items_appointment
  ON booking.appointment_items (tenant_id, appointment_id);

CREATE TABLE booking.holds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  branch_id uuid NOT NULL,
  resource_id uuid NOT NULL,
  service_version_id uuid NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'converted', 'expired', 'released')),
  created_by_user_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_booking_holds_time_range CHECK (end_at > start_at),
  CONSTRAINT chk_booking_holds_expiry CHECK (expires_at > created_at),
  FOREIGN KEY (tenant_id, branch_id) REFERENCES core.branches(tenant_id, id),
  FOREIGN KEY (tenant_id, resource_id) REFERENCES core.resources(tenant_id, id),
  FOREIGN KEY (tenant_id, service_version_id) REFERENCES catalog.service_versions(tenant_id, id)
);

CREATE INDEX idx_booking_holds_active_range
  ON booking.holds (tenant_id, resource_id, expires_at)
  WHERE status = 'active';

-- Enable and FORCE RLS on all new booking tables
ALTER TABLE booking.appointments ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.appointments FORCE ROW LEVEL SECURITY;

ALTER TABLE booking.appointment_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.appointment_items FORCE ROW LEVEL SECURITY;

ALTER TABLE booking.holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE booking.holds FORCE ROW LEVEL SECURITY;

CREATE POLICY p_booking_appointments_isolation ON booking.appointments
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_booking_appointment_items_isolation ON booking.appointment_items
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

CREATE POLICY p_booking_holds_isolation ON booking.holds
  FOR ALL TO barbetheus_app
  USING (tenant_id = iam.current_tenant_id())
  WITH CHECK (tenant_id = iam.current_tenant_id());

GRANT SELECT, INSERT, UPDATE ON booking.appointments TO barbetheus_app;
GRANT SELECT, INSERT ON booking.appointment_items TO barbetheus_app;
GRANT SELECT, INSERT, UPDATE ON booking.holds TO barbetheus_app;
