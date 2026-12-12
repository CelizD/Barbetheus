# ADR-011: Reglas de integridad del POS (precio de catálogo, descuentos, prepago, reembolsos)

- **Estado:** Aceptado
- **Fecha:** 2026-12-12
- **Referencia:** BR-030, BR-032, BR-036, BR-038, BR-055..BR-058, SEC-006, DB-006, `AGENTS.md §4`

## Contexto

Una revisión del POS encontró que el cliente controlaba precios, descuentos e impuestos; que los pagos con `gift_card` y `credit` se registraban sin debitar nada; que los reembolsos no validaban estado de venta, tope por pago ni repetición idempotente; que `POST /sales` no era idempotente; y que la clave de idempotencia de pagos/reembolsos se guardaba con unicidad por tenant (dos usuarios con la misma clave producían un 500) y se comprobaba antes de bloquear la venta (carrera de doble cobro).

## Decisión

1. **Precio del catálogo obligatorio.** Las líneas `service` llevan `serviceVersionId`; el servidor carga nombre, precio y moneda de la versión activa (`valid_to IS NULL`) de un servicio `published` no deshabilitado para la sucursal. `unitPriceMinor`/`description` del cliente se ignoran. Las líneas `product` conservan precio manual hasta que exista catálogo de productos. La tasa de impuesto sigue siendo del cliente (limitación conocida; pendiente de catálogo fiscal).
2. **Descuentos.** Cualquier descuento manual exige `discountReason` (se guarda en `sales.sales.manual_discount_reason` y en auditoría). Hasta 20.00 % del bruto (líneas + pedido) no requiere permiso extra; por encima exige `sales.discount` (owner, admin, manager). Aritmética con enteros/BigInt.
3. **Idempotencia.** `POST /sales`, pagos y reembolsos exigen `Idempotency-Key` (8–128). Se toma un `pg_advisory_xact_lock` por (tenant, actor, endpoint, clave) antes de consultar `audit.idempotency_keys`, de modo que solicitudes concurrentes con la misma clave se serializan y las repeticiones devuelven la respuesta original (HTTP 200 + `X-Idempotent-Replayed`). La clave persistida en `payments`/`refunds` es `sha256(actor, endpoint, clave)` y la del movimiento de caja deriva del id del pago/reembolso, evitando colisiones entre actores.
4. **Caja.** Un `cashSessionId` debe estar `open`, ser de la misma sucursal y moneda (`FOR SHARE` evita cerrar la caja durante el cobro). Pagos y reembolsos en efectivo exigen caja abierta.
5. **Prepago.** `gift_card` requiere `giftCardId`: se bloquea la tarjeta, se valida (`assertGiftCardRedeemable`, misma moneda), se descuenta el saldo, pasa a `redeemed` en 0 y se registra una transacción `redeem`. `credit` requiere `membershipId`: la membresía debe estar activa, vigente, con crédito, en la misma moneda y pertenecer al cliente de la venta; consume **exactamente 1 crédito** por pago y registra su uso. Los créditos solo cubren líneas de servicio (suma de pagos `credit` ≤ suma de líneas de servicio). Sin propinas con prepago. `payments.gift_card_id` / `client_membership_id` enlazan el instrumento (CHECK `NOT VALID` para tolerar histórico).
6. **Reembolsos.** Solo ventas `paid`/`partially_refunded`; suma de reembolsos por pago ≤ monto del pago; los pagos prepagados se reembolsan restituyendo el instrumento (enmienda, migración `0030`): `gift_card` re-abona el saldo (cualquier monto ≤ pago), registra una transacción compensatoria `refund` y reactiva la tarjeta si estaba `redeemed`; si está `void`/`expired` el reembolso se rechaza y nada se persiste. `credit` solo se reembolsa completo (consume 1 crédito por pago) y restituye 1 crédito (tope `monthly_credits`) con una fila inmutable en `crm.client_membership_credit_restorations`, única por pago y por reembolso. La propina no se reembolsa por este flujo.

## Alternativas consideradas

- Tope fijo sin permiso (rechazar >20 %): descartado; gerentes necesitan cortesías documentadas.
- Aceptar el precio del cliente con alerta: descartado; contradice BR-030 y SEC.
- Crédito de membresía como valor monetario: el modelo (`monthly_credits` = visitas) no lo soporta; se eligió "1 crédito por servicio cubierto" como semántica interina.

## Consecuencias

- **Decisión de producto pendiente:** valor monetario del crédito de membresía (hoy 1 crédito por pago `credit`); por eso su reembolso es todo-o-nada.
- Una gift card anulada o expirada bloquea el reembolso de sus pagos; el negocio debe resolverlo por otra vía (p. ej. reembolso manual autorizado).
- Los clientes deben enviar `Idempotency-Key` en `POST /sales` (cambio incompatible con clientes antiguos; la UI ya lo hace).
- `GET /services` admite `sales.write` además de `catalog.manage`.
- Migración `0024` es aditiva (columnas nulas, CHECK `NOT VALID`, permiso `sales.discount` para roles existentes).
