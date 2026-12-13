# ADR 0032 — Manual client retention via WhatsApp

Scope: FR-007, FR-013, BR-020–023, SEC-001/002/005/007/008/009/012, DB-001. No external provider integration, credential or automated marketing send.

## Decisions

- Owner-only, interactive MFA session (legacy and MVP profiles). Tenant-wide policy, disabled until explicitly enabled. Default proposed frequency 30 calendar days, 1–365 allowed; per-customer override nullable. Explicitly select published services that count as a haircut, including combined services. Previously selected archived services remain eligible for historical visits until deselected.
- Calculate next recommended visit on demand from actual completed booking with a selected service, using scheduled visit date in branch IANA timezone, not an invented last visit or inferred purchase category. Ignore cancelled/no-show/uncompleted bookings and incomplete customer association. Suppress outreach if an existing pending/confirmed future visit or checked-in/in-service booking exists anywhere in the tenant. First alert three days before due; no new reminder until new qualifying completed visit if already manually contacted. Dashboard shows zero only when database gives zero.
- Separate independent WhatsApp **marketing** consent. Customer phone optional; supported international MX/US numbers only, no inferred country. A phone change revokes existing grants (0045); grant requires explicit recorded owner confirmation of customer authorization for current number. Contact mutation uses existing shared CRM identity lock, duplicate check and optimistic version, preserves at-least-one-contact constraint for MVP and supports optional phone in legacy. Revalidation occurs at preparation and confirmation. No direct WhatsApp API, no outbox row, no stored message contents, no automated transmission.
- Draft populated from verified current visit, customer and actual shop name, editable by owner. Browser opens WhatsApp click-to-chat in a new tab with no referrer; opening is not an assertion of send or receipt. Owner explicitly confirms having sent it, then one follow-up per latest completed visit is recorded. Snoozing is persisted until server-calculated expiration; replays while snoozed or contacted do not add second records. The tool cannot confirm sender account, receipt or delivery, and cannot control actions in an external chat. Search via POST body to keep PII out of application query strings. Last visit/phone/consent are rechecked on preparing; draft should be used promptly; revocations after opening cannot be enforced in WhatsApp itself.
- Alerts are tenant owner workspace, not push notifications/background marketing. No scheduler required; refresh queries real data. UI works for mobile/desktop, states explicitly loading, empty, errors, blocked, snoozed and contacted. The obsolete, unreachable owner demo component has been removed, along with its demo-only tests; operational CRM coverage is on the real API boundary.
- RLS forced on all retention tables; composite tenant keys for catalog/customer/appointment. No historical messages/phone stored by this module. Clear preference/followups on anonymization/merge/deactivation, include them in existing customer export. Audit without message content or contact details.

## Release

Migration 0050 is additive (3 tables, nullable checked customer column, privacy triggers; schedule short ALTER lock during maintenance). No backfill or seed; existing barber shops are disabled by default. Apply to staging after 0049 with disposable restored backup, verify cross-tenant tests, export/anonymization, marketing versus transactional consent, daylight/timezone boundaries and manual handoff on phone and desktop. If schema absent endpoints fail closed (503); directory remains usable. Disable settings (no data deletion) for rollback; forward corrective migrations only. Production database migrations require verified restore and authorized database connection.

## Acceptance

- Fresh tenant has no fabricated alerts, and does not incur WhatsApp charges through BARBETHEUS.
- A cancelled/other-service visit does not reset the cycle; a later qualifying completed service resets it; future bookings suppress outreach.
- No unauthorized or cross-tenant recipients or successful send claims on link opening. Manual confirmed contact and snooze persist after page reload; repeated confirmation is idempotent.
- Real PostgreSQL integration tests and UI regression tests protect the above contracts.
