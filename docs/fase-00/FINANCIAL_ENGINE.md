# BARBETHEUS — Motor financiero

**Versión:** 1.0 · **Requisitos:** FR-008, FR-009, FR-014 · **Reglas:** BR-030–040

## 1. Alcance y principios

El motor registra ventas, pagos, reembolsos, caja y un sublibro operativo. No sustituye contabilidad fiscal ni nómina. Principios: importes exactos en unidades menores, transacciones atómicas, eventos idempotentes, documentos cerrados inmutables, doble partida y separación entre venta, movimiento de dinero e ingreso reconocido.

Cada importe incluye `amount_minor` y `currency`. No se usa punto flotante. Porcentajes son puntos base (10 % = 1000). Los valores de catálogo se copian a líneas de venta; cambios futuros no reescriben historia.

## 2. Cálculo de venta

Por línea:

1. `gross = quantity × unit_price_minor` con cantidad decimal escalada para productos fraccionables.
2. Aplicar descuentos de línea compatibles y limitarlos a `gross`.
3. Distribuir descuento de orden proporcionalmente con método de mayor residuo para conservar suma exacta.
4. Calcular impuesto según versión y modo inclusivo/exclusivo.
5. Redondear por línea half-away-from-zero a unidad menor.

Cabecera: subtotal bruto − descuentos + impuestos + cargos = total; propina se registra por separado. Se almacena la ecuación y sus componentes. Invariantes `FIN-001`: suma de líneas/ajustes = total; `FIN-002`: pagos capturados netos = saldo aplicado; `FIN-003`: asientos balancean por moneda.

## 3. Venta y pago

Una venta nace `draft`, se abre con líneas congeladas y queda `paid` solo cuando el total ha sido cubierto. Métodos: efectivo, tarjeta tokenizada, transferencia, tarjeta de regalo, crédito permitido y combinación. Cada intento de proveedor usa idempotency key y conserva referencia, estado y respuesta saneada.

Estados de pago: `pending`, `authorized`, `captured`, `failed`, `cancelled`, `refunded`, `partially_refunded`. Un webhook no confía en estado local: verifica firma, deduplica evento y reconcilia por referencia. Un timeout produce estado desconocido y consulta posterior, no un segundo cobro.

## 4. Libro de doble partida

| Evento | Débito | Crédito |
|---|---|---|
| Venta pagada efectivo | Caja | Ingreso + impuesto por pagar |
| Venta pagada tarjeta | Cuenta por cobrar procesador | Ingreso + impuesto por pagar |
| Liquidación procesador | Banco + gasto de comisión | Cuenta por cobrar procesador |
| Emisión tarjeta regalo | Caja/banco | Pasivo tarjeta regalo |
| Redención regalo | Pasivo tarjeta regalo | Ingreso + impuesto por pagar |
| Reembolso | Contraingreso/impuesto | Caja/banco/procesador |
| Propina recibida | Caja/banco/procesador | Propinas por pagar |

Cada `journal_entry` tiene fecha efectiva, origen único, descripción, moneda y líneas; débitos y créditos deben cuadrar. Asientos publicados no se eliminan ni editan. Reversos referencian el original.

## 5. Caja

Solo una sesión abierta por cajón. Apertura registra fondo inicial y responsable. Movimientos de efectivo incluyen ventas, entradas/salidas autorizadas, reembolsos y depósitos, cada uno con motivo. Cierre calcula esperado sin mostrarlo opcionalmente al contador, registra contado por denominación, diferencia y aprobación si supera umbral. Reapertura está prohibida; corrección usa ajuste y conciliación.

## 6. Reembolsos, anulaciones y disputas

Reembolso valida permiso, ventana, importe disponible, líneas, impuestos, promociones, puntos, inventario y comisión. Puede ser parcial y distribuye ajustes conservando centavos. `void` solo procede antes de captura/cierre y queda auditado. Contracargo se registra como evento del proveedor con cuenta por cobrar/pérdida, sin marcar automáticamente que el servicio no ocurrió.

## 7. Costos y rentabilidad

La línea congela costo estimado de producto/consumibles y prestación cuando existe. Margen operativo = ingreso neto − costo de bienes − comisión atribuida − tarifas directamente atribuibles. Reportes deben distinguir caja, ventas, ingresos y margen; no presentan estimaciones como contabilidad oficial.

## 8. Idempotencia y concurrencia

Cada comando financiero tiene clave única por tenant/operación. Mismo payload devuelve resultado original; payload distinto falla. Se bloquea la venta/sesión afectada durante cierre, pago o reembolso. Outbox publica eventos tras commit. Trabajos se pueden reintentar sin duplicar cobro, asiento, movimiento o comisión.

## 9. Conciliación

Diariamente se comparan pagos internos, proveedor, liquidaciones y asientos. Diferencias generan caso con estado, responsable y evidencia. Caja se reconcilia por sesión; proveedor por lote/fecha. Nunca se “corrige” una diferencia editando el histórico.

## 10. Reportes y controles

Reportes declaran moneda, zona, periodo, base y estados incluidos. Exportaciones grandes son asíncronas, cifradas y expiran. Separación recomendada: quien reembolsa no aprueba su propio reembolso alto; quien cuenta caja no reconcilia diferencias materiales.

## 11. Pruebas de aceptación

Casos de redondeo y residuo; impuesto inclusivo/exclusivo; pagos mixtos; timeout/webhook duplicado; reembolso parcial/total; regalo y propina; cierre con diferencia; concurrencia; asiento desbalanceado rechazado; reversión e informe reproducible. Se usan pruebas basadas en propiedades: nunca total negativo, nunca reembolso excedente, siempre balance por moneda y repetición idempotente sin nuevos efectos.
