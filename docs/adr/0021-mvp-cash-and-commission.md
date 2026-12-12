# MVP-07 — Cobros, caja y comisiones

**Estado:** candidato sobre MVP-06. FR-008/009/010/013; BR-030–047, FIN-001–003, DB-004/005/006/008, SEC-007/008/012.

## Decisión y límites

Se reutilizan las tablas POS, caja, libro de doble partida y versiones de comisión. Un servicio congelado por cita completada; una venta pagada y un solo medio: efectivo, tarjeta externa o transferencia confirmada por el operador. No se almacenan PAN, tokens de tarjeta, datos bancarios ni se inicia cobro a un proveedor. Se conserva el precio final de la cita, sin línea fiscal/impuestos adicionales, descuento, pago parcial o facturación; no es contabilidad fiscal. Los servicios gratuitos no requieren cobro y no se registran como venta MVP. No se habilitan reembolsos ni cambios de ventas pagadas hasta implementar reversión financiera y de comisiones completa. No se ejecutan liquidaciones de comisiones ni nómina.

## Caja

Una sesión principal por fecha local de la barbería, moneda de la ubicación, responsable y fondo inicial. Dueño/recepción pueden abrir y cobrar; cierre exclusivo del dueño para conservar el permiso cash.close y aprobar toda diferencia documentada. No se reabre el día cerrado; si la sesión anterior sigue abierta, cerrar antes de continuar. El contado es efectivo físico, la propina en efectivo aumenta caja; tarjeta y transferencia se informan por separado. Toda discrepancia requiere motivo, sin ajustes ocultos.

## Comisiones

El dueño configura porcentaje por barbero y moneda en puntos base (0 es una decisión válida, no un valor implícito). Si no existe tasa, se rechaza el checkout de forma atómica. Se crea versión nueva e inmutable, prioridad inequívoca por número de versión ascendente; cambios no recalculan ventas previas. Base: precio final del servicio sin propina. Redondeo half-away-from-zero por línea mediante motor existente. Propina se atribuye por separado al único prestador; la comisión queda pendiente/estimada, no liquidada. El propietario ve todas y el barbero solo sus resultados por mes y moneda.

## Integridad

RLS y contexto verificado; no aceptar tenant, sucursal, moneda, tasa ni precio mutable del cliente. El precio esperado solo actúa como control de coherencia. Bloqueo por ubicación y sesión, luego cita; mismas claves y payload devuelven resultado original, distinta clave para cita ya vendida se rechaza. Índice único MVP por cita y por fecha local. Transacción atómica para venta, línea, pago, movimiento de caja, cálculo, asiento balanceado, auditoría y outbox. Efectivo a caja, tarjeta a cuenta por cobrar procesador, transferencia a banco; ingreso operativo separado de pasivo de propinas. Sin reescritura de registros históricos. Las rutas POS/commission legacy se bloquean solo en perfil MVP para evitar caminos alternativos sin estos controles.

## Recibos y privacidad

Ticket no fiscal visible, recuperable desde la cita, correo opcional solicitado por el cliente. Se usa correo de la ficha activa, fingerprint HMAC por tenant y comprobación antes de despacho, estados existentes y clave estable de proveedor. Cambiar correo invalida cola previa; no se guardan direcciones nuevas en recibos/outbox ni se envía marketing. Reutiliza proveedor y cron existentes; entrega real y frecuencia requieren configuración y validación de infraestructura. No se envían correos reales en las pruebas.

## Migración, reversión y pruebas

0038 aditiva; índices parciales, check, columnas nullable/default y políticas restrictivas para barberos manuales. No backfill; ejecutar DDL en sandbox y ventana de bajo tráfico antes de producción. Rollback: mantener datos históricos y columnas, volver a perfil previo solo tras revisar compatibilidad (no operar MVP sobre rutas legacy). Reversión SQL mediante migración compensatoria revisada. Pruebas T-DB/T-RLS/T-MONEY: idempotencia concurrente, rechazo de precio ajeno y sesión de otro tenant, una caja por día, pago efectivo/tarjeta/transferencia, centavos exactos, propinas, asientos, falta de tasa con rollback, versión de comisión, acceso personal y cierre con diferencia. CI y validación real pendientes.
