# BARBETHEUS

Plataforma SaaS modular (Next.js / React / TypeScript estricto) para la gestión integral de barberías multiempresa y multisucursal.

## Arquitectura base (Fase 01)

- **Estilo:** Monolito modular (`ADR-001`) con límites de dominio explícitos en `src/modules/` verificados por ESLint.
- **Contrato API:** REST/JSON bajo `/api/v1` documentado en [`docs/api/openapi.v1.yaml`](docs/api/openapi.v1.yaml) (`ADR-006`).
- **Kernel compartido (`src/shared/`):**
  - `config/env.ts`: validación de entorno con Zod (`DEPLOYMENT_GUIDE.md §2`).
  - `kernel/money.ts`: aritmética exacta en unidades menores enteras y puntos base con `BigInt` (`ADR-004`).
  - `kernel/time.ts`: UTC canónico, zonas IANA y `Clock` inyectable (`ADR-005`).
  - `kernel/ids.ts`: tipos UUID opacos con branding y generación segura de `X-Request-Id`.
  - `kernel/events.ts`: bus de eventos de dominio en proceso (`ADR-001`).
  - `observability/`: logs JSON estructurados con redacción automática de PII/secretos, seudonimización de `tenantId` y métricas RED (`NFR-010`).
  - `http/`: sobres uniformes de respuesta, paginación por cursor y errores localizados (`es`/`en`).
  - `i18n/`: catálogos `es` (defecto) y `en` + formateo `Intl` (`NFR-007`).
  - `feature-flags/`: desacoplamiento entre despliegue y liberación (`DEVELOPMENT_ROADMAP.md §5`).
- **Diseño y accesibilidad:** Tokens WCAG 2.2 AA en `src/app/globals.css` y componentes base en `src/ui/` (`UI_UX_DESIGN_SYSTEM.md`).

## Desarrollo local

Requisitos: Node.js 22+ y `pnpm` 10+.

```bash
cp .env.example .env.local
docker compose up -d
pnpm install
pnpm dev
```

## Puerta de calidad local

```bash
pnpm check:all
pnpm db:migrate
pnpm test:db
```

Ejecuta en orden: formato, lint (incluyendo fronteras del monolito modular), verificación estricta de tipos, validación OpenAPI 3.1, pruebas unitarias y de contrato con cobertura, build de producción, migraciones SQL inmutables y suites reales `T-DB` + `T-RLS` sobre PostgreSQL 16.

## Documentación

- Especificaciones de Fase 00: `docs/fase-00/`
- Decisiones de arquitectura (ADR): `docs/adr/`
- Contrato OpenAPI v1: `docs/api/openapi.v1.yaml`
- Migraciones SQL inmutables: `db/migrations/`
- Runbooks operativos: `docs/runbooks/01-local-and-ci.md`, `docs/runbooks/02-database-migrations-and-rls.md`
- Guía de agentes y colaboradores: `AGENTS.md`

## Perfil comercial MVP (preview)

Consulta [ADR-0015](docs/adr/0015-mvp-single-location-private-onboarding.md). Para probar el alcance
reducido en un entorno aislado, configura `BARBETHEUS_PRODUCT_PROFILE=mvp` y reinicia la aplicación.
El valor por defecto `legacy` conserva la versión existente. No activar el perfil MVP en producción
hasta completar las puertas de aceptación del ADR.
