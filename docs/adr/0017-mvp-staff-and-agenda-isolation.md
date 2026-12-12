# ADR 0017 — MVP-03: Staff and agenda isolation

- Status: proposed, pending CI and integration approval.
- Owner, barber and receptionist are the commercial roles; the platform operator remains separate.
- New manually provisioned tenants must have a single physical location, enforced by a serialized database trigger and the MVP route boundary.
- New barbers have a unique staff-to-bookable-resource binding. No migration guesses identity associations for existing legacy barbers; unmapped barbers see no appointments.
- Owner MFA and recent reauthentication remain mandatory for staff creation and activation changes. The owner sets the initial password; this block does not email credentials.
- `GET /api/v1/staff` lists staff; `POST` creates a barber or receptionist; `PATCH` accepts `{userId, active}`. Deactivation suspends membership, revokes sessions and recovery tokens, and hides the resource from new booking. Existing appointments are retained for manual rescheduling, not silently cancelled.
- `GET /api/v1/appointments` filters the verified barber's assigned records; restrictive PostgreSQL policies also scope appointment items and appointments for manual tenants. Owners and reception retain their existing permitted operations. Barber mutations and advanced modules are denied in MVP.
- The staff screen is at `/admin/equipo`; `/barber` uses the real API in MVP. Commissions, full scheduling UX and catalog configuration are deferred to subsequent blocks.
- Existing legacy deployments remain unchanged unless the MVP profile is enabled; legacy businesses with multiple locations require deliberate remediation before enabling the profile.
