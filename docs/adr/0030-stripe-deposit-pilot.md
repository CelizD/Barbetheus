# ADR 0030 — Stripe Connect deposit pilot and POS credit

## Decision

Online appointment deposits are a **test-only pilot**, individually opt-in by branch. Production cannot create a deposit checkout. Existing reservations with pay-at-shop remain unchanged. No legacy appointment or simulated payment is promoted to paid.

The migration 0046 introduces a tenant-scoped order with exact frozen amount, currency, appointment, branch, connected account, mode, expiry and unique Stripe identifiers. The booking reserves the resource using the existing PostgreSQL exclusion constraint before creating Checkout. Until the signed provider notification is reconciled with the actual Checkout, expanded PaymentIntent and charge, the appointment remains pending; redirects are not confirmation. Checkout uses a direct, card-only payment on the barber's connected account and the same idempotency key on retries. A verified unpaid expiration releases the slot; an uncertain provider failure does not release it prematurely.

On receipt, the ledger recognizes a processor receivable and deposit liability, not revenue or cash in the drawer. POS reads the original frozen service, re-verifies Checkout, applies exactly one deposit credit, and accepts only the remaining balance through the existing payment API. Revenue is recognized at settlement. Ordinary appointment changes, generic linked sales and refunds are blocked when they would bypass deposit reconciliation. Full verified external refunds prior to application can reverse a deposit and cancel the reservation; partial refunds, disputes, late payments and refunds after application are sent to review. The pilot does not issue refunds or support automatic no-show forfeiture. Lost webhook, uncertain creation, review and after-application refunds need explicit recovery/conciliation tooling before live enablement.

## Runbook for disposable test environments

- Apply migration 0046 to the disposable database and run the complete database suite (with synthetic Stripe responses in tests).
- Use a separate Stripe test Connect account, HTTPS test app URL, `APP_ENV` other than production, `FF_STRIPE_DEPOSIT_CHECKOUT=true`, `STRIPE_CONNECT_SECRET_KEY` in test mode, and `STRIPE_CONNECT_WEBHOOK_SECRET`. Never copy credentials into the repository.
- Configure the separate Connect webhook `/api/v1/webhooks/stripe-connect` with Checkout completion, expiration, async payment events, charge refund and dispute events. Do not reuse the platform subscription webhook.
- Connect a test merchant account, publish the branch, configure services and staff availability, and explicitly save the branch's paid pilot policy.
- Test using Stripe's documented test cards, confirm the appointment only after reconciliation, then apply the verified credit in POS. Verify receipt, sale journal, expiry and refund handling. Disable the pilot if provider connectivity is unavailable.

Live processing needs a verified backup and production migration, Stripe live configuration, operational dispute/refund and payout reconciliation, reliable recovery for lost events and uncertain sessions, security review and an end-to-end real payment readiness check. Production stays disabled until those gates are passed.
