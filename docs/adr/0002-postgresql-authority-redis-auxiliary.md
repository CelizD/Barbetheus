# ADR-002: PostgreSQL como fuente de verdad y Redis como capa auxiliar

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/MASTER_SPECIFICATION.md §7`, `DATABASE_ARCHITECTURE.md §1`

## Contexto

BARBETHEUS exige consistencia transaccional estricta para evitar doble reserva, doble cobro y saldos inconsistentes, pero también necesita caché, rate limiting y colas ligeras de baja latencia.

## Decisión

PostgreSQL (administrado por Supabase) es la única **fuente de verdad** para estado de negocio, conflictos y outbox persistente. Redis se utiliza exclusivamente como componente auxiliar reconstruible (caché, límites de tasa y colas derivables); la caída de Redis degrada funciones auxiliares sin corromper integridad.

## Alternativas consideradas

1. **Usar Redis como autoridad para bloqueos de reserva:** descartado por riesgo de divergencia ante fallos de red o reinicios.
2. **Sin caché ni Redis:** descartado porque limita protección de rate limiting distribuido y rendimiento bajo picos.

## Consecuencias

- Restricciones de exclusión GiST y constraints SQL protegen las invariantes críticas.
- Los probes de readiness distinguen dependencias autoritativas (`postgres`) de auxiliares (`redis`).
