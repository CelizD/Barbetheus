# Índice de ADR

Registro de decisiones de arquitectura de BARBETHEUS. Cada ADR vive en `docs/adr/NNNN-titulo.md` (ver `AGENTS.md §5`).

| ADR                                                 | Decisión                                                     | Estado   |
| --------------------------------------------------- | ------------------------------------------------------------ | -------- |
| [001](0001-modular-monolith-nextjs.md)              | Monolito modular en Next.js y TypeScript estricto            | Aceptado |
| [002](0002-postgresql-authority-redis-auxiliary.md) | PostgreSQL como fuente de verdad; Redis auxiliar             | Aceptado |
| [003](0003-multitenant-shared-db-rls.md)            | Multiempresa con base compartida, `tenant_id` y RLS forzada  | Aceptado |
| [004](0004-money-minor-units-basis-points.md)       | Dinero en unidades menores enteras y tasas en puntos base    | Aceptado |
| [005](0005-utc-storage-iana-timezone.md)            | UTC persistido y zona IANA explícita                         | Aceptado |
| [006](0006-rest-api-v1-openapi.md)                  | API REST `/api/v1` con OpenAPI 3.1                           | Aceptado |
| [007](0007-pwa-bounded-offline.md)                  | PWA con offline acotado                                      | Aceptado |
| [008](0008-deployment-topology.md)                  | Topología Vercel + Supabase + Redis y portabilidad Docker    | Aceptado |
| [009](0009-branch-scope-enforced-in-postgres.md)    | Alcance por sucursal aplicado con RLS RESTRICTIVE            | Aceptado |
| [010](0010-totp-mfa-and-reauthentication.md)        | MFA TOTP real y reautenticación                              | Aceptado |
| [011](0011-pos-integrity-rules.md)                  | Reglas de integridad del POS                                 | Aceptado |
| [012](0012-abuse-protection.md)                     | Rate limit en PostgreSQL, bloqueo de login, onboarding       | Aceptado |
| [013](0013-outbox-dispatch.md)                      | Despacho real del outbox transaccional                       | Aceptado |
| [014](0014-public-booking-portal.md)                | Reserva pública anónima (`/book/[slug]`)                     | Aceptado |
| [015](0015-reschedule-reminders-webhook-binding.md) | Reprogramación, recordatorios y webhook ligado al tenant     | Aceptado |
| [016](0016-session-cookie-logout-and-strict-csp.md) | Cookie de sesión HttpOnly, logout y CSP con nonce            | Aceptado |
| [017](0017-password-reset-and-mfa-recovery.md)      | Restablecimiento de contraseña y códigos de recuperación MFA | Aceptado |
| [018](0018-tenant-configured-tax.md)                | Impuesto configurado por tenant y calculado en servidor      | Aceptado |
| [019](0019-qss-visual-alignment-and-themes.md)      | Alineación visual con QSS, Inter y temas                     | Aceptado |

## Nota de renumeración

Los ADR 009–017 se redactaron inicialmente como 0002–0010 y chocaban con los ADR 002–008 originales. Se renumeraron para dejar una secuencia única. Las migraciones publicadas son inmutables, así que conservan los números antiguos en sus comentarios:

- `0025` cita «ADR-005» → hoy **ADR-012** (protección contra abuso).
- `0026` cita «ADR-006» → hoy **ADR-013** (despacho del outbox).

Los ADR 001–008 no cambiaron de número.
