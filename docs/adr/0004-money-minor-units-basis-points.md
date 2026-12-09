# ADR-004: Dinero en unidades menores enteras y tasas en puntos base

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/MASTER_SPECIFICATION.md §7`, `AGENTS.md §4`

## Contexto

Los cálculos monetarios con números de punto flotante (`number` IEEE-754) introducen errores de redondeo acumulados en impuestos, descuentos, repartos y comisiones.

## Decisión

Representar todo importe monetario como `{ amount: integer, currency: 'MXN' | 'USD' }` en unidades menores enteras (centavos/cents) y toda tasa porcentual como entero en puntos base (`10_000 = 100.00%`). Los cálculos en TypeScript utilizan `BigInt` con redondeo determinista y conservación exacta de centavos (`src/shared/kernel/money.ts`).

## Alternativas consideradas

1. **Número flotante redondeado al final:** descartado por errores binarios acumulativos e imposibilidad de auditar centavos residuales.
2. **Librería decimal arbitraria pesada:** descartado en v1.0 porque `BigInt` nativo cubre las operaciones monetarias con cero dependencias adicionales.

## Consecuencias

- Reproducibilidad exacta en POS, libro contable y comisiones.
- Conversión a formato legible delegada únicamente a la capa de presentación con `Intl.NumberFormat`.
