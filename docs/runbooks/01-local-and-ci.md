# Runbook 01 — Operación local, CI y verificación base

**Versión:** 1.0 · **Fase:** 01 · **Referencia:** `docs/fase-00/DEPLOYMENT_GUIDE.md`

## 1. Señales y endpoints operativos

- **Liveness:** `GET /api/v1/health` → espera HTTP `200`, cabecera `X-Request-Id` y `data.status = "ok"`.
- **Readiness:** `GET /api/v1/ready` → espera HTTP `200` (`ready` o `degraded` si Redis auxiliar no está configurado). En `APP_ENV=production` devuelve `503 SERVICE_UNAVAILABLE` si la dependencia autoritativa (`postgres`) no está configurada.

## 2. Arranque local reproducible

1. Copiar variables sintéticas: `cp .env.example .env.local`.
2. Levantar dependencias locales: `docker compose up -d` (PostgreSQL 16 + Redis 7).
3. Instalar dependencias con lockfile: `pnpm install --frozen-lockfile`.
4. Verificar puerta completa: `pnpm check:all`.

## 3. Diagnóstico de fallos frecuentes en CI

| Síntoma                       | Causa probable                                 | Acción                                                                           |
| ----------------------------- | ---------------------------------------------- | -------------------------------------------------------------------------------- |
| `ERR_PNPM_IGNORED_BUILDS`     | Nuevo paquete con script postinstall           | Auditar paquete y aprobar explícitamente en `pnpm-workspace.yaml` si procede     |
| Error `no-restricted-imports` | Importación interna entre dominios             | Usar el contrato público `@/modules/<modulo>` o un evento de dominio (`ADR-001`) |
| Fallo en `openapi:validate`   | Contrato YAML inválido o esquema base faltante | Corregir `docs/api/openapi.v1.yaml` y sincronizar pruebas `T-API`                |
| Fallo de cobertura `< 80%`    | Nuevo código sin pruebas suficientes           | Agregar pruebas unitarias/contrato en `src/**/*.test.ts`                         |

## 4. Rollback de Fase 01

Fase 01 no introduce migraciones de base de datos ni datos de clientes. El rollback consiste en revertir el despliegue/PR al commit anterior de `main` sin impacto en persistencia.
