# BARBETHEUS

Plataforma SaaS modular (Next.js / React / TypeScript estricto) para la gestión integral de barberías multiempresa y multisucursal.

## Arquitectura

- **Estilo:** monolito modular (`ADR-001`) con límites de dominio en `src/modules/` verificados por ESLint (solo se importa otro módulo vía `@/modules/<nombre>`).
- **Módulos:** `audit`, `booking`, `catalog`, `commission`, `core`, `crm`, `finance`, `iam`, `inventory`, `messaging`, `sales`.
- **Datos:** PostgreSQL 16 es la autoridad (`ADR-002`); multiempresa con RLS forzada (`ADR-003`) y alcance por sucursal (`ADR-009`). Dinero en unidades menores enteras (`ADR-004`); UTC persistido (`ADR-005`).
- **Contrato API:** REST bajo `/api/v1` en [`docs/api/openapi.v1.yaml`](docs/api/openapi.v1.yaml) (`ADR-006`). `pnpm openapi:validate` falla si una ruta no está documentada o viceversa.
- **Portal público:** reserva anónima en `/book/[slug]` (`ADR-014`).
- **Kernel compartido (`src/shared/`):** configuración con Zod, dinero y tiempo exactos, IDs opacos, logs con redacción de PII, sobres HTTP, i18n `es`/`en`, feature flags.
- **Diseño y accesibilidad:** tokens WCAG 2.2 AA y componentes base en `src/ui/`.

## Seguridad

- Sesión en cookie `bt_session` (HttpOnly, SameSite=Strict) cuando el cliente envía `X-Session-Delivery: cookie`; los clientes de API siguen usando Bearer. Cierre de sesión con revocación en servidor (`ADR-016`).
- CSP estricta con nonce en `src/middleware.ts`.
- MFA TOTP, reautenticación y códigos de recuperación (`ADR-010`, `ADR-017`); restablecimiento de contraseña por correo.
- Rate limit y bloqueo de login en PostgreSQL (`ADR-012`).
- Webhooks firmados con HMAC ligado al tenant (`ADR-015`); outbox transaccional (`ADR-013`).
- Modelo de amenazas: [`docs/security/THREAT_MODEL.md`](docs/security/THREAT_MODEL.md).

## Variables de entorno

Parte de `.env.example` (valores sintéticos). Las principales: `DATABASE_URL`, `TENANT_HASH_SALT`, `WEBHOOK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY`, `CRON_SECRET`, `NEXT_PUBLIC_APP_URL`, `RESEND_API_KEY` / `RESEND_FROM_EMAIL` (correo de restablecimiento), `WHATSAPP_*` y `STRIPE_*`. Nunca se versionan secretos reales.

## Desarrollo local

Requisitos: Node.js 22+ y `pnpm` 10+.

```bash
cp .env.example .env.local
docker compose up -d
pnpm install
pnpm db:migrate
pnpm dev
```

## Puerta de calidad local

```bash
pnpm check:all   # puerta completa
pnpm preflight   # migraciones, cabeceras, runbooks y fugas de secretos
pnpm test:db     # requiere DATABASE_URL (PostgreSQL 16)
pnpm test:e2e    # Playwright
```

Ejecuta en orden: formato, lint (incluyendo fronteras del monolito modular), verificación estricta de tipos, validación OpenAPI 3.1, pruebas unitarias y de contrato con cobertura, build de producción, migraciones SQL inmutables y suites reales `T-DB` + `T-RLS` sobre PostgreSQL 16.

## Documentación

- Especificaciones de Fase 00: `docs/fase-00/`
- Decisiones de arquitectura (ADR): [`docs/adr/README.md`](docs/adr/README.md)
- Contrato OpenAPI v1: `docs/api/openapi.v1.yaml`
- Migraciones SQL inmutables: `db/migrations/`
- Runbooks operativos: `docs/runbooks/01-local-and-ci.md`, `docs/runbooks/02-database-migrations-and-rls.md`
- Operación y liberación: `docs/ops/RUNBOOKS.md`, `docs/ops/PRODUCTION_RELEASE_CHECKLIST.md`
- Guía de agentes y colaboradores: `AGENTS.md`
