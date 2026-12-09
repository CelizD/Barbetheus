# ADR-007: PWA con caché/cola offline limitada y servidor como autoridad

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/OFFLINE_ARCHITECTURE.md`, `MASTER_SPECIFICATION.md §7`

## Contexto

Las barberías pueden experimentar cortes breves de internet en recepción, pero confirmar citas o cobros sin el servidor causaría dobles reservas y corrupción financiera.

## Decisión

Soportar PWA con manifiesto (`public/manifest.webmanifest`) y, a partir de Fase 14, IndexedDB para caché de lectura y cola limitada de operaciones seguras. Las confirmaciones conflictivas (reservas confirmadas, pagos, cierres) son exclusivas del servidor PostgreSQL. La revocación de sesión purga la caché local (`SEC-013`).

## Alternativas consideradas

1. **Offline-first completo con resolución CRDT en citas/pagos:** descartado por incompatibilidad con garantías estrictas de no solapamiento y saldo.
2. **Aplicación nativa iOS/Android:** fuera de alcance de v1.0 (`MASTER_SPECIFICATION.md §2`).

## Consecuencias

- Experiencia resiliente en cortes breves sin sacrificar integridad.
- Requiere feature flag (`FF_OFFLINE_SYNC`) hasta completar pruebas `T-OFF` en Fase 14.
