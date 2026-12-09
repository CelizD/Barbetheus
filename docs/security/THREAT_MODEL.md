# BARBETHEUS — Modelo de amenazas (Fase 03: Identidad, RBAC, MFA y Auditoría)

**Versión:** 1.0 · **Referencia:** `docs/fase-00/SECURITY_SPECIFICATION.md`, OWASP ASVS L2

## 1. Límites de confianza

1. **Navegador / Cliente API → Next.js API (`/api/v1`):** cabeceras (`X-Tenant-Id`, `X-Branch-Id`, `Origin`, `Cookie`, `Authorization`) y cuerpos JSON son no confiables.
2. **Next.js API → PostgreSQL:** toda consulta de negocio corre en `withTenantTransaction` bajo el rol `barbetheus_app` (`NOBYPASSRLS`) y contexto transaccional `set_config(..., true)`.
3. **Soporte Volantius → Tenant:** prohibido el acceso permanente; requiere concesión temporal aprobada (`audit.access_grants`) con expiración, propósito y auditoría.

## 2. Matriz STRIDE y controles verificados

| Categoría                  | Amenaza                                                                        | Control implementado                                                                                                                                    | Evidencia / Prueba                                                       |
| -------------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| **Spoofing**               | Falsificación de `X-Tenant-Id` para entrar a otra empresa                      | `iam.resolve_verified_session(token_hash, tenant_id)` exige sesión activa + membresía activa en el mismo tenant (`SEC-001`)                             | `tests/db/iam-rbac-audit.test.ts`                                        |
| **Spoofing**               | Robo de sesión o CSRF en mutaciones con cookie                                 | Tokens opacos 256 bits almacenados solo como SHA-256; cookies `HttpOnly; SameSite=Lax; Secure`; validación de `Origin` (`SECURITY_SPECIFICATION.md §3`) | `src/modules/iam/domain/rbac.test.ts`                                    |
| **Tampering**              | Alteración o borrado de registros de auditoría                                 | Trigger `audit.prevent_mutation()` + ausencia de permisos `UPDATE`/`DELETE` para `barbetheus_app` (`DB-008`, `SEC-012`)                                 | `tests/db/migrations-and-constraints.test.ts`                            |
| **Repudiation**            | Cambios de roles o accesos de soporte sin rastro                               | Transacción atómica que registra `audit.events` con `actor_user_id`, `request_id` e IP truncada (`/24` o `/48`)                                         | `tests/db/iam-rbac-audit.test.ts`                                        |
| **Information Disclosure** | Fuga multiempresa o enumeración de UUIDs ajenos (`R-001`, `SEC-003`)           | `FORCE ROW LEVEL SECURITY` + FKs compuestas `(tenant_id, id)` + respuestas uniformes `401`/`404` sin revelar existencia                                 | `tests/db/rls-isolation.test.ts`                                         |
| **Information Disclosure** | PII/secretos en logs o metadatos de auditoría (`SEC-015`)                      | Redacción recursiva `redactSensitiveData` en logger y `recordAuditEvent`; truncado de IP                                                                | `src/shared/observability/observability.test.ts`                         |
| **Elevation of Privilege** | Acceso a acciones críticas sin MFA o con sesión antigua (`SEC-004`, `SEC-005`) | Motor `evaluateAuthorization` deniega por defecto y exige `MFA_REQUIRED` / `REAUTH_REQUIRED` (`403`)                                                    | `src/modules/iam/domain/rbac.test.ts`, `tests/db/iam-rbac-audit.test.ts` |
| **Elevation of Privilege** | Sesión activa sobrevive a la revocación de membresía                           | `revokeMembership` revoca atómicamente todas las `iam.auth_sessions` activas del usuario en el tenant                                                   | `tests/db/iam-rbac-audit.test.ts`                                        |
| **Elevation of Privilege** | Abuso de soporte permanente o autoaprobado (`SEC-009`)                         | `audit.access_grants` exige `support_user_id <> approved_by_user_id`, propósito ≥ 10 caracteres, duración ≤ 8 h y auditoría                             | `tests/db/iam-rbac-audit.test.ts`                                        |

## 3. Riesgos residuales y fases siguientes

- **Rate limiting distribuido en login/MFA:** se integra con Redis administrado en la capa de autenticación pública (cuando se conecte Supabase Auth en entorno staging/producción).
- **Cifrado de campos PII sensibles de clientes:** cubierto en Fase 06 (`crm`).
