# ADR-005: Persistencia en UTC y reglas/visualización en zona IANA explícita

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/MASTER_SPECIFICATION.md §7`, `AGENTS.md §4`

## Contexto

Sucursales en distintas zonas horarias y cambios de horario de verano (DST) provocan errores graves en disponibilidad, citas y cortes de caja si se usan horas locales ambiguas.

## Decisión

Persistir todos los instantes en UTC (`timestamptz` / RFC 3339 UTC). Toda regla de agenda, corte de caja y visualización requiere un identificador de zona IANA explícito validado (`src/shared/kernel/time.ts`). Las pruebas inyectan un `Clock` determinista.

## Alternativas consideradas

1. **Guardar hora local sin offset:** descartado por ambigüedad en transiciones DST.
2. **Usar offset numérico fijo (`-06:00`):** descartado porque no captura reglas DST históricas ni futuras.

## Consecuencias

- Ordenamiento cronológico inequívoco en base de datos y auditoría.
- Toda operación de calendario y reporte declara explícitamente la zona IANA de la sucursal.
