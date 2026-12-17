# ADR-018: Impuesto configurado por tenant y calculado en servidor

- **Estado:** Aceptado
- **Fecha:** 2026-12-17
- **Referencia:** BR-030, SEC-006, `AGENTS.md §4` (no confiar en datos de reglas del cliente); cierra la limitación de ADR-011 §1

## Contexto

`POST /sales` aceptaba `taxRateBps` y `taxMode` por línea. Un cliente podía fijar 0 % y reducir el total o el impuesto declarado, o alterar el modo inclusivo/exclusivo.

## Decisión

1. La tasa y el modo salen de la configuración del tenant: `core.settings` con `setting_key = 'sales.tax'`, `branch_id IS NULL`, valor `{ "rateBps": 0..10000, "mode": "exclusive" | "inclusive" }`. Se aplica a todas las líneas (servicio y producto). Sin configuración: 0 % exclusivo (comportamiento previo por defecto).
2. `taxRateBps`/`taxMode` desaparecen del contrato de `POST /sales`; si un cliente antiguo los envía, se ignoran.
3. `GET /api/v1/settings/tax` (`sales.read`) y `PUT /api/v1/settings/tax` (`tenant.manage`, solo owner). Cada cambio se audita con el valor anterior y el nuevo.
4. Cada línea de venta persiste la tasa y el modo aplicados; las ventas ya registradas no cambian al modificar la configuración.
5. Un valor almacenado inválido se trata como sin configurar (0 %), nunca como error de cobro.

## Alternativas consideradas

- Impuesto por servicio/catálogo: descartado por el responsable de producto; la tasa es del negocio.
- Override por sucursal: la tabla lo permitiría (`branch_id`), queda fuera de alcance.

## Consecuencias

- Los tenants con IVA deben configurar la tasa antes de vender; si no, el total no lleva impuesto.
- El carrito de la consola admin sigue mostrando una estimación local; el total real lo devuelve el servidor.
- Cambio incompatible solo en cuanto a que se ignoran campos antes aceptados. No requiere migración de datos.
