# ADR-003: Multiempresa con base compartida, `tenant_id` y RLS forzada

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/DATABASE_ARCHITECTURE.md §6`, `SECURITY_SPECIFICATION.md (SEC-001)`

## Contexto

BARBETHEUS opera múltiples empresas y sucursales sobre una plataforma SaaS. Una fuga de datos entre empresas representa un riesgo crítico (`R-001`).

## Decisión

Utilizar base de datos compartida con columna `tenant_id` obligatoria en entidades multiempresa, Row Level Security (RLS) habilitada y forzada (`FORCE ROW LEVEL SECURITY`), contexto de membresía verificado en servidor (nunca confiado desde el cliente) y suite obligatoria `T-RLS` con pruebas negativas entre dos tenants.

## Alternativas consideradas

1. **Una base de datos por tenant:** descartado por costo de operación y complejidad de migraciones para barberías independientes.
2. **Aislamiento solo en capa de aplicación:** descartado porque un solo filtro olvidado provocaría fuga multiempresa.

## Consecuencias

- Defensa en profundidad en aplicación y base de datos.
- Toda migración desde Fase 02 exige políticas `USING` / `WITH CHECK` y pruebas `T-RLS` automatizadas.
