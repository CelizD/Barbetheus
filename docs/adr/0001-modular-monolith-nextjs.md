# ADR-001: Monolito modular en Next.js y TypeScript estricto

- **Estado:** Aceptado
- **Fecha:** 2026-12-08
- **Referencia:** `docs/fase-00/MASTER_SPECIFICATION.md §7`, `AGENTS.md §5`

## Contexto

BARBETHEUS v1.0 abarca múltiples dominios con fuertes invariantes transaccionales (agenda, POS, caja, comisiones, inventario y aislamiento multiempresa). Dividir prematuramente en microservicios aumentaría latencia operativa, complejidad de transacciones distribuidas y costo de despliegue.

## Decisión

Construir v1.0 como un **monolito modular** sobre Next.js (App Router), React y TypeScript estricto. Los dominios residen en `src/modules/<dominio>/` y solo se comunican a través de su contrato público (`index.ts`), servicios o el bus de eventos de dominio (`src/shared/kernel/events.ts`). Las reglas de ESLint bloquean importaciones internas cruzadas.

## Alternativas consideradas

1. **Microservicios desde el día 1:** descartado por sobrecosto operativo y transacciones distribuidas innecesarias en v1.0.
2. **Aplicación acoplada por capas técnicas sin límites de dominio:** descartado porque dificulta evolución, pruebas aisladas y futura extracción selectiva.

## Consecuencias

- Transacciones ACID simples dentro de PostgreSQL y despliegues atómicos.
- Requiere disciplina de contratos públicos y validación automatizada de fronteras en CI.
