# ADR 0031 — Verified financial recovery and safe checkout initiation

Scope: FR-017, BR-069/070, SEC-001/002/004/005, FIN-001; extension of ADR 0030. No new live charge or refund is enabled by this release.

## Decisions

- Deposit recovery leases bounded work with PostgreSQL row locks. Recover the exact Checkout in the exact connected merchant account, using the stored session or a bounded search for its internal order identity. A missing result or timeout is not proof of no payment: keep the reservation protected. An authoritative unpaid expired session releases the reservation. Owner recovery and cron use the same reconciliation.
- Refund requests require interactive owner MFA, recent reauthentication, an explicit reason and confirmation. Only full test-mode deposits on unserved, unapplied appointments qualify. Persist a unique refund intent and freeze POS before calling Stripe; never create a replacement on timeout or after the 23-hour retry window. Automatic recovery only reads Stripe. Verify successful refund records, rather than treating a pending refund or redirect as money returned. Full verified refund reverses liability and cancels the appointment once. Partial refunds, failed refunds, disputes, and refunds after applying a credit remain review cases; no fictional ledger adjustment or automatic cancellation.
- SaaS Checkout persists one pending intent per tenant, freezes plan/price/account/expiration, and uses the durable idempotency key. Another plan cannot create a second payment session until Stripe verifies that the original session expired unpaid. Ambiguous expired intents are blocked for support. Provider-linked tenants must use the Billing Portal; canceled provider identities require controlled relinking by support (no automatic replacement subscription).
- Subscription webhooks validate provider context, identity, known recurring plan and paid period. Old paid/failure events cannot replace a newer settled period; manual and purged accounts are not updated by Stripe. A subscription update alone does not grant a paid upgrade. Billing cron polls actual linked subscription and expanded latest invoice to recover missed events. It never creates a charge.
- The owner UI shows a pending checkout from PostgreSQL, real deposit states, verification and test refund actions.

## Migration/rollback

0047–0049 are additive except the compatible replacement of the existing billing event function. Apply in order to staging with a restored, disposable backup, then verify RLS, test suite, existing pending Stripe sessions, and accounting. The schema must be migrated before accepting new SaaS checkouts (otherwise return 503). Reading a legacy tenant with no persisted subscription returns 404, not a fabricated trial; provision the chosen plan through an authorized onboarding/administrative flow. Roll back through forward corrective migration; never remove refund or checkout history. Maintain the test-only deposit gate in production.

## Deployment gates

Run authenticated `/api/v1/cron/deposit-reconciliation` frequently (2–5 minutes; external scheduler or a supported Vercel plan). The existing daily dispatch is only a fallback, not a sufficient live recovery cadence. Billing lifecycle polls linked subscriptions in bounded batches; increase authenticated scheduler frequency according to tenant volume and monitor failed counts. Configure Connect webhook for Checkout completion/expiry, refund lifecycle and dispute notifications; platform Billing webhook stays separate. Review the Stripe dashboard for unknown sessions created before the migration or missing after a timeout. Provider keys, webhook secrets and customer identities are never passed to the frontend.

Remaining: live Stripe end-to-end verification, complete payout/fee and post-sale refund/chargeback accounting, controlled relink/recovery for unresolved subscription checkout, production backups and migration, provider credentials and actual confirmed WhatsApp/CFDI configuration. Do not enable customer-facing live deposits before these gates.
