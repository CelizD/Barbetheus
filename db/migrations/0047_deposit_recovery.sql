-- Expand: bounded recovery lease and explicit refund intent; never reclassify historical payments.
ALTER TABLE booking.stripe_deposit_orders
 ADD COLUMN reconcile_after timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN refund_request_id uuid UNIQUE,
 ADD COLUMN refund_requested_at timestamptz,
 ADD COLUMN refund_requested_by uuid,
 ADD COLUMN refund_reason text CHECK (refund_reason IN ('customer_request','shop_cancellation','duplicate')),
 ADD COLUMN provider_refund_id text UNIQUE CHECK (provider_refund_id IS NULL OR provider_refund_id ~ '^re_[A-Za-z0-9]+$'),
 ADD CONSTRAINT chk_deposit_refund_request CHECK (
 (refund_request_id IS NULL AND refund_requested_at IS NULL AND refund_requested_by IS NULL AND refund_reason IS NULL AND provider_refund_id IS NULL)
 OR (refund_request_id IS NOT NULL AND refund_requested_at IS NOT NULL AND refund_requested_by IS NOT NULL AND refund_reason IS NOT NULL
 AND paid_at IS NOT NULL AND applied_sale_id IS NULL AND state IN ('review','refunded')));
CREATE INDEX idx_deposit_recovery_due ON booking.stripe_deposit_orders(livemode,reconcile_after) WHERE state IN ('preparing','open','paid','applied','review');

-- Only internal provider reconciliation can enumerate a bounded list, no customer details or payment IDs.
-- Claim advances lease atomically, so concurrent cron runs do not repeatedly process a row.
CREATE FUNCTION booking.claim_due_stripe_deposits(p_livemode boolean,p_limit integer)
RETURNS TABLE(tenant_id uuid,id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 WITH due AS (
 SELECT o.id FROM booking.stripe_deposit_orders o
 WHERE o.livemode=p_livemode AND o.state IN ('preparing','open','paid','applied','review')
 AND o.reconcile_after<=now()
 ORDER BY o.reconcile_after,o.id LIMIT greatest(0,least(p_limit,8)) FOR UPDATE SKIP LOCKED
 )
 UPDATE booking.stripe_deposit_orders o SET reconcile_after=now()+interval '10 minutes'
 FROM due WHERE o.id=due.id RETURNING o.tenant_id,o.id
$$;
REVOKE ALL ON FUNCTION booking.claim_due_stripe_deposits(boolean,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION booking.claim_due_stripe_deposits(boolean,integer) TO barbetheus_app;
