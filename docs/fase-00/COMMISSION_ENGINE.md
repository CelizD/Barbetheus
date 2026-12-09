# BARBETHEUS — Motor de comisiones

**Versión:** 1.0 · **Requisito:** FR-010 · **Reglas:** BR-041–047

## 1. Objetivo

Calcular, explicar, aprobar, pagar y revertir compensaciones variables de barberos sin alterar ventas ni cálculos históricos. El motor admite porcentaje, fijo por servicio/producto, escalas, bonos, propinas y renta de silla como componentes separados. No ejecuta nómina fiscal.

## 2. Modelo

- **Plan:** identidad y población objetivo.
- **Versión:** vigencia, zona, moneda, prioridad y base.
- **Regla:** condición, fórmula, orden, límites y combinación.
- **Cálculo:** empleado, venta/línea, versión, entradas congeladas y resultado.
- **Lote:** periodo y sucursal/empresa para aprobación.
- **Pago:** importe liquidado y referencia externa.
- **Ajuste/reverso:** corrección vinculada, nunca edición.

Una versión publicada es inmutable. Vigencias no se solapan para la misma prioridad/población, o la precedencia debe ser inequívoca.

## 3. Selección y precedencia

Para cada línea pagada se resuelven tenant, sucursal, prestador, categoría/servicio, fecha efectiva y modalidad. Precedencia: regla individual > sucursal/rol > empresa por defecto; mayor especificidad > prioridad explícita > versión vigente más reciente. Cero o múltiples candidatos ambiguos generan error operativo, no cálculo silencioso.

## 4. Bases y fórmulas

Bases admitidas: bruto, neto de descuento, neto sin impuesto, margen estimado o importe fijo. Ejemplos normativos:

- Porcentaje: `round(base_minor × rate_bps / 10000)`.
- Fijo: `quantity × fixed_minor`.
- Escalonado marginal: cada tramo aplica solo al volumen dentro del tramo.
- Bono umbral: componente separado al alcanzar métrica del periodo cerrado.

El redondeo es half-away-from-zero por línea; el lote suma resultados ya redondeados. La base nunca incluye propina, impuesto, tarjeta regalo emitida ni venta anulada, salvo regla explícita permitida. Techos/pisos se aplican en el nivel declarado.

## 5. Ciclo de vida

`pending` al pagar/completar la venta según política; `approved` tras revisión; `payable` al cerrar lote; `paid` al registrar liquidación; `reversed` mediante movimiento compensatorio. Una venta puede recalcularse antes de aprobación si cambió un dato operativo autorizado; después se crea ajuste con diferencia.

El lote congela periodo, versión de reglas, cálculos incluidos y totales. Dos aprobadores pueden exigirse sobre un umbral. El autor de una regla no debería aprobar por sí solo un lote material derivado de ella.

## 6. Servicios compartidos, propina y renta

Una línea con varios prestadores declara participación en puntos base cuya suma es 10000; el residuo de centavos se asigna por mayor residuo y criterio estable. Propinas se distribuyen según beneficiario/participación indicada en el cobro y se presentan aparte. Renta de silla es cargo/obligación contractual separado; no reduce ocultamente la base de comisión.

## 7. Reembolsos y cambios

Reembolso genera reversión proporcional al importe/base reembolsada y referencia cálculo original. Si el lote no está pagado, se añade reverso al mismo o siguiente lote según estado; si está pagado, crea saldo de ajuste futuro, sujeto a política laboral. Cambio retroactivo de plan no reescribe cálculos publicados; requiere ajuste aprobado.

## 8. Explicabilidad y auditoría

Cada resultado expone: línea origen, empleado, plan/versión/regla, base, tasa/fijo, tramo, redondeo, resultado y ajustes. El barbero solo ve sus datos autorizados; gerente ve sucursal; propietario alcance empresarial. Exportaciones y cambios quedan auditados.

## 9. API y eventos

Recursos: `/commission-plans`, `/versions`, `/calculations`, `/batches`, `/approvals`, `/payouts`. Eventos: `commission.calculated`, `.adjusted`, `batch.closed`, `batch.approved`, `payout.recorded`. Mutaciones requieren idempotencia y control de versión.

## 10. Invariantes y pruebas

- Un origen/regla/beneficiario produce como máximo un cálculo efectivo.
- Total repartido coincide con total calculado tras residuos.
- Reversos acumulados no exceden cálculo, salvo ajuste administrativo explícito.
- Un cálculo se liquida una sola vez.
- Toda cifra es reproducible con entradas almacenadas.

Pruebas: porcentajes, fijos, tramos, límites, multi-prestador, centavos, DST de periodos, plan ambiguo, reembolso antes/después del pago, concurrencia al cerrar lote e idempotencia.
