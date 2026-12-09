# ADR-006: API REST/JSON versionada bajo `/api/v1` con OpenAPI 3.1

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/API_SPECIFICATION.md`, `MASTER_SPECIFICATION.md §7`

## Contexto

La plataforma requiere contratos estables, paginación consistente, idempotencia, ETags y compatibilidad hacia atrás para portal público, consola operativa y futuras integraciones.

## Decisión

Exponer una API REST/JSON versionada bajo `/api/v1` con `docs/api/openapi.v1.yaml` (OpenAPI 3.1.0) como contrato ejecutable validado en CI. Todas las respuestas usan sobres uniformes (`data`/`meta`, `page` por cursor, y `error` con `code`, `message`, `details`, `requestId`) y cabecera `X-Request-Id`.

## Alternativas consideradas

1. **GraphQL:** descartado por mayor complejidad en caching HTTP, rate limiting por ruta y validación de idempotencia.
2. **RPC ad-hoc sin contrato formal:** descartado por riesgo de regresiones silenciosas y falta de trazabilidad.

## Consecuencias

- Cambios aditivos mantienen compatibilidad en `v1`; cambios incompatibles requieren nueva versión mayor y ventana de deprecación.
- CI valida el contrato OpenAPI en cada Pull Request.
