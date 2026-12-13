# BARBETHEUS v1.0 — Checklist de Liberación, Auditoría y Piloto (Fase 16)

**Versión:** 1.0 · **Referencias:** `DEPLOYMENT_GUIDE.md §10`, `TESTING_SPECIFICATION.md §10`, `MASTER_SPECIFICATION.md`

## 1. Matriz de Cobertura de Fases (00–16)

| Fase | Entregable                                            | Migraciones   | Evidencia Automatizada                                                       |
| ---: | ----------------------------------------------------- | ------------- | ---------------------------------------------------------------------------- |
|   00 | Especificaciones y ADR                                | —             | 14 documentos en `docs/fase-00/`                                             |
|   01 | Repositorio, arquitectura base y CI                   | —             | `pnpm check:all`, `next.config.ts` headers, observabilidad, i18n             |
|   02 | Datos multiempresa y RLS                              | `0001`–`0005` | `migrations-and-constraints.test.ts`, `rls-isolation.test.ts`                |
|   03 | Identidad, RBAC, MFA y auditoría                      | `0006`–`0007` | `iam-rbac-audit.test.ts`, `rbac.test.ts`                                     |
|   04 | Sucursales, empleados y catálogo versionado           | `0008`        | `branches-and-catalog.test.ts`                                               |
|   05 | Agenda, disponibilidad, holds y concurrencia          | `0009`        | `booking-concurrency.test.ts` (50x `T-CONC`), `booking-domain.test.ts`       |
|   06 | Clientes, privacidad y fidelización                   | `0010`        | `crm-privacy-and-loyalty.test.ts`, `privacy.test.ts`                         |
|   07 | POS, pagos idempotentes y cierre de caja              | `0011`        | `pos-and-cash.test.ts`, `calculator.test.ts`                                 |
|   08 | Finanzas de doble partida y comisiones                | `0012`        | `finance-and-commissions.test.ts`, `engine.test.ts`                          |
|   09 | Inventario inmutable, transferencias y alertas        | `0013`        | `inventory.test.ts`                                                          |
|   10 | Portal público accesible y marca segura               | `0014`        | `public-portal.test.ts`, `branding.test.ts`, `PublicBookingFlow.test.tsx`    |
|   11 | Notificaciones, outbox, reintentos y webhooks         | `0015`        | `messaging-and-webhooks.test.ts`, `messaging-domain.test.ts`                 |
|   12 | Reportes contables y exportaciones CSV seguras        | —             | `reports.test.ts`, `reports.test.ts` (dominio)                               |
|   13 | Suscripciones SaaS, límites y retención               | `0016`        | `subscriptions.test.ts`, `subscription.test.ts`                              |
|   14 | Offline, caché/cola DAG, conflictos y revocación      | `0017`        | `offline-sync.test.ts`, `offline-sync.test.ts` (dominio)                     |
|   15 | Asistente consultivo de solo lectura                  | —             | `assistant.test.ts`, `assistant.test.ts` (dominio)                           |
|   16 | Auditoría global RLS, E2E, rendimiento, DR y runbooks | —             | `production-readiness-audit.test.ts`, `preflight-release.mjs`, `RUNBOOKS.md` |

## 2. Puerta de Liberación (`DEPLOYMENT_GUIDE.md §10`)

- [x] **CI y calidad:** `pnpm format:check`, `pnpm lint` (límites de módulos del monolito), `pnpm typecheck` (TS estricto), `pnpm openapi:validate` (OpenAPI 3.1) y `pnpm build` en verde.
- [x] **Seguridad y dependencias:** `pnpm audit --audit-level=high` con **0 vulnerabilidades críticas/altas**; cabeceras `CSP`, `HSTS`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy` y `Permissions-Policy` verificadas.
- [x] **Auditoría global RLS (`T-RLS`):** 100 % de las tablas multiempresa con columna `tenant_id` en los 11 esquemas tienen `ENABLE ROW LEVEL SECURITY`, `FORCE ROW LEVEL SECURITY` y política activa para `barbetheus_app` (`NOBYPASSRLS`).
- [x] **Flujo crítico extremo a extremo (`T-E2E`) y rendimiento (`T-PERF`):** Cadena completa `sucursal → servicio → cita → check-in offline → venta POS → pago → libro doble partida → comisión → reporte conciliado → asistente consultivo` verificada contra PostgreSQL 16 real con latencia p95 dentro de presupuesto `NFR-002`.
- [x] **Accesibilidad e i18n (`NFR-006`, `NFR-007`):** Portal público cumple contraste WCAG 2.2 AA (`>= 4.5:1`), objetivos táctiles `>= 44×44px`, landmarks ARIA y mensajes completos `es`/`en`.
- [x] **Operación y DR:** 10 runbooks obligatorios documentados en [`docs/ops/RUNBOOKS.md`](./RUNBOOKS.md) con RPO ≤ 15 min / RTO ≤ 4 h y rollback de artefacto compatible con migraciones aditivas (`0001..0017`).

## 3. Plan de Piloto y Go-Live

1. **Pre-piloto (Staging):** Ejecutar `pnpm preflight && pnpm check:all && pnpm test:db`, verificar backup PITR y rotación de secretos de staging.
2. **Piloto controlado (1 empresa, 1 sucursal):** Habilitar mediante feature flags, límites conservadores de plan, monitoreo sintético de `/api/v1/health`, `/api/v1/ready` y `/book/{slug}`, y revisión diaria de métricas RED y cierres de caja durante 14 días.
3. **Expansión gradual (GA):** Promover el mismo artefacto verificado (sin reconstruir dependencias) tras confirmar cero defectos Sev-1/Sev-2, p95 < 300 ms y 0 fugas RLS.

## 4. Activación gradual de proveedores (ADR 0029)

- [ ] Backup restaurable verificado, conexión administrativa autorizada y migraciones hasta `0049` aplicadas.
- [ ] Stripe Connect configurado con clave del entorno correcto; alta de comercio piloto y estado comprobado directamente con Stripe. Anticipos bloqueados hasta conciliación, eventos firmados y crédito POS verificados.
- [ ] WhatsApp Cloud configurado, cuatro plantillas de utilidad aprobadas, cron autenticado frecuente (máximo 5 minutos entre ejecuciones), consentimiento y opt-in del dueño. Mantener flag apagado hasta completar.
- [ ] Proveedor PAC contratado y timbrado/validación fiscal comprobados antes de habilitar CFDI.
- [ ] Revisar envíos inciertos, monitorizar outbox y confirmar recuperación antes de habilitar funciones externamente.

- [ ] Verificar reconciliación Stripe, intentos de pago únicos y cola de revisiones según ADR 0031; programar cron frecuente y confirmar que un pago/refund pendiente jamás se representa como cobrado/devuelto.

- [ ] Manual retention (0050): apply with verified backup after 0049; verify owner-only configuration, selected haircut services, per-client interval, consent and manual WhatsApp draft. No external credential required for this workflow; do not confuse self-confirmed contact with provider delivery.
