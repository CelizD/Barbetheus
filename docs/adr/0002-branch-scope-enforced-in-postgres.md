# ADR-002: Alcance por sucursal derivado en servidor y aplicado con RLS RESTRICTIVE

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** `MASTER_SPECIFICATION.md §3`, `SECURITY_SPECIFICATION.md` (SEC-001, SEC-002), `AGENTS.md §4`

## Contexto

Los roles `manager`, `receptionist` y `barber` son de sucursal. Antes de este cambio la sesión no guardaba la sucursal y `resolveRequestActor` tomaba la del header `X-Branch-Id` que envía el cliente; además ningún servicio pasaba `branchId` a `assertAuthorized` y ninguna política RLS usaba `current_branch_id()`. Un usuario de la sucursal A podía leer y operar la B cambiando un header.

## Decisión

1. La sucursal de un rol de sucursal es la de su `iam.staff_credentials.branch_id`, fijada en `auth_sessions.branch_id` al iniciar sesión. El header del cliente solo puede coincidir con ella; si difiere → `FORBIDDEN`. Un rol de sucursal sin sucursal fijada falla cerrado.
2. `withTenantTransaction` consulta `iam.resolve_branch_scope(tenant, user)` (SECURITY DEFINER) y fija `app.branch_scope` (`all` | `none` | uuid) de forma local a la transacción. Nunca se deriva de datos del cliente.
3. La migración 0022 crea una política `RESTRICTIVE` (`iam.branch_visible(branch_id)`) en toda tabla con columna `branch_id uuid` de los esquemas de dominio y en `core.branches`. Se combina con AND con el aislamiento por tenant.
4. Los servicios que reciben `branchId` explícito llaman `assertBranchAccess` para devolver 403 legible; la autoridad final es PostgreSQL.

## Alternativas consideradas

- Solo comprobaciones en aplicación: descartado, 74 puntos de llamada y fácil de olvidar (el fallo original).
- Columna de sucursal en `memberships`: más invasivo; se evaluará si aparecen usuarios sin credencial local (p. ej. Supabase Auth).

## Consecuencias

- Roles de sucursal con membresía pero sin `staff_credentials` ven 0 filas de sucursal (fail closed). Los fixtures de prueba deben crear la credencial (`tests/db/support/staff-credential.ts`).
- Una consulta extra por transacción tenant. Las tablas con sucursal origen/destino con otros nombres de columna (p. ej. transferencias de inventario) no quedan cubiertas por la barrida automática y se protegen por su `location`/`branch_id`.
- Rollback: `DROP POLICY p_<schema>_<tabla>_branch_scope` y `DROP FUNCTION iam.branch_visible, iam.resolve_branch_scope`.
